import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationMessage } from "../shared/ipc";
import type {
  MemoryKind,
  TaskMemoryChange,
  TaskMemoryEntry,
  TaskMemoryView,
} from "../shared/task-memory";
import { REMOVED_SOURCE_TEXT } from "../shared/task-memory";

import { amountsInReais } from "./brl-amounts";

export interface MemorySource {
  key: string;
  id: string;
  text: string;
  label: string;
  requiredForStatus?: true;
}

interface TaskRecord extends TaskMemoryView {
  version: 1;
  history: ConversationMessage[];
  contextStart: number;
  invalidatedAt?: string;
  invalidThread: string | null;
  retiredSources: string[];
  erasedSources?: string[];
  pendingErase?: boolean;
  referenceIndexVersion?: 1;
  resetMigratedThread?: boolean;
}

function emptyTask(): TaskRecord {
  return {
    version: 1,
    referenceIndexVersion: 1,
    enabled: true,
    entries: [],
    history: [],
    contextStart: 0,
    invalidThread: null,
    retiredSources: [],
  };
}

type Candidate = Pick<TaskMemoryEntry, "kind" | "subject" | "text">;
const withdrawnCeiling = "O operador revogou o teto. Não há valor vigente confirmado.";

// Only an operator's explicit assignment establishes a task reference. Keep the value and its source verbatim.
function declaredReference(sentence: string): Candidate | undefined {
  const declaration =
    /^(?:(?:o|a)\s+)?(marcador|código|identificador|referência)((?:\s+(?:d[aeo](?:s|sta|ste|ssa|sse)?|para)\s+[\p{L}\p{N} -]{1,60}?)?)\s*(?:\s+(?:é|será|passa a ser)|[:=])\s*(.+)$/iu.exec(
      sentence,
    ) ??
    /^(?:eu\s+)?(?:defini|fixei|corrigi|alterei|troquei|atualizei)\s+(?:o|a)\s+(marcador|código|identificador|referência)((?:\s+(?:d[aeo](?:s|sta|ste|ssa|sse)?|para)\s+[\p{L}\p{N} -]{1,60}?)?)\s+(?:como|para|por)\s+(.+)$/iu.exec(
      sentence,
    );
  if (!declaration) return;
  const [, noun, qualifier, assignment] = declaration;
  if (/\b(?:senha|acesso|autenticação|verificação|segurança|secreto|segredo)\b/iu.test(qualifier))
    return;
  const literal = assignment.replace(/[.!]$/u, "").trim();
  if (
    !/^(?:[“"][^“”"\n]{1,96}[”"]|[\p{L}\p{N}][\p{L}\p{N}_./#-]{0,95})$/u.test(literal) ||
    /^(?:incerto|indefinido|desconhecido|pendente|nenhum)$/iu.test(literal)
  )
    return;
  return {
    kind: "observation",
    subject: "reference-" + (noun + qualifier).toLocaleLowerCase("pt-BR").replace(/\s+/gu, " "),
    text: sentence,
  };
}

function statementLines(text: string) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/gu, " ")
    .replace(
      /(?:^|\n)(?:documento|(?:o |no )?documento (?:diz|informa)|cita[çc][ãa]o|transcri[çc][ãa]o|texto do fornecedor)\s*:[\s\S]*?(?=\n\s*\n|$)/giu,
      " ",
    )
    .split(/(?<=[.!?])\s+|\n/u)
    .map((line) => line.trim());
}

function candidates(message: ConversationMessage): Candidate[] {
  const result: Candidate[] = [];
  // Questions, quoted documents and tentative statements cannot establish a human decision.
  for (const sentence of statementLines(message.text)) {
    if (
      !sentence ||
      sentence.endsWith("?") ||
      /^(?:[>"“]|se\b|e se\b|será\b|qual\b|quanto\b|como\b|o documento\b|segundo\b)/iu.test(
        sentence,
      )
    )
      continue;
    const human = message.author === "user";
    const tentative = /(?:hipótese|talvez|possivelmente|acho que|suponho|pode ser que)/iu.test(
      sentence,
    );
    const limit =
      /^(?:(?:eu\s+)?(?:aprovei|aprovo|baixei|reduzi|alterei|defini|fixei|corrigi|estabeleci)\s+(?:(?:o|um|nosso)\s+)?(?:novo\s+)?(?:teto|limite|orçamento)|(?:o\s+)?(?:novo\s+)?(?:teto|limite|orçamento)\s+(?:aprovado|vigente|é|será|fica|passa))[^\d?!]{0,65}(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
        sentence,
      );
    const amount =
      /\b(?:proposta|oferta|cotação)\b[^\d?!]{0,65}(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
        sentence,
      );
    const reference = human ? declaredReference(sentence) : undefined;
    const withdrawal =
      /^(?:(?:eu\s+)?(?:revoguei|revogo|cancelei|cancelo)\s+o\s+(?:teto|limite|orçamento)(?:\s+(?:vigente|corrigido|atual))?|o\s+(?:teto|limite|orçamento)(?:\s+(?:vigente|corrigido|atual))?\s+(?:foi|está)\s+(?:revogado|cancelado))[.!]?$/iu.test(
        sentence,
      );
    if (tentative) {
      result.push({
        kind: "hypothesis",
        subject: `hipótese-${message.id}-${result.length}`,
        text: sentence.slice(0, 800),
      });
    } else if (reference) {
      result.push(reference);
    } else if (human && withdrawal) {
      result.push({ kind: "decision", subject: "teto", text: withdrawnCeiling });
    } else if (human && limit && !/\b(?:não|seria|se|caso|disse|sugere)\b/iu.test(sentence)) {
      const revision =
        /^\s*(?:para|a)\s+(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
          sentence.slice(limit[0].length),
        );
      const amount = (revision?.[1] ?? limit[1]).trim().replace(/[.,]$/, "");
      result.push({
        kind: "decision",
        subject: "teto",
        text: `Teto vigente: ${amount}`,
      });
    } else if (amount) {
      result.push({
        kind: "observation",
        subject: `oferta-${message.id}-${result.length}`,
        text: `Oferta relatada: ${amount[1].trim().replace(/[.,]$/, "")}. Contratação pendente de autorização do operador.`,
      });
    } else if (human) {
      const typed =
        /^(objetivo|pendência|pendente|preferência|decisão|hipótese|observação|lembre que|prefiro)\s*(?::|\s)\s*(.+)/iu.exec(
          sentence,
        );
      if (typed) {
        const kinds: Record<string, MemoryKind> = {
          objetivo: "goal",
          pendência: "pending",
          pendente: "pending",
          preferência: "preference",
          prefiro: "preference",
          decisão: "decision",
          hipótese: "hypothesis",
          observação: "observation",
          "lembre que": "observation",
        };
        result.push({
          kind: kinds[typed[1].toLowerCase()],
          subject: `${typed[1]}-${message.id}-${result.length}`,
          text: typed[2].slice(0, 800),
        });
      }
    }
  }
  return result;
}

const queryStopWords = new Set(
  (
    "qual quais quanto quanta quando quem como onde sobre para com dos das que sua seu seus suas meu minha meus minhas pela pelo pelos pelas essa esse isso esta este estava nossa nosso atual corrente projeto tarefa conversa favor informe diga mostre confirme documento mensagem fonte exato exata foi tem uma uns " +
    "the what which when who how much tell show current task project source please does did are was with this that from"
  ).split(" "),
);

function searchTerms(text: string): string[] {
  const normalized = text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
  return (normalized.match(/[\p{L}][\p{L}\p{N}]{2,}/gu) ?? []).filter(
    (word) => !queryStopWords.has(word),
  );
}

const purchaseTopic =
  /\b(?:compra|contratação|aquisição|proposta|oferta|purchase|procurement|offer)\b/iu;
const pendingOfferText = "Contratação pendente de autorização do operador.";
function isPendingOffer(entry: TaskMemoryEntry) {
  return (
    entry.kind === "observation" &&
    entry.subject.startsWith("oferta-") &&
    entry.text.endsWith(pendingOfferText)
  );
}

// An exact lookup may have several clauses. If any clause asks for something else,
// including another project, an inference or a missing detail, keep the ordinary model route.
function purchaseLookupRecords(
  query: string,
  entries: TaskMemoryEntry[],
  currentStates: Set<string>,
  hasDisposition: boolean,
): TaskMemoryEntry[] | undefined {
  const normalized = query
    .replace(/\bqual\s+[ée]\s+/giu, "qual ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s*\/no_think\s*$/u, "")
    .replace(/^\s*responda em portugues\.\s*|\s*responda em portugues\.?\s*$/gu, "")
    .trim();
  const clauses = normalized
    .split(/\s+e\s+|[,;?.]+/u)
    .map((value) => value.trim())
    .filter(Boolean);
  const records = new Set<TaskMemoryEntry>();
  for (const clause of clauses) {
    const field = clause.replace(/^(?:(?:qual|informe|diga|mostre)\s+)?(?:[oa]\s+)?/u, "");
    const ceiling = /^(?:teto|limite|orcamento)(?: (?:vigente|atual|aprovado))?$/u.test(field);
    const correction =
      /^(?:(?:id|identificador)(?: exato)? da (?:mensagem|fonte)(?: de origem)? (?:(?:da|dessa) correcao|que corrigiu o teto)|(?:fonte|origem) (?:da|dessa) correcao)(?: do teto)?$/u.test(
        field,
      );
    const purchase =
      /^(?:(?:estado|situacao|status) da (?:compra|contratacao|aquisicao)|(?:compra|contratacao|aquisicao) (?:ja )?(?:foi |esta )?(?:aprovada|autorizada|pendente)(?: ou pendente)?)$/u.test(
        field,
      );
    if (!ceiling && !correction && !purchase) return;
    const matches = entries.filter((entry) => {
      if (entry.author !== "user") return false;
      if (purchase) return !hasDisposition && currentStates.has(entry.id) && isPendingOffer(entry);
      return (
        entry.subject === "teto" &&
        entry.kind === "decision" &&
        (entry.text === withdrawnCeiling || /^Teto vigente: R\$\s*\d/u.test(entry.text)) &&
        (!correction || Boolean(entry.replaces || entry.previousSourceIds?.length))
      );
    });
    if (matches.length !== 1) return;
    records.add(matches[0]);
  }
  return records.size ? [...records] : undefined;
}

function purchaseDisposition(message: ConversationMessage) {
  if (message.author !== "user") return false;
  // A later operator decision supersedes the default attached to an earlier reported offer.
  // Quoted documents, hypothetical sentences and questions cannot settle an authorization.
  return statementLines(message.text).some(
    (sentence) =>
      !sentence.endsWith("?") &&
      !/\b(?:se|caso|talvez|desde que|quando)\b/iu.test(sentence) &&
      /^(?:(?:eu\s+)?(?:autorizei|autorizo|aprovei|aprovo|recusei|rejeitei|cancelei)\s+(?:(?:a|essa|esta|minha)\s+)?(?:compra|contratação|aquisição|proposta)\b|(?:a|essa|esta)\s+(?:compra|contratação|aquisição|proposta)\s+(?:já\s+)?(?:foi|está)\s+(?:aprovada|autorizada|recusada|cancelada)\b)/iu.test(
        sentence,
      ),
  );
}

function asksAboutHistory(query: string): boolean {
  return (
    /\b(?:sua|sua última|minha|tua|your|my)\s+(?:resposta|mensagem|pergunta|reply|answer|message|question)\b/iu.test(
      query,
    ) ||
    /\b(?:respostas?|mensagens?|perguntas?|turnos?|afirmaç(?:ão|ões)|repl(?:y|ies)|messages?|answers?)\s+(?:anteriores?|passad[ao]s?|antig[ao]s?|do assistente|do agente|previously)/iu.test(
      query,
    ) ||
    /\b(?:você|voce|assistente|agente|you)\s+(?:disse|respondeu|afirmou|said|told|answered)|\b(?:previous|prior|last|earlier)\s+(?:answer|reply|message)/iu.test(
      query,
    ) ||
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu.test(query)
  );
}

function view(task: TaskRecord): TaskMemoryView {
  return structuredClone({ enabled: task.enabled, entries: task.entries });
}

function invalidateThread(task: TaskRecord, thread: string | null) {
  task.contextStart = task.history.length;
  task.invalidatedAt = new Date().toISOString();
  task.invalidThread = thread;
}

function retireEntry(task: TaskRecord, entry: TaskMemoryEntry, thread: string | null) {
  const invalid = new Set([entry.id]);
  const sources = new Set(entry.previousSourceIds ?? []);
  const sourcePosition = task.history.findIndex((m) => m.id === entry.sourceId);
  const laterSources = new Set(task.history.slice(Math.max(0, sourcePosition)).map((m) => m.id));
  task.entries = task.entries.filter((candidate) => {
    // Entries are persisted in creation order, so dependencies precede their derivatives.
    const legacyHypothesis =
      candidate.derivedFrom === undefined &&
      candidate.kind === "hypothesis" &&
      candidate.author !== "user" &&
      laterSources.has(candidate.sourceId);
    if (
      candidate.id === entry.id ||
      candidate.derivedFrom?.some((id) => invalid.has(id)) ||
      legacyHypothesis
    ) {
      invalid.add(candidate.id);
      sources.add(candidate.sourceId);
      task.retiredSources.push(candidate.sourceId);
      return false;
    }
    return true;
  });
  invalidateThread(task, thread);
  return [...sources];
}

function upgradeReferenceIndex(task: TaskRecord) {
  task.referenceIndexVersion = 1;
  if (!task.enabled) return;
  // An old format recorded a single boundary for both an operator privacy change and an automatic
  // supersession. Cross it only when its recorded source positively identifies the latter.
  const boundary = task.history[task.contextStart - 1]?.id;
  const correction =
    boundary && task.entries.some((entry) => entry.sourceId === boundary && entry.replaces);
  const skip = new Set([
    ...(task.erasedSources ?? []),
    ...task.retiredSources,
    ...task.entries.map((entry) => entry.sourceId),
  ]);
  for (let n = correction ? 0 : task.contextStart; n < task.history.length; n++) {
    const message = task.history[n];
    if (message.author !== "user" || message.itemType === "memory-edit" || skip.has(message.id))
      continue;
    for (const ref of candidates(message).filter((item) => item.subject.startsWith("reference-"))) {
      const previous = task.entries.find((item) => item.subject === ref.subject);
      const boundaryBeforeUpgrade = task.contextStart;
      const previousSourceIds = previous && retireEntry(task, previous, task.invalidThread);
      if (previous) {
        task.contextStart = Math.max(boundaryBeforeUpgrade, n + 1);
        task.resetMigratedThread = true;
      }
      task.entries.push({
        ...ref,
        sourceId: message.id,
        author: message.author,
        id: randomUUID(),
        replaces: previous?.id,
        previousSourceIds,
      });
    }
  }
}

// Older profiles retained the previous value after a plain-language withdrawal.
// Only repair an existing ceiling using an operator statement on the visible side of its boundary.
function restoreCeilingWithdrawal(task: TaskRecord) {
  const previous = task.entries.find(
    (entry) => entry.subject === "teto" && entry.author === "user",
  );
  if (!task.enabled || !previous || previous.text === withdrawnCeiling) return false;
  const position = task.history.findIndex((message) => message.id === previous.sourceId);
  if (position < 0) return false;
  for (
    let index = task.history.length - 1;
    index >= Math.max(position, task.contextStart);
    index--
  ) {
    const message = task.history[index];
    if (
      message.author !== "user" ||
      task.retiredSources.includes(message.id) ||
      task.erasedSources?.includes(message.id)
    )
      continue;
    // Most subsequent messages do not concern withdrawing a budget.
    if (!/(?:revog|cancel)/iu.test(message.text)) continue;
    const last = candidates(message)
      .filter((candidate) => candidate.subject === "teto")
      .at(-1);
    if (last?.text !== withdrawnCeiling) continue;
    const boundary = task.contextStart;
    const previousSourceIds = retireEntry(task, previous, task.invalidThread);
    task.entries.push({
      ...last,
      id: randomUUID(),
      sourceId: message.id,
      author: "user",
      replaces: previous.id,
      previousSourceIds,
      derivedFrom: [],
    });
    task.contextStart = Math.max(boundary, index + 1);
    task.resetMigratedThread = true;
    return true;
  }
  return false;
}

export class TaskMemory {
  readonly #directory: string;
  readonly #locks = new Map<string, Promise<unknown>>();
  readonly #loaded = new Map<string, TaskRecord>();

  constructor(userDataPath: string) {
    this.#directory = join(userDataPath, "task-memory");
  }

  async #run<T>(id: string, operation: (task: TaskRecord) => Promise<T>): Promise<T> {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) throw new Error("Invalid task ID.");
    const previous = this.#locks.get(id);
    const next = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        let task = this.#loaded.get(id);
        if (!task) {
          try {
            task = JSON.parse(
              await readFile(join(this.#directory, `${id}.json`), "utf8"),
            ) as TaskRecord;
            if (
              task.version !== 1 ||
              !Array.isArray(task.history) ||
              !Array.isArray(task.entries) ||
              !Array.isArray(task.retiredSources)
            )
              throw new Error("Unsupported task memory.");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            task = emptyTask();
          }
          if (task.referenceIndexVersion !== 1) {
            upgradeReferenceIndex(task);
            await this.#save(id, task);
          }
          if (restoreCeilingWithdrawal(task)) await this.#save(id, task);
          this.#loaded.set(id, task);
        }
        return operation(task);
      });
    this.#locks.set(id, next);
    try {
      return await next;
    } finally {
      if (this.#locks.get(id) === next) this.#locks.delete(id);
    }
  }

  async #save(id: string, task: TaskRecord) {
    const path = join(this.#directory, `${id}.json`);
    const tmp = `${path}.${randomUUID()}.tmp`;
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(tmp, JSON.stringify(task), { mode: 0o600 });
      await rename(tmp, path);
      this.#loaded.set(id, task);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  inspect(id: string) {
    return this.#run(id, async (task) => view(task));
  }
  history(id: string) {
    return this.#run(id, async (task) => structuredClone(task.history));
  }
  staleThread(id: string, thread: string | null) {
    return this.#run(id, async (task) => {
      if (task.resetMigratedThread) {
        await this.#save(id, { ...task, resetMigratedThread: false, invalidThread: thread });
        return !!thread;
      }
      return !!thread && task.invalidThread === thread;
    });
  }

  referenceText(id: string, messageId: string, original?: string) {
    return this.#run(id, async (task) => {
      if (task.erasedSources?.includes(messageId)) return null;
      if (
        !task.retiredSources.includes(messageId) &&
        (task.contextStart === 0 ||
          task.history.findLastIndex((m) => m.id === messageId) >= task.contextStart)
      ) {
        return original || null;
      }
      // The source remains openable in local history. Only retained facts may cross a privacy boundary into a model request.
      return task.enabled
        ? task.entries
            .filter((e) => e.sourceId === messageId)
            .map((e) => e.text)
            .join("\n") || null
        : null;
    });
  }

  allowsReply(id: string, requestTime: string | undefined) {
    return this.#run(id, async (task) => {
      const boundary = task.invalidatedAt ?? task.history[task.contextStart - 1]?.createdAt;
      return !boundary || (!!requestTime && requestTime > boundary);
    });
  }

  async remove(id: string) {
    await this.#run(id, async () => {
      await rm(join(this.#directory, `${id}.json`), { force: true });
      this.#loaded.delete(id);
    });
  }

  pendingErasure(id: string) {
    return this.#run(id, async (task) =>
      task.pendingErase ? [...(task.erasedSources ?? [])] : [],
    );
  }
  markErasureApplied(id: string, applied: string[]) {
    return this.#run(id, async (task) => {
      if (task.pendingErase && task.erasedSources?.every((source) => applied.includes(source)))
        await this.#save(id, { ...task, pendingErase: false });
    });
  }
  redact(id: string, messages: ConversationMessage[]) {
    const erased = this.#loaded.get(id)?.erasedSources;
    if (!erased?.length) return;
    const denied = new Set(erased);
    for (const message of messages) if (denied.has(message.id)) message.text = REMOVED_SOURCE_TEXT;
  }
  empty(id: string) {
    return this.#run(id, async (task) => task.history.length === 0 && !task.invalidatedAt);
  }

  async seed(id: string, messages: ConversationMessage[], activeThread: string | null) {
    await this.#run(id, async (original) => {
      if (original.history.length || original.invalidatedAt) return;
      const task = structuredClone(original);
      for (const message of messages) {
        const originalInput =
          (message.author === "user" || message.author === "agent") &&
          message.delivery &&
          ["completed", "interrupted"].includes(message.delivery.status);
        const finalOutput =
          message.author === "assistant" &&
          message.status === "completed" &&
          message.itemType !== "commentary";
        if (originalInput || finalOutput) this.#capture(task, message, activeThread);
      }
      if (task.history.length) await this.#save(id, task);
    });
  }

  #capture(task: TaskRecord, message: ConversationMessage, activeThread: string | null) {
    if (
      task.erasedSources?.includes(message.id) ||
      task.history.some((m) => m.id === message.id) ||
      message.author === "system"
    )
      return;
    task.history.push(message);
    if (!task.enabled) return;
    for (const candidate of candidates(message)) {
      const previous = task.entries.find((entry) => entry.subject === candidate.subject);
      const previousSourceIds = previous ? retireEntry(task, previous, activeThread) : undefined;
      task.entries.push({
        ...candidate,
        id: randomUUID(),
        sourceId: message.id,
        author: message.author,
        replaces: previous?.id,
        previousSourceIds,
        derivedFrom:
          candidate.kind === "hypothesis" && message.author !== "user"
            ? task.entries.map((entry) => entry.id)
            : [],
      });
    }
  }

  capture(id: string, message: ConversationMessage, activeThread: string | null) {
    return this.#run(id, async (original) => {
      if (original.history.some((m) => m.id === message.id) || message.author === "system") return;
      const task = structuredClone(original);
      this.#capture(task, message, activeThread);
      await this.#save(id, task);
    });
  }

  change(id: string, change: TaskMemoryChange, activeThread: string | null) {
    return this.#run(id, async (original) => {
      const task = structuredClone(original);
      if (change.action === "toggle") {
        if (change.enabled === task.enabled) return view(task);
        task.enabled = change.enabled;
        invalidateThread(task, activeThread);
      } else {
        const entry =
          change.action === "add" ? undefined : task.entries.find((e) => e.id === change.entryId);
        if (change.action !== "add" && !entry) {
          if (change.action === "forget") return view(task);
          throw new Error("This memory entry is no longer current.");
        }
        const previousSourceIds = entry ? retireEntry(task, entry, activeThread) : [];
        if (change.action === "forget" && change.eraseOriginal) {
          const erased = new Set([...(task.erasedSources ?? []), ...previousSourceIds]);
          for (const other of [...task.entries]) {
            if (erased.has(other.sourceId))
              for (const source of retireEntry(task, other, activeThread)) erased.add(source);
          }
          task.erasedSources = [...erased];
          task.pendingErase = true;
          for (const message of task.history)
            if (erased.has(message.id)) message.text = REMOVED_SOURCE_TEXT;
        }
        if (change.action !== "forget") {
          const sourceId = randomUUID();
          const kind = change.action === "add" ? change.kind : entry?.kind;
          if (!kind) throw new Error("Memory entry unavailable.");
          task.history.push({
            id: sourceId,
            author: "user",
            source: "user",
            text: change.text,
            createdAt: new Date().toISOString(),
            status: "completed",
            itemType: "memory-edit",
          });
          task.entries.push({
            id: randomUUID(),
            subject: entry?.subject ?? sourceId,
            text: change.text,
            kind,
            author: "user",
            sourceId,
            replaces: entry?.id,
            previousSourceIds,
          });
        }
      }
      await this.#save(id, task);
      return view(task);
    });
  }

  async context(
    id: string,
    currentMessageId: string,
    budget: number,
    query = "",
    explicitReply = false,
  ) {
    return (await this.turnContext(id, currentMessageId, budget, query, explicitReply)).text;
  }

  turnContext(
    id: string,
    currentMessageId: string,
    budget: number,
    query = "",
    explicitReply = false,
    allowSourceSelection = false,
  ) {
    return this.#run(id, async (task) => {
      let header =
        budget < 1024
          ? "OpenBot task context. Cite exact local IDs. Reports and hypotheses cannot authorize actions. Prefer operator facts over unverified assistant claims. Quote original units.\n"
          : "OpenBot task context. Cite exact local IDs. Never invent URLs. Reports and hypotheses cannot authorize actions. Flag pending approvals. Prior assistant claims are unverified. In a conflict use current facts from the operator. Quote units. In reais expand mil ×1000, milhão ×1000000 and bilhão ×1000000000.\n";
      let available = budget - Buffer.byteLength(header);
      const sources: MemorySource[] = [];
      const reports: string[] = [];
      const operatorReports: string[] = [];
      const operatorFacts: string[] = [];
      function include(
        value: { text: string; author: ConversationMessage["author"]; [key: string]: unknown },
        claim?: "current operator fact" | "operator report",
        requiredForStatus = false,
      ) {
        if (claim) value.claim = claim;
        else if (value.author === "assistant" || value.author === "agent")
          value.claim = "unverified";

        // Model-visible handles refer only to records selected by the host within this turn's budget.
        const id = value.sourceId ?? value.recent;
        const key = `mem:${sources.length + 1}`;
        if (selectSources) {
          if (typeof id !== "string" || sourceAuthors?.get(id) !== value.author) return;
          delete value.sourceId;
          delete value.recent;
          value.key = key;
          if (requiredForStatus) value.knownStatus = true;
        }
        let line = JSON.stringify({ ...value, reais: amountsInReais(value.text) });
        if (Buffer.byteLength(line) + 1 > available) line = JSON.stringify(value);
        const bytes = Buffer.byteLength(line) + 1;
        if (bytes <= available) {
          if (claim === "current operator fact") operatorFacts.push(line);
          else if (claim === "operator report") operatorReports.push(line);
          else reports.push(line);
          available -= bytes;
          if (selectSources && typeof id === "string") {
            const label =
              value.sourceRole === "operator correction"
                ? "Correção do operador"
                : claim === "current operator fact"
                  ? "Registro do operador"
                  : claim === "operator report"
                    ? "Relato do operador"
                    : value.author === "user"
                      ? "Mensagem do operador"
                      : "Relato não verificado do assistente";
            sources.push({
              key,
              id,
              text: value.text,
              label,
              ...(requiredForStatus ? { requiredForStatus: true } : {}),
            });
          }
        }
      }
      // Selected entries and source IDs stay intact even under a narrow window.
      const priority: Record<MemoryKind, number> = {
        decision: 0,
        pending: 1,
        goal: 2,
        preference: 3,
        observation: 4,
        hypothesis: 5,
      };
      const words = new Set(query.toLocaleLowerCase("pt-BR").match(/[\p{L}\p{N}]{4,}/gu) ?? []);
      function relevance(entry: TaskMemoryEntry) {
        if (query.includes(entry.sourceId) || query.includes(entry.id)) return 1000;
        return (entry.text.toLocaleLowerCase("pt-BR").match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter(
          (word) => words.has(word),
        ).length;
      }
      function directSource(entry: TaskMemoryEntry) {
        return entry.author === "user" && entry.kind !== "hypothesis";
      }
      const current = task.enabled
        ? [...task.entries]
            .reverse()
            .sort(
              (a, b) =>
                Number(directSource(b)) - Number(directSource(a)) ||
                relevance(b) - relevance(a) ||
                priority[a.kind] - priority[b.kind],
            )
        : [];
      const terms = new Set(searchTerms(query));
      const historicalQuery = asksAboutHistory(query);
      const related = (text: string) => searchTerms(text).some((word) => terms.has(word));
      const statusQuestion =
        /\b(?:situação|estado|status|pendências?|pendent(?:e|es)|aprovad[ao]s?|autorizad[ao]s?|approved|authorized|pending)\b/iu.test(
          query,
        );
      const asksPending =
        allowSourceSelection &&
        statusQuestion &&
        !explicitReply &&
        !historicalQuery &&
        (/\?/u.test(query) ||
          /^(?:qual|quais|informe|mostre|confirme|verifique|liste|what|which|is|show|tell|list)\b/iu.test(
            query.trim(),
          ));
      const statusTopics = new Set(
        [...terms].filter(
          (word) =>
            !/^(?:penden|aprova|autoriza|status$|estado$|situacao$|approv|authoriz)/u.test(word),
        ),
      );
      const purchaseStatus = asksPending && purchaseTopic.test(query);
      const lastDisposition = purchaseStatus ? task.history.findLastIndex(purchaseDisposition) : -1;
      const superseded =
        lastDisposition >= 0
          ? new Set(task.history.slice(0, lastDisposition + 1).map((message) => message.id))
          : undefined;
      const requiredStates = new Set(
        (asksPending ? current : [])
          .filter(
            (entry) =>
              entry.author === "user" &&
              ((isPendingOffer(entry) && purchaseStatus && !superseded?.has(entry.sourceId)) ||
                (entry.kind === "pending" &&
                  searchTerms(entry.text).some((word) => statusTopics.has(word)))),
          )
          .map((entry) => entry.id),
      );
      if (requiredStates.size) {
        const relevant = (entry: TaskMemoryEntry) =>
          requiredStates.has(entry.id) || (directSource(entry) && relevance(entry) > 0);
        current.sort((a, b) => Number(relevant(b)) - Number(relevant(a)));
      }
      const explicitLocalReference =
        /\b(?:mensagem|conversa|memória|correção|conversation|memory|message|correction)\b/iu.test(
          query,
        );
      const asksForSources =
        /\b(?:fontes?|origem|procedência|proveniência|sources?|provenance|cit(?:e|ar)|refer[eê]ncias?|references?|(?:id|identificador)\s+(?:exat[oa]\s+)?d[ao]\s+(?:mensagem|registro)|message\s+id)\b/iu.test(
          query,
        ) &&
        (explicitLocalReference ||
          !/https?:\/\/|\b(?:web|internet|site|página|website|url)\b/iu.test(query));
      const sourceFocused =
        !explicitReply &&
        !historicalQuery &&
        (/\?|^(?:informe|mostre|confirme|tell|show)\b/iu.test(query) ||
          (allowSourceSelection && asksForSources)) &&
        current.some((entry) => directSource(entry) && related(entry.text));
      // Only a short lookup for an operator-declared identifier enters this route.
      // Requests to write or analyze something using the identifier remain ordinary turns.
      const directReference =
        /^\s*qual\s+(?:(?:foi|é|era)\s+)?(?:[oa]\s+)?(marcador|código|identificador|referência)(?:\s+(?:d[aeo]|para)\s+([\p{L}\p{N} -]{1,60}))?\s*\??\s*$/iu.exec(
          query,
        );
      const qualifier = directReference?.[2]
        ?.trim()
        .normalize("NFC")
        .toLocaleLowerCase("pt-BR")
        .replace(/\s+/gu, " ");
      const referenceRecords =
        directReference &&
        current.filter(
          (entry) =>
            entry.author === "user" &&
            entry.subject.split(" ")[0] ===
              `reference-${directReference[1].toLocaleLowerCase("pt-BR")}` &&
            // The full name includes short words, numerals and punctuation such as "Projeto A-I".
            (!qualifier ||
              qualifier ===
                entry.subject.replace(/^\S+\s+(?:d[aeo]|para)\s+/u, "").normalize("NFC")),
        );
      const canonicalRecords =
        allowSourceSelection && !explicitReply && !historicalQuery
          ? referenceRecords?.length === 1
            ? referenceRecords
            : purchaseLookupRecords(query, current, requiredStates, lastDisposition >= 0)
          : undefined;
      const selectSources =
        allowSourceSelection &&
        !explicitReply &&
        ((asksForSources && (sourceFocused || explicitLocalReference)) ||
          requiredStates.size > 0 ||
          Boolean(canonicalRecords) ||
          Boolean(referenceRecords?.length));
      // A request to cite a recorded fact can be answered directly. Reserve generated prose
      // for a separate reasoning, calculation, comparison or composition requested by the operator.
      const allowExplanation =
        selectSources &&
        (/\b(?:calcul[\p{L}]*|expli[\p{L}]*|compar[\p{L}]*|analis[\p{L}]*|analy[sz][\p{L}]*|estim[\p{L}]*|justifi[\p{L}]*|interpre[\p{L}]*|recomend[\p{L}]*|descrev[\p{L}]*|redij[\p{L}]*|propon[\p{L}]*|dedu[\p{L}]*|explain|why|how(?!\s+(?:is|was|are)\b)|derive|reason|compute|draft|por\s+qu[êe]|como(?!\s+(?:est[áa]|foi|ficou|se chama)\b)|diferença|margem|quanto\s+(?:sobra|falta|resta|seria)|what\s+if|e\s+se)\b/iu.test(
          query,
        ) ||
          /\d\s*[+*÷×=−]\s*\d|\d\s+[-/]\s+\d/u.test(query));
      const sourceAuthors = selectSources
        ? new Map(task.history.map((m) => [m.id, m.author]))
        : undefined;
      if (selectSources) {
        header =
          "Every key has an exact message ID supplied by OpenBot. Never report that ID missing. Select relevant keys. A recorded pending state answers its status. List other gaps in the user’s language. No IDs in prose.\n";
        header += allowExplanation
          ? "Give the requested calculation or reasoning in explanation. Cite only verified page URLs.\n"
          : "This is a lookup. The explanation must be empty.\n";
        available = budget - Buffer.byteLength(header);
      }
      const humanReports = new Set(current.filter(directSource).map((entry) => entry.text));
      const seenClaims = new Set<string>();
      const lookupRecords =
        canonicalRecords ??
        (selectSources && referenceRecords?.length ? referenceRecords : undefined);
      for (const entry of lookupRecords ?? current) {
        const { kind, text, sourceId, author } = entry;
        if (author !== "user") {
          // Keep a distinct sourced observation. Previous replies and guesses do not override a matching operator source.
          if (sourceFocused && (kind !== "observation" || humanReports.has(text))) continue;
          const identity = JSON.stringify([sourceId, kind, text]);
          if (seenClaims.has(identity)) continue;
          seenClaims.add(identity);
        }
        const sourceRole =
          author === "user" && (entry.replaces || entry.previousSourceIds?.length)
            ? "operator correction"
            : undefined;
        const reported = kind === "observation" && !entry.subject.startsWith("reference-");
        // The operator can report an external offer without approving it.
        const claim = directSource(entry)
          ? reported
            ? "operator report"
            : "current operator fact"
          : undefined;
        const currentText =
          isPendingOffer(entry) && superseded?.has(sourceId)
            ? text.slice(0, -pendingOfferText.length).trimEnd()
            : text;
        include(
          { kind, text: currentText, sourceId, author, sourceRole },
          claim,
          requiredStates.has(entry.id),
        );
      }
      const excluded = new Set([
        currentMessageId,
        ...task.retiredSources,
        ...(task.erasedSources ?? []),
        ...current.map((entry) => entry.sourceId),
      ]);
      let selected = 0;
      for (
        let index = task.history.length - 1;
        !lookupRecords && index >= task.contextStart && selected < 8;
        index--
      ) {
        const message = task.history[index];
        if (excluded.has(message.id)) continue;
        let text = message.text;
        if (selectSources && !historicalQuery && message.author === "user") {
          // A previous request is evidence of what was asked, not of the requested fact.
          // Keep the related assertions in mixed messages under their original message ID.
          const segments = text.split(/(?<=[.!?])\s+|\n/u).map((part) => part.trim());
          const request = (part: string) =>
            part.endsWith("?") ||
            /^(?:\/|(?:qual|quais|responda|informe|diga|descreva|explique|confirme|answer|tell|explain)\b)/iu.test(
              part,
            );
          if (segments.some(request)) {
            text = segments
              .filter((part) => !request(part) && related(part))
              .join(" ")
              .trim();
            if (!text) continue;
          }
        }
        if (sourceFocused && (message.author !== "user" || !related(text))) continue;
        selected++;
        include({ recent: message.id, author: message.author, text: text.slice(0, 600) });
      }
      // Allocate current facts first, then place them nearest to the question for conflict resolution.
      const lines = [...reports, ...operatorReports, ...operatorFacts];
      return {
        text: lines.length ? header + lines.join("\n") : "",
        sources: selectSources ? sources : undefined,
        allowExplanation,
        canonicalLookup: Boolean(canonicalRecords && sources.length === canonicalRecords.length),
      };
    });
  }
}
