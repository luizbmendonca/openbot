import { createHash } from "node:crypto";
import { parseMemoryInstant } from "../shared/task-memory";

export const segmentDigest = (text: string) =>
  createHash("sha256").update(text.trim()).digest("hex");
const retentionVerb =
  /^(?:(?:por favor|depois(?: da validade| desse prazo)?)[, ]*\s*)?(?:retenha|guarde|mantenha|conserve|apague|remova|esqueça|descarte|exclua|elimine|retenção|guarda)\b/iu;
// A first-person request or an imperative changes retention only when a human source is selected.
const configureRetention =
  /^(?:por favor[, ]+)?(?:(?:eu )?(?:quero|preciso|desejo|gostaria de) (?:definir|configurar|alterar|ajustar)|defina|configure|altere|ajuste) (?:(?:[oa]|um|uma) )?(?:prazo de )?(?:retenção|guarda)\b/iu;
const repliedSource =
  /^(?:desta|dessa|da|(?:de|para) (?:esta|essa)) (?:mensagem|fonte|declaração)(?: original)?\b/iu;
const deadline =
  /\b(?:até|expira(?:rá)?(?:\s+em)?|vence(?:rá)?(?:\s+em)?|validade\s+(?:termina\s+em|até)|(?:apague|remova|descarte|esqueça|exclua|elimine)\b.{0,80}?\s(?:em|às|no dia))\s*:?\s*/iu;
const temporary =
  /\b(?:marcador|código|identificador|selo|referência|dado|chave|token|teto|limite|orçamento)\b/iu;
const entireSource = /\b(?:esta|essa|a)\s+(?:mensagem|fonte|declaração)\b/iu;
const invalidDeadline =
  "Informe a data, a hora e o fuso para o prazo de guarda, por exemplo 2030-09-24T17:00:00-03:00.";

export function retentionRefusal(detail: string, sourceId?: string) {
  return Error(`Prazo não registrado. ${sourceId ? `Fonte [${sourceId}]. ` : ""}${detail}`);
}
const months = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

// End of a local calendar day is the next midnight, even on a 23- or 25-hour day.
function endOfLocalDay(text: string) {
  const end = /(?:o )?(?:fim|final)(?: do dia)?/iu;
  if (!end.test(text)) return;
  const date = text
    .replace(end, "")
    .replace(/^(?:\s*de\s+|\s+)/iu, "")
    .replace(/(?:\s*[,()]?\s*(?:no (?:horário|fuso) local|inclusive)\s*\)?|[.!,()\s])+$/iu, "")
    .trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  const named = /^(\d{1,2}) de (\p{L}+) de (\d{4})$/iu.exec(date);
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(date);
  const year = Number(iso?.[1] ?? named?.[3] ?? numeric?.[3]);
  const month = named
    ? 1 + months.indexOf(named[2].toLocaleLowerCase("pt-BR"))
    : Number(iso?.[2] ?? numeric?.[2]);
  const day = Number(iso?.[3] ?? named?.[1] ?? numeric?.[1]);
  const noon = new Date(year, month - 1, day, 12);
  if (noon.getFullYear() !== year || noon.getMonth() !== month - 1 || noon.getDate() !== day)
    return;
  return new Date(year, month - 1, day + 1).getTime();
}

function instant(text: string, exact = false) {
  const complete = (matched: string) => !exact || /^[.!,\s]*$/u.test(text.slice(matched.length));
  if (/\b(?:ou|talvez|aproximadamente)\b/iu.test(text)) return;
  const iso =
    /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)(?=$|[\s.,;!])/iu.exec(
      text,
    )?.[0];
  if (iso && complete(iso)) return parseMemoryInstant(iso.replace(" ", "T"));
  const day =
    /^(\d{1,2})\s+de\s+(\p{L}+)\s+de\s+(\d{4})\s+(?:às\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(?:UTC|GMT)([+-]\d\d:\d\d)?(?=$|[\s.,;!])/iu.exec(
      text,
    );
  if (!day || !complete(day[0])) return;
  const month = months.indexOf(day[2].toLocaleLowerCase("pt-BR")) + 1;
  if (!month) return;
  return parseMemoryInstant(
    `${day[3]}-${String(month).padStart(2, "0")}-${day[1].padStart(2, "0")}T${day[4].padStart(2, "0")}:${day[5]}:${day[6] ?? "00"}${day[7] ?? "Z"}`,
  );
}

function resolveDeadline(date: string, sourceId?: string, exact = false) {
  const localEnd = endOfLocalDay(date);
  const value = localEnd ?? instant(date, exact);
  if (value === undefined) throw retentionRefusal(invalidDeadline, sourceId);
  return {
    deadline: new Date(value).toISOString(),
    calendarZone:
      localEnd === undefined ? undefined : Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

// The host schedules only an operator request to forget data. An offer's validity,
// quoted instructions and dates supplied by an assistant carry no retention authority.
export function retentionSegments(raw: string) {
  return raw
    .trim()
    .split(/(?<=[.!?])\s+|(?<=[.!?]["”])\s+|[;\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}
export function operatorRetentionSegments(raw: string) {
  const quotes = [
    ...raw.matchAll(/```[\s\S]*?(?:```|$)|“[^”]*(?:”|$)|"[^"]*(?:"|$)|(?:^|\n)[ \t]*>[^\n]*/gu),
  ];
  let cursor = 0;
  return retentionSegments(raw).filter((line) => {
    const at = raw.indexOf(line, cursor);
    cursor = at + line.length;
    return (
      !quotes.some((quote) => at >= quote.index && at < quote.index + quote[0].length) &&
      !/^(?:[>"“`]|(?:o |no )?documento\b|segundo\b|fornecedor\s+(?:disse|informou)|se\s|e se\s)/iu.test(
        line,
      )
    );
  });
}
export interface SourceRetentionRequest {
  deadline: string;
  calendarZone?: string;
  noun?: string;
  whole: boolean;
  commands: string[];
  hostOnly?: true;
}

function repliedRetentionSetting(
  line: string,
  sourceId: string,
  singleInstruction: boolean,
): SourceRetentionRequest | undefined {
  const action = configureRetention.exec(line.replace(/\s+/gu, " "));
  if (!action) return;
  const target = action.input.slice(action[0].length).trim();
  const whole = repliedSource.exec(target);
  const part = /^(?:do|da|de) (\p{L}+)(?: (?:desta|dessa) \p{L}+)?\b/iu.exec(target);
  const noun = part && temporary.test(part[1]) ? part[1] : undefined;
  if (part && !whole && !noun && !/ (?:desta|dessa) /iu.test(part[0])) return; // Another object's policy.
  const remainder = target.slice((whole ?? part)?.[0].length ?? 0).trim();
  const date = /^(?:até|para)\s*:?\s*(.+)$/iu.exec(remainder)?.[1];
  if ((!whole && !noun) || !singleInstruction || !date)
    throw retentionRefusal(
      "Indique o trecho ou a fonte inteira e o prazo de guarda numa só resposta. Para a fonte inteira, também é possível usar Source retention no menu da mensagem.",
      sourceId,
    );
  return {
    ...resolveDeadline(date, sourceId, true),
    whole: Boolean(whole),
    noun: whole ? undefined : noun,
    commands: [line],
    hostOnly: true,
  };
}

// Match the stated custody of a human source separately from the validity of an offer or permission.
function declaredRetention(line: string) {
  if (/["“”`]|\b(?:segundo|conforme|disse|afirmou|informou)\b/iu.test(line)) return;
  const custody =
    /^(?:(?:o )?prazo de |a )?(?:retenção|guarda)\s+(?:d[oa]|dest[ae]|dess[ae])\s+(.+)$/iu;
  const expires =
    /\s+(?:vence(?:rá)?|expira(?:rá)?|termina(?:rá)?|acaba(?:rá)?)(?=\s|[.:,!]|$)\s*/iu.exec(line);
  let when: string;
  let target: string;
  if (expires) {
    const left = line.slice(0, expires.index).trim();
    const right = line.slice(expires.index + expires[0].length).trim();
    const first = custody.exec(left);
    const last = custody.exec(right);
    if (first) {
      when = right;
      target = first[1];
    } else if (
      last &&
      /^(?:\d|(?:em|no|ao|às|até|amanhã|hoje|após|depois|na)(?=\s|,|$))/iu.test(left)
    ) {
      when = left.replace(/,$/u, "");
      target = last[1];
    } else return;
  } else {
    const front =
      /^até\s+(.+?)\s*,?\s+(?:guarde|retenha|conserve|mantenha)\s+(?:(?:[oa]|est[ae]|ess[ae])\s+)?(.+)$/iu.exec(
        line,
      );
    if (!front) return;
    when = front[1];
    target = front[2];
  }

  const label = target.replace(/[.!]+$/u, "").trim();
  const whole = /^(?:mensagem|fonte|declaração)(?: original)?$/iu.test(label);
  // Keep a qualifier such as "de passagem" in the lookup. Never broaden it to every code.
  if (!whole && temporary.exec(label)?.index !== 0) return;
  const date = when.replace(/^(?:em|às|no dia|no|ao|até)\s+/iu, "").trim();
  return { date, whole, noun: whole ? undefined : label, line };
}

export function sourceRetentionRequest(
  raw: string,
  createdAt: string,
  replyTo?: string,
  sourceId = replyTo,
): SourceRetentionRequest | undefined {
  const lines = operatorRetentionSegments(raw);
  const affirmed = lines.filter(
    (line) => !/\b(?:não|nunca|talvez|se|caso)\b/iu.test(line) && !line.endsWith("?"),
  );
  const commands = affirmed.filter((line) => retentionVerb.test(line));
  const declared = lines.filter(
    (line) =>
      /^(?:(?:o|a|este|esta|esse|essa|meu|minha)\s+)?(?:marcador|código|selo|identificador|token|referência|dado|chave)\b/iu.test(
        line,
      ) &&
      /\b(?:temporári[oa]|validade|expira|vence|só vale|somente vale|válid[oa])\b/iu.test(line) &&
      !/\b(?:oferta|proposta|compra|contrato|segundo|talvez|não|caso)\b/iu.test(line) &&
      !line.endsWith("?"),
  );
  const declarations = affirmed.map(declaredRetention).filter((item) => item !== undefined);
  if (declarations.length) {
    const [policy] = declarations;
    if (
      declarations.length > 1 ||
      [...commands, ...declared].some((line) => line !== policy.line && deadline.test(line))
    )
      throw retentionRefusal("Informe um prazo de guarda por solicitação.", sourceId);
    return {
      ...resolveDeadline(policy.date, sourceId, true),
      whole: policy.whole,
      noun: policy.noun,
      commands: [policy.line],
      ...(replyTo && retentionSegments(raw).length === 1 ? { hostOnly: true } : {}),
    };
  }
  if (replyTo) {
    for (const line of affirmed) {
      const setting = repliedRetentionSetting(
        line,
        replyTo,
        lines.length === 1 && retentionSegments(raw).length === 1,
      );
      if (setting) return setting;
    }
  }
  if (
    (!commands.length && !declared.length) ||
    (!temporary.test(raw) &&
      !entireSource.test(raw) &&
      !/\b(?:retenção|apague|descarte|remova)\b/iu.test(raw))
  )
    return;
  const noun =
    temporary.exec(commands.join(" "))?.[0] ??
    temporary.exec(declared.join(" "))?.[0] ??
    temporary.exec(lines.join(" "))?.[0];
  const whole = entireSource.test(commands.join(" "));
  if (
    commands.some((line) =>
      /^(?:apague|remova|esqueça|descarte|exclua|elimine)\s+(?:(?:esta|essa|a|o)\s+)?(?:mensagem|fonte|declaração|marcador|código|selo|referência|dado|token)(?:\s+agora)?[.!]?$/iu.test(
        line,
      ),
    )
  )
    return {
      deadline: new Date(createdAt).toISOString(),
      noun,
      whole,
      commands,
      calendarZone: undefined,
    };
  const timed = [...new Set([...commands, ...declared])].flatMap((line) => {
    const match = deadline.exec(line);
    return match ? [line.slice(match.index + match[0].length).trim()] : [];
  });
  if (!timed.length) return;
  if (timed.length > 1)
    throw retentionRefusal("Informe um prazo de guarda por solicitação.", replyTo);
  return { ...resolveDeadline(timed[0], replyTo), noun, whole, commands };
}
