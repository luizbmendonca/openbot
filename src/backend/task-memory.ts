import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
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
import { TaskMemoryIndex } from "./task-memory-index";

export type PurchaseField = "teto" | "fonte" | "oferta" | "compra" | "signatario";
export interface FactualPurchase {
  fields?: PurchaseField[];
  state: "aprovada" | "recusada" | "pendente" | null;
  ceilings: string[];
  dispositions: string[];
  offers: string[];
  asksCeiling: boolean;
  asksSigner: boolean;
}

export interface MemorySource {
  key: string;
  id: string;
  text: string;
  label: string;
  requiredForStatus?: true;
  verifiedStatus?: string;
  provenance?:
    | { author: "user"; status: "purchase" }
    | { author: "assistant" | "agent"; claim: "unverified" };
  purchase?: { scope: string; kind: "ceiling" | "offer" | "disposition"; offerId?: string };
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

type Candidate = Pick<TaskMemoryEntry, "kind" | "subject" | "text">;
function projectScope(sentence: string): string | undefined {
  const named =
    /\bprojeto\s+([\p{L}\p{N}_-]+(?:(?:\s+(?:de|d[oa]s?|e))?\s+[\p{Lu}\p{N}][\p{L}\p{N}_-]*){0,7})/u
      .exec(sentence.replace(/\bProjeto\b/gu, "projeto"))?.[1]
      ?.replace(/(?:\s+(?:de|d[oa]s?))?\s+R$/u, "")
      .trim();
  if (named && !/^(?:é|será|foi|tem|em|de|a|o|para|precisa|pode)$/iu.test(named)) return named;
  const qualified =
    /(?:teto|orçamento|limite|compra|contratação|aquisição|oferta|proposta|cotação)\s+(?:para|de|do|da)\s+(?:(?:o|a)\s+)?([\p{L}][\p{L}\p{N}_-]*)/iu.exec(
      sentence,
    )?.[1];
  return qualified &&
    !/^(?:um|uma|r|quanto|que|acordo|compra|contratação|aquisição|projeto)$/iu.test(qualified)
    ? qualified
    : undefined;
}

const scopeKey = (value: string) => value.normalize("NFC").toLocaleLowerCase("pt-BR");
function scopedSubject(subject: string, scope?: string) {
  return scope ? subject + ":" + scopeKey(scope) : subject;
}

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

function withoutProjectPrefix(sentence: string) {
  return sentence.replace(
    /^(?:(?:(?:para|n[oa])\s+(?:o\s+)?)?projeto\s+[\p{L}\p{N}_ -]+)[:,]\s*/iu,
    "",
  );
}

function purchaseDisposition(statement: string) {
  const authority =
    /^(?:eu\s+)?(autorizei|autorizo|aprovei|aprovo|recusei|recuso|rejeitei|cancelei)\s+(?:(?:a|essa|esta|minha)\s+)?(?:compra|contratação|aquisição|oferta|proposta)\b/iu.exec(
      statement,
    );
  if (!authority || /\b(?:se|caso|talvez|quando|desde que|segundo)\b/iu.test(statement)) return;
  return /^(?:autori|apro)/iu.test(authority[1]) ? "aprovada" : "recusada";
}

function candidates(message: ConversationMessage): Candidate[] {
  const result: Candidate[] = [];
  // Questions, quoted documents and tentative statements cannot establish a human decision.
  let priorScope: string | undefined;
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
    const scope: string | undefined = projectScope(sentence) ?? priorScope;
    priorScope = scope;
    const statement = withoutProjectPrefix(sentence);
    if (human && purchaseDisposition(statement)) {
      result.push({ kind: "decision", subject: scopedSubject("compra", scope), text: sentence });
      continue;
    }
    const tentative = /(?:hipótese|talvez|possivelmente|acho que|suponho|pode ser que)/iu.test(
      sentence,
    );
    const limit =
      /^(?:(?:eu\s+)?(?:aprovei|aprovo|baixei|reduzi|alterei|defini|fixei|corrigi|estabeleci)\s+(?:(?:o|um|nosso)\s+)?(?:novo\s+)?(?:teto|limite|orçamento)|(?:o\s+)?(?:novo\s+)?(?:teto|limite|orçamento)(?:\s+(?:d[oa]|para)\s+[^?!,:]{1,45}?)?\s+(?:aprovado|vigente|é|será|fica|passa))[^\d?!]{0,65}(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
        statement,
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
      result.push({
        kind: "decision",
        subject: scopedSubject("teto", scope),
        text: scope ? sentence : withdrawnCeiling,
      });
    } else if (human && limit && !/\b(?:não|seria|se|caso|disse|sugere)\b/iu.test(sentence)) {
      const revision =
        /^\s*(?:para|a)\s+(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
          statement.slice(limit[0].length),
        );
      const amount = (revision?.[1] ?? limit[1]).trim().replace(/[.,]$/, "");
      result.push({
        kind: "decision",
        subject: scopedSubject("teto", scope),
        text: scope ? `Teto vigente (${scope}): ${amount}` : `Teto vigente: ${amount}`,
      });
    } else if (amount) {
      result.push({
        kind: "observation",
        subject: scopedSubject(`oferta-${message.id}-${result.length}`, scope),
        text: `Oferta relatada${scope ? " (" + scope + ")" : ""}: ${amount[1].trim().replace(/[.,]$/, "")}. Contratação pendente de autorização do operador.`,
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
    "qual quais quanto quanta quando quem como onde sobre para com dos das que sua seu seus suas meu minha meus minhas pela pelo pelos pelas essa esse isso esta este estava nossa nosso atual corrente projeto tarefa conversa favor informe diga mostre confirme documento mensagem fonte exato exata foi tem uma uns mil milhao milhoes reais este esta voce pelo para " +
    "the what which when who how much tell show current task project source please does did are was with this that from"
  ).split(" "),
);

export function searchTerms(text: string): string[] {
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

function requestsPurchaseReport(query: string) {
  const report =
    /\b(?:relatório|parecer|memorando|boletim|nota|síntese|resumo|briefing|report|memo)\b|\b(?:um|o|esse|seu)\s+informe\b/iu.test(
      query,
    );
  const purchase =
    /\b(?:compras?|aquisiç(?:ão|ões)|contrataç(?:ão|ões)|propostas?|ofertas?|offers?|purchases?)\b/iu.test(
      query,
    );
  const authorization =
    /\b(?:aval|aprova[\p{L}]*|autoriz[\p{L}]*|recus[\p{L}]*|rejeit[\p{L}]*|pendente[s]?|prosseguir|approval|approved|pending|authorized)\b/iu.test(
      query,
    );
  const reasoning =
    /\b(?:calcul[\p{L}]*|expli[\p{L}]*|estim[\p{L}]*|justifi[\p{L}]*|interpre[\p{L}]*|recomend[\p{L}]*|margem|por qu[êe]|derive|compute|explain|why)\b|\d\s*[+*/÷×=−-]\s*\d/iu.test(
      query,
    );
  return report && purchase && authorization && !reasoning;
}

// Scope is captured from the operator's offer. A disposition points to that exact source,
// including when the later operator utterance omits the project name.
function purchaseRecord(
  entry: TaskMemoryEntry,
  boundOffers: Map<string, TaskMemoryEntry>,
): MemorySource["purchase"] {
  if (entry.author !== "user") return;
  const offer = boundOffers.get(entry.id);
  const origin = offer || entry;
  const scope =
    /^(?:Teto vigente|Oferta relatada) \(([^)]+)\):/u.exec(origin.text)?.[1] ??
    origin.subject.split(":")[1] ??
    "";
  if (offer) return { kind: "disposition", scope, offerId: offer.sourceId };
  if (isPendingOffer(entry)) return { kind: "offer", scope, offerId: entry.sourceId };
  if (entry.kind === "decision" && entry.subject.split(":")[0] === "teto")
    return { kind: "ceiling", scope };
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

// The JSON index used one ceiling key. A later automatic correction sometimes replaced a
// different project's ceiling. Recover only operator statements explicitly in that correction
// chain. An operator-erased source or a chain ended by a manual edit remains unavailable.
function restoreScopedCeilings(task: TaskRecord) {
  const active = task.entries.find((e) => e.subject === "teto" && e.author === "user");
  if (!task.enabled || !active?.previousSourceIds?.length) return;
  const bySource = new Map(task.history.map((msg) => [msg.id, msg]));
  const origin = bySource.get(active.sourceId);
  if (!origin || origin.itemType === "memory-edit") return;
  const ceiling = (msg: ConversationMessage) =>
    msg.author === "user" && msg.itemType !== "memory-edit"
      ? candidates(msg).find((c) => c.subject === "teto" || c.subject.startsWith("teto:"))
      : undefined;
  const current = ceiling(origin);
  if (!current) return;
  const predecessors = new Set(active.previousSourceIds);
  if (task.history.some((msg) => predecessors.has(msg.id) && msg.itemType === "memory-edit"))
    return;
  const erased = new Set(task.erasedSources);
  const groups = new Map<string, { candidate: Candidate; source: string }[]>();
  for (const msg of task.history) {
    if (!predecessors.has(msg.id) || erased.has(msg.id)) continue;
    const c = ceiling(msg);
    if (!c || c.subject === current.subject) continue;
    const group = groups.get(c.subject) ?? [];
    group.push({ candidate: c, source: msg.id });
    groups.set(c.subject, group);
  }
  const restored = new Set<string>();
  for (const group of groups.values()) {
    const latest = group[group.length - 1];
    restored.add(latest.source);
    for (const item of group) predecessors.delete(item.source);
    task.entries.push({
      ...latest.candidate,
      id: randomUUID(),
      sourceId: latest.source,
      author: "user",
      previousSourceIds: group.slice(0, -1).map((e) => e.source),
      derivedFrom: [],
    });
  }
  active.previousSourceIds = [...predecessors];
  task.retiredSources = task.retiredSources.filter((id) => !restored.has(id));
}

export function isSelfContainedRequest(query: string): boolean {
  const input = query.trim();
  if (
    /\b(?:anterior(?:es)?|acima|nossa conversa|combinamos|nosso projeto|na memória|também|previous|earlier|as well)\b/iu.test(
      input.replace(/“[^”]*”|"[^"]*"|'[^']*'|«[^»]*»/gu, "").split(/[:\n]/u)[0],
    )
  )
    return false;
  return (
    /^(?:por favor[, ]+)?(?:traduza|traduzir|translate|reescreva|reformule|resuma|summarize|rephrase|rewrite|corrija)\b[^:\n]{0,120}(?:[:\n]|["'“«])/iu.test(
      input,
    ) ||
    /^(?:(?:quanto (?:é|dá)|calcule|compute|calculate|what is)\s+)?[\d\s.,()+/*×÷−=-]+[?.!]?$/iu.test(
      input,
    )
  );
}

// References to a previous turn describe where to look. They are not themselves a
// reason to attach unrelated recent records to a question with a specific subject.
const conversationTerms = new Set(
  "anterior anteriores antes depois continue continuar retome retomar relembre relembra lembra lembrar combinamos isso esses essas ambos ambas dois duas junto projetos contexto pesquisa research fontes trechos trecho cite url urls cada said previous earlier prior both cite sources conversation volte ponto onde paramos ficou ficaram disponiveis tambem agora sao favor".split(
    " ",
  ),
);

function memoryTerms(text: string) {
  const words = searchTerms(text).filter((word) => !conversationTerms.has(word));
  const terms = new Set(words);
  for (const word of words) if (word.length > 4 && word.endsWith("s")) terms.add(word.slice(0, -1));
  if (/\b(?:tetos?|limites?|orçamentos?|gastar|gastos?|despesas?|verbas?|budget)\b/iu.test(text))
    terms.add("teto");
  if (
    /\b(?:cotaç(?:ão|ões)|propostas?|compras?|contrataç(?:ão|ões)|ofertas?|autoriza\w*|aprov\w*)\b/iu.test(
      text,
    )
  ) {
    terms.add("oferta");
    terms.add("compra");
  }
  if (/\b(?:correção|corrigido|corrigida)\b/iu.test(text)) terms.add("correcao");
  if (/\b(?:identificadores?|identificador|códigos?|marcadores?|marcador)\b/iu.test(text))
    terms.add("reference");
  if (/\bdecis(?:ão|ões)\b/iu.test(text)) {
    terms.add("decision");
    terms.add("pendente");
  }
  return terms;
}

function matchExpression(query: string) {
  return [...memoryTerms(query)]
    .slice(0, 32)
    .map((term) => '"' + term + '"')
    .join(" OR ");
}

function requestsRecentConversation(query: string, explicitReply: boolean) {
  if (!query.trim()) return true;
  if (/\b(?:pesquisa|research)\b/iu.test(query) || projectScope(query)) return false;
  if (explicitReply || asksAboutHistory(query)) return true;
  return (
    memoryTerms(query).size === 0 &&
    /\b(?:continue|retome|anterior|combinamos|isso|amb[oa]s|dois|duas|lembrar|retomar|previous)\b/iu.test(
      query,
    )
  );
}

export class TaskMemory {
  readonly #directory: string;
  readonly #loaded = new Map<string, TaskMemoryIndex>();

  constructor(userDataPath: string) {
    this.#directory = join(userDataPath, "task-memory");
  }

  #open(id: string) {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) throw new Error("Invalid task ID.");
    const cached = this.#loaded.get(id);
    if (cached) return cached;
    mkdirSync(this.#directory, { mode: 0o700, recursive: true });
    const path = join(this.#directory, id + ".sqlite");
    const index = new TaskMemoryIndex(path);
    const old = join(this.#directory, id + ".json");
    try {
      chmodSync(path, 0o600);
      if (existsSync(old)) {
        index.transaction(() => {
          if (index.get("imported", false)) return;
          const task = JSON.parse(readFileSync(old, "utf8")) as TaskRecord;
          if (
            task.version !== 1 ||
            !Array.isArray(task.history) ||
            !Array.isArray(task.entries) ||
            !Array.isArray(task.retiredSources)
          )
            throw new Error("Unsupported task memory.");
          if (task.referenceIndexVersion !== 1) upgradeReferenceIndex(task);
          restoreCeilingWithdrawal(task);
          restoreScopedCeilings(task);
          for (const key of [
            "enabled",
            "contextStart",
            "invalidatedAt",
            "invalidThread",
            "pendingErase",
            "resetMigratedThread",
          ] as const)
            if (task[key] !== undefined) index.set(key, task[key]);
          // Before the transactional format, privacy, toggles and automatic corrections shared a boundary.
          index.set("privacyFloor", task.contextStart);
          if (!task.invalidatedAt && task.contextStart > 0)
            index.set("invalidatedAt", task.history[task.contextStart - 1]?.createdAt ?? null);
          for (const msg of task.history) index.addMessage(msg);
          for (const source of task.retiredSources) index.block(source);
          for (const source of task.erasedSources ?? []) index.redact(source, REMOVED_SOURCE_TEXT);
          const byId = new Map(task.entries.map((item) => [item.id, item.sourceId]));
          for (const item of task.entries) {
            const msg = index.getMessage(item.sourceId);
            if (msg && (item.subject === "teto" || item.subject.startsWith("oferta-"))) {
              const scoped = candidates(msg).find(
                (c) => c.subject.split(":")[0] === item.subject && c.subject.includes(":"),
              );
              if (scoped) Object.assign(item, scoped);
            }
            index.addEntry(item);
            for (const parent of item.derivedFrom ?? []) {
              const source = byId.get(parent);
              if (source) index.depend(source, item.sourceId);
            }
          }
          // Recover previously unindexed operator dispositions only on the visible side of the old boundary.
          for (const msg of task.history.slice(task.contextStart)) {
            if (
              !task.enabled ||
              msg.author !== "user" ||
              index.isBlocked(msg.id) ||
              msg.itemType === "memory-edit"
            )
              continue;
            for (const c of candidates(msg).filter((c) => c.subject.split(":")[0] === "compra"))
              this.#put(index, c, msg, task.invalidThread, []);
          }
          index.set("imported", true);
        });
        unlinkSync(old);
      }
      this.#loaded.set(id, index);
      return index;
    } catch (error) {
      index.db.close();
      throw error;
    }
  }

  #view(index: TaskMemoryIndex): TaskMemoryView {
    return { enabled: index.get("enabled", true), entries: index.entries() };
  }
  close() {
    for (const index of this.#loaded.values()) index.db.close();
    this.#loaded.clear();
  }
  async inspect(id: string) {
    return this.#view(this.#open(id));
  }
  async history(id: string) {
    return this.#open(id).history();
  }
  async staleThread(id: string, thread: string | null) {
    const index = this.#open(id);
    return index.transaction(() => {
      if (index.get("resetMigratedThread", false)) {
        index.set("resetMigratedThread", false);
        index.set("invalidThread", thread);
        return !!thread;
      }
      return !!thread && index.get("invalidThread", null) === thread;
    });
  }
  async referenceText(id: string, messageId: string, original?: string) {
    const index = this.#open(id);
    const blocked = index.isBlocked(messageId);
    if (blocked?.erased) return null;
    const boundary = index.get("contextStart", 0);
    if (!blocked && (!boundary || index.indexOf(messageId) > boundary))
      return original || index.getMessage(messageId)?.text || null;
    return index.get("enabled", true)
      ? index
          .bySource(messageId)
          .map((e) => e.text)
          .join("\n") || null
      : null;
  }
  async allowsReply(id: string, requestTime: string | undefined) {
    const index = this.#open(id);
    const boundary = index.get<string | null>("invalidatedAt", null);
    return !boundary || (!!requestTime && requestTime > boundary);
  }
  async remove(id: string) {
    const index = this.#open(id);
    index.db.close();
    this.#loaded.delete(id);
    const path = join(this.#directory, id + ".sqlite");
    unlinkSync(path);
  }
  async pendingErasure(id: string) {
    const index = this.#open(id);
    return index.get("pendingErase", false) ? index.erased() : [];
  }
  async markErasureApplied(id: string, applied: string[]) {
    const index = this.#open(id);
    if (
      index.get("pendingErase", false) &&
      index.erased().every((source) => applied.includes(source))
    )
      index.set("pendingErase", false);
  }
  redact(id: string, messages: ConversationMessage[]) {
    const index = this.#loaded.get(id);
    if (!index?.get("hasErasures", false) && !index?.get("imported", false)) return;
    const erased = new Set(index.erased());
    for (const msg of messages) if (erased.has(msg.id)) msg.text = REMOVED_SOURCE_TEXT;
  }
  async empty(id: string) {
    const index = this.#open(id);
    return !index.end && !index.get("invalidatedAt", null);
  }
  #invalidate(index: TaskMemoryIndex, thread: string | null) {
    index.set("contextStart", index.end);
    index.set("invalidatedAt", new Date().toISOString());
    index.set("invalidThread", thread);
  }
  #retire(index: TaskMemoryIndex, previous: TaskMemoryEntry, thread: string | null) {
    const sources = new Set<string>();
    index.deleteEntry(previous.id);
    const affected = new Set([previous.sourceId]);
    for (const source of affected) {
      sources.add(source);
      index.block(source);
      for (const child of index.children(source)) {
        affected.add(child);
        for (const derivative of index.bySource(child)) {
          index.deleteEntry(derivative.id);
        }
      }
    }
    this.#invalidate(index, thread);
    return [...sources];
  }
  #put(
    index: TaskMemoryIndex,
    c: Candidate,
    msg: ConversationMessage,
    thread: string | null,
    parents: string[],
  ) {
    if (msg.author === "system") return;
    let relatesToSourceId: string | undefined;
    let relatesToOfferId: string | undefined;
    let previousDisposition: TaskMemoryEntry | undefined;
    if (c.subject.split(":")[0] === "compra" && msg.author === "user") {
      const offers = index.offers(c.subject.split(":")[1]);
      if (offers.length === 1) {
        relatesToSourceId = offers[0].sourceId;
        relatesToOfferId = offers[0].id;
        previousDisposition = index.disposition(offers[0]);
        c = { ...c, subject: "compra:" + relatesToOfferId };
      } else {
        // Ambiguous assent is preserved in history without assigning authority to any offer.
        c = { ...c, subject: "compra-sem-vinculo:" + msg.id };
      }
    }
    const previous = previousDisposition ?? index.bySubject(c.subject);
    const previousSourceIds = previous ? this.#retire(index, previous, thread) : undefined;
    index.addEntry({
      ...c,
      id: randomUUID(),
      sourceId: msg.id,
      author: msg.author,
      replaces: previous?.id,
      previousSourceIds,
      relatesToSourceId,
      relatesToOfferId,
      derivedFrom: parents.flatMap((source) => index.bySource(source).map((e) => e.id)),
    });
  }
  #capture(
    index: TaskMemoryIndex,
    msg: ConversationMessage,
    thread: string | null,
    deliveryId?: string,
  ) {
    if (
      msg.author === "system" ||
      index.isBlocked(msg.id) ||
      !index.addMessage(msg) ||
      !index.get("enabled", true)
    )
      return;
    const extracted = candidates(msg);
    const parents = new Set<string>();
    if (msg.author !== "user") {
      if (deliveryId) {
        const reference = index.getMessage(deliveryId)?.replyToMessageId;
        if (reference) parents.add(reference);
        for (const source of index.selected(deliveryId)) parents.add(source);
        parents.add(deliveryId);
        index.select(deliveryId, []);
      } else {
        // Legacy/native imports have no recorded request. Use indexed source overlap; a hypothesis
        // with no matching words still depends on the preceding evidence.
        for (const item of index.search(matchExpression(msg.text))) parents.add(item.sourceId);
        if (extracted.some((c) => c.kind === "hypothesis") && !parents.size)
          for (const item of index.recentEntries(8)) parents.add(item.sourceId);
      }
    }
    for (const source of parents) index.depend(source, msg.id);
    if ([...parents].some((source) => index.isBlocked(source))) {
      index.block(msg.id);
      return;
    }
    for (const c of extracted) this.#put(index, c, msg, thread, [...parents]);
  }
  async seed(id: string, messages: ConversationMessage[], thread: string | null) {
    const index = this.#open(id);
    index.transaction(() => {
      if (index.end || index.get("invalidatedAt", null)) return;
      for (const msg of messages) {
        const input =
          (msg.author === "user" || msg.author === "agent") &&
          msg.delivery &&
          ["completed", "interrupted"].includes(msg.delivery.status);
        if (
          input ||
          (msg.author === "assistant" &&
            msg.status === "completed" &&
            msg.itemType !== "commentary")
        )
          this.#capture(index, msg, thread);
      }
    });
  }
  async capture(id: string, msg: ConversationMessage, thread: string | null, deliveryId?: string) {
    const index = this.#open(id);
    index.transaction(() => this.#capture(index, msg, thread, deliveryId));
  }
  async change(id: string, change: TaskMemoryChange, thread: string | null) {
    const index = this.#open(id);
    return index.transaction(() => {
      if (change.action === "toggle") {
        if (change.enabled !== index.get("enabled", true)) {
          index.set("enabled", change.enabled);
          index.set("privacyFloor", index.end);
          this.#invalidate(index, thread);
        }
      } else {
        const old = change.action === "add" ? undefined : index.readEntry(change.entryId);
        if (change.action !== "add" && !old) {
          if (change.action === "forget") return this.#view(index);
          throw new Error("This memory entry is no longer current.");
        }
        const previousSourceIds = old ? this.#retire(index, old, thread) : [];
        if (old) index.set("privacyFloor", index.end);
        if (change.action === "forget" && change.eraseOriginal) {
          const erased = new Set(previousSourceIds);
          for (const source of erased) {
            // Walk older corrections only for an explicit original-source erasure.
            for (const prior of index.predecessors(source)) erased.add(prior);
            for (const child of index.children(source)) erased.add(child);
            for (const item of index.bySource(source))
              for (const affected of this.#retire(index, item, thread)) erased.add(affected);
            index.redact(source, REMOVED_SOURCE_TEXT);
          }
          index.set("hasErasures", true);
          index.set("pendingErase", true);
        }
        if (change.action !== "forget") {
          const sourceId = randomUUID();
          const kind = change.action === "add" ? change.kind : old?.kind;
          if (!kind) throw new Error("This memory entry is no longer current.");
          index.addMessage({
            id: sourceId,
            author: "user",
            source: "user",
            text: change.text,
            createdAt: new Date().toISOString(),
            status: "completed",
            itemType: "memory-edit",
          });
          index.addEntry({
            id: randomUUID(),
            subject: old?.subject ?? sourceId,
            text: change.text,
            kind,
            author: "user",
            sourceId,
            replaces: old?.id,
            relatesToSourceId: old?.relatesToSourceId,
            relatesToOfferId: old?.relatesToOfferId,
            previousSourceIds,
          });
        }
      }
      return this.#view(index);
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

  async turnContext(
    id: string,
    currentMessageId: string,
    budget: number,
    query = "",
    explicitReply = false,
    allowSourceSelection = false,
    suppliedResearch?: { urls: readonly string[]; text: string },
  ) {
    const index = this.#open(id);
    return index.transaction(() => {
      const enabled = index.get("enabled", true);
      const boundary = index.get("contextStart", 0);
      let entries: TaskMemoryEntry[] = [];
      const history: ConversationMessage[] = [];
      const reasoningRequested =
        /\b(?:calcul[\p{L}]*|expli[\p{L}]*|compar[\p{L}]*|analis[\p{L}]*|analy[sz][\p{L}]*|estim[\p{L}]*|justifi[\p{L}]*|interpre[\p{L}]*|recomend[\p{L}]*|descrev[\p{L}]*|redij[\p{L}]*|propon[\p{L}]*|dedu[\p{L}]*|explain|why|how(?!\s+(?:is|was|are)\b)|derive|reason|compute|draft|por\s+qu[êe]|como(?!\s+(?:est[áa]|foi|ficou|se chama)\b)|diferença|margem|quanto\s+(?:sobra|falta|resta|seria)|what\s+if)\b/iu.test(
          query,
        ) ||
        /^\s*e\s+se\b/iu.test(query) ||
        /\d\s*[+*÷×=−]\s*\d|\d\s+[-/]\s+\d/u.test(query);
      const writingRequested =
        /\b(?:escreva|redija|reescreva|traduza|resuma|elabore|desenvolva|rascunhe|prepare|draft|write|compose|translate)\b/iu.test(
          query.trim(),
        );
      const historicalQuery = asksAboutHistory(query);
      const asksPurchaseFact =
        allowSourceSelection &&
        !historicalQuery &&
        !writingRequested &&
        !reasoningRequested &&
        (!explicitReply || Boolean(suppliedResearch)) &&
        purchaseTopic.test(query) &&
        /\b(?:situação|estado|status|aval|pendente[s]?|aprova[\p{L}]*|autoriz[\p{L}]*|aprovo|recus[\p{L}]*|approval|approved|authorized|pending)\b/iu.test(
          query,
        ) &&
        (/\?/u.test(query) ||
          /^(?:informe|mostre|confirme|verifique|liste|diga|tell|show)\b/iu.test(query.trim()));
      const needsConversation = explicitReply || !isSelfContainedRequest(query);
      const continuation = needsConversation && requestsRecentConversation(query, explicitReply);
      if (!enabled && needsConversation) {
        // Stateless adapters still receive the chat's most recent messages since the toggle.
        const terms = memoryTerms(query);
        const recent = index.recent(boundary, currentMessageId);
        if (asksPurchaseFact) {
          // Apply the normal offer-binding and correction rules only to the visible chat window.
          const visible = recent.filter(
            (message) => message.author === "user" && candidates(message).length,
          );
          if (visible.length) {
            const transient = new TaskMemoryIndex(":memory:");
            try {
              for (const message of visible) this.#capture(transient, message, null);
              entries = transient.entries();
            } finally {
              transient.db.close();
            }
          }
        }
        for (const msg of recent) {
          if (continuation || [...memoryTerms(msg.text)].some((term) => terms.has(term)))
            history.push(msg);
        }
      } else if (enabled && needsConversation) {
        const expression = matchExpression(query);
        const matches = index.search(expression);
        // Full message IDs are authoritative references even if their segments are numeric or
        // the lexical search puts a different passage first.
        const ids = query.match(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/giu) ?? [];
        for (const requested of new Set(ids.slice(0, 16))) {
          const item = index.readEntry(requested);
          if (item) matches.push(item);
          matches.push(...index.bySource(requested));
        }
        const relevant = index
          .relatedHistory(expression, index.get("privacyFloor", 0), currentMessageId)
          .filter((msg) => index.indexOf(msg.id) > boundary || msg.author === "user");
        const retrieved = continuation ? [...index.recentEntries(), ...matches] : matches;
        // Retrieve the decision and its exact offer together even when their terms differ.
        const paired: TaskMemoryEntry[] = [];
        for (const item of retrieved) {
          if (item.relatesToOfferId) {
            const offer = index.readEntry(item.relatesToOfferId);
            if (offer) paired.push(offer);
          } else if (item.relatesToSourceId) paired.push(...index.bySource(item.relatesToSourceId));
          if (isPendingOffer(item)) {
            const decision = index.disposition(item);
            if (decision) paired.push(decision);
          }
        }
        entries = [...new Map([...retrieved, ...paired].map((item) => [item.id, item])).values()];
        for (const requested of new Set(ids.slice(0, 16))) {
          if (index.isBlocked(requested) || index.indexOf(requested) <= boundary) continue;
          const original = index.getMessage(requested);
          if (original) relevant.unshift(original);
        }
        const scopes = new Set(
          entries
            .filter(
              (e) =>
                e.subject.startsWith("teto:") ||
                (e.subject.startsWith("oferta-") && e.subject.includes(":")),
            )
            .map((e) => e.subject.split(":")[1]),
        );
        const tokens =
          " " + query.toLocaleLowerCase("pt-BR").replace(/[^\p{L}\p{N}_-]+/gu, " ") + " ";
        const mentioned = [...scopes].filter((name) => tokens.includes(" " + name + " "));
        if (mentioned.length) {
          const allowed = new Set(mentioned);
          const otherEntries = new Set(
            entries
              .filter(
                (e) =>
                  e.subject.includes(":") &&
                  !e.relatesToSourceId &&
                  !allowed.has(e.subject.split(":")[1]),
              )
              .map((e) => e.id),
          );
          entries = entries.filter(
            (e) =>
              !otherEntries.has(e.id) &&
              (!e.relatesToOfferId || !otherEntries.has(e.relatesToOfferId)),
          );
          const permitted = new Set(entries.map((e) => e.sourceId));
          for (let i = relevant.length - 1; i >= 0; i--) {
            const other = projectScope(relevant[i].text);
            if (other && !allowed.has(scopeKey(other)) && !permitted.has(relevant[i].id))
              relevant.splice(i, 1);
          }
        }
        if (continuation) history.push(...index.recent(boundary, currentMessageId));
        for (const msg of relevant.reverse()) {
          if (!history.some((m) => m.id === msg.id)) history.push(msg);
        }
      }
      // A past request and a previous answer quoting the very same pages are not
      // independent evidence. The operator can still explicitly ask to revisit that answer.
      const deduplicateResearch =
        suppliedResearch &&
        suppliedResearch.urls.length > 0 &&
        !explicitReply &&
        !asksAboutHistory(query);
      function earlierResearchAnswer(msg: ConversationMessage) {
        if (msg.author !== "assistant" || !suppliedResearch) return false;
        const urlPattern = /https?:\/\/[^\s<>"()[\]]+/gu;
        const urls = msg.text.match(urlPattern) ?? [];
        if (
          !urls.length ||
          !urls.every((url) => suppliedResearch.urls.includes(url.replace(/[.,;!?]+$/u, "")))
        )
          return false;
        // Keep prior analysis when it adds even one passage absent from the current evidence.
        const passages = msg.text
          .replace(urlPattern, "")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        return passages.every((line) =>
          suppliedResearch.text.includes(JSON.stringify(line).slice(1, -1)),
        );
      }
      if (deduplicateResearch) {
        entries = entries.filter((entry) => {
          if (entry.author !== "assistant") return true;
          const original = index.getMessage(entry.sourceId);
          return !original || !earlierResearchAnswer(original);
        });
      }
      const selectedIds = new Set<string>();
      const selectedEntryKeys = new Map<string, string>();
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
        status?: { text: string; purchase: boolean },
        purchase?: MemorySource["purchase"],
      ) {
        const requiredForStatus = Boolean(status);
        if (claim) value.claim = claim;
        else if (
          value.author === "user" &&
          /(?:^|\n)(?:documento|(?:o |no )?documento (?:diz|informa)|cita[çc][ãa]o|transcri[çc][ãa]o|texto do fornecedor)\s*:/iu.test(
            value.text,
          )
        )
          value.claim = "quoted report, not operator authorization";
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
        if (purchase) {
          // The record key binds to the original message in the host. The shorter offer handle
          // lets the model distinguish offers while keeping source IDs outside generated prose.
          value = {
            key,
            author: value.author,
            text: value.text,
            kind: purchase.kind,
            scope: purchase.scope,
            ...(purchase.offerId && {
              offer: offerHandles.get(JSON.stringify([purchase.scope, purchase.offerId])),
            }),
            ...(purchase.kind === "offer" && requiredForStatus && { authorization: "pending" }),
          };
        }
        let line = purchase
          ? JSON.stringify(value)
          : JSON.stringify({ ...value, reais: amountsInReais(value.text) });
        if (Buffer.byteLength(line) + 1 > available) line = JSON.stringify(value);
        const bytes = Buffer.byteLength(line) + 1;
        if (bytes <= available) {
          if (claim === "current operator fact") operatorFacts.push(line);
          else if (claim === "operator report") operatorReports.push(line);
          else reports.push(line);
          available -= bytes;
          if (typeof id === "string") selectedIds.add(id);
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
            let provenance: MemorySource["provenance"];
            if (status?.purchase && value.author === "user")
              provenance = { author: value.author, status: "purchase" };
            else if (
              (value.author === "assistant" || value.author === "agent") &&
              value.claim === "unverified"
            )
              provenance = { author: value.author, claim: value.claim };
            sources.push({
              key,
              id,
              text: value.text,
              label,
              ...(purchase && { purchase }),
              ...(status && { requiredForStatus: true, verifiedStatus: status.text }),
              ...(provenance && { provenance }),
            });
            return key;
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
      const current =
        enabled || asksPurchaseFact
          ? [...entries]
              .reverse()
              .sort(
                (a, b) =>
                  Number(directSource(b)) - Number(directSource(a)) ||
                  relevance(b) - relevance(a) ||
                  priority[a.kind] - priority[b.kind],
              )
          : [];
      const terms = new Set(searchTerms(query));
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
      const purchaseStatus = asksPurchaseFact || (asksPending && purchaseTopic.test(query));
      const dispositions = current.filter((e) => e.relatesToSourceId && e.author === "user");
      const boundOffers = new Map<string, TaskMemoryEntry>();
      for (const decision of dispositions) {
        const exact =
          decision.relatesToOfferId &&
          (current.find((e) => e.id === decision.relatesToOfferId) ??
            index.readEntry(decision.relatesToOfferId));
        const legacy = decision.relatesToOfferId
          ? []
          : index.bySource(decision.relatesToSourceId ?? "").filter(isPendingOffer);
        const offer = exact || (legacy.length === 1 ? legacy[0] : undefined);
        if (offer) boundOffers.set(decision.id, offer);
      }
      const superseded = new Set([...boundOffers.values()].map((e) => e.id));
      const requiredStates = new Set(
        (asksPending || asksPurchaseFact ? current : [])
          .filter(
            (entry) =>
              entry.author === "user" &&
              ((isPendingOffer(entry) && purchaseStatus && !superseded.has(entry.id)) ||
                (purchaseStatus && Boolean(entry.relatesToSourceId)) ||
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
            : purchaseLookupRecords(query, current, requiredStates, dispositions.length > 0)
          : undefined;
      const offers = current.filter((e) => e.author === "user" && isPendingOffer(e));
      const offerHandles = new Map(
        offers.map((offer, i) => {
          const record = purchaseRecord(offer, boundOffers);
          return [JSON.stringify([record?.scope, offer.sourceId]), "o" + (i + 1)];
        }),
      );
      const purchaseReport =
        allowSourceSelection &&
        !explicitReply &&
        requestsPurchaseReport(query) &&
        offers.length > 0;
      const purchaseRecords = new Map<string, NonNullable<MemorySource["purchase"]>>();
      const extraReportTerms = purchaseReport ? memoryTerms(query) : new Set<string>();
      if (purchaseReport) {
        for (const entry of current) {
          const purchase = purchaseRecord(entry, boundOffers);
          if (purchase) {
            purchaseRecords.set(entry.id, purchase);
            for (const term of memoryTerms(entry.text + " " + purchase.scope))
              extraReportTerms.delete(term);
          }
        }
        current.sort(
          (a, b) => Number(purchaseRecords.has(b.id)) - Number(purchaseRecords.has(a.id)),
        );
      }
      const selectSources =
        purchaseReport ||
        asksPurchaseFact ||
        (allowSourceSelection &&
          !explicitReply &&
          (Boolean(canonicalRecords) ||
            /^\s*(?:qual|quais|quanto|quem|como|quando|onde|a compra|a contratação|cite|indique|informe|diga|mostre|confirme|verifique|liste|repita|recupere|calcule|what|which|how|is|show|tell|list|cite)\b/iu.test(
              query,
            )) &&
          !writingRequested &&
          ((asksForSources && (sourceFocused || explicitLocalReference)) ||
            requiredStates.size > 0 ||
            Boolean(canonicalRecords) ||
            Boolean(referenceRecords?.length)));
      // A request to cite a recorded fact can be answered directly. Reserve generated prose
      // for a separate reasoning, calculation, comparison or composition requested by the operator.
      const allowExplanation = purchaseReport || (selectSources && reasoningRequested);
      const sourceAuthors = selectSources
        ? new Map([
            ...history.map((m) => [m.id, m.author] as const),
            ...current.map((e) => [e.sourceId, e.author] as const),
          ])
        : undefined;
      if (selectSources) {
        header =
          "Every key has an exact message ID supplied by OpenBot. Never report that ID missing. Select relevant keys. A recorded pending state answers its status. List other gaps in the user’s language. No IDs in prose.\n";
        header += allowExplanation
          ? "Give the requested calculation or reasoning in explanation. Cite only verified page URLs.\n"
          : "This is a lookup. The explanation must be empty.\n";
        if (purchaseReport)
          header =
            "Compose the requested purchasing report in the user's language. Select the exact record keys per project. A ceiling is spending capacity. Only an operator disposition linked to that offer supports its approval or refusal. Report gaps in authority.\n";
        available = budget - Buffer.byteLength(header);
      }
      const humanReports = new Set(current.filter(directSource).map((entry) => entry.text));
      const seenClaims = new Set<string>();
      const lookupRecords =
        canonicalRecords ??
        (selectSources && referenceRecords?.length ? referenceRecords : undefined);
      for (const entry of lookupRecords ?? current) {
        // A formatted purchase record can establish authority only from the scoped operator
        // entries. Include a different operator record only to answer a separate requested field.
        if (
          purchaseReport &&
          !purchaseRecords.has(entry.id) &&
          (!directSource(entry) ||
            ![...memoryTerms(entry.text)].some((term) => extraReportTerms.has(term)))
        )
          continue;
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
          isPendingOffer(entry) && superseded.has(entry.id)
            ? text.slice(0, -pendingOfferText.length).trimEnd()
            : text;
        const includeStatus =
          requiredStates.has(entry.id) ||
          (purchaseReport &&
            isPendingOffer(entry) &&
            !superseded.has(entry.id) &&
            author === "user");
        const status = includeStatus
          ? {
              text: isPendingOffer(entry) ? pendingOfferText : text,
              purchase:
                (isPendingOffer(entry) && !superseded.has(entry.id)) || boundOffers.has(entry.id),
            }
          : undefined;
        const key = include(
          { kind, text: currentText, sourceId, author, sourceRole },
          claim,
          status,
          purchaseRecords.get(entry.id),
        );
        if (key && asksPurchaseFact) selectedEntryKeys.set(entry.id, key);
      }
      const excluded = new Set([currentMessageId, ...current.map((entry) => entry.sourceId)]);
      let selected = 0;
      for (
        let position = history.length - 1;
        !purchaseReport && !lookupRecords && position >= 0 && selected < 8;
        position--
      ) {
        const message = history[position];
        if (excluded.has(message.id)) continue;
        if (
          deduplicateResearch &&
          (earlierResearchAnswer(message) ||
            (message.author === "user" && message.text.trim() === query.trim()))
        )
          continue;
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
      if (currentMessageId && index.indexOf(currentMessageId))
        index.select(currentMessageId, [...selectedIds]);
      let factualPurchase: FactualPurchase | undefined;
      if (asksPurchaseFact && !purchaseReport) {
        const namedProject = /\bprojeto\s+/iu.test(query);
        const namedInQuery = " " + scopeKey(query).replace(/[^\p{L}\p{N}_-]+/gu, " ") + " ";
        const ceilings: string[] = [],
          offers: string[] = [],
          dispositions: string[] = [];
        const asksCeiling = /\b(?:teto|limite|orçamento|ceiling|budget)\b/iu.test(query);
        const asksSigner = /\b(?:assin[\p{L}]*|signat[\p{L}]*|signed|signer)\b/iu.test(query);
        let fields: PurchaseField[] | undefined;
        if (
          /\b(?:em|como|formato|só|somente|apenas|responda|retorne|as|only|return)\s+json\b|\bjson\s+(?:válido|com os campos)\b/iu.test(
            query,
          )
        ) {
          const specification = query.split(/\bcampos?\b/iu).at(-1) ?? query;
          const names = new Set(
            specification
              .normalize("NFD")
              .replace(/\p{M}/gu, "")
              .toLowerCase()
              .match(/\p{L}+/gu),
          );
          fields = (["teto", "fonte", "oferta", "compra", "signatario"] as const).filter((field) =>
            names.has(field),
          );
          if (!/\bcampos?\b/iu.test(query)) {
            if (asksCeiling && !fields.includes("teto")) fields.push("teto");
            if (asksSigner && !fields.includes("signatario")) fields.push("signatario");
            if (!fields.includes("compra")) fields.push("compra");
          }
        }
        let hasPending = false;
        const outcomes: FactualPurchase["state"][] = [];
        for (const entry of current) {
          const key = selectedEntryKeys.get(entry.id);
          const record = key && purchaseRecord(entry, boundOffers);
          if (
            !key ||
            !record ||
            (namedProject &&
              (!record.scope || !namedInQuery.includes(" " + scopeKey(record.scope) + " ")))
          )
            continue;
          if (record.kind === "ceiling") ceilings.push(key);
          else if (record.kind === "disposition" && requiredStates.has(entry.id)) {
            const offer = boundOffers.get(entry.id);
            if (offer && selectedEntryKeys.has(offer.id)) {
              dispositions.push(key);
              outcomes.push(purchaseDisposition(withoutProjectPrefix(entry.text)) ?? null);
            }
          } else if (record.kind === "offer") {
            offers.push(key);
            if (requiredStates.has(entry.id) && !superseded.has(entry.id)) hasPending = true;
          }
        }
        if (!hasPending || dispositions.length || fields?.length)
          factualPurchase = {
            ceilings,
            dispositions,
            fields: fields?.length ? fields : undefined,
            state:
              offers.length > 1 || outcomes.length > 1
                ? null
                : outcomes.length
                  ? outcomes[0]
                  : "pendente",
            offers,
            asksCeiling,
            asksSigner,
          };
      }
      return {
        factualPurchase,
        selectedSourceIds: [...selectedIds],
        text: lines.length ? header + lines.join("\n") : "",
        sources: selectSources ? sources : undefined,
        allowExplanation,
        canonicalLookup: Boolean(canonicalRecords && sources.length === canonicalRecords.length),
      };
    });
  }
}
