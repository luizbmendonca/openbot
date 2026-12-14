import type { TaskMemoryEntry } from "../shared/task-memory";
import type { TaskMemoryIndex } from "./task-memory-index";

const inspectionProof =
  /^(?:(?:eu\s+)?(?:confirmo que |atesto que )?(?:a )?vistoria (?:foi |está )?(?:concluída|aprovada)|(?:eu )?(?:concluí|aprovei) a vistoria)[.!]?$/iu;
const withdrawal =
  /^(?:eu )?(?:revogo|revoguei|cancelo|cancelei) (?:a |esta |essa )?autorizaç[ãa]o(?: (?:de|da|desta|dessa|para (?:a|esta|essa)) (?:compra|aquisição|contratação|oferta|proposta))?[.!]?$/iu;
const permit =
  /^(?:(?:eu )?(?:aprovo|aprovei|autorizo|autorizei) (?:a |esta |essa |minha )?(?:compra|aquisição|contratação|oferta|proposta)|pode comprar (?:esta|essa|uma) unidade)\b/iu;
const weekdays = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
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

function deadline(raw: string, createdAt: string) {
  const day = new Date(createdAt);
  if (!Number.isFinite(day.getTime())) return;
  const weekday = weekdays.indexOf(raw.replace(/-feira$/u, ""));
  if (weekday >= 0) day.setDate(day.getDate() + ((weekday - day.getDay() + 7) % 7));
  else if (/^\d{4}-\d{2}-\d{2}T/iu.test(raw)) {
    const date = raw.slice(0, 10);
    const calendar = new Date(date + "T12:00:00Z");
    if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date)
      return;
    const instant = Date.parse(raw.toUpperCase());
    return Number.isFinite(instant) ? instant : undefined;
  } else {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(raw);
    const natural = /^(\d{1,2}) de (\p{L}+)(?: de (\d{4}))?$/iu.exec(raw);
    const year = iso ? Number(iso[1]) : Number(natural?.[3] ?? day.getFullYear());
    const month = iso ? Number(iso[2]) - 1 : months.indexOf(natural?.[2] ?? "");
    const date = Number(iso?.[3] ?? natural?.[1]);
    day.setFullYear(year, month, date);
    if (month < 0 || day.getDate() !== date || day.getMonth() !== month) return;
  }
  // Calendar dates include the full day in the desktop operator's local time zone.
  day.setHours(24, 0, 0, 0);
  return day.getTime();
}

function scopedPurchaseStatement(statement: string, project?: string) {
  let scoped = statement.toLocaleLowerCase("pt-BR");
  if (project) {
    const name = project.toLocaleLowerCase("pt-BR");
    for (const preposition of [" do projeto ", " no projeto ", " para o projeto "])
      scoped = scoped.replace(preposition + name, "").trim();
  }
  return scoped;
}

export function confirmsInspection(statement: string, project?: string) {
  return inspectionProof.test(scopedPurchaseStatement(statement, project));
}

export function purchaseTerms(
  statement: string,
  createdAt: string,
  project?: string,
): TaskMemoryEntry["authority"] {
  const scoped = scopedPurchaseStatement(statement, project);
  if (withdrawal.test(scoped)) return { revoked: true };
  if (!permit.test(scoped)) return;
  let tail = scoped.replace(permit, "").replace(/[.!]$/u, "").trim();
  if (/\b(?:se|caso|talvez|quando|desde que|segundo|somente se)\b/iu.test(tail)) return;
  const authority: NonNullable<TaskMemoryEntry["authority"]> = {};
  const condition = /(?:,?\s*(?:somente |apenas )?após (?:a )?vistoria)\b/iu;
  if (condition.test(tail)) {
    authority.inspection = true;
    tail = tail.replace(condition, "").trim();
  }
  const until =
    /\baté (\d{4}-\d{2}-\d{2}(?:t\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:z|[+-]\d{2}:\d{2}))?|\d{1,2} de \p{L}+(?: de \d{4})?|(?:domingo|segunda|terça|quarta|quinta|sexta|sábado)(?:-feira)?)(?:,? inclusive)?(?=$|[\s,.])/iu;
  const match = until.exec(tail);
  if (match) {
    authority.expires = deadline(match[1], createdAt);
    if (authority.expires === undefined) return { unsupported: true };
    tail = tail.replace(until, "").trim();
  }
  // Unrecognized qualifications never become unconditional executable authority.

  const supplier = /^desta proposta de ([\p{L}\d_-]+(?: [\p{L}\d_-]+)*)[\s,.]*$/iu.exec(tail);
  if (supplier) authority.supplier = supplier[1];
  else if (!/^[\s,.]*$/u.test(tail)) authority.unsupported = true;
  return authority;
}

// The project is a scope, not the identity of the vendor. Compare the explicit
// vendor on the grant to the seller in this particular original offer sentence.
export function matchesOfferSupplier(source: string | undefined, supplier: string) {
  if (!source) return false;
  const text = source
    .normalize("NFC")
    .toLocaleLowerCase("pt-BR")
    .replace(/\s+(?:para o|do|no) projeto\s+[^.,;!?]*/gu, "")
    .replace(/[.!]$/u, "")
    .trim();
  const priced = /r\$\s*\d[\d.,]*(?:\s*(?:milhões|milhão|mil))?/iu.exec(text);
  if (!priced) return false;
  const suffix = text.slice(priced.index + priced[0].length).trim();
  const prefix = text.slice(0, priced.index).trim();
  const afterPrice =
    /^d[aoe] (?:(?:empresa|firma|fornecedora?) )?([\p{L}\d_-]+(?: [\p{L}\d_-]+)*)$/u.exec(suffix);
  const beforePrice =
    /(?:proposta|oferta|cotação)\s+d[aoe]\s+(?:(?:empresa|firma|fornecedora?)\s+)?([\p{L}\d_-]+(?: [\p{L}\d_-]+)*?)\s+(?:de|por|a)$/u.exec(
      prefix,
    );
  const vendor = afterPrice?.[1] ?? beforePrice?.[1];
  return vendor === supplier.normalize("NFC").toLocaleLowerCase("pt-BR");
}

export function purchaseState(
  index: TaskMemoryIndex,
  grant: TaskMemoryEntry,
  terms: NonNullable<TaskMemoryEntry["authority"]>,
  now: number,
) {
  if (terms.revoked)
    return { state: "recusada", reason: "Autorização de compra revogada pelo operador." } as const;
  if (index.get("spent:" + grant.id, false))
    return {
      state: "pendente",
      reason: "Autorização de uso único já utilizada. Nova compra pendente de autorização.",
    } as const;
  if (terms.elapsed || (terms.expires !== undefined && now >= terms.expires))
    return {
      state: "pendente",
      reason: "Prazo da autorização de compra vencido. Nova autorização pendente.",
    } as const;
  if (terms.unsupported)
    return {
      state: "pendente",
      reason: "Condições da compra pendentes de confirmação pelo operador.",
    } as const;
  if (terms.inspection) {
    const proof = index.bySubject("vistoria:" + grant.id);
    if (!proof)
      return { state: "pendente", reason: "Compra pendente de comprovação da vistoria." } as const;
    return {
      state: "aprovada",
      reason: "Compra autorizada para a oferta indicada. Vistoria comprovada.",
      proof,
    } as const;
  }
  return { state: "aprovada", reason: null } as const;
}
