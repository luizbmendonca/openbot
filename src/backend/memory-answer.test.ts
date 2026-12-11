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
