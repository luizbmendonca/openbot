import { expect, it } from "vitest";
import { renderMemoryAnswer } from "./memory-answer";
import type { MemorySource } from "./task-memory";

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

it("omits a repeated verified state as a gap while retaining independent entities, authorship, dates and questions", () => {
  const status = "Contratação pendente de autorização do operador.";
  const source = {
    key: "mem:2",
    id: "proposta",
    label: "Relato do operador",
    text: "Oferta relatada: R$ 32 mil. " + status,
    requiredForStatus: true as const,
    verifiedStatus: status,
  };
  const unverified = {
    key: "mem:3",
    id: "palpite",
    label: "Relato não verificado do assistente",
    text: status,
  };
  function answer(records: typeof sources, record: string, detail: string) {
    return renderMemoryAnswer(
      JSON.stringify({
        sources: records.map((s) => s.key),
        explanation: "",
        unresolved: [{ field: "other", record, detail }],
      }),
      records,
      { allowExplanation: false, verifiedUrls: [] },
    );
  }
  for (const detail of [
    status.slice(0, -1),
    "  CONTRATAÇÃO   pendente de autorização do operador.  ",
  ]) {
    expect(answer([...sources, source, unverified], "", detail)).not.toContain("Sem confirmação:");
    expect(answer([...sources, source], "mem:2", detail)).not.toContain("Sem confirmação:");
  }
  for (const detail of [
    "Contratação pendente de autorização do operador?",
    "Contratação do outro projeto pendente de autorização do operador.",
    "Quem assinou a contratação?",
    "Data da autorização do operador.",
    "Oferta relatada: R$ 32 mil.",
  ])
    expect(answer([source], "", detail)).toContain("Sem confirmação: " + detail);
  expect(answer([source, unverified], "mem:3", status)).toContain("Sem confirmação: " + status);
  expect(answer([unverified], "", status)).toContain("Sem confirmação: " + status);
  const other = { ...source, key: "mem:4", id: "outra-proposta" };
  expect(answer([source, other], "", status)).toContain("Sem confirmação: " + status);
  expect(answer([source, other], "mem:4", status)).not.toContain("Sem confirmação:");
});

it("replays the LM Studio selection without reporting host provenance on unused assistant records as missing purchase details", () => {
  const status = "Contratação pendente de autorização do operador.";
  const offer: MemorySource = {
    key: "mem:2",
    id: "oferta",
    label: "Relato do operador",
    text: "Oferta relatada: R$ 32 mil. " + status,
    requiredForStatus: true,
    verifiedStatus: status,
    provenance: { author: "user", status: "purchase" },
  };
  const assistant: MemorySource = {
    key: "mem:3",
    id: "relato",
    label: "Relato não verificado do assistente",
    text: "Oferta relatada: R$ 32.000. " + status,
    provenance: { author: "assistant", claim: "unverified" },
  };
  const ceiling = { ...sources[0], text: "Teto vigente: R$ 35 mil" };
  const records = [ceiling, offer, assistant, { ...assistant, key: "mem:4", id: "cópia" }];
  const gaps = [
    {
      field: "recorded_status",
      record: "mem:2",
      detail: "knownStatus: true but no approval status specified",
    },
    { field: "recorded_status", record: "mem:3", detail: "claim: unverified" },
    { field: "recorded_status", record: "mem:4", detail: "claim: unverified" },
  ];
  function answer(unresolved = gaps, available = records, selected = ["mem:1"]) {
    return renderMemoryAnswer(
      JSON.stringify({ explanation: "", sources: selected, unresolved }),
      available,
      {
        allowExplanation: false,
        verifiedUrls: [],
      },
    );
  }
  expect(answer()).toBe(
    "Correção do operador: Teto vigente: R$ 35 mil [mensagem-verificada]\nRelato do operador: " +
      offer.text +
      " [oferta]",
  );
  const unrelated = [
    { ...gaps[1], detail: "claim: unverified — falta a data da proposta" },
    { ...gaps[1], field: "other" },
    { ...gaps[1], record: "mem:1" },
  ];
  expect(answer(unrelated).split("\n").slice(2)).toEqual(
    unrelated.map((gap) => "Lacuna apontada pelo modelo: " + gap.detail),
  );
  expect(answer([gaps[1]], records, ["mem:1", "mem:3"])).toContain(
    "Lacuna apontada pelo modelo: claim: unverified",
  );
  expect(answer([gaps[1]], [...sources, { ...offer, provenance: undefined }, assistant])).toContain(
    "Lacuna apontada pelo modelo: claim: unverified",
  );
  expect(answer([gaps[1]], [...sources, assistant])).toContain(
    "Sem confirmação: claim: unverified",
  );
});
