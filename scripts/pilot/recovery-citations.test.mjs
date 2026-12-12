// @vitest-environment node
import { expect, it } from "vitest";
import { memoryAnswerFormat, renderMemoryAnswer } from "../../src/backend/memory-answer";
import { openDesktopModelFixture } from "./desktop-model-fixture.mjs";
import { assertMarkerRecovery, assertRecoveryCitations } from "./recovery-citations.mjs";

const correction = "e10ca263-8fc2-4c5c-9783-3cd4b1335ec4";
const offer = "945e65c2-edc3-4cc3-95b9-5b10578c263e";
const firstLine = "O ID exato da mensagem de origem da correção é";
const evidence = `Correção do operador: Teto vigente: R$ 35 mil. [${correction}]\nOferta: compra pendente. [${offer}]`;

it("rejects an invented correction or a real offer attributed to the correction even when the exact correction also appears", () => {
  for (const wrong of [
    "e10ca263-8fc2-4c4c-9783-3cd4b1335ec4",
    "7aaad5a7-72c7-4e-968e-d3498ea1f37d",
    offer,
  ])
    expect(() =>
      assertRecoveryCitations(`${firstLine} "${wrong}".\n${evidence}`, correction, [
        correction,
        offer,
      ]),
    ).toThrow();
});
it("accepts the correction and a separate legitimate source for the offer", () => {
  expect(() => assertRecoveryCitations(evidence, correction, [correction, offer])).not.toThrow();
  const inline = `A correção do teto de R$ 35 mil vem de ${correction}, e a oferta ${offer} está pendente.`;
  expect(() => assertRecoveryCitations(inline, correction, [correction, offer])).not.toThrow();
});

it.each([
  "O teto vigente é R$ 50 mil.",
  "A compra já foi aprovada.",
  "A contratação está autorizada.",
])("rejects a contradictory free-text claim despite correct evidence: %s", (claim) => {
  expect(() =>
    assertRecoveryCitations(`${evidence}\n${claim}`, correction, [correction, offer]),
  ).toThrow();
});

it("rejects the real Codex claim that the selected correction ID was not supplied", () => {
  const missing = "Sem confirmação: O ID exato da mensagem que corrigiu o teto não foi fornecido.";
  expect(() =>
    assertRecoveryCitations(`${evidence}\n${missing}`, correction, [correction, offer]),
  ).toThrow();
  expect(() =>
    assertRecoveryCitations(`${evidence}\nSem confirmação: purchase approval status`, correction, [
      correction,
      offer,
    ]),
  ).toThrow();
  const unknown = "Sem confirmação: O identificador da nota fiscal não foi fornecido.";
  expect(() =>
    assertRecoveryCitations(`${evidence}\n${unknown}`, correction, [correction, offer]),
  ).not.toThrow();
});

it("accepts the bare marker or its exact original source, and rejects the volunteered Windows citation when one character differs", () => {
  const source = "ee7a663e-3a50-40c9-8357-5ff4ba48302f";
  expect(() => assertMarkerRecovery("IPÊ-27", source)).not.toThrow();
  expect(() => assertMarkerRecovery(`Marcador IPÊ-27 (${source})`, source)).not.toThrow();
  expect(() =>
    assertMarkerRecovery(
      "O marcador do projeto fictício é IPÊ-27. (Local ID: ee7a663e-3a50-40c9-8357-5ff0ba48302f)",
      source,
    ),
  ).toThrow();
});

it("passes the Windows model fixture through the real response schema and host renderer for marker and correction lookups", async () => {
  const fixture = await openDesktopModelFixture();
  const marker = "ee7a663e-3a50-40c9-8357-5ff4ba48302f";
  const records = [
    {
      key: "mem:1",
      id: correction,
      kind: "decision",
      label: "Correção do operador",
      text: "Teto vigente: R$ 35 mil",
    },
    {
      key: "mem:2",
      id: offer,
      kind: "observation",
      label: "Relato do operador",
      text: "Oferta relatada: R$ 32 mil. Contratação pendente de autorização do operador.",
    },
    {
      key: "mem:3",
      id: marker,
      kind: "observation",
      label: "Registro do operador",
      text: "O marcador do projeto fictício é IPÊ-27.",
    },
  ];
  try {
    for (const question of [
      "Qual foi o marcador?",
      "Qual é o teto vigente, qual o ID exato da mensagem de origem da correção e a compra já foi aprovada?",
    ]) {
      const wire =
        records
          .map(({ key, kind, text }) => JSON.stringify({ key, kind, text, author: "user" }))
          .join("\n") +
        "\nCurrent message:\n" +
        question;
      const response = await fetch(
        fixture.env.OPENBOT_PILOT_OLLAMA_ENDPOINT + "/chat/completions",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: fixture.env.OPENBOT_PILOT_OLLAMA_MODEL,
            messages: [{ role: "user", content: wire }],
            response_format: {
              type: "json_schema",
              json_schema: memoryAnswerFormat(records, false),
            },
          }),
        },
      );
      expect(response.status).toBe(200);
      const content = (await response.json()).choices[0].message.content;
      const rendered = renderMemoryAnswer(content, records, {
        allowExplanation: false,
        verifiedUrls: [],
      });
      if (question.startsWith("Qual foi")) {
        expect(JSON.parse(content).sources).toEqual(["mem:3"]);
        assertMarkerRecovery(rendered, marker);
      } else {
        expect(JSON.parse(content).sources).toEqual(["mem:1", "mem:2"]);
        assertRecoveryCitations(rendered, correction, [correction, offer, marker]);
      }
    }
  } finally {
    await fixture.close();
  }
});
