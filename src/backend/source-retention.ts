import { createHash } from "node:crypto";
import { parseMemoryInstant } from "../shared/task-memory";

export const segmentDigest = (text: string) =>
  createHash("sha256").update(text.trim()).digest("hex");
const retentionVerb =
  /^(?:(?:por favor|depois(?: da validade| desse prazo)?)[, ]*\s*)?(?:retenha|guarde|mantenha|conserve|apague|remova|esqueça|descarte|exclua|elimine|retenção|guarda)\b/iu;
const deadline =
  /\b(?:até|expira(?:rá)?(?:\s+em)?|vence(?:rá)?(?:\s+em)?|validade\s+(?:termina\s+em|até)|(?:apague|remova|descarte|esqueça|exclua|elimine)\b.{0,80}?\s(?:em|às|no dia))\s*:?\s*/iu;
const temporary =
  /\b(?:marcador|código|identificador|selo|referência|dado|chave|token|teto|limite|orçamento)\b/iu;
const entireSource = /\b(?:esta|essa|a)\s+(?:mensagem|fonte|declaração)\b/iu;
const invalidDeadline =
  "O prazo de guarda não foi registrado. Informe a data, a hora e o fuso, por exemplo 2030-09-24T17:00:00-03:00.";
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

function instant(text: string) {
  if (/\b(?:ou|talvez|aproximadamente)\b/iu.test(text)) return;
  const iso =
    /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)(?=$|[\s.,;!])/iu.exec(
      text,
    )?.[0];
  if (iso) return parseMemoryInstant(iso.replace(" ", "T"));
  const day =
    /^(\d{1,2})\s+de\s+(\p{L}+)\s+de\s+(\d{4})\s+(?:às\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(?:UTC|GMT)([+-]\d\d:\d\d)?(?=$|[\s.,;!])/iu.exec(
      text,
    );
  if (!day) return;
  const month = months.indexOf(day[2].toLocaleLowerCase("pt-BR")) + 1;
  if (!month) return;
  return parseMemoryInstant(
    `${day[3]}-${String(month).padStart(2, "0")}-${day[1].padStart(2, "0")}T${day[4].padStart(2, "0")}:${day[5]}:${day[6] ?? "00"}${day[7] ?? "Z"}`,
  );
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
export function sourceRetentionRequest(raw: string, createdAt: string) {
  const lines = operatorRetentionSegments(raw);
  const commands = lines.filter(
    (line) =>
      retentionVerb.test(line) &&
      !/\b(?:não|nunca|talvez|se|caso)\b/iu.test(line) &&
      !line.endsWith("?"),
  );
  const declared = lines.filter(
    (line) =>
      /^(?:(?:o|a|este|esta|esse|essa|meu|minha)\s+)?(?:marcador|código|selo|identificador|token|referência|dado|chave)\b/iu.test(
        line,
      ) &&
      /\b(?:temporári[oa]|validade|expira|vence|só vale|somente vale|válid[oa])\b/iu.test(line) &&
      !/\b(?:oferta|proposta|compra|contrato|segundo|talvez|não|caso)\b/iu.test(line) &&
      !line.endsWith("?"),
  );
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
  if (timed.length > 1) throw Error("Informe um prazo de guarda por solicitação.");
  const localEnd = endOfLocalDay(timed[0]);
  const value = localEnd ?? instant(timed[0]);
  if (value === undefined) throw Error(invalidDeadline);
  return {
    deadline: new Date(value).toISOString(),
    noun,
    whole,
    commands,
    calendarZone:
      localEnd === undefined ? undefined : Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export type SourceRetentionRequest = NonNullable<ReturnType<typeof sourceRetentionRequest>>;
