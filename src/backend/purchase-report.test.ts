import { expect, it } from "vitest";
import { memoryAnswerFormat, renderMemoryAnswer } from "./memory-answer";
import type { MemorySource } from "./task-memory";

const sources: MemorySource[] = [
  {
    key: "mem:1",
    id: "mare-budget",
    label: "Registro do operador",
    text: "Teto vigente (Maré): R$ 31900",
    purchase: { scope: "Maré", kind: "ceiling" },
  },
  {
    key: "mem:2",
    id: "mare-offer",
    label: "Relato do operador",
    text: "Oferta relatada (Maré): R$ 27800. Contratação pendente de autorização do operador.",
    purchase: { scope: "Maré", kind: "offer", offerId: "mare-offer" },
  },
  {
    key: "mem:3",
    id: "salina-offer",
    label: "Relato do operador",
    text: "Oferta relatada (Salina): R$ 59400.",
    purchase: { scope: "Salina", kind: "offer", offerId: "salina-offer" },
  },
  {
    key: "mem:4",
    id: "salina-approval",
    label: "Registro do operador",
    text: "Projeto Salina: autorizei a compra.",
    purchase: { scope: "Salina", kind: "disposition", offerId: "salina-offer" },
  },
];
const options = { allowExplanation: true, verifiedUrls: [] };
it("replays the contradictory report from the local Qwen pilot against the operator's records", () => {
  const failed =
    "**2. Projeto Maré**\n- **Proposta que recebeu o aval do operador:** R$ 27.800\n- **Situação:** A contratação está pendente de autorização do operador.";
  const report = renderMemoryAnswer(failed, sources, options);
  expect(report).not.toContain("recebeu o aval");
  expect(report).toContain("Contratação pendente de autorização do operador. [mare-offer]");
  expect(report).toContain("Projeto Salina: autorizei a compra. [salina-approval]");
  expect(memoryAnswerFormat(sources, true).name).toBe("purchase_report");
});
it("retains the project and offer when records are reordered, omitted by the model or share a source message", () => {
  const modified = sources.map<MemorySource>((s, i) =>
    i === 1 || i === 2
      ? { ...s, id: "joint-offer" }
      : i === 3
        ? { ...s, purchase: { kind: "disposition", scope: "Salina", offerId: "joint-offer" } }
        : s,
  );
  const report = renderMemoryAnswer(
    JSON.stringify({ presentation: "table", sources: ["mem:4", "mem:2"] }),
    modified,
    options,
  );
  const mare = report.split("\n").find((l) => l.startsWith("| Maré |"));
  const salina = report.split("\n").find((l) => l.startsWith("| Salina |"));
  expect(mare).toContain("pendente");
  expect(mare).not.toContain("[salina-approval]");
  expect(salina).toContain("[salina-approval]");
  const orphan = renderMemoryAnswer("{}", [sources[0], sources[1], sources[3]], options);
  expect(orphan).not.toContain("[salina-approval]");
  const conflict = renderMemoryAnswer(
    JSON.stringify({ presentation: "bullets", sources: ["mem:5", "mem:4"] }),
    [...sources, { ...sources[3], key: "mem:5", id: "other-decision", text: "Rejeitei a compra." }],
    options,
  );
  expect(conflict).toContain("Mais de uma decisão vinculada.");
  expect(conflict).toContain("[other-decision]");
  expect(conflict).not.toContain("autorizei a compra.");
});
