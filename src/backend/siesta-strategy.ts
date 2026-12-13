import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ArrayStore,
  checkNap,
  DEFAULT_LIMITS,
  type Entry,
  header,
  MemoryBook,
  napPrompt,
  PROVENANCES,
  type Provenance,
  pendingNaps,
  rootOf,
  viewsOf,
} from "../../vendor/siesta/src/index";
import type { MemoryStrategyEngine, MemoryTurn } from "./memory-strategies";
import { type BookDependencies, napKey, noteKey, SiestaStore } from "./siesta-store";

const commandName = "siesta";
const commands = ["note", "recall", "zoom", "nap", "correct", "forget", "remove"] as const;
const toolGuide =
  "Use a ferramenta memory.operate com command e args. Registre fatos duráveis pelo comando note {sourceId,excerpt,text,tag}. sourceId é o ID da mensagem no host. Em said, envie a frase humana completa, inclusive suas condições, em excerpt e o mesmo trecho entre aspas duplas em text. Em decided, use a frase de decisão literal sem acrescentar palavras. Reserve said e decided para a fala humana; use inferred para hipótese. Para corrigir use correct com id da nota e a nova fonte. Para encontrar detalhe use recall {query} ou zoom {block}. Para resumir use nap {} e depois nap {block,text,token}. Uma fala do operador prevalece sobre inferências. Um registro ou resumo não autoriza uma ação.";
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
type BookSnapshot = ReturnType<SiestaStore["read"]>;
const sourceId = (entry: Entry) => (entry.source.kind === "conversation" ? entry.source.id : "");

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

// A free-form artifact can express information seen outside its cited source or nap range.
// Retain only entry identities and digests of the current source, never auxiliary copies of its text.
function provenance(
  raw: BookSnapshot,
  visible: boolean[],
  nodes: BookSnapshot["nodes"],
  t: MemoryTurn,
): BookDependencies {
  const entries = new Set<number>();
  const inputs = new Map<string, string>();
  const inherit = (key: string) => {
    const earlier = raw.dependencies.get(key);
    if (!earlier) return;
    for (const id of earlier.entries) entries.add(id);
    for (const [source, digest] of earlier.inputs) inputs.set(source, digest);
  };
  for (const entry of raw.entries)
    if (visible[entry.id]) {
      entries.add(entry.id);
      inherit(noteKey(entry.id));
    }
  for (const n of nodes) inherit(napKey(n.lo, n.hi));
  const input = t.source(t.messageId);
  if (input !== null) inputs.set(t.messageId, hash(input));
  return {
    entries: [...entries].sort((a, b) => a - b),
    inputs: [...inputs].sort(([a], [b]) => a.localeCompare(b)),
  };
}

function purgeDerived(
  store: SiestaStore,
  book: string,
  raw: BookSnapshot,
  affected: Set<number>,
  invalidInput: (id: string, digest: string) => boolean,
) {
  const invalid = (key: string) => {
    const deps = raw.dependencies.get(key);
    return (
      deps &&
      (deps.entries.some((id) => affected.has(id)) ||
        deps.inputs.some(([id, digest]) => invalidInput(id, digest)))
    );
  };
  // Causal edges refer to preceding observations. Entries are ordered by their stable Siesta ID.
  for (const entry of raw.entries) {
    if (entry.blanked || !invalid(noteKey(entry.id))) continue;
    affected.add(entry.id);
    store.putEntry(book, { ...entry, text: "", pins: [], blanked: true }, "");
  }
  for (const n of raw.nodes)
    if (invalid(napKey(n.lo, n.hi)) || [...affected].some((id) => id >= n.lo && id < n.hi))
      store.dropNode(book, n.lo, n.hi);
}

function requireString(args: Record<string, unknown>, key: string) {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw Error(`Missing ${key}.`);
  return v.trim();
}

export function createSiestaStrategy(profile: string): MemoryStrategyEngine {
  const store = new SiestaStore(profile);
  function load(t: MemoryTurn) {
    current(t);
    const raw = store.read(t.conversationId);
    const visible = raw.entries.map((e, i) => {
      if (e.blanked) return false;
      const permitted = t.source(sourceId(e));
      return permitted !== null && raw.excerpts[i] !== "" && permitted.includes(raw.excerpts[i]!);
    });
    // A correction is appended outside its original block. The root view and
    // every summary over it inherit the latest correction's visibility.
    // Preserve stable upstream IDs without giving hidden text to recall, zoom or napPrompt.
    const permits = (key: string) => {
      const deps = raw.dependencies.get(key);
      return (
        !deps ||
        (deps.entries.every((id) => visible[id]) &&
          deps.inputs.every(([id, digest]) => {
            const input = t.source(id);
            return input !== null && hash(input) === digest;
          }))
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
    const dependencies = () => provenance(raw, visible, nodes, t);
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
    const authority = () =>
      visible.every(
        (v, i) =>
          !v ||
          (t.source(sourceId(raw.entries[i]!))?.includes(raw.excerpts[i]!) && permits(noteKey(i))),
      ) && nodes.every((n) => permits(napKey(n.lo, n.hi)));
    return {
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
    if (!commands.some((c) => c === command)) throw Error("Unknown Siesta operation.");
    if (
      arguments_ !== undefined &&
      (!arguments_ || typeof arguments_ !== "object" || Array.isArray(arguments_))
    )
      throw Error("Expected a Siesta argument object.");
    const args = (arguments_ ?? {}) as Record<string, unknown>;
    const { book, raw, visible, projected, limits, proposal, pending, dependencies, authority } =
      load(t);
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
      s.kind === "conversation" && t.source(s.id) !== null;
    if (command === "recall" || command === "zoom") {
      const text =
        command === "recall"
          ? await book.recall({ query: requireString(args, "query"), visible: visibleSource })
          : await book.zoom({ block: requireString(args, "block"), visible: visibleSource });
      current(t);
      if (raw.revision !== store.revision(t.conversationId) || !authority())
        throw Error("The source changed while reading.");
      return text;
    }
    const before = raw.revision;
    const commit = (f: () => void) =>
      store.edit(t.conversationId, before, () => {
        current(t);
        if (!authority()) throw Error("Source changed before commit.");
        f();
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
      const node = checkNap({
        block,
        text: requireString(args, "text"),
        entries: projected.log,
        nodes: projected.tree,
        limits,
        napper: "openbot-agent",
        at: new Date().toISOString(),
      });
      commit(() => store.putNode(t.conversationId, node, dependencies()));
      return JSON.stringify({ saved: true, block: next.block });
    }
    if (command === "note" || command === "correct") {
      const id = requireString(args, "sourceId");
      const excerpt = requireString(args, "excerpt"),
        text = requireString(args, "text");
      const tag = args.tag as Provenance;
      if (store.removed(t.conversationId, id, hash(excerpt)))
        throw Error("This statement was removed from the book.");
      if (!PROVENANCES.includes(tag) || !t.source(id)?.includes(excerpt))
        throw Error("A note needs an authorized literal source and provenance.");
      const claimByOperator = tag === "said" || tag === "decided";
      const human = claimByOperator && t.sourceAuthor?.(id) === "user";
      if (
        claimByOperator &&
        (!human ||
          !wholeStatement(t.source(id) ?? "", id, excerpt) ||
          !(text === excerpt || text === '"' + excerpt + '"'))
      )
        throw Error("A declaração humana precisa coincidir com a fala do operador.");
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
      const result =
        command === "note" ? await book.note(input) : await book.correct({ ...input, id: oldId });
      commit(() => {
        if (!t.source(id)?.includes(excerpt)) throw Error("A fonte deixou de estar autorizada.");
        if (
          depsSnapshot?.inputs.some(
            ([source, digest]) => t.source(source) === null || hash(t.source(source)) !== digest,
          )
        )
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
      const outcome = await book.forget({ block: requested });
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
      const { book, raw, visible, nodes, authority } = load(t);
      const response = await book.wake({
        title: t.conversationId,
        view: "conversa autorizada",
        visible: (s) => s.kind === "conversation" && t.source(s.id) !== null,
        now: new Date(),
      });
      current(t);
      if (raw.revision !== store.revision(t.conversationId) || !authority())
        throw Error("Source changed while preparing the wake.");
      const text = response.text + "\n" + toolGuide + "\nID da mensagem atual: " + t.messageId;
      if (Buffer.byteLength(text) > t.budget)
        throw Error("O wake do Siesta excede o espaço disponível nesta janela.");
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
        !/^(?:\[[^\]]+\]\s*)?(?:lembre(?:-se)?(?: de| que)?|guarde(?: que)?|anote(?: que)?|remember(?: that)?)\b/iu.test(
          t.message.text,
        )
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
    withdraw(w) {
      if (!existsSync(join(profile, "siesta.sqlite"))) return;
      const raw = store.read(w.conversationId);
      const removed = raw.entries.filter(
        (e, i) =>
          !e.blanked &&
          w.sourceIds.includes(sourceId(e)) &&
          !w.source(sourceId(e))?.includes(raw.excerpts[i] ?? ""),
      );
      const invalidInput = (id: string, digest: string) =>
        w.sourceIds.includes(id) && (w.source(id) === null || hash(w.source(id)) !== digest);
      if (
        w.reason !== "delete" &&
        !removed.length &&
        ![...raw.dependencies.values()].some((dep) =>
          dep.inputs.some(([id, digest]) => invalidInput(id, digest)),
        )
      )
        return;
      store.edit(w.conversationId, raw.revision, () => {
        if (w.reason === "delete") {
          store.clear(w.conversationId);
          return;
        }
        const affected = new Set<number>();
        for (const e of removed) {
          affected.add(e.id);
          affected.add(rootOf({ entries: raw.entries, id: e.id }));
          store.putEntry(w.conversationId, { ...e, text: "", pins: [], blanked: true }, "");
          store.markRemoved(w.conversationId, sourceId(e), hash(raw.excerpts[e.id]));
        }
        purgeDerived(store, w.conversationId, raw, affected, invalidInput);
      });
    },
    execute,
    close: () => store.close(),
  };
}
