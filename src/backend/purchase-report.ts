import { z } from "zod";
import type { MemorySource } from "./task-memory";

const presentation = z.enum(["paragraphs", "bullets", "table"]);
const selection = z.object({ presentation, sources: z.array(z.string()) }).strict();

export function purchaseReportFormat(sources: MemorySource[]) {
  return {
    name: "purchase_report",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["presentation", "sources"],
      properties: {
        presentation: {
          type: "string",
          enum: presentation.options,
          description: "Choose the presentation requested by the operator.",
        },
        sources: {
          type: "array",
          items: { type: "string", enum: sources.map((s) => s.key) },
          description:
            "Order the supporting records for the report. OpenBot binds each decision to its offer.",
        },
      },
    },
  };
}

// Project names group records for display. Only an operator decision linked to this particular
// offer can establish its disposition, even when two offers in the same project have equal prices.
export function renderPurchaseReport(reply: string, sources: MemorySource[]) {
  let modelSelection: z.infer<typeof selection> | undefined;
  try {
    const checked = selection.safeParse(JSON.parse(reply));
    if (checked.success) modelSelection = checked.data;
  } catch {
    // Unknown prose cannot assign an authorization. The available operator records can still be shown.
  }
  const records = sources.filter((s) => s.purchase);
  const rank = new Map(modelSelection?.sources.map((key, i) => [key, i]));
  const ordered = [...records].sort(
    (a, b) => (rank.get(a.key) ?? rank.size) - (rank.get(b.key) ?? rank.size),
  );
  const projects = new Map<
    string,
    { name: string; ceilings: MemorySource[]; offers: MemorySource[] }
  >();
  const decisions = new Map<string, MemorySource[]>();
  const counts = new Map<string, number>();
  const identityOf = (scope: string, id: string) =>
    JSON.stringify([scope.normalize("NFC").toLocaleLowerCase("pt-BR"), id]);
  for (const source of ordered) {
    const fact = source.purchase;
    if (!fact) continue;
    if (fact.kind === "disposition") {
      if (fact.offerId) {
        const key = identityOf(fact.scope, fact.offerId);
        const matching = decisions.get(key) ?? [];
        if (!matching.some((record) => record.id === source.id && record.text === source.text))
          matching.push(source);
        decisions.set(key, matching);
      }
      continue;
    }
    const identity = fact.scope.normalize("NFC").toLocaleLowerCase("pt-BR");
    let project = projects.get(identity);
    if (!project) {
      project = { name: fact.scope || "Compra sem projeto nomeado", ceilings: [], offers: [] };
      projects.set(identity, project);
    }
    if (fact.kind === "ceiling") project.ceilings.push(source);
    else {
      project.offers.push(source);
      const key = identityOf(fact.scope, source.id);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const cite = (source: MemorySource) => `${source.text} [${source.id}]`;
  const style = modelSelection?.presentation ?? "paragraphs";
  const lines = ["Informe de compras", ""];
  if (style === "table") {
    lines.push("| Projeto | Teto | Oferta | Decisão do operador |", "| --- | --- | --- | --- |");
  }
  const tableCell = (value: string) => value.replaceAll("|", "\\|").replace(/\s*\n\s*/gu, " ");
  for (const { name, ceilings, offers } of projects.values()) {
    const ceiling = ceilings.map(cite).join(" ");
    if (style !== "table") lines.push(`**${name}**`, "");
    const rows = offers.map((offer) => {
      const key = identityOf(offer.purchase?.scope ?? "", offer.id);
      const matches = decisions.get(key) ?? [];
      if (matches.length > 1)
        return {
          offer: cite(offer),
          decision: `Mais de uma decisão vinculada. Consulte as fontes ${matches.map((record) => `[${record.id}]`).join(" ")}.`,
        };
      const linked = counts.get(key) === 1 ? matches[0] : undefined;
      const pending = "Contratação pendente de autorização do operador.";
      if (!linked && offer.text.endsWith(pending))
        return {
          offer: `${offer.text.slice(0, -pending.length).trim()} [${offer.id}]`,
          decision: `${pending} [${offer.id}]`,
        };
      return {
        offer: cite(offer),
        decision: linked
          ? cite(linked)
          : "A decisão sobre esta oferta está indisponível nas fontes selecionadas.",
      };
    });
    if (style === "table") {
      for (const row of rows.length ? rows : [{ offer: "—", decision: "—" }])
        lines.push(
          `| ${[name, ceiling || "—", row.offer, row.decision].map(tableCell).join(" | ")} |`,
        );
    } else {
      const facts = [ceiling, ...rows.map((row) => `${row.offer} ${row.decision}`)].filter(Boolean);
      lines.push(style === "bullets" ? facts.map((s) => `- ${s}`).join("\n") : facts.join(" "), "");
    }
  }
  if (!projects.size)
    lines.push("As fontes selecionadas não permitem vincular a decisão a uma oferta.");
  const supplements = sources.filter((s) => !s.purchase && rank.has(s.key));
  if (supplements.length)
    lines.push("", "Fontes complementares", ...supplements.map((s) => `${s.label} — ${cite(s)}`));
  return lines.join("\n").trimEnd();
}
