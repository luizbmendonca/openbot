import { expect, it } from "vitest";
import { renderMemoryAnswer } from "./memory-answer";

const sources = [
  {
    key: "mem:1",
    label: "Correção do operador",
    id: "mensagem-verificada",
    text: "Prazo vigente de 12 dias.",
  },
];
const render = (explanation: string, allowExplanation: boolean, verifiedUrls: string[] = []) =>
  renderMemoryAnswer(JSON.stringify({ sources: ["mem:1"], explanation, unresolved: [] }), sources, {
    allowExplanation,
    verifiedUrls,
  });

it("keeps a direct factual lookup bound to host records even if the model supplies conflicting prose", () => {
  expect(() => render("O prazo mudou para 38 dias.", false)).toThrow();
  expect(render("", false)).toContain("12 dias. [mensagem-verificada]");
});
it("preserves requested reasoning and accepts only the complete verified research URL", () => {
  const url = "https://provedor.invalid/orcamento";
  const explanation = `A margem resulta de 35.000 - 32.000 = 3.000. Consulte ${url}.`;
  expect(render(explanation, true, [url])).toContain(explanation);
  expect(() => render(explanation, true, [])).toThrow();
  expect(() => render(`Fonte: ${url}/outra`, true, [url])).toThrow();
});

it("resolves only the displayed record's own ID or recorded state, retaining unrelated unknowns", () => {
  const records = [
    ...sources,
    {
      key: "mem:2",
      label: "Relato do operador",
      id: "proposta",
      text: "Contratação pendente.",
      requiredForStatus: true as const,
    },
    { key: "mem:3", label: "Mensagem do operador", id: "ata", text: "Uma ata distinta." },
  ];
  for (const detail of [
    "O ID exato da mensagem que corrigiu o teto não foi fornecido.",
    "ID exato da mensagem que corrigiu o teto não foi fornecido.",
  ]) {
    const unresolved = [
      { field: "message_id", record: "mem:1", detail },
      { field: "recorded_status", record: "mem:2", detail: "a compra já foi aprovada" },
      { field: "other", record: "mem:1", detail: "Autor do laudo citado na correção." },
      { field: "message_id", record: "mem:3", detail: "ID da mensagem da ata distinta." },
      { field: "message_id", record: "", detail: "ID da terceira fonte, ainda sem registro." },
    ];
    unresolved.push({
      field: "recorded_status",
      record: "mem:1",
      detail: "Situação da vistoria ainda sem decisão.",
    });
    const answer = renderMemoryAnswer(
      JSON.stringify({ explanation: "", sources: ["mem:1"], unresolved }),
      records,
      { allowExplanation: false, verifiedUrls: [] },
    );
    expect(answer).toContain("[mensagem-verificada]");
    expect(answer).toContain("Contratação pendente. [proposta]");
    expect(answer).not.toContain(detail);
    expect(answer).not.toContain("já foi aprovada");
    for (const gap of unresolved.slice(2)) expect(answer).toContain(gap.detail);
    expect(answer).not.toContain("[ata]");
  }
});
