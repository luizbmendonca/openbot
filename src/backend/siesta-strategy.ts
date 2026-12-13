import {
  ArrayStore,
  checkNap,
  DEFAULT_LIMITS,
  type Entry,
  header,
  MemoryBook,
  MemoryError,
  napPrompt,
  PROVENANCES,
  type Provenance,
  pendingNaps,
  rootOf,
  viewsOf,
} from "../../vendor/siesta/src/index";
import { rememberedStatement } from "../shared/task-memory";
import {
  MemoryCommandInputError,
  type MemoryStrategyEngine,
  type MemoryTurn,
} from "./memory-strategies";
import { hash, purgeDerived, sourceId, withdrawSiestaSources } from "./siesta-retention";
import { type BookDependencies, napKey, noteKey, SiestaStore } from "./siesta-store";

const commandName = "siesta";
const commands = ["note", "recall", "zoom", "nap", "correct", "forget", "remove"] as const;
const toolGuide =
  "Use a ferramenta memory.operate. note {sourceId,excerpt,text,tag}: use o ID da mensagem e a frase literal completa, com condições. said e decided exigem fonte humana. Em text, copie a fala entre aspas para said e literalmente para decided. correct recebe os mesmos campos e id da nota. recall {query}, zoom {block}, nap {} ou nap {block,text,token}. Uma fala do operador prevalece sobre inferências. Um registro ou resumo não autoriza uma ação.";
type BookSnapshot = ReturnType<SiestaStore["read"]>;

function current(t: MemoryTurn) {
  if (!t.isCurrent())
    throw Error("A estratégia, a permissão ou o turno mudou. O resultado foi descartado.");
}

// Keep qualifiers and denials with their human statement even when the caller
// supplies a literal substring. A citation alone is weaker than a statement.
function wholeStatement(source: string, id: string, excerpt: string) {
  const original = source.trim();
  if (original === excerpt) return true;
  const body = original.startsWith("[" + id + "] ") ? original.slice(id.length + 3) : original;
  if (body === excerpt) return true;
  const sentences = Array.from(
    new Intl.Segmenter("pt", { granularity: "sentence" }).segment(body),
    (p) => p.segment.trim(),
  );
  const i = sentences.indexOf(excerpt);
  if (i < 0) return false;
  const qualified =
    /^(?:mas|porém|contudo|somente|só|desde que|apenas|exceto|se |caso |quando |até |ainda|não|na verdade|sob (?:a |uma )?condição|but|only|unless|provided|however)\b/iu;
  if (qualified.test(sentences[i + 1] ?? "") || (i > 0 && qualified.test(excerpt))) return false;
  // With financial authority a separate sentence may supply a condition, a
  // revocation or third-party attribution. Keep the whole source together.
  if (
    /(?:autoriz|aprova|aprovad|compr[ae]|pagar|pague|authoriz|approv|purchas)/iu.test(excerpt) &&
    /(?:não|nem |sem |somente|exce[çt]|condiç|vistoria|inspeç|antes|depois|até |prazo|se |revog|retir|disse|fornecedor diz|unless|until|subject to|revok)/iu.test(
      sentences.filter((_, n) => n !== i).join(" "),
    )
  )
    return false;
  return true;
}

function sourceSnapshot(turn: MemoryTurn, ids: string[]) {
  // This snapshot belongs to precisely one read/commit check. A later boundary rereads
  // the host, even when the book's own revision stayed the same.
  const texts = turn.readSources
    ? turn.readSources(ids)
    : new Map(
        ids.flatMap((id) => {
          const text = turn.source(id);
          return text === null ? [] : [[id, text] as const];
        }),
      );
  const digests = new Map<string, string>();
  return {
    texts,
    matches(id: string, expected: string) {
      const text = texts.get(id);
      if (text === undefined) return false;
      let digest = digests.get(id);
      if (digest === undefined) {
        digest = hash(text);
        digests.set(id, digest);
      }
      return digest === expected;
    },
  };
}

// A free-form artifact can express information seen outside its cited source or nap range.
// Retain only entry identities and digests of the current source, never auxiliary copies of its text.
function provenance(
  raw: BookSnapshot,
  visible: boolean[],
  nodes: BookSnapshot["nodes"],
  messageId: string,
  texts: ReadonlyMap<string, string>,
): BookDependencies {
  const entries = new Set<number>();
  const inputs = new Map<string, string>();
  const inherit = (key: string) => {
    const earlier = raw.dependencies.get(key);
    if (!earlier) return;
    // All ancestors of a visible artifact are themselves visible entries in this loop.
    for (const [source, digest] of earlier.inputs) inputs.set(source, digest);
  };
  for (const entry of raw.entries)
    if (visible[entry.id]) {
      entries.add(entry.id);
      inherit(noteKey(entry.id));
    }
  for (const n of nodes) inherit(napKey(n.lo, n.hi));
  const input = texts.get(messageId);
  if (input !== undefined) inputs.set(messageId, hash(input));
  return {
    entries: [...entries].sort((a, b) => a - b),
    inputs: [...inputs].sort(([a], [b]) => a.localeCompare(b)),
  };
}

// These upstream errors describe rejected command arguments, before a durable edit.
async function checkBookInput<T>(action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof MemoryError)) throw error;
    const messages: Record<string, string> = {
      memory_entry_invalid:
        "Use a one-line note with valid provenance, preserving its cited words.",
      memory_entry_too_long:
        "The note exceeds the upstream byte limit. Shorten it without changing the cited statement.",
      memory_block_invalid: "Use a block ID returned by wake, recall or nap.",
      memory_nap_refused:
        "The summary was refused. Recheck the proposed block and its required quotations and pins.",
    };
    const message = messages[error.code];
    if (!message) throw error;
    // Upstream diagnostics can include model-supplied excerpts or quotations. Keep the response scoped.
    throw new MemoryCommandInputError(message);
  }
}

function requireString(args: Record<string, unknown>, key: string) {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw new MemoryCommandInputError(`Missing ${key}.`);
  return v.trim();
}

export function createSiestaStrategy(profile: string): MemoryStrategyEngine {
  const store = new SiestaStore(profile);
  function load(t: MemoryTurn, requested?: string) {
    current(t);
    const raw = store.read(t.conversationId);
    const ids = new Set([t.messageId]);
    if (requested) ids.add(requested);
    for (const entry of raw.entries) if (!entry.blanked) ids.add(sourceId(entry));
    for (const deps of raw.dependencies.values()) for (const [id] of deps.inputs) ids.add(id);
    const uniqueIds = [...ids];
    const fresh = () => sourceSnapshot(t, uniqueIds);
    const initial = fresh();
    const visible = raw.entries.map((e, i) => {
      if (e.blanked) return false;
      const permitted = initial.texts.get(sourceId(e));
      return (
        permitted !== undefined && raw.excerpts[i] !== "" && permitted.includes(raw.excerpts[i]!)
      );
    });
    // A correction is appended outside its original block. The root view and
    // every summary over it inherit the latest correction's visibility.
    // Preserve stable upstream IDs without giving hidden text to recall, zoom or napPrompt.
    const permits = (key: string, authorization = initial) => {
      const deps = raw.dependencies.get(key);
      return (
        !deps ||
        (deps.entries.every((id) => visible[id]) &&
          deps.inputs.every(([id, digest]) => authorization.matches(id, digest)))
      );
    };
    const corrections = viewsOf({ entries: raw.entries });
    let changed: boolean;
    do {
      changed = false;
      for (const { entry, correctedBy } of corrections) {
        if (
          visible[entry.id] &&
          ((correctedBy !== undefined && !visible[correctedBy]) || !permits(noteKey(entry.id)))
        ) {
          visible[entry.id] = false;
          changed = true;
        }
      }
      for (const entry of raw.entries)
        if (visible[entry.id] && !permits(noteKey(entry.id))) {
          visible[entry.id] = false;
          changed = true;
        }
    } while (changed);
    const nodes = raw.nodes.filter(
      (n) => visible.slice(n.lo, n.hi).every(Boolean) && permits(napKey(n.lo, n.hi)),
    );
    const entries = raw.entries.map((e, i) =>
      visible[i] ? e : { ...e, text: "", pins: [], blanked: true },
    );
    // The upstream line budget excludes the header and uses a 1.25 allowance.
    // Reserve the complete envelope before choosing the upstream wake size.
    const envelope =
      header({
        title: t.conversationId,
        command: commandName,
        view: "conversa autorizada",
        at: new Date().toISOString(),
        pending: 1,
      }).join("\n") +
      toolGuide +
      t.messageId;
    const available = t.budget - Buffer.byteLength(envelope) - 200;
    const limits = {
      ...DEFAULT_LIMITS,
      wakeTokens: Math.min(DEFAULT_LIMITS.wakeTokens, Math.max(1, Math.floor(available / 5))),
    };
    const projected = new ArrayStore({ entries: [...entries], nodes: [...nodes] });
    const book = new MemoryBook({ store: projected, limits, command: commandName });
    const pending = () =>
      pendingNaps({ entries: projected.log, nodes: projected.tree, limits }).find(
        ([lo, hi]) => visible.slice(lo, hi).every(Boolean) && visible.length >= hi,
      );
    const dependencies = () => provenance(raw, visible, nodes, t.messageId, initial.texts);
    const proposal = () => {
      const block = pending();
      if (!block) return null;
      const [lo, hi] = block;
      const args = {
        entries: projected.log,
        nodes: projected.tree,
        limits,
        command: commandName,
        block,
      };
      const prompt = napPrompt(args);
      return {
        block: `${lo}-${hi - 1}`,
        prompt,
        token: hash([
          t.conversationId,
          t.target,
          t.revision,
          raw.revision,
          block,
          prompt,
          dependencies(),
        ]),
      };
    };
    // Re-check all observations that could have reached the author, including ones outside a nap range.
    const authority = (authorization = fresh()) =>
      visible.every(
        (v, i) =>
          !v ||
          (authorization.texts.get(sourceId(raw.entries[i]!))?.includes(raw.excerpts[i]!) &&
            permits(noteKey(i), authorization)),
      ) && nodes.every((n) => permits(napKey(n.lo, n.hi), authorization));
    return {
      fresh,
      initial,
      raw,
      visible,
      nodes,
      projected,
      book,
      limits,
      proposal,
      pending,
      dependencies,
      authority,
    };
  }

  async function execute(t: MemoryTurn, command: string, arguments_: unknown): Promise<string> {
    if (!commands.some((c) => c === command))
      throw new MemoryCommandInputError("Unknown Siesta operation.");
    if (
      arguments_ !== undefined &&
      (!arguments_ || typeof arguments_ !== "object" || Array.isArray(arguments_))
    )
      throw new MemoryCommandInputError("Expected a Siesta argument object.");
    const args = (arguments_ ?? {}) as Record<string, unknown>;
    const {
      book,
      raw,
      visible,
      projected,
      limits,
      proposal,
      pending,
      dependencies,
      authority,
      fresh,
      initial,
    } = load(t, typeof args.sourceId === "string" ? args.sourceId.trim() : undefined);
    // A memory write may be durable even when the next maintenance prompt will not fit.
    const receipt = (payload: Record<string, unknown>, next: ReturnType<typeof proposal>) => {
      const complete = JSON.stringify({ ...payload, nextNap: next });
      if (!next || Buffer.byteLength(complete) <= t.budget) return complete;
      return JSON.stringify({
        ...payload,
        nextNap: {
          block: next.block,
          bytes: Buffer.byteLength(JSON.stringify(next)),
          reason:
            "The next nap exceeds this tool response budget. Request nap separately when more space is available.",
        },
      });
    };
    const visibleSource = (s: Entry["source"]) =>
      s.kind === "conversation" && initial.texts.has(s.id);
    if (command === "recall" || command === "zoom") {
      const text =
        command === "recall"
          ? await book.recall({ query: requireString(args, "query"), visible: visibleSource })
          : await checkBookInput(() =>
              book.zoom({ block: requireString(args, "block"), visible: visibleSource }),
            );
      current(t);
      if (raw.revision !== store.revision(t.conversationId) || !authority())
        throw Error("The source changed while reading.");
      return text;
    }
    const before = raw.revision;
    const commit = (f: (authorization: ReturnType<typeof fresh>) => void) =>
      store.edit(t.conversationId, before, () => {
        current(t);
        const authorization = fresh();
        if (!authority(authorization)) throw Error("Source changed before commit.");
        f(authorization);
      });
    if (command === "nap") {
      const next = proposal();
      if (args.text === undefined && args.block === undefined && args.token === undefined) {
        const text = JSON.stringify(next ?? { message: "Nothing left to compress." });
        if (Buffer.byteLength(text) > t.budget)
          throw Error(
            "The nap proposal needs " +
              Buffer.byteLength(text) +
              " bytes; the available tool budget is " +
              t.budget +
              " bytes.",
          );
        return text;
      }
      const block = pending();
      if (!next || !block || args.block !== next.block || args.token !== next.token)
        throw Error("O pedido de síntese venceu; consulte nap novamente.");
      const node = await checkBookInput(() =>
        checkNap({
          block,
          text: requireString(args, "text"),
          entries: projected.log,
          nodes: projected.tree,
          limits,
          napper: "openbot-agent",
          at: new Date().toISOString(),
        }),
      );
      const deps = dependencies();
      commit((authorization) => {
        if (deps.inputs.some(([id, digest]) => !authorization.matches(id, digest)))
          throw Error("Source changed before commit.");
        store.putNode(t.conversationId, node, deps);
      });
      return JSON.stringify({ saved: true, block: next.block });
    }
    if (command === "note" || command === "correct") {
      const id = requireString(args, "sourceId");
      const excerpt = requireString(args, "excerpt"),
        text = requireString(args, "text");
      const tag = args.tag as Provenance;
      if (store.removed(t.conversationId, id, hash(excerpt)))
        throw Error("This statement was removed from the book.");
      if (!PROVENANCES.includes(tag) || !initial.texts.get(id)?.includes(excerpt))
        throw new MemoryCommandInputError(
          "A note needs an authorized literal source and provenance. Copy the message ID and exact excerpt, and use a supported tag. Check the wake for a note already saved by the operator's explicit request.",
        );
      const claimByOperator = tag === "said" || tag === "decided";
      const human = claimByOperator && t.sourceAuthor?.(id) === "user";
      if (
        claimByOperator &&
        (!human ||
          !wholeStatement(initial.texts.get(id) ?? "", id, excerpt) ||
          !(text === excerpt || text === '"' + excerpt + '"'))
      )
        throw new MemoryCommandInputError(
          "A declaração humana precisa coincidir com a fala do operador.",
        );
      const at = new Date().toISOString();
      const input = {
        text,
        tag,
        source: { kind: "conversation" as const, id, label: id },
        author: {
          kind: human ? ("person" as const) : ("agent" as const),
          id: human ? "operator" : "openbot-agent",
          name: human ? "operador" : "agente",
        },
        origin: id,
        at,
      };
      const oldId = Number(args.id);
      if (command === "correct" && (!Number.isSafeInteger(args.id) || !visible[oldId]))
        throw Error("Unknown or withdrawn note.");
      const root = command === "correct" ? rootOf({ entries: raw.entries, id: oldId }) : undefined;
      const duplicate = raw.entries.find(
        (e) =>
          !e.blanked &&
          sourceId(e) === id &&
          e.tag === tag &&
          e.text === text &&
          (command === "note" ? e.corrects === undefined : e.corrects === root),
      );
      if (duplicate) return receipt({ id: duplicate.id, saved: true, sourceId: id }, proposal());
      const depsSnapshot =
        text === excerpt || text === '"' + excerpt + '"' ? undefined : dependencies();
      const result = await checkBookInput(() =>
        command === "note" ? book.note(input) : book.correct({ ...input, id: oldId }),
      );
      commit((authorization) => {
        if (!authorization.texts.get(id)?.includes(excerpt))
          throw Error("A fonte deixou de estar autorizada.");
        if (depsSnapshot?.inputs.some(([source, digest]) => !authorization.matches(source, digest)))
          throw Error("Source changed before commit.");
        if (root !== undefined)
          purgeDerived(
            store,
            t.conversationId,
            raw,
            new Set(
              raw.entries.filter((e) => e.id === root || e.corrects === root).map((e) => e.id),
            ),
            () => false,
          );
        store.putEntry(t.conversationId, result.entry, excerpt, depsSnapshot);
        for (const n of raw.nodes)
          if (
            !projected.tree.some((x) => x.lo === n.lo && x.hi === n.hi) &&
            root !== undefined &&
            n.lo <= root &&
            n.hi > root
          )
            store.dropNode(t.conversationId, n.lo, n.hi);
      });
      return receipt({ id: result.entry.id, sourceId: id, saved: true }, load(t).proposal());
    }
    if (command === "forget") {
      const requested = requireString(args, "block");
      const outcome = await checkBookInput(() => book.forget({ block: requested }));
      commit(() => {
        for (const n of raw.nodes)
          if (
            !projected.tree.some((x) => x.lo === n.lo && x.hi === n.hi) &&
            visible.slice(n.lo, n.hi).every(Boolean)
          )
            store.dropNode(t.conversationId, n.lo, n.hi);
      });
      return receipt({ message: outcome.message, saved: true }, load(t).proposal());
    }
    const id = Number(args.id);
    if (!Number.isSafeInteger(args.id) || !visible[id]) throw Error("Unknown or withdrawn note.");
    const root = rootOf({ entries: raw.entries, id });
    const lineage = raw.entries.filter((e) => e.id === root || e.corrects === root);
    const outcome = await book.remove({
      id: root,
      at: new Date().toISOString(),
      author: { kind: "agent", id: "openbot-agent", name: "agente" },
    });
    commit(() => {
      for (const e of lineage) {
        store.putEntry(t.conversationId, { ...e, text: "", pins: [], blanked: true }, "");
        store.markRemoved(t.conversationId, sourceId(e), hash(raw.excerpts[e.id]));
      }
      store.putEntry(t.conversationId, projected.log.at(-1)!, "");
      purgeDerived(store, t.conversationId, raw, new Set(lineage.map((e) => e.id)), () => false);
      for (const n of raw.nodes)
        if (lineage.some((e) => n.lo <= e.id && e.id < n.hi))
          store.dropNode(t.conversationId, n.lo, n.hi);
    });
    return receipt({ message: outcome.message, saved: true }, load(t).proposal());
  }
  return {
    id: "siesta",
    version: "0.1.2",
    label: "Siesta",
    requirements: ["memory.operate"],
    reads: ["authorized source excerpts"],
    writes: ["conversation notes", "summary tree"],
    operations: commands,
    revisesContext: ["correct", "remove", "forget"],
    unavailable(target) {
      if (target.tools === false || target.provider === "copilot")
        return "Esta combinação de modelo e destino não oferece as ferramentas do Siesta.";
    },
    async prepare(t) {
      const { book, raw, visible, nodes, authority, initial, projected, limits } = load(t);
      const options = {
        title: t.conversationId,
        view: "conversa autorizada",
        visible: (s: Entry["source"]) => s.kind === "conversation" && initial.texts.has(s.id),
        now: new Date(),
      };
      const footer = "\n" + toolGuide + "\nID da mensagem atual: " + t.messageId;
      let wakeTokens = limits.wakeTokens;
      let text = (await book.wake(options)).text + footer;
      let bytes = Buffer.byteLength(text);
      // Upstream's line budget counts characters. UTF-8 and the upstream omission notice can
      // push a complete rendering over the wire budget. Rerender the same authorized snapshot.
      let step = Math.max(1, Math.ceil((bytes - t.budget) / 4));
      while (bytes > t.budget && wakeTokens > 1) {
        wakeTokens = Math.max(1, wakeTokens - step);
        const smaller = new MemoryBook({
          store: projected,
          command: commandName,
          limits: { ...limits, wakeTokens },
        });
        text = (await smaller.wake(options)).text + footer;
        bytes = Buffer.byteLength(text);
        // Covering a block often gives several token targets exactly the same rendering.
        step = Math.max(step * 2, Math.ceil((bytes - t.budget) / 4));
      }
      current(t);
      if (raw.revision !== store.revision(t.conversationId) || !authority())
        throw Error("Source changed while preparing the wake.");
      if (bytes > t.budget)
        throw Error(
          `O wake do Siesta excede o espaço disponível nesta janela: ${bytes} bytes com o menor orçamento upstream; ${t.budget} bytes disponíveis.`,
        );
      const sources = new Set<string>();
      const remember = (key: string) => {
        const dep = raw.dependencies.get(key);
        for (const id of dep?.entries ?? []) sources.add(sourceId(raw.entries[id]!));
        for (const [id] of dep?.inputs ?? []) sources.add(id);
      };
      for (const entry of raw.entries)
        if (visible[entry.id] && text.includes("[#" + sourceId(entry) + "]")) {
          sources.add(sourceId(entry));
          remember(noteKey(entry.id));
        }
      for (const node of nodes) if (text.includes(node.text)) remember(napKey(node.lo, node.hi));
      return { text, sourceIds: [...sources] };
    },
    async capture(t) {
      // Ordinary notes and naps are initiated by the agent via the actual tool.
      // An explicit operator request also has a durable save and stable retry identity.
      if (
        t.message.author !== "user" ||
        rememberedStatement(t.message.text, t.message.id) === undefined
      )
        return;
      const excerpt = t.message.text.trim();
      if (Buffer.byteLength(excerpt) > DEFAULT_LIMITS.entryBytes - 2)
        throw Error(
          "A nota do Siesta ainda não foi salva. Divida a afirmação em notas de até 280 bytes.",
        );
      await execute(t, "note", {
        sourceId: t.message.id,
        tag: "said",
        excerpt,
        text: '"' + excerpt + '"',
      });
    },
    withdraw: (input) => withdrawSiestaSources(store, profile, input),
    execute,
    close: () => store.close(),
  };
}
