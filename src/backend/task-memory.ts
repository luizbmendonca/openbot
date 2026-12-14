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
import { REMOVED_SOURCE_TEXT, rememberedStatement, retentionDeadline } from "../shared/task-memory";
import { amountsInReais } from "./brl-amounts";
import {
  MemoryCommandInputError,
  MemoryStrategyRegistry,
  type MemoryTarget,
  type MemoryTurn,
} from "./memory-strategies";
import {
  confirmsInspection,
  matchesOfferSupplier,
  purchaseState,
  purchaseTerms,
} from "./purchase-authority";
import { contractSigner, withdrawsCeiling } from "./purchase-statements";
import { researchPassages } from "./research-passages";
import {
  operatorRetentionSegments,
  retentionRefusal,
  retentionSegments,
  type SourceRetentionRequest,
  segmentDigest,
  sourceRetentionRequest,
} from "./source-retention";
import { TaskMemoryIndex } from "./task-memory-index";

const purchaseFields = ["teto", "fonte", "oferta", "compra", "signatario"] as const;
export type PurchaseField = (typeof purchaseFields)[number];

function requestsCustomJson(query: string): boolean {
  if (!/\bjson\b/iu.test(query)) return false;
  const list = /\b(?:campos?|chaves|fields|keys)\s*:?\s*([^.!?\n]+)/iu.exec(query)?.[1];
  if (!list) return false;
  const keys =
    list
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/\([^)]*\)/gu, "")
      .match(/[\p{L}_][\p{L}\p{N}_-]*/gu) ?? [];
  return keys.some((key) => !["e", "and", ...purchaseFields].includes(key));
}

export interface FactualPurchase {
  receipts?: string[];
  fields?: PurchaseField[];
  state: "aprovada" | "recusada" | "pendente" | null;
  ceilings: string[];
  dispositions: string[];
  offers: string[];
  asksCeiling: boolean;
  signer?: { key: string; name: string };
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

type Candidate = Pick<
  TaskMemoryEntry,
  "authority" | "kind" | "subject" | "text" | "sourceExcerpt" | "scope" | "project"
>;
function projectScope(sentence: string): string | undefined {
  const named =
    /\bprojeto\s+([\p{L}\p{N}_-]+(?:(?:\s+(?:de|d[oa]s?|e))?\s+[\p{Lu}\p{N}][\p{L}\p{N}_-]*){0,7})/u
      .exec(sentence.replace(/\bprojeto\b/giu, "projeto"))?.[1]
      ?.replace(/(?:\s+(?:é|será|fica|passa))?(?:\s+(?:de|d[oa]s?))?\s+R$/iu, "")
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

function mentionedProjects(query: string, names: Iterable<string>) {
  // Consume the longest matching name at each word. A separate mention of the short name
  // remains valid when the operator asks about both projects in the same turn.
  let words = " " + scopeKey(query).replace(/[^\p{L}\p{N}_-]+/gu, " ") + " ";
  const matched = new Set<string>();
  for (const name of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    const token = " " + name + " ";
    if (words.includes(token)) {
      matched.add(name);
      words = words.replaceAll(token, " / ");
    }
  }
  return matched;
}

function projectClosure(sentence: string): Candidate | undefined {
  // Recognize the completed action or an unconditional operator instruction. A report,
  // negation, condition, or planned closing cannot end the project's active authority.
  const [statement, ...qualifiers] = sentence.split(";");
  const clause = statement.trim().replace(/[.!]$/u, "");
  const conditional =
    /(?<![\p{L}\p{M}])(?:se|caso|quando|exceto|desde que|a menos que|aguarde|depende|condicionad[oa]|sujeit[oa] a|(?:só|somente|apenas) (?:após|depois)|não (?:encerre|finalize|feche|arquive))(?![\p{L}\p{M}])/iu;
  if (qualifiers.some((qualifier) => conditional.test(qualifier))) return;
  if (
    /\?|\b(?:não|nem|nunca|se|caso|talvez|parece|fosse|seria|quando|segundo|supostamente|possivelmente|somente|exceto|parcialmente|hipótese|simulação|teoria|desde que)\b/iu.test(
      clause,
    )
  )
    return;
  const name = projectScope(clause);
  if (!name) return;
  const normalized = scopeKey(clause);
  const named = "projeto " + scopeKey(name);
  const at = normalized.indexOf(named);
  if (at < 0) return;
  const prefix = normalized.slice(0, at).trim();
  const suffix = normalized.slice(at + named.length).trim();
  const status =
    /^(?:já\s+)?(?:foi|está|ficou|encontra-se)\s+(?:formalmente\s+|oficialmente\s+)?(?:encerrado|fechado|finalizado|concluído|arquivado)\b/iu;
  const active =
    /^(?:(?:eu|nós)\s+)?(?:encerramos|encerrei|encerre|fechamos|finalizamos|arquivei|arquivamos)(?:\s+o)?$/iu.test(
      prefix,
    );
  const passive = /^(?:o|este|esse)?$/u.test(prefix) && status.exec(suffix);
  if (!active && !passive) return;
  const details = (passive ? suffix.slice(passive[0].length) : suffix).trim();
  if (
    details &&
    !/^(?:(?:e\s+)?(?:arquivado|encerrado|fechado|finalizado|concluído|formalmente|oficialmente)\b|(?:no|na|em|aos?|às|dia|hoje|ontem)\b)/iu.test(
      details,
    )
  )
    return;
  return {
    subject: scopedSubject("encerramento", name),
    kind: "observation",
    scope: "project",
    project: scopeKey(name),
    text: clause,
  };
}

function asksProjectClosure(query: string) {
  return /\b(?:encerramento|encerrad[oa]s?|arquivamento|arquivad[oa]s?|fechad[oa]s?|finalizad[oa]s?|históric[oa]s?)\b/iu.test(
    query,
  );
}

function scopeStatement(sentence: string, project?: string): Candidate | undefined {
  const statement = withoutProjectPrefix(sentence);
  const selected = /^(?:eu\s+|nós\s+)?(?:escolhemos|escolhi|selecionamos|selecionei)\s+\S/iu.test(
    statement,
  );
  if (selected && project)
    return {
      kind: "decision",
      subject: scopedSubject("fornecedor", project),
      text: sentence,
      project: scopeKey(project),
      scope: "project",
    };
  const named =
    /^(?:para|n[oa])\s+(?:(?:o|a)\s+)?(?:projeto\s+)?([\p{L}\p{N}_ -]{1,70}),\s*(?:use|usar|utilize|prefiro|quero)\s+/iu.exec(
      sentence,
    );
  const prefixed =
    project && statement !== sentence && /^(?:use|utilize|prefiro|quero)\s+/iu.exec(statement);
  const personal =
    /^(?:(?:correção|corrigindo|corrigi|agora|na verdade)[,:]?\s+)*(?:(?:eu\s+)?prefiro\s+|(?:a\s+)?minha preferência(?: pessoal)?\s*(?::|é)\s*)/iu.exec(
      sentence,
    );
  if (!named && !personal && !prefixed) return;
  const body = prefixed
    ? statement.slice(prefixed[0].length)
    : sentence.slice((named ?? personal)![0].length);
  const topic =
    /\b(?:relat[óo]rios?|informes?|formato|resumos?|respostas?|tópicos|parágrafos?|listas?|prosa|texto corrido|tabelas?)\b/iu.test(
      body,
    )
      ? "formato"
      : searchTerms(body.match(/\bpara\s+(?:[oa]s?\s+)?(.+?)[.!]?$/iu)?.[1] ?? body).find(
          (term) =>
            ![
              "usar",
              "fazer",
              "receber",
              "manter",
              "ter",
              "por",
              "com",
              "sem",
              "mais",
              "menos",
              "todos",
              "todas",
            ].includes(term),
        );
  if (!topic) return;
  const general = /\b(?:preferência pessoal|em todos os projetos|fora do projeto)\b/iu.test(
    sentence,
  );
  const name =
    named?.[1].trim() ?? (prefixed ? project : !general ? projectScope(sentence) : undefined);
  return {
    kind: "preference",
    subject: scopedSubject("preferencia-" + topic, name ?? "pessoal"),
    text: sentence,
    scope: name ? "project" : "personal",
    project: name && scopeKey(name),
  };
}

const withdrawnCeiling = "O operador revogou o teto. Não há valor vigente confirmado.";

// Only an operator's explicit assignment establishes a task reference. Keep the value and its source verbatim.
function declaredReference(sentence: string): Candidate | undefined {
  const declaration =
    /^(?:(?:o|a)\s+)?(marcador|código|identificador|referência)((?:\s+temporári[oa])?(?:\s+(?:d[aeo](?:s|sta|ste|ssa|sse)?|para)\s+[\p{L}\p{N} -]{1,60}?)?)\s*(?:\s+(?:é|será|passa a ser)|[:=])\s*(.+)$/iu.exec(
      sentence,
    ) ??
    /^(?:eu\s+)?(?:defini|fixei|corrigi|alterei|troquei|atualizei)\s+(?:o|a)\s+(marcador|código|identificador|referência)((?:\s+temporári[oa])?(?:\s+(?:d[aeo](?:s|sta|ste|ssa|sse)?|para)\s+[\p{L}\p{N} -]{1,60}?)?)\s+(?:como|para|por)\s+(.+)$/iu.exec(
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

function retentionInstructions(
  index: TaskMemoryIndex,
  message: ConversationMessage,
  openbot = true,
) {
  const match =
    /^(?:guarde|retenha|mantenha|conserve)\s+(?:o\s+)?(marcador|código|identificador|teto|limite|orçamento)\s+(?:temporário\s+)?(?:do projeto ([\p{L}\p{N}_ -]+?)\s+)?por\s+(\d{1,6})\s+(segundos?|minutos?|horas?|dias?)[.!]?$/iu;
  for (const clause of message.text.split(
    /[;\n]|(?<=[.!])\s+|,?\s+e\s+(?=guarde|retenha|mantenha|conserve)/iu,
  )) {
    const instruction = match.exec(clause.trim());
    if (!instruction) continue;
    const [, noun, project, count, unit] = instruction;
    const family = /teto|limite|orçamento/iu.test(noun) ? "teto" : "reference-" + scopeKey(noun);
    const applicable = (openbot ? index.search(matchExpression(noun)) : []).filter(
      (item) =>
        item.author === "user" &&
        (item.subject === family ||
          item.subject.startsWith(family + ":") ||
          item.subject.startsWith(family + " ")) &&
        (!project ||
          item.subject.split(":")[1] === scopeKey(project) ||
          item.project === scopeKey(project)),
    );
    const policies = index.db
      .prepare(
        "SELECT source,subject FROM strategy_claims WHERE active=1 AND (subject=? OR subject LIKE ? OR subject LIKE ?)",
      )
      .all(family, family + ":%", family + " %")
      .filter((row) => !project || String(row.subject).endsWith(":" + scopeKey(project)));
    if (applicable.length + policies.length !== 1) continue;
    const duration =
      Number(count) *
      (/^dia/iu.test(unit)
        ? 86400000
        : /^hora/iu.test(unit)
          ? 3600000
          : /^min/iu.test(unit)
            ? 60000
            : 1000);
    const deadline = new Date(Date.parse(message.createdAt) + duration).toISOString();
    if (policies.length)
      index.db
        .prepare("UPDATE strategy_claims SET deadline=? WHERE source=? AND subject=?")
        .run(deadline, policies[0].source, policies[0].subject);
    else index.setDeadline(applicable[0], deadline);
  }
}

function permittedBookText(text: string, removed: string[]) {
  if (!removed.length) return text;
  return (
    statementLines(text)
      .filter((line) => !removed.some((excerpt) => line.includes(excerpt)))
      .join("\n") || null
  );
}

function statementLines(text: string) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/gu, " ")
    .replace(
      /(?:^|\n)(?:documento|(?:o |no )?documento (?:diz|informa)|cita[çc][ãa]o|transcri[çc][ãa]o|texto do fornecedor)\s*:[\s\S]*?(?=\n\s*\n|$)/giu,
      " ",
    )
    .split(
      /(?<=[.!?])\s+|(?:;\s*|,?\s+e\s+)(?=(?:o|a)\s+(?:marcador|identificador|código|referência|teto|limite|orçamento)\b)|\n/iu,
    )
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

// An imported transcript may display the source ID at the start of its own
// message. Remove that label for interpretation only when the stored ID agrees.
function statementBody(message: ConversationMessage) {
  const label = `[${message.id}] `;
  return message.author === "user" && message.text.startsWith(label)
    ? message.text.slice(label.length)
    : message.text;
}

// A composite request can exhaust the general FTS shortlist on a single topic.
// Search each requested decision under the named project before admitting recent
// chat. These are attributed excerpts of operator statements, never executable grants.
function namedDecisionSubjects(text: string) {
  return new Set(
    [
      ...text.matchAll(
        /(?:^|\s)(?:[Pp]rojeto|d[oa]|n[oa])\s+([\p{Lu}][\p{L}\p{N}_-]*(?:(?:\s+(?:de|d[oa]s?|e))?\s+[\p{Lu}\p{N}][\p{L}\p{N}_-]*){0,7})/gu,
      ),
    ].map((match) => scopeKey(match[1])),
  );
}
type DecisionTopic = "ceiling" | "supplier";
function requestedDecisionSources(query: string, closed: Set<string>) {
  if (!/\b(?:fontes?|origem|identificador(?:es)?|mensage(?:m|ns)|registros?)\b/iu.test(query))
    return;
  const ceiling = /\b(?:teto|limite|orçamento|verba)\b/iu.test(query);
  const supplier =
    /\b(?:fornecedor[\p{L}]*|fornecimento|empresa (?:escolhida|selecionada|contratada))\b/iu.test(
      query,
    );
  const topics: DecisionTopic[] = [];
  if (ceiling) topics.push("ceiling");
  if (supplier) topics.push("supplier");
  if (!topics.length) return;
  const historical = /\b(?:históric[\p{L}]*|arquivad[\p{L}]*|antes do encerramento)\b/iu.test(
    query,
  );
  const names = namedDecisionSubjects(query);
  if (names.size !== 1) return;
  const [project] = names;
  if (closed.has(project) && !historical) return;
  return { project, topics };
}

function tentativeDecision(line: string) {
  return /[?]|^[>“"]|\b(?:não|nem|nunca|sem|talvez|caso|se|hipótese|sugestão|segundo|proponho|propôs|proposto|proposta de teto|sugeriu|sugerido|sugiro|pendente|seria|teria|poderia|preliminar|estimativa|aguardando|a confirmar|em aberto)\b/iu.test(
    line,
  );
}

function recordedDecisionSources(
  index: TaskMemoryIndex,
  request: { project: string; topics: DecisionTopic[] },
  requestId: string,
) {
  const { project, topics } = request;
  const after = index.get("privacyFloor", 0);
  const results: (ConversationMessage & { topic: DecisionTopic })[] = [];
  for (const topic of topics) {
    const terms =
      topic === "supplier"
        ? "(fornec* OR empresa OR prestador*) AND (escolh* OR selecion* OR decidid* OR decidimos OR definid*)"
        : "teto OR limite OR orçamento OR verba";
    for (const msg of index.operatorSources(`"${project}" AND (${terms})`, after, requestId)) {
      const body = statementBody(msg);
      const names = namedDecisionSubjects(body);
      if (!names.has(project)) continue;
      const pieces = statementLines(body).map(
        (line) =>
          line.split(
            /(?:,|;|\s+e|\s+mas)\s*(?=(?:eu\s+)?(?:aprovo|aprovei|autorizo|autorizei|revogo|revoguei)\s+(?:a|esta|essa)\s+(?:compra|contratação|aquisição|autorização))/iu,
          )[0],
      );
      const excerpt = pieces.findLast((line) => {
        if (topic === "ceiling" && withdrawsCeiling(withoutProjectPrefix(line))) return true;
        if (
          tentativeDecision(line) ||
          /\b(?:autoriz[\p{L}]*|aprov[\p{L}]*)\s+(?:a|esta|essa)\s+(?:compra|contratação|aquisição)\b/iu.test(
            line,
          )
        )
          return false;
        if (topic === "ceiling")
          return (
            /\b(?:teto|limite|orçamento|verba)\b/iu.test(line) &&
            /R\$\s*\d/u.test(line) &&
            !/\b(?:antig[oa]|anterior)\b/iu.test(line)
          );
        return (
          /\b(?:escolh[\p{L}]*|selecion[\p{L}]*|decidid[oa]|decidimos|definid[oa])\b/iu.test(
            line,
          ) && /\b(?:fornec[\p{L}]*|empresa|prestador[\p{L}]*)\b/iu.test(line)
        );
      });
      if (!excerpt) continue;
      // The original may mention two projects. In that case require the statement
      // itself to identify the project so an adjacent clause cannot cross scopes.
      if (names.size > 1 && !namedDecisionSubjects(excerpt).has(project)) continue;
      results.push({ ...msg, text: excerpt, topic });
      break;
    }
  }
  return results;
}

function candidates(message: ConversationMessage): Candidate[] {
  const result: Candidate[] = [];
  // Questions, quoted documents and tentative statements cannot establish a human decision.
  let priorScope: string | undefined;
  const body = statementBody(message);
  const label = message.text.slice(0, message.text.length - body.length);
  for (const [position, sentence] of statementLines(body).entries()) {
    if (
      !sentence ||
      sentence.endsWith("?") ||
      /^(?:[>"“]|se\b|e se\b|será\b|qual\b|quanto\b|como\b|o documento\b|segundo\b)/iu.test(
        sentence,
      )
    )
      continue;
    const sourceExcerpt = position === 0 && body.startsWith(sentence) ? label + sentence : sentence;
    const record = (value: Candidate) => result.push({ ...value, sourceExcerpt });
    const human = message.author === "user";
    const scope: string | undefined = projectScope(sentence) ?? priorScope;
    priorScope = scope;
    const scoped = human && (projectClosure(sentence) ?? scopeStatement(sentence, scope));
    if (scoped) {
      if (scoped.subject.startsWith("encerramento:")) {
        const exact = sentence.split(";", 1)[0];
        result.push({
          ...scoped,
          text: exact,
          sourceExcerpt: sourceExcerpt.slice(0, sourceExcerpt.length - sentence.length) + exact,
        });
      } else record(scoped);
      continue;
    }
    const statement = withoutProjectPrefix(sentence);
    const authority = human ? purchaseTerms(statement, message.createdAt, scope) : undefined;
    if (human && confirmsInspection(statement, scope)) {
      record({ kind: "observation", subject: scopedSubject("vistoria", scope), text: sentence });
      continue;
    }
    if (human && (authority || purchaseDisposition(statement))) {
      record({
        kind: "decision",
        subject: scopedSubject("compra", scope),
        text: sentence,
        authority,
      });
      continue;
    }
    // The operator may explicitly ask to remember a ceiling. Keep the full human
    // excerpt for provenance; a request to store a statement never grants a purchase.
    const remembered = rememberedStatement(statement);
    const ceilingStatement =
      remembered === undefined ? statement : withoutProjectPrefix(remembered);
    const tentative = /(?:hipótese|talvez|possivelmente|acho que|suponho|pode ser que)/iu.test(
      sentence,
    );
    const limit =
      /^(?:(?:eu\s+)?(?:aprovei|aprovo|baixei|reduzi|alterei|defini|fixei|corrigi|estabeleci)\s+(?:(?:o|um|nosso)\s+)?(?:novo\s+)?(?:teto|limite|orçamento)|(?:o\s+)?(?:novo\s+)?(?:teto|limite|orçamento)(?:\s+(?:d[oa]|para)\s+[^?!,:]{1,45}?)?\s+(?:aprovado|vigente|é|será|fica|passa))[^\d?!]{0,65}(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
        ceilingStatement,
      );
    const amount =
      /\b(?:proposta|oferta|cotação)\b[^\d?!]{0,65}(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
        sentence,
      );
    const reference = human ? declaredReference(sentence) : undefined;
    const signer = human && contractSigner(statement);
    if (tentative) {
      record({
        kind: "hypothesis",
        subject: `hipótese-${message.id}-${result.length}`,
        text: sentence.slice(0, 800),
      });
    } else if (reference) {
      record(reference);
    } else if (signer) {
      record({ kind: "observation", subject: scopedSubject("signatario", scope), text: sentence });
    } else if (human && withdrawsCeiling(statement)) {
      record({
        kind: "decision",
        subject: scopedSubject("teto", scope),
        text: scope
          ? `Teto revogado (${scope}). Não há valor vigente confirmado.`
          : withdrawnCeiling,
      });
    } else if (
      human &&
      limit &&
      !/\b(?:não|seria|se|caso|disse|sugere)\b/iu.test(ceilingStatement) &&
      (ceilingStatement === statement || !tentativeDecision(ceilingStatement))
    ) {
      const revision =
        /^\s*(?:para|a)\s+(R\$\s*\d[\d.,]*(?:\s*(?:milh(?:ão|ões)|bilh(?:ão|ões)|mil)(?![\p{L}\d]))?)/iu.exec(
          ceilingStatement.slice(limit[0].length),
        );
      const amount = (revision?.[1] ?? limit[1]).trim().replace(/[.,]$/, "");
      record({
        kind: "decision",
        subject: scopedSubject("teto", scope),
        text: scope ? `Teto vigente (${scope}): ${amount}` : `Teto vigente: ${amount}`,
      });
    } else if (amount) {
      record({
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
        record({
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
    if (!/(?:teto|limite|orçamento)/iu.test(message.text)) continue;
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
  const creative =
    /^(?:por favor[, ]+)?(?:sugira|crie|invente|escreva|redija|proponha|write|suggest|invent)\b/iu.test(
      input,
    );
  if (
    creative &&
    /\b(?:independente (?:d[ao]s?|de)|sem (?:usar|consultar|recorrer a) (?:o |a |as |os )?(?:pesquisas?|histórico|memória|conversa)|without (?:using|consulting) (?:the )?(?:history|research|memory))\b/iu.test(
      input,
    ) &&
    !/\b(?:segundo|conforme|com base (?:no|na)|use (?:a|o) (?:decisão|resultado|teto))\b/iu.test(
      input,
    )
  )
    return true;
  if (
    /\b(?:anterior(?:es)?|acima|nossa conversa|combinamos|nosso projeto|na memória|também|previous|earlier|as well)\b/iu.test(
      input.replace(/“[^”]*”|"[^"]*"|'[^']*'|«[^»]*»/gu, "").split(/[:\n]/u)[0],
    )
  )
    return false;
  // A literal acknowledgement can be sent without retrieving older messages.
  // A conditional acknowledgement still needs the evidence named by the operator.
  if (
    /(?:^|[.!]\s+|\n)(?:responda|responda-me|reply|respond) (?:apenas|somente|só|only(?: with)?) [“"']?(?:ok|recebido|registrado|entendido|acknowledged|noted)[”"']?[.!]?$/iu.test(
      input,
    ) &&
    !/\?|\b(?:se|caso|condição|if|unless|verify|verifique|confira)\b/iu.test(input)
  )
    return true;
  return (
    /^(?:por favor[, ]+)?(?:traduza|traduzir|translate|reescreva|reformule|resuma|summarize|rephrase|rewrite|corrija)\b[^:\n]{0,120}(?:[:\n]|["'“«])/iu.test(
      input,
    ) ||
    /^(?:(?:em geral|no dicionário),? )?(?:qual (?:é )?(?:a definição|o significado) (?:da palavra|do termo|de)|o que (?:significa (?:a palavra|o termo)|é (?:um|uma))|what (?:is the meaning of|does the word)) (?:[\p{L}][\p{L}’-]*|“[^”]+”|"[^"]+"|'[^']+')(?: mean)?[?.!]?$/iu.test(
      input,
    ) ||
    /^(?:por favor[, ]+)?(?:(?:qual (?:é |seria )?|(?:diga|indique|forme) )o (?:plural|singular|sinônimo|antônimo)|(?:what is|give) the (?:plural|singular|synonym|antonym)) (?:da palavra|do termo|de|of(?: the (?:word|term))?) (?!isso\b|isto\b|aquilo\b|that\b|this\b)(?:[\p{L}][\p{L}’-]*|“[^”]+”|"[^"]+"|'[^']+')[?.!]?$/iu.test(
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
  if (/\b(?:assin[\p{L}]*|signat[\p{L}]*|signed|signer)\b/iu.test(text)) terms.add("signatario");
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

function referenceLiteral(sentence: string): string | undefined {
  const value = /(?:[“"]([^”"]+)[”"]|([\p{L}\p{N}][\p{L}\p{N}_./#-]*?))[.!]?$/u.exec(sentence);
  return value?.[1] ?? value?.[2];
}

function restoreLegacyDependencies(index: TaskMemoryIndex, history: ConversationMessage[]) {
  // Old profiles recorded claims but did not record the provenance of ordinary replies.
  // Match a quoted original or its declared literal only against earlier operator messages.
  for (const message of history) {
    if (message.replyToMessageId) index.depend(message.replyToMessageId, message.id);
    if (message.author !== "user") continue;
    const literals = new Set<string>();
    for (const sentence of statementLines(statementBody(message))) {
      if (sentence === REMOVED_SOURCE_TEXT) continue;
      literals.add(sentence);
      const literal = declaredReference(sentence) && referenceLiteral(sentence);
      if (literal) literals.add(literal);
    }
    for (const item of candidates(message))
      if (!item.text.startsWith("Teto vigente")) literals.add(item.text.replace(/[.!]$/u, ""));
    index.linkLegacyEchoes(message, literals);
  }
  for (const erased of index.erased()) {
    const affected = new Set(index.children(erased));
    for (const child of affected) {
      for (const linked of index.children(child)) affected.add(linked);
      for (const item of index.bySource(child)) index.deleteEntry(item.id);
      index.redact(child, REMOVED_SOURCE_TEXT);
      index.pendingScrub();
    }
  }
  index.set("legacyDependenciesV1", true);
}

export class TaskMemory {
  readonly #directory: string;
  readonly #loaded = new Map<string, TaskMemoryIndex>();

  constructor(
    userDataPath: string,
    readonly strategies?: MemoryStrategyRegistry,
  ) {
    this.#directory = join(userDataPath, "task-memory");
  }

  #open(id: string) {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) throw new Error("Invalid task ID.");
    const cached = this.#loaded.get(id);
    if (cached) {
      this.#expire(cached);
      return cached;
    }
    mkdirSync(this.#directory, { mode: 0o700, recursive: true });
    const path = join(this.#directory, id + ".sqlite");
    const index = new TaskMemoryIndex(path, { directory: this.#directory, id });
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
          restoreLegacyDependencies(index, task.history);
          index.set("imported", true);
        });
        unlinkSync(old);
      }
      if (this.strategies && !index.get<string | null>("strategy", null)) {
        // SQLite in PR 5 only persisted an enabled=true setting after the user
        // toggled back on. JSON imports also wrote the inherited default.
        index.transaction(() => {
          const explicit =
            index.get("enabled", null) === true &&
            !index.get("imported", false) &&
            index.get("privacyFloor", null) !== null &&
            !!index.get("invalidatedAt", null);
          index.set("strategy", explicit ? "openbot" : "native");
          index.set("strategyRevision", 1);
          if (!explicit && (index.end || index.get("enabled", null) === true))
            index.set("resetMigratedThread", true);
          index.set("enabled", explicit);
        });
      }
      if (index.get("imported", false) && !index.get("legacyDependenciesV1", false))
        index.transaction(() => restoreLegacyDependencies(index, index.history()));
      if (!index.get("purchaseGrantHistoryV2", false)) {
        index.transaction(() => {
          const floor = index.get("privacyFloor", 0);
          if (index.get("enabled", true))
            for (const msg of index.history().slice(floor)) {
              if (
                msg.author !== "user" ||
                msg.itemType === "memory-edit" ||
                index.isBlocked(msg.id)
              )
                continue;
              const position = index.indexOf(msg.id);
              for (const candidate of candidates(msg)) {
                const [kind, scope] = candidate.subject.split(":");
                if (kind !== "compra" && kind !== "vistoria") continue;
                const offers = index.offers(scope, position);
                if (offers.length !== 1) continue;
                const offer = offers[0];
                const existing = index.disposition(offer);
                if (existing && index.indexOf(existing.sourceId) > position) continue;
                if (
                  kind === "vistoria" &&
                  (!existing || index.bySubject("vistoria:" + existing.id))
                )
                  continue;
                const terms = candidate.authority;
                if (existing?.sourceId === msg.id && kind === "compra") {
                  if (terms) {
                    if (terms.supplier && !this.#matchesSupplier(index, offer, terms.supplier))
                      terms.unsupported = true;
                    index.updatePurchaseTerms(existing, { ...existing.authority, ...terms });
                  }
                  continue;
                }
                // An intentional unbound or edited grant must not become executable on upgrade.
                if (
                  index
                    .bySource(msg.id)
                    .some((item) => item.subject.startsWith("compra-sem-vinculo:"))
                )
                  continue;
                this.#put(index, candidate, msg, null, [], position);
                if (kind === "compra") index.set("resetMigratedThread", true);
              }
            }
          index.set("purchaseGrantHistoryV2", true);
        });
      }
      if (!index.get("operatorStatementsV3", false))
        index.transaction(() => {
          if (index.get("enabled", true)) {
            const floor = index.get("privacyFloor", 0);
            for (const msg of index.history().slice(floor)) {
              if (
                msg.author !== "user" ||
                msg.itemType === "memory-edit" ||
                index.isBlocked(msg.id)
              )
                continue;
              const labelled = msg.text !== statementBody(msg);
              for (const c of candidates(msg)) {
                const reference = labelled && c.subject.startsWith("reference-");
                if (reference) {
                  const literal = referenceLiteral(c.text);
                  if (literal) index.linkLegacyEchoes(msg, new Set([literal, c.text]));
                }
                if (
                  !reference &&
                  c.subject.split(":")[0] !== "signatario" &&
                  !(
                    c.subject.split(":")[0] === "teto" &&
                    c.text.includes("Não há valor vigente confirmado.")
                  )
                )
                  continue;
                const active = index.bySubject(c.subject);
                if (active && index.indexOf(active.sourceId) >= index.indexOf(msg.id)) continue;
                this.#put(index, c, msg, null, []);
                if (active) index.set("resetMigratedThread", true);
              }
            }
          }
          index.set("operatorStatementsV3", true);
        });
      if (!index.get("scopedClaimsV1", false))
        index.transaction(() => {
          if (index.get("enabled", true))
            for (const message of index.history()) {
              if (
                message.author !== "user" ||
                index.isBlocked(message.id) ||
                index.indexOf(message.id) <= index.get("privacyFloor", 0)
              )
                continue;
              for (const scoped of candidates(message).filter((item) => item.scope)) {
                const existing = index.bySource(message.id);
                if (existing.some((item) => item.subject === scoped.subject)) continue;
                for (const oldPreference of existing.filter(
                  (item) => item.kind === "preference" && !item.scope,
                ))
                  index.deleteEntry(oldPreference.id);
                this.#put(index, scoped, message, null, []);
              }
            }
          index.set("scopedClaimsV1", true);
        });
      if (!index.get("projectClosureSourceV1", false))
        index.transaction(() => {
          if (index.get("enabled", true))
            for (const message of index.history()) {
              if (
                message.author !== "user" ||
                index.isBlocked(message.id) ||
                index.indexOf(message.id) <= index.get("privacyFloor", 0)
              )
                continue;
              for (const claim of candidates(message).filter((item) =>
                item.subject.startsWith("encerramento:"),
              )) {
                if (index.bySource(message.id).some((item) => item.subject === claim.subject))
                  continue;
                this.#put(index, claim, message, null, []);
                index.set("resetMigratedThread", true);
              }
            }
          index.set("projectClosureSourceV1", true);
        });
      if (!index.get("rememberedCeilingsV1", false))
        index.transaction(() => this.#upgradeRememberedCeilings(index));
      this.#expire(index);
      this.#loaded.set(id, index);
      return index;
    } catch (error) {
      index.db.close();
      throw error;
    }
  }

  #upgradeRememberedCeilings(index: TaskMemoryIndex) {
    // Previous pilots indexed "Lembre que..." as an observation and saved other
    // explicit notes in the book without a ceiling claim. Reclassify only saved
    // sources. An intervening correction supersedes a note without being imported.
    const observations = index.db
      .prepare(`
      SELECT DISTINCT source,0 AS book FROM entries WHERE subject LIKE 'lembre que-%'
      UNION SELECT s.source,1 AS book FROM strategy_sources s
      JOIN messages m ON m.id=s.source WHERE s.captured=1 AND json_extract(m.data,'$.author')='user'`)
      .all();
    const last = new Map<string, string>();
    const records = observations.flatMap((row) => {
      const msg = index.getMessage(String(row.source));
      if (!msg || index.isBlocked(msg.id)) return [];
      return candidates(msg).flatMap((claim) => {
        if (
          claim.subject.split(":")[0] !== "teto" ||
          !claim.sourceExcerpt ||
          rememberedStatement(withoutProjectPrefix(claim.sourceExcerpt), msg.id) === undefined
        )
          return [];
        const entry = index
          .bySource(msg.id)
          .find(
            (item) =>
              /^lembre que-/iu.test(item.subject) && item.sourceExcerpt === claim.sourceExcerpt,
          );
        if (!entry && !row.book) return [];
        last.set(claim.subject, msg.id);
        return [{ msg, book: Boolean(row.book), entry, claim, excerpt: claim.sourceExcerpt }];
      });
    });
    if (records.length) {
      for (const row of index.db
        .prepare(
          "SELECT data FROM messages WHERE json_extract(data,'$.author')='user' ORDER BY seq",
        )
        .iterate()) {
        const msg: ConversationMessage = JSON.parse(String(row.data));
        for (const c of candidates(msg)) if (last.has(c.subject)) last.set(c.subject, msg.id);
      }
      const withdrawn = new Set<string>();
      const previousBoundary = index.get("contextStart", 0);
      let firstCorrection = index.end + 1;
      for (const { msg, book, entry, claim, excerpt } of records) {
        const current = last.get(claim.subject) === msg.id;
        if (entry) {
          if (current) {
            index.deleteEntry(entry.id);
            index.addEntry({ ...entry, ...claim });
          } else this.#retire(index, entry, null);
        }
        if (book) {
          const prior = index.db
            .prepare(
              "SELECT active,deadline FROM strategy_claims WHERE source=? AND excerpt=? ORDER BY active ASC LIMIT 1",
            )
            .get(msg.id, excerpt);
          index.db
            .prepare(`
            INSERT INTO strategy_claims(source,subject,excerpt,active,deadline) VALUES(?,?,?,?,?)
            ON CONFLICT(source,subject) DO UPDATE SET active=min(active,excluded.active)
          `)
            .run(
              msg.id,
              claim.subject,
              excerpt,
              Number(current && prior?.active !== 0),
              prior?.deadline ?? null,
            );
          index.db
            .prepare(
              "DELETE FROM strategy_claims WHERE source=? AND excerpt=? AND subject LIKE 'lembre que-%'",
            )
            .run(msg.id, excerpt);
        }
        if (!current) {
          withdrawn.add(msg.id);
          firstCorrection = Math.min(firstCorrection, index.indexOf(last.get(claim.subject)!));
        }
      }
      if (withdrawn.size) {
        this.#withdraw(index, [...withdrawn], "withdraw");
        this.#invalidate(index, null);
        index.set("contextStart", Math.max(previousBoundary, firstCorrection - 1));
        index.set("resetMigratedThread", true);
      }
    }
    index.set("rememberedCeilingsV1", true);
  }

  readStrategy(id: string, target: MemoryTarget = {}) {
    const index = this.#open(id);
    return (this.strategies ?? new MemoryStrategyRegistry()).describe(
      index.get("strategy", this.strategies ? "native" : "openbot"),
      index.get("strategyRevision", 1),
      target,
    );
  }

  setStrategy(id: string, selected: string, thread: string | null, target: MemoryTarget = {}) {
    const index = this.#open(id);
    const previous = this.readStrategy(id, target);
    const choice = previous.choices.find((item) => item.id === selected);
    if (!choice?.available)
      throw new Error(choice?.reason || "This memory strategy is unavailable.");
    if (previous.selected === selected) return previous;
    index.transaction(() => {
      index.set("strategy", selected);
      index.set("strategyRevision", previous.revision + 1);
      // Keep older applications on their own compatible on/off setting.
      index.set("enabled", selected === "openbot");
      // Preserve compatible provider history. Namespaced tools and injected memory are session-bound.
      if (
        thread &&
        (index.get("enrichedThread", null) === thread ||
          this.strategies?.engine(previous.selected)?.execute ||
          this.strategies?.engine(selected)?.execute)
      ) {
        index.set("invalidThread", thread);
      }
    });
    return this.readStrategy(id, target);
  }

  guardPolicy(id: string) {
    const index = this.#open(id);
    const revision = index.get("memoryPolicyRevision", 0);
    return () => this.#open(id).get("memoryPolicyRevision", 0) === revision;
  }

  guardTurn(id: string, target: MemoryTarget) {
    const state = this.readStrategy(id, target);
    const policy = this.#open(id).get("memoryPolicyRevision", 0);
    return () => {
      const current = this.readStrategy(id, target);
      return (
        current.effective === state.effective &&
        current.revision === state.revision &&
        this.#open(id).get("memoryPolicyRevision", 0) === policy
      );
    };
  }

  markEnriched(id: string, thread: string) {
    this.#open(id).set("enrichedThread", thread);
  }

  bindTurn(id: string, delivery: string, target: MemoryTarget) {
    const state = this.readStrategy(id, target);
    if (!state.effective)
      throw new Error(state.choices.find((item) => item.id === state.selected)?.reason);
    this.#open(id)
      .db.prepare("INSERT OR IGNORE INTO strategy_turns VALUES(?,?,?)")
      .run(delivery, state.selected, state.revision);
    return state;
  }

  #bookSource(index: TaskMemoryIndex, id: string) {
    if (index.isBlocked(id)) return null;
    const text = index.getMessage(id)?.text;
    if (!text) return null;
    const invalid = new Set(
      index.db
        .prepare("SELECT excerpt FROM strategy_claims WHERE source=? AND active=0")
        .all(id)
        .map((row) => String(row.excerpt)),
    );
    return permittedBookText(text, [...invalid]);
  }

  #observeSourcePolicy(index: TaskMemoryIndex, msg: ConversationMessage, record: boolean) {
    if (msg.author !== "user") return;
    if (!record && !index.db.prepare("SELECT 1 FROM strategy_claims WHERE active=1 LIMIT 1").get())
      return;
    const updated = new Set<string>();
    for (const claim of candidates(msg)) {
      if (!claim.sourceExcerpt) continue;
      for (const old of index.db
        .prepare("SELECT source FROM strategy_claims WHERE active=1 AND subject=? AND source!=?")
        .all(claim.subject, msg.id))
        updated.add(String(old.source));
      index.db
        .prepare("UPDATE strategy_claims SET active=0 WHERE active=1 AND subject=? AND source!=?")
        .run(claim.subject, msg.id);
      if (record)
        index.db
          .prepare("INSERT OR IGNORE INTO strategy_claims(source,subject,excerpt) VALUES(?,?,?)")
          .run(msg.id, claim.subject, claim.sourceExcerpt);
    }
    if (updated.size) {
      index.set("memoryPolicyRevision", index.get("memoryPolicyRevision", 0) + 1);
      this.#withdraw(index, [...updated], "withdraw");
    }
    if (record || !index.get("enabled", true))
      retentionInstructions(index, { ...msg, text: statementBody(msg) }, false);
  }

  #sourcePolicy(index: TaskMemoryIndex, msg: ConversationMessage, request: SourceRetentionRequest) {
    const source = msg.replyToMessageId ? index.getMessage(msg.replyToMessageId) : msg;
    if (!source || source.author !== "user" || index.isBlocked(source.id))
      throw retentionRefusal(
        "Use Responder na mensagem original disponível.",
        msg.replyToMessageId ?? msg.id,
      );
    let segment = "*";
    const parts = operatorRetentionSegments(statementBody(source));
    if (!request.whole) {
      const noun = request.noun?.toLocaleLowerCase("pt-BR");
      const matches = parts.filter(
        (line) =>
          (!request.commands.includes(line.trim()) ||
            (rememberedStatement(line) !== undefined && /\s(?:é|vale)\s/iu.test(line))) &&
          noun &&
          line.toLocaleLowerCase("pt-BR").includes(noun),
      );
      if (matches.length !== 1)
        throw retentionRefusal(
          "Use Responder na fonte e indique o trecho ou peça a retirada de toda a mensagem.",
          source.id,
        );
      segment = segmentDigest(matches[0]);
    } else if (source.id === msg.id && parts.every((line) => request.commands.includes(line)))
      throw retentionRefusal("Use Responder para identificar a fonte original.", msg.id);
    const terms =
      source.id === msg.id && !request.whole
        ? request.commands.filter((line) => parts.includes(line)).map(segmentDigest)
        : [];
    return {
      source: source.id,
      segment,
      deadline: request.deadline,
      calendarZone: request.calendarZone,
      terms,
    };
  }

  #persistSourcePolicy(
    index: TaskMemoryIndex,
    msg: ConversationMessage,
    policy: {
      source: string;
      segment: string;
      deadline: string;
      terms?: string[];
      calendarZone?: string;
    },
  ) {
    const scope = policy.segment === "*" ? "da fonte" : "do trecho solicitado da fonte";
    const calendar = policy.calendarZone ? ` (fim do dia no fuso ${policy.calendarZone})` : "";
    const receipt: ConversationMessage = {
      id: `retention-${msg.id}`,
      author: "system",
      source: "system",
      status: "completed",
      itemType: "retention-receipt",
      createdAt: new Date(Date.parse(msg.createdAt) + 1).toISOString(),
      replyToMessageId: policy.source,
      text: `OpenBot registrou a retirada ${scope} [${policy.source}] em ${policy.deadline}${calendar}.`,
    };
    index.transaction(() => {
      const write = index.db
        .prepare(`INSERT INTO source_retention(source,segment,deadline,request) VALUES(?,?,?,?)
        ON CONFLICT(source,segment) DO UPDATE SET deadline=excluded.deadline,request=excluded.request,expired=0
        WHERE source_retention.expired=0 AND source_retention.request!=excluded.request`)
        .run(policy.source, policy.segment, policy.deadline, msg.id);
      if (!write.changes) {
        const existing = index.db
          .prepare(
            "SELECT request, deadline, expired FROM source_retention WHERE source=? AND segment=?",
          )
          .get(policy.source, policy.segment);
        if (
          existing?.request === msg.id &&
          existing.deadline === policy.deadline &&
          !existing.expired
        )
          return;
        throw retentionRefusal("A fonte já foi retirada.", policy.source);
      }
      for (const term of policy.terms ?? [])
        index.db
          .prepare("INSERT OR IGNORE INTO source_retention_terms VALUES(?,?,?)")
          .run(policy.source, policy.segment, term);
      index.addMessage(receipt, false);
    });
    return receipt;
  }

  #expireSourcePolicy(index: TaskMemoryIndex, source: string, segment: string) {
    const original = index.getMessage(source);
    const whole = segment === "*";
    const excerpt = whole
      ? ""
      : original &&
        retentionSegments(statementBody(original)).find((line) => segmentDigest(line) === segment);
    if (original && excerpt !== undefined) {
      const entries = index
        .bySource(source)
        .filter(
          (entry) =>
            whole ||
            entry.sourceExcerpt === excerpt ||
            statementLines(entry.sourceExcerpt ?? "").some(
              (line) => segmentDigest(line) === segment,
            ),
        );
      const pieces = retentionSegments(statementBody(original));
      const terms = new Set(
        index.db
          .prepare("SELECT term FROM source_retention_terms WHERE source=? AND segment=?")
          .all(source, segment)
          .map((row) => String(row.term)),
      );
      const permittedPieces = pieces.filter(
        (piece) => piece === excerpt || !terms.has(segmentDigest(piece)),
      );
      for (const entry of entries)
        if (index.readEntry(entry.id))
          this.#eraseClaim(index, entry, whole ? undefined : { pieces: permittedPieces, excerpt });
      if (whole || !entries.length)
        this.#expireBookClaim(index, source, "source-retention", excerpt, permittedPieces);
      if (whole) index.db.prepare("DELETE FROM strategy_claims WHERE source=?").run(source);
      else
        index.db
          .prepare("DELETE FROM strategy_claims WHERE source=? AND excerpt=?")
          .run(source, excerpt);
    }
    index.db
      .prepare("UPDATE source_retention SET expired=1 WHERE source=? AND segment=?")
      .run(source, segment);
  }

  #expireBookClaim(
    index: TaskMemoryIndex,
    source: string,
    subject: string,
    excerpt: string,
    segments?: string[],
  ) {
    const original = index.getMessage(source);
    if (!original) return;
    const pieces = segments ?? statementLines(statementBody(original));
    const retained = pieces.filter((line) => !line.includes(excerpt));
    if (retained.length && retained.length < pieces.length)
      index.restrictSource(source, retained.join("\n"), false);
    else index.redact(source, REMOVED_SOURCE_TEXT);
    index.db
      .prepare("DELETE FROM strategy_claims WHERE source=? AND subject=?")
      .run(source, subject);
    const affected = new Set(index.children(source));
    for (const id of affected) {
      for (const child of index.children(id)) affected.add(child);
      index.db.prepare("DELETE FROM strategy_claims WHERE source=?").run(id);
      for (const entry of index.bySource(id)) {
        if (entry.scope) index.revokeShared(entry.sourceId, true);
        index.deleteEntry(entry.id);
      }
      index.redact(id, REMOVED_SOURCE_TEXT);
    }
    index.set("hasErasures", true);
    index.pendingScrub();
    this.#withdraw(index, [source, ...affected], "erase");
  }

  #turn(
    index: TaskMemoryIndex,
    id: string,
    strategy: string,
    messageId: string,
    query: string,
    budget: number,
    target: MemoryTarget,
  ): MemoryTurn & Required<Pick<MemoryTurn, "readSources">> {
    const revision = index.get("strategyRevision", 1);
    const policy = index.get("memoryPolicyRevision", 0);
    const isCurrent = () => {
      const live = this.#open(id);
      return (
        live.get("strategy", "openbot") === strategy &&
        live.get("strategyRevision", 1) === revision &&
        live.get("memoryPolicyRevision", 0) === policy &&
        !this.strategies?.engine(strategy)?.unavailable?.(target)
      );
    };
    return {
      conversationId: id,
      messageId,
      query,
      budget,
      revision,
      target,
      isCurrent,
      readSources: (ids) => {
        const allowed = new Map<string, string>();
        if (!ids.length || !isCurrent()) return allowed;
        // Drive the query from the requested identities. Every join uses its conversation's
        // indexed keys, including inactive fragments of an otherwise permitted message.
        const rows = index.db
          .prepare(`
          SELECT s.source, json_extract(m.data, '$.text') AS text, c.excerpt
          FROM json_each(?) AS requested
          CROSS JOIN strategy_sources AS s ON s.source=requested.value AND s.strategy=?
          CROSS JOIN messages AS m ON m.id=s.source
          LEFT JOIN blocked AS b ON b.source=s.source
          LEFT JOIN strategy_claims AS c ON c.source=s.source AND c.active=0
          WHERE b.source IS NULL
        `)
          .all(JSON.stringify([...new Set(ids)]), strategy);
        const excluded = new Map<string, string[]>();
        for (const row of rows) {
          const id = String(row.source);
          if (typeof row.text !== "string" || !row.text) continue;
          allowed.set(id, row.text);
          if (typeof row.excerpt === "string") {
            const items = excluded.get(id) ?? [];
            items.push(row.excerpt);
            excluded.set(id, items);
          }
        }
        for (const [id, fragments] of excluded) {
          const text = permittedBookText(allowed.get(id)!, fragments);
          if (text) allowed.set(id, text);
          else allowed.delete(id);
        }
        return allowed;
      },
      sourceAuthor: (source) =>
        isCurrent() &&
        !index.isBlocked(source) &&
        index.db
          .prepare("SELECT 1 FROM strategy_sources WHERE source=? AND strategy=?")
          .get(source, strategy)
          ? index.getMessage(source)?.author
          : undefined,
      source: (source) => {
        if (
          !isCurrent() ||
          index.isBlocked(source) ||
          !index.db
            .prepare("SELECT 1 FROM strategy_sources WHERE source=? AND strategy=?")
            .get(source, strategy)
        )
          return null;
        return this.#bookSource(index, source);
      },
    };
  }

  async executeStrategy(
    id: string,
    delivery: string,
    command: string,
    args: unknown,
    target: MemoryTarget,
    budget: number,
  ) {
    const state = this.readStrategy(id, target);
    const engine = state.effective && this.strategies?.engine(state.effective);
    const index = this.#open(id);
    const bound = index.db.prepare("SELECT * FROM strategy_turns WHERE delivery=?").get(delivery);
    if (
      !engine ||
      !engine.execute ||
      !bound ||
      bound.strategy !== engine.id ||
      bound.revision !== state.revision
    )
      throw new Error("The current turn cannot use this memory strategy.");
    const turn = this.#turn(
      index,
      id,
      engine.id,
      delivery,
      index.getMessage(delivery)?.text ?? "",
      budget,
      target,
    );
    const read = new Set(index.selected(delivery));
    const source = turn.source;
    let rejectedBeforeWrite = false;
    try {
      const result = await engine.execute(
        {
          ...turn,
          readSources: (ids) => {
            const values = turn.readSources(ids);
            for (const id of values.keys()) read.add(id);
            return values;
          },
          source: (id) => {
            const text = source(id);
            if (text !== null) read.add(id);
            return text;
          },
        },
        command,
        args,
      );
      if (!turn.isCurrent()) throw new Error("The memory selection or source policy changed.");
      if (Buffer.byteLength(result) > budget)
        throw new Error("The memory tool result exceeds this turn's budget.");
      index.transaction(() => index.select(delivery, [...read]));
      return result;
    } catch (error) {
      if (error instanceof MemoryCommandInputError) {
        rejectedBeforeWrite = true;
        if (!turn.isCurrent()) throw new Error("The memory selection or source policy changed.");
      }
      throw error;
    } finally {
      // A book may commit an edit and fail while preparing the acknowledgement. The old
      // provider context is unsafe in either case. The original operation is never replayed here.
      if (!rejectedBeforeWrite && engine.revisesContext?.includes(command))
        index.transaction(() => {
          index.set("memoryPolicyRevision", index.get("memoryPolicyRevision", 0) + 1);
          index.set("resetMigratedThread", true);
        });
    }
  }

  #withdraw(index: TaskMemoryIndex, ids: string[], reason: "withdraw" | "erase" | "delete") {
    if (!this.strategies || !index.owner || !ids.length) return;
    const owners = new Set<string>();
    for (const id of ids) {
      const row = index.db.prepare("SELECT strategy FROM strategy_sources WHERE source=?").get(id);
      if (row) owners.add(String(row.strategy));
    }
    for (const owner of owners)
      this.strategies.engine(owner)?.withdraw?.({
        conversationId: index.owner.id,
        sourceIds: ids,
        reason,
        source: (id) => this.#bookSource(index, id),
      });
  }

  #invalidatePurchaseClaims(index: TaskMemoryIndex, grant: TaskMemoryEntry, thread: string | null) {
    const descendants = new Set(index.children(grant.sourceId));
    for (const child of descendants) {
      for (const next of index.children(child)) descendants.add(next);
      for (const entry of index.bySource(child)) index.deleteEntry(entry.id);
      index.block(child);
    }
    this.#invalidate(index, thread);
  }

  #expire(index: TaskMemoryIndex) {
    const dueGrants = index.expiringPurchases(Date.now());
    if (dueGrants.length)
      index.transaction(() => {
        for (const grant of dueGrants) {
          index.updatePurchaseTerms(grant, { ...grant.authority, elapsed: true });
          this.#invalidatePurchaseClaims(index, grant, null);
        }
        index.set("resetMigratedThread", true);
      });
    const revoked = index.revokedParents();
    if (revoked.length)
      index.transaction(() => {
        for (const parent of revoked) {
          const descendants = new Set(index.children(parent.source));
          for (const child of descendants) {
            for (const linked of index.children(child)) descendants.add(linked);
            for (const entry of index.bySource(child)) index.deleteEntry(entry.id);
            if (parent.erased) {
              index.redact(child, REMOVED_SOURCE_TEXT);
              index.pendingScrub();
              index.set("hasErasures", true);
            } else index.block(child);
          }
        }
        this.#invalidate(index, null);
        index.set("resetMigratedThread", true);
      });
    const until = index.nextDeadline();
    const now = new Date().toISOString();
    if (!until || until > now) return;
    index.transaction(() => {
      for (const row of index.db
        .prepare("SELECT source,segment FROM source_retention WHERE expired=0 AND deadline<=?")
        .all(now))
        this.#expireSourcePolicy(index, String(row.source), String(row.segment));
      for (const row of index.db
        .prepare("SELECT source,subject,excerpt FROM strategy_claims WHERE deadline<=?")
        .all(now))
        this.#expireBookClaim(index, String(row.source), String(row.subject), String(row.excerpt));
      for (const due of index.expired(now)) {
        if (!index.readEntry(due.id)) continue;
        this.#eraseClaim(index, due);
      }
      this.#invalidate(index, null);
      index.set("resetMigratedThread", true);
    });
  }

  #eraseClaim(
    index: TaskMemoryIndex,
    item: TaskMemoryEntry,
    requested?: { pieces: string[]; excerpt: string },
  ) {
    if (item.scope) index.revokeShared(item.sourceId, true);
    index.deleteEntry(item.id);
    const lineage = new Set([item.sourceId]);
    const derivatives = new Set<string>();
    for (const source of lineage) {
      for (const predecessor of index.predecessors(source)) lineage.add(predecessor);
      for (const child of index.children(source)) derivatives.add(child);
      const original = index.getMessage(source);
      const segments =
        source === item.sourceId && requested
          ? requested.pieces
          : original
            ? statementLines(original.text)
            : [];
      const excerpts = new Set<string>();
      if (source === item.sourceId && requested) excerpts.add(requested.excerpt);
      if (source === item.sourceId && item.sourceExcerpt) excerpts.add(item.sourceExcerpt);
      for (const text of segments) {
        if (
          original &&
          candidates({ ...original, text }).some(
            (c) => c.subject === item.subject || (source === item.sourceId && c.text === item.text),
          )
        )
          excerpts.add(text);
      }
      const remaining = index.bySource(source);
      let permitted = "";
      if (excerpts.size && segments.some((text) => excerpts.has(text))) {
        const values = [...excerpts].flatMap((text) => {
          if (!declaredReference(text)) return [];
          const value = /(?:[“"]([^”"]+)[”"]|([\p{L}\p{N}][\p{L}\p{N}_./#-]*?))[.!]?$/u.exec(text);
          return value ? [scopeKey(value[1] ?? value[2])] : [];
        });
        permitted = segments
          .filter(
            (text) =>
              !excerpts.has(text) && !values.some((value) => scopeKey(text).includes(value)),
          )
          .join("\n");
      } else {
        const retained = new Set(
          remaining.flatMap((entry) =>
            entry.sourceExcerpt
              ? [entry.sourceExcerpt]
              : segments.filter(
                  (text) =>
                    original &&
                    candidates({ ...original, text }).some((c) => c.text === entry.text),
                ),
          ),
        );
        permitted = segments.filter((text) => retained.has(text)).join("\n");
      }
      for (const sibling of remaining) {
        if (!permitted || (sibling.sourceExcerpt && !permitted.includes(sibling.sourceExcerpt))) {
          if (sibling.scope) index.revokeShared(sibling.sourceId, true);
          index.deleteEntry(sibling.id);
        }
      }
      if (permitted) index.restrictSource(source, permitted);
      else index.redact(source, REMOVED_SOURCE_TEXT);
    }
    for (const child of derivatives) {
      if (lineage.has(child)) continue;
      for (const linked of index.children(child)) derivatives.add(linked);
      for (const derivative of index.bySource(child)) index.deleteEntry(derivative.id);
      index.redact(child, REMOVED_SOURCE_TEXT);
    }
    index.set("hasErasures", true);
    index.pendingScrub();
    this.#withdraw(index, [...lineage, ...derivatives], "erase");
  }

  nextRetention(id: string) {
    const index = this.#open(id);
    return index.get("pendingErase", false) ? new Date().toISOString() : index.nextDeadline();
  }

  #scopeEntries(index: TaskMemoryIndex, query: string, inspecting = false) {
    const shared = index.shared();
    const named = mentionedProjects(
      query,
      shared.flatMap((reference) => (reference.project ? [reference.project] : [])),
    );
    const explicit = projectScope(query);
    if (explicit) {
      const key = scopeKey(explicit);
      if (![...named].some((name) => name.startsWith(key + " "))) {
        for (const name of named)
          if (
            key.startsWith(name + " ") &&
            !mentionedProjects(query.replace(explicit, ""), [name]).size
          )
            named.delete(name);
        named.add(key);
      }
    }
    if (!named.size && !explicit) {
      const active = index.get<string | null>("activeProject", null);
      if (active) named.add(active);
    }
    const asksFormat =
      /\b(?:relat[óo]rios?|informes?|resumos?|formato|preferências?|prefiro|escrev[ae]|redija|prepare|apresente|formate)\b/iu.test(
        query,
      );
    const result: TaskMemoryEntry[] = [];
    if (!index.get("enabled", true)) return result;
    for (const pointer of shared) {
      if (pointer.subject.startsWith("encerramento:") && !inspecting && !asksProjectClosure(query))
        continue;
      if (
        pointer.project &&
        !named.has(pointer.project) &&
        !(
          inspecting &&
          pointer.subject.startsWith("encerramento:") &&
          index.hasReferencedSource(pointer.source)
        )
      )
        continue;
      if (pointer.subject.startsWith("preferencia-") && !/\bpreferências?\b/iu.test(query)) {
        const topic = pointer.subject.split(":")[0].slice("preferencia-".length);
        if (topic === "formato" ? !asksFormat : !memoryTerms(query).has(topic)) continue;
      }
      const owner = pointer.owner === index.owner?.id ? index : this.#open(pointer.owner);
      if (!owner.get("enabled", true)) continue;
      const item = owner.readEntry(pointer.entry);
      if (item) result.push(item);
    }
    const local = new Set(
      result
        .filter((e) => e.kind === "preference" && e.project)
        .map((e) => e.subject.split(":")[0]),
    );
    return result.filter((e) => e.scope !== "personal" || !local.has(e.subject.split(":")[0]));
  }

  #view(index: TaskMemoryIndex): TaskMemoryView {
    const shared = new Set(index.shared().map((e) => e.entry));
    return {
      enabled: index.get("enabled", true),
      entries: index.entries().filter((e) => !e.scope || shared.has(e.id)),
    };
  }
  close() {
    this.strategies?.close();
    for (const index of this.#loaded.values()) index.db.close();
    this.#loaded.clear();
  }
  async inspect(id: string) {
    const index = this.#open(id);
    return {
      ...this.#view(index),
      sharedReferences: this.#scopeEntries(index, "preferências", true)
        .filter((entry) => !index.readEntry(entry.id))
        .map((entry) => ({
          sourceId: entry.sourceId,
          text: entry.sourceExcerpt ?? entry.text,
          retainUntil: entry.retainUntil,
        })),
    };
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
    if (!index.getMessage(messageId)) {
      const shared = this.#scopeEntries(index, "preferências", true).find(
        (item) => item.sourceId === messageId,
      );
      if (shared) return shared.sourceExcerpt ?? shared.text;
    }
    const claims = index.bySource(messageId);
    if (claims.some((entry) => entry.scope)) {
      const active = new Set(index.shared().map((pointer) => pointer.entry));
      const permitted = claims.filter((entry) => !entry.scope || active.has(entry.id));
      if (permitted.length !== claims.length)
        return permitted.map((entry) => entry.sourceExcerpt ?? entry.text).join("\n") || null;
    }
    const blocked = index.isBlocked(messageId);
    if (blocked?.erased) return null;
    if (index.excerpt(messageId)) return index.getMessage(messageId)?.text ?? null;
    if (this.strategies && !index.get("enabled", true) && !blocked)
      return index.getMessage(messageId)?.text ?? original ?? null;
    const boundary = index.get("contextStart", 0);
    if (!blocked && (!boundary || index.indexOf(messageId) > boundary))
      return original || index.getMessage(messageId)?.text || null;
    const originalMessage = index.getMessage(messageId);
    if (
      !blocked &&
      index.get("enabled", true) &&
      index.indexOf(messageId) > index.get("privacyFloor", 0) &&
      originalMessage &&
      candidates(originalMessage).length === 0
    )
      return originalMessage.text;
    return index.get("enabled", true)
      ? index
          .bySource(messageId)
          .map((e) => e.sourceExcerpt ?? e.text)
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
    index.transaction(() => {
      for (const item of index.entries())
        if (item.scope) {
          index.revokeShared(item.sourceId, true);
          index.deleteEntry(item.id);
        }
    });
    this.#withdraw(
      index,
      index.db
        .prepare("SELECT source FROM strategy_sources")
        .all()
        .map((r) => String(r.source)),
      "delete",
    );
    index.db.close();
    this.#loaded.delete(id);
    const path = join(this.#directory, id + ".sqlite");
    unlinkSync(path);
  }
  async pendingErasure(id: string) {
    const index = this.#open(id);
    return index.get("pendingErase", false)
      ? [...new Set([...index.erased(), ...index.excerptIds()])]
      : [];
  }
  erasureVersion(id: string) {
    return this.#open(id).get("erasureVersion", 0);
  }
  async markErasureApplied(id: string, applied: string[], version?: number) {
    const index = this.#open(id);
    if (
      index.get("pendingErase", false) &&
      (version === undefined || index.get("erasureVersion", 0) === version) &&
      [...index.erased(), ...index.excerptIds()].every((source) => applied.includes(source))
    )
      index.set("pendingErase", false);
  }
  redact(id: string, messages: Pick<ConversationMessage, "id" | "text">[]) {
    const index = this.#loaded.get(id);
    if (index) this.#expire(index);
    if (!index?.get("hasErasures", false) && !index?.get("imported", false)) return;
    const erased = new Set(index.erased());
    const excerpts = new Set(index.excerptIds());
    for (const msg of messages) {
      if (erased.has(msg.id)) msg.text = REMOVED_SOURCE_TEXT;
      else if (excerpts.has(msg.id))
        msg.text = index.getMessage(msg.id)?.text ?? REMOVED_SOURCE_TEXT;
    }
  }
  safePreview(id: string, fallback: string) {
    const index = this.#loaded.get(id);
    if (!index) return fallback;
    this.#expire(index);
    if (!index.get("pendingErase", false)) return fallback;
    return index.recent(0, "").at(-1)?.text.slice(0, 180) ?? "No messages yet";
  }
  async empty(id: string) {
    const index = this.#open(id);
    return !index.end && !index.get("invalidatedAt", null);
  }
  #invalidate(index: TaskMemoryIndex, thread: string | null) {
    index.set("memoryPolicyRevision", index.get("memoryPolicyRevision", 0) + 1);
    index.set("contextStart", index.end);
    index.set("invalidatedAt", new Date().toISOString());
    index.set("invalidThread", thread);
  }
  #retire(index: TaskMemoryIndex, previous: TaskMemoryEntry, thread: string | null) {
    const sources = new Set<string>();
    if (previous.scope) index.revokeShared(previous.sourceId, false);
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
    this.#withdraw(index, [...sources], "withdraw");
    return [...sources];
  }
  #matchesSupplier(index: TaskMemoryIndex, offer: TaskMemoryEntry, supplier: string) {
    const message = index.getMessage(offer.sourceId);
    const excerpt =
      offer.sourceExcerpt ??
      (message && candidates(message).find((c) => c.subject === offer.subject)?.sourceExcerpt);
    return matchesOfferSupplier(excerpt, supplier);
  }
  #put(
    index: TaskMemoryIndex,
    c: Candidate,
    msg: ConversationMessage,
    thread: string | null,
    parents: string[],
    at?: number,
  ) {
    if (msg.author === "system") return;
    if (c.project && c.subject.startsWith("encerramento:")) {
      index.closeProject(c.project);
      this.#invalidate(index, thread);
    }
    let relatesToSourceId: string | undefined;
    let relatesToOfferId: string | undefined;
    let previousDisposition: TaskMemoryEntry | undefined;
    if (c.subject.split(":")[0] === "vistoria") {
      const offers = index.offers(c.subject.split(":")[1], at);
      const grant = offers.length === 1 && index.disposition(offers[0]);
      if (!grant || !grant.authority?.inspection) return;
      c = { ...c, subject: "vistoria:" + grant.id };
    }
    if (c.subject.split(":")[0] === "compra" && msg.author === "user") {
      const offers = index.offers(c.subject.split(":")[1], at);
      if (
        offers.length === 1 &&
        (!c.authority?.supplier || this.#matchesSupplier(index, offers[0], c.authority.supplier))
      ) {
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
    const body = statementBody(msg);
    if (msg.author === "user") {
      const declaration = scopeStatement(statementLines(msg.text)[0] ?? "");
      const stated =
        declaration?.scope === "personal"
          ? undefined
          : (declaration?.project ?? projectScope(body));
      if (stated && index.get<string | null>("activeProject", null) !== scopeKey(stated)) {
        if (index.get("activeProject", null)) index.set("invalidThread", thread);
        index.set("activeProject", scopeKey(stated));
      }
    }
    if (msg.author === "user")
      retentionInstructions(index, body === msg.text ? msg : { ...msg, text: body });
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
          if (this.strategies) index.addMessage(msg, false);
          else this.#capture(index, msg, thread);
      }
    });
  }
  async capture(
    id: string,
    msg: ConversationMessage,
    thread: string | null,
    deliveryId?: string,
    target: MemoryTarget = {},
  ) {
    const request =
      msg.author === "user" &&
      sourceRetentionRequest(
        statementBody(msg),
        msg.createdAt,
        msg.replyToMessageId ?? undefined,
        msg.replyToMessageId ?? msg.id,
      );
    const index = this.#open(id);
    const policy = request ? this.#sourcePolicy(index, msg, request) : undefined;
    await this.#captureMessage(index, id, msg, thread, deliveryId, target);
    if (policy)
      return {
        ...policy,
        ...(request && request.hostOnly ? { hostOnly: true } : {}),
        receipt: this.#persistSourcePolicy(index, msg, policy),
      };
  }

  async #captureMessage(
    index: TaskMemoryIndex,
    id: string,
    msg: ConversationMessage,
    thread: string | null,
    deliveryId: string | undefined,
    target: MemoryTarget,
  ) {
    if (!this.strategies) {
      index.transaction(() => this.#capture(index, msg, thread, deliveryId));
      return;
    }
    const state = this.readStrategy(id, target);
    const bound = index.db
      .prepare("SELECT strategy,revision FROM strategy_turns WHERE delivery=?")
      .get(deliveryId ?? msg.id);
    const current =
      !bound || (bound.strategy === state.selected && bound.revision === state.revision);
    const requested =
      current &&
      state.effective &&
      state.effective !== "native" &&
      msg.author === "user" &&
      rememberedStatement(msg.text, msg.id) !== undefined;
    if (requested)
      index.db
        .prepare("INSERT OR IGNORE INTO pending_strategy_capture VALUES(?,?,?)")
        .run(msg.id, state.effective!, state.revision);
    if (state.effective === "openbot" && current) {
      index.transaction(() => {
        if (!index.getMessage(msg.id)) this.#observeSourcePolicy(index, msg, false);
        try {
          this.#capture(index, msg, thread, deliveryId);
        } catch (error) {
          if (requested)
            throw new Error(
              "Memory save pending. The original request will be retried when the conversation reopens.",
              { cause: error },
            );
          throw error;
        }
        if (requested)
          index.db.prepare("DELETE FROM pending_strategy_capture WHERE source=?").run(msg.id);
      });
      return;
    }
    const engine = state.effective && current ? this.strategies.engine(state.effective) : undefined;
    const capture = index.transaction(() => {
      if (msg.author === "system" || index.isBlocked(msg.id)) return false;
      const added = index.addMessage(msg, false);
      if (added) {
        if (deliveryId) {
          index.depend(deliveryId, msg.id);
          for (const source of index.selected(deliveryId)) index.depend(source, msg.id);
          index.select(deliveryId, []);
        }
        if (msg.replyToMessageId) index.depend(msg.replyToMessageId, msg.id);
        if (msg.author === "user") {
          this.#observeSourcePolicy(index, msg, Boolean(engine));
          this.#withdrawPausedClaims(index, msg, thread);
        }
      }
      if (!engine) return false;
      if (added)
        index.db
          .prepare("INSERT OR IGNORE INTO strategy_sources VALUES(?,?,?,0)")
          .run(msg.id, engine.id, state.revision);
      const row = index.db.prepare("SELECT * FROM strategy_sources WHERE source=?").get(msg.id);
      return row?.strategy === engine.id && row.revision === state.revision && !row.captured;
    });
    if (!capture || !engine?.capture) return;
    const input = this.#turn(index, id, engine.id, msg.id, msg.text, 8192, target);
    try {
      await engine.capture({ ...input, message: msg });
    } catch (error) {
      if (requested)
        throw new Error(
          "Memory save pending. The original request will be retried when the conversation reopens.",
          { cause: error },
        );
      throw error;
    }
    if (input.isCurrent())
      index.transaction(() => {
        index.db.prepare("UPDATE strategy_sources SET captured=1 WHERE source=?").run(msg.id);
        if (requested)
          index.db.prepare("DELETE FROM pending_strategy_capture WHERE source=?").run(msg.id);
      });
  }

  async retryPendingCaptures(
    id: string,
    thread: string | null,
    target: MemoryTarget,
    original: (source: string) => ConversationMessage | undefined,
  ) {
    const state = this.readStrategy(id, target);
    if (!state.effective || state.effective === "native") return;
    const index = this.#open(id);
    for (const row of index.db
      .prepare(
        "SELECT source FROM pending_strategy_capture WHERE strategy=? AND revision=? ORDER BY rowid",
      )
      .all(state.effective, state.revision)) {
      const source = String(row.source);
      const msg = index.getMessage(source) ?? original(source);
      if (msg && !index.isBlocked(source)) await this.capture(id, msg, thread, undefined, target);
    }
  }

  #withdrawPausedClaims(index: TaskMemoryIndex, msg: ConversationMessage, thread: string | null) {
    if (!index.db.prepare("SELECT 1 FROM entries LIMIT 1").get()) return;
    for (const candidate of candidates(msg)) {
      if (candidate.project && candidate.subject.startsWith("encerramento:"))
        index.closeProject(candidate.project);
      const [kind, scope] = candidate.subject.split(":");
      const affected =
        kind === "compra"
          ? index.offers(scope).flatMap((offer) => {
              const grant = index.disposition(offer);
              return grant ? [grant] : [];
            })
          : [index.bySubject(candidate.subject)];
      for (const old of affected)
        if (old) {
          // The native session may itself contain the operator's correction.
          const previous = index.get<string | null>("invalidThread", null);
          this.#retire(index, old, thread);
          // This correction was just appended. The withdrawn records precede it;
          // an explicit reply can still cite its text without indexing a paused turn.
          index.set("contextStart", index.indexOf(msg.id) - 1);
          if (index.get("enrichedThread", null) !== thread) index.set("invalidThread", previous);
        }
    }
  }
  async change(id: string, change: TaskMemoryChange, thread: string | null) {
    const index = this.#open(id);
    if (change.action === "source-retention") {
      const original = index.getMessage(change.sourceId);
      const until = retentionDeadline(change.retainUntil);
      if (!original || original.author !== "user" || index.isBlocked(change.sourceId) || !until)
        throw Error("Esta fonte original não está disponível nesta conversa.");
      this.#persistSourcePolicy(
        index,
        { ...original, id: randomUUID(), createdAt: new Date().toISOString() },
        { source: original.id, segment: "*", deadline: until },
      );
      this.#expire(index);
      return this.#view(index);
    }
    if (this.strategies && change.action === "toggle") {
      this.setStrategy(id, change.enabled ? "openbot" : "native", thread);
      return this.#view(index);
    }
    return index.transaction(() => {
      if (
        this.strategies &&
        (change.action === "add" || change.action === "correct") &&
        !index.get("enabled", true)
      )
        throw new Error("Select OpenBot memory before saving an OpenBot note.");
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
        if (change.action === "retention" && old) {
          const until = retentionDeadline(change.retainUntil);
          index.setDeadline(old, until);
          if (until && until <= new Date().toISOString()) {
            this.#eraseClaim(index, old);
            this.#invalidate(index, thread);
          }
          return this.#view(index);
        }
        if (change.action === "retention")
          throw new Error("This memory entry is no longer current.");
        if (change.action === "consume-purchase") {
          const offer = old?.relatesToOfferId && index.readEntry(old.relatesToOfferId);
          if (
            (!this.strategies && !index.get("enabled", true)) ||
            !old ||
            old.author !== "user" ||
            !offer ||
            (offer.subject.includes(":") &&
              index.closedProjects().includes(offer.subject.split(":")[1])) ||
            index.disposition(offer)?.id !== old.id ||
            !old.authority
          )
            throw new Error("No current operator authorization for this offer.");
          const verdict = purchaseState(index, old, old.authority, Date.now());
          if (verdict.state !== "aprovada") throw new Error(verdict.reason);
          const sourceId = randomUUID();
          const createdAt = new Date().toISOString();
          const receipt =
            "Compra sintética registrada. " +
            (offer.sourceExcerpt ?? offer.text.replace(pendingOfferText, "").trim()) +
            " Recibo " +
            sourceId +
            ".";
          index.addMessage({
            id: sourceId,
            author: "user",
            source: "user",
            text: receipt,
            createdAt,
            status: "completed",
            itemType: "local-purchase-receipt",
          });
          index.addEntry({
            id: randomUUID(),
            sourceId,
            author: "user",
            subject: "recibo-compra:" + old.id,
            kind: "observation",
            text: receipt,
            project: offer.subject.includes(":") ? offer.subject.split(":")[1] : undefined,
          });
          // Keep the spent marker independent of the receipt's retention period.
          index.set("spent:" + old.id, true);
          this.#invalidatePurchaseClaims(index, old, thread);
          return this.#view(index);
        }
        if (change.action === "forget" && change.eraseOriginal && old) {
          this.#eraseClaim(index, old);
          this.#invalidate(index, thread);
          return this.#view(index);
        }
        // Independent operator messages before this edit remain searchable, including ordinary prose.
        const previousSourceIds = old ? this.#retire(index, old, thread) : [];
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
            scope: old?.scope,
            project: old?.project,
            retainUntil: old?.retainUntil,
            sourceExcerpt: change.text,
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
    sourceSelectionEnabled = false,
    suppliedResearch?: {
      urls: readonly string[];
      text: string;
      findings?: readonly { quote: string }[];
    },
    operatorRequest = true,
    target: MemoryTarget = {},
  ) {
    if (this.strategies) {
      const state = this.readStrategy(id, target);
      if (!state.effective)
        throw new Error(state.choices.find((item) => item.id === state.selected)?.reason);
      if (state.effective !== "openbot") {
        const empty = {
          text: "",
          selectedSourceIds: [] as string[],
          sources: undefined,
          canonicalGaps: undefined,
          canonicalLookup: false,
          allowExplanation: false,
          factualPurchase: undefined,
        };
        const engine = this.strategies.engine(state.effective);
        if (!engine) return empty;
        const index = this.#open(id);
        const turn = this.#turn(index, id, engine.id, currentMessageId, query, budget, target);
        const contribution = await engine.prepare(turn);
        if (
          !turn.isCurrent() ||
          turn.readSources(contribution.sourceIds).size !== new Set(contribution.sourceIds).size
        )
          throw new Error("The memory selection or source policy changed.");
        if (Buffer.byteLength(contribution.text) > budget)
          throw new Error("The selected memory strategy exceeds the available context budget.");
        if (currentMessageId && index.indexOf(currentMessageId))
          index.transaction(() => index.select(currentMessageId, contribution.sourceIds));
        return { ...empty, text: contribution.text, selectedSourceIds: contribution.sourceIds };
      }
    }
    // An internal lookup schema cannot publish extra keys requested by the operator.
    const allowSourceSelection = sourceSelectionEnabled && !requestsCustomJson(query);
    const index = this.#open(id);
    const scoped =
      operatorRequest && !isSelfContainedRequest(query) ? this.#scopeEntries(index, query) : [];
    const activeEntries = new Set(scoped.map((entry) => entry.id));
    const activeSources = new Set(scoped.map((entry) => entry.sourceId));
    const usesOtherScope = (source: string) =>
      index.scopedAncestors(source).some((parent) => !activeSources.has(parent));
    const closed = new Set(index.closedProjects());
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
      const asksNow = /\b(?:posso|podemos|pode) comprar\b/iu.test(query);
      const asksBought =
        /^(?:o que (?:já )?foi comprad[oa]|quais compras foram (?:feitas|realizadas)|qual (?:foi )?o recibo (?:da|de) compra)\b/iu.test(
          query.trim(),
        );
      const asksPurchaseFact =
        allowSourceSelection &&
        !historicalQuery &&
        !writingRequested &&
        !reasoningRequested &&
        (!explicitReply || Boolean(suppliedResearch)) &&
        (asksNow || purchaseTopic.test(query)) &&
        (asksNow ||
          /\b(?:situação|estado|status|aval|pendente[s]?|aprova[\p{L}]*|autoriz[\p{L}]*|aprovo|recus[\p{L}]*|approval|approved|authorized|pending)\b/iu.test(
            query,
          )) &&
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
        const matches = [...index.search(expression), ...scoped];
        if (asksNow || asksPurchaseFact)
          matches.push(...index.offers(projectScope(query)?.toLocaleLowerCase("pt-BR")));
        // Full message IDs are authoritative references even if their segments are numeric or
        // the lexical search puts a different passage first.
        const ids: string[] = query.match(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/giu) ?? [];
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
        const mentioned = mentionedProjects(query, [
          ...scopes,
          ...entries.flatMap((e) => (e.project ? [e.project] : [])),
        ]);
        const explicitProject = projectScope(query);
        if (explicitProject && !mentioned.size) mentioned.add(scopeKey(explicitProject));
        if (mentioned.size) {
          const allowed = mentioned;
          const otherEntries = new Set(
            entries
              .filter(
                (e) =>
                  e.subject.includes(":") &&
                  e.scope !== "personal" &&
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
          const questionTerms = new Set(
            searchTerms(query.split(/\bresponda\b|\breturn (?:only |a )?json/iu)[0]),
          );
          for (let i = relevant.length - 1; i >= 0; i--) {
            const other = projectScope(relevant[i].text);
            const msg = relevant[i];
            if (permitted.has(msg.id) || ids.includes(msg.id) || historicalQuery) continue;
            if (other) {
              if (!allowed.has(scopeKey(other))) relevant.splice(i, 1);
            } else if (!mentionedProjects(msg.text, allowed).size) {
              // A generic noun or a repeated instruction is insufficient to attach unrelated
              // prose to a named project's facts. Keep multi-term corroboration from the chat.
              const shared = new Set(
                searchTerms(msg.text).filter((term) => questionTerms.has(term)),
              );
              if (shared.size < 2) relevant.splice(i, 1);
            }
          }
        }
        if (continuation) history.push(...index.recent(boundary, currentMessageId));
        for (const msg of relevant.reverse()) {
          if (!history.some((m) => m.id === msg.id)) history.push(msg);
        }
      }
      if (
        asksBought &&
        allowSourceSelection &&
        !explicitReply &&
        !writingRequested &&
        !reasoningRequested
      ) {
        const scope = projectScope(query);
        const receipts = enabled ? index.purchaseReceipts(scope ? scopeKey(scope) : undefined) : [];
        const sources: MemorySource[] = [];
        let receiptBytes = 0;
        for (const receipt of receipts) {
          receiptBytes += Buffer.byteLength(receipt.text) + 1;
          if (receiptBytes > budget)
            throw new Error(
              "The retained purchase receipts exceed the context budget. Narrow the question to one project.",
            );
          sources.push({
            key: "r" + (sources.length + 1),
            id: receipt.sourceId,
            text: receipt.text,
            label: "Recibo local",
          });
        }
        const selectedSourceIds = sources.map((s) => s.id);
        if (currentMessageId && index.indexOf(currentMessageId))
          index.select(currentMessageId, selectedSourceIds);
        return {
          selectedSourceIds,
          text: sources.map((s) => s.text).join("\n"),
          sources,
          allowExplanation: false,
          canonicalLookup: true,
          canonicalGaps: undefined,
          factualPurchase: {
            receipts: sources.map((s) => s.key),
            fields: undefined,
            state: null,
            ceilings: [],
            offers: [],
            dispositions: [],
            asksCeiling: false,
            asksSigner: false,
          } as FactualPurchase,
        };
      }
      const inspectionEvidence = new Map<string, string>();
      const projectedStates = new Map<string, FactualPurchase["state"]>();
      entries = entries.map((entry) => {
        if (!entry.relatesToSourceId || entry.author !== "user") return entry;
        const original = index.getMessage(entry.sourceId);
        const terms =
          entry.authority ??
          (original &&
            purchaseTerms(
              withoutProjectPrefix(entry.text),
              original.createdAt,
              projectScope(entry.text),
            ));
        if (!terms) return entry;
        const verdict = purchaseState(index, entry, terms, Date.now());
        projectedStates.set(entry.id, verdict.state);
        if (verdict.proof) inspectionEvidence.set(entry.id, verdict.proof.sourceId);
        return verdict.reason
          ? {
              ...entry,
              text: verdict.reason + (verdict.proof ? " [" + verdict.proof.sourceId + "]" : ""),
            }
          : entry;
      });
      entries = entries.filter(
        (entry) =>
          (entry.subject.startsWith("encerramento:") && activeEntries.has(entry.id)) ||
          ((!entry.scope || activeEntries.has(entry.id)) &&
            (entry.author === "user" || !usesOtherScope(entry.sourceId)) &&
            !(entry.project && closed.has(entry.project)) &&
            !(
              closed.size &&
              entry.relatesToOfferId &&
              closed.has(index.readEntry(entry.relatesToOfferId)?.subject.split(":")[1] ?? "")
            ) &&
            !(entry.subject.includes(":") && closed.has(entry.subject.split(":")[1]))),
      );
      for (let pos = history.length - 1; pos >= 0; pos--) {
        const message = history[pos];
        const project = projectScope(message.text);
        if (
          (project && closed.has(scopeKey(project))) ||
          (message.author !== "user" && usesOtherScope(message.id)) ||
          index.bySource(message.id).some((e) => e.scope && !activeEntries.has(e.id))
        )
          history.splice(pos, 1);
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
      const citations = suppliedResearch?.findings?.length
        ? researchPassages(suppliedResearch.findings)
        : undefined;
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
        // Retain the source text for publication. Only the model's copy points to
        // a passage already supplied with this turn's research.
        const visible = citations ? { ...value, text: citations.refer(value.text) } : value;
        let line = purchase
          ? JSON.stringify(visible)
          : JSON.stringify({ ...visible, reais: amountsInReais(visible.text) });
        if (Buffer.byteLength(line) + 1 > available) line = JSON.stringify(visible);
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
      // A mixed lookup can have one live claim and one expired claim from the very same message.
      const asksBoth =
        allowSourceSelection &&
        !explicitReply &&
        !historicalQuery &&
        /^(?:(?:qual|quais|informe|diga|mostre|recupere|relembre)\b|o teto\b)/iu.test(
          query.trim(),
        ) &&
        /\b(?:teto|limite|orçamento)\b/iu.test(query) &&
        /\b(?:marcador|identificador|código)\b/iu.test(query) &&
        query
          .toLowerCase()
          .replace(/[?!.,]/gu, " ")
          .split(/\s+/u)
          .filter(Boolean)
          .every((word) =>
            /^(?:qual|quais|é|são|era|eram|foi|foram|o|a|os|as|e|do|da|de|nosso|meu|projeto|atual|vigente|temporário|teto|limite|orçamento|marcador|identificador|código|informe|diga|mostre|recupere|relembre|fonte|origem|com|cite|mensagem)$/u.test(
              word,
            ),
          );
      const mixed = asksBoth
        ? current.filter(
            (entry) =>
              entry.author === "user" &&
              (entry.subject.split(":")[0] === "teto" ||
                /^reference-(?:marcador|identificador|código)\b/u.test(entry.subject)),
          )
        : undefined;
      const missing = mixed
        ? [
            ...(!mixed.some((entry) => entry.subject.split(":")[0] === "teto")
              ? ["Teto indisponível."]
              : []),
            ...(!mixed.some((entry) => entry.subject.startsWith("reference-"))
              ? ["Marcador indisponível."]
              : []),
          ]
        : undefined;
      const canonicalRecords =
        mixed ??
        (allowSourceSelection && !explicitReply && !historicalQuery
          ? referenceRecords?.length === 1
            ? referenceRecords
            : purchaseLookupRecords(query, current, requiredStates, dispositions.length > 0)
          : undefined);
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
      const requestedProject =
        enabled && operatorRequest && needsConversation && !explicitReply
          ? requestedDecisionSources(query, closed)
          : undefined;
      const decisionSources = requestedProject
        ? recordedDecisionSources(index, requestedProject, currentMessageId)
        : [];
      const sourceAuthors = selectSources
        ? new Map([
            ...history.map((m) => [m.id, m.author] as const),
            ...decisionSources.map((m) => [m.id, m.author] as const),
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
      for (const source of decisionSources) {
        const family = source.topic === "supplier" ? "fornecedor" : "teto";
        if (
          current.some(
            (item) => item.sourceId === source.id && item.subject.split(":")[0] === family,
          )
        )
          continue;
        include({
          recent: source.id,
          author: source.author,
          text: source.text,
          evidence: "Recorded operator statement. No authority to act.",
        });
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
        const proofId = inspectionEvidence.get(entry.id);
        if (proofId && selectedIds.has(entry.sourceId)) selectedIds.add(proofId);
        if (key && asksPurchaseFact) selectedEntryKeys.set(entry.id, key);
      }
      const excluded = new Set([
        currentMessageId,
        ...current.map((entry) => entry.sourceId),
        ...decisionSources.map((m) => m.id),
      ]);
      let selected = 0;
      for (
        let position = history.length - 1;
        !purchaseReport && !lookupRecords && position >= 0 && selected < 8;
        position--
      ) {
        const message = history[position];
        if (excluded.has(message.id)) continue;
        if (requestedProject && !historicalQuery) {
          const names = namedDecisionSubjects(message.text);
          if (message.author !== "user" || (names.size && !names.has(requestedProject.project)))
            continue;
        }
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
          fields = purchaseFields.filter((field) => names.has(field));
          if (!/\bcampos?\b/iu.test(query)) {
            if (asksCeiling && !fields.includes("teto")) fields.push("teto");
            if (asksSigner && !fields.includes("signatario")) fields.push("signatario");
            if (!fields.includes("compra")) fields.push("compra");
          }
        }
        const signers: { key: string; name: string }[] = [];
        let hasPending = false;
        const outcomes: FactualPurchase["state"][] = [];
        for (const entry of current) {
          const key = selectedEntryKeys.get(entry.id);
          if (
            key &&
            asksSigner &&
            entry.author === "user" &&
            entry.subject.split(":")[0] === "signatario"
          ) {
            const scope = entry.subject.split(":")[1];
            const name = contractSigner(withoutProjectPrefix(entry.text));
            if (
              name &&
              (!namedProject || scope === scopeKey(projectScope(query) ?? "")) &&
              index.offers(scope).length <= 1
            )
              signers.push({ key, name });
          }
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
              outcomes.push(
                projectedStates.get(entry.id) ??
                  purchaseDisposition(withoutProjectPrefix(entry.text)) ??
                  null,
              );
            }
          } else if (record.kind === "offer") {
            offers.push(key);
            if (requiredStates.has(entry.id) && !superseded.has(entry.id)) hasPending = true;
          }
        }
        if (!hasPending || dispositions.length || fields?.length || asksSigner || asksNow)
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
            signer: signers.length === 1 ? signers[0] : undefined,
          };
      }
      return {
        factualPurchase,
        canonicalGaps: missing,
        selectedSourceIds: [...selectedIds],
        text: lines.length ? header + lines.join("\n") : "",
        sources: selectSources ? sources : undefined,
        allowExplanation,
        canonicalLookup: Boolean(canonicalRecords && sources.length === canonicalRecords.length),
      };
    });
  }
}
