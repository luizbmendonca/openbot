// @vitest-environment node
import { expect, it } from "vitest";
import { memoryAnswerFormat, renderMemoryAnswer } from "../../src/backend/memory-answer";
import { openDesktopModelFixture } from "./desktop-model-fixture.mjs";
import {
  assertMarkerRecovery,
  assertRecoveryCitations,
  seedMessages,
  verifySeedSources,
} from "./recovery-citations.mjs";

const correction = "e10ca263-8fc2-4c5c-9783-3cd4b1335ec4";
const offer = "945e65c2-edc3-4cc3-95b9-5b10578c263e";
const previousCeiling = "83b695ed-3ca4-4c01-96fc-947ed92a706c";
const sources = { correction, offer, previousCeiling };
const firstLine = "O ID exato da mensagem de origem da correção é";
const evidence = `Correção do operador: Teto vigente: R$ 35 mil. [${correction}]\nOferta: compra pendente. [${offer}]`;

it("rejects an invented correction or a real offer attributed to the correction even when the exact correction also appears", () => {
  for (const wrong of [
    "e10ca263-8fc2-4c4c-9783-3cd4b1335ec4",
    "7aaad5a7-72c7-4e-968e-d3498ea1f37d",
    offer,
  ])
    expect(() =>
      assertRecoveryCitations(`${firstLine} "${wrong}".\n${evidence}`, sources),
    ).toThrow();
});
it("accepts the correction and a separate legitimate source for the offer", () => {
  expect(() => assertRecoveryCitations(evidence, sources)).not.toThrow();
  const inline = `A correção do teto de R$ 35 mil vem de ${correction}, e a oferta ${offer} está pendente.`;
  expect(() => assertRecoveryCitations(inline, sources)).not.toThrow();
});

it("accepts only the operator's factual records and the explicitly superseded ceiling", () => {
  const historical = `O teto anterior era R$ 50 mil [${previousCeiling}].`;
  expect(() => assertRecoveryCitations(`${historical}\n${evidence}`, sources)).not.toThrow();
  for (const wrong of [
    "8644c8d5-53ca-4306-9569-55c76adddc82", // the operator's earlier question
    "4dbfcc4f-9b0f-4a56-8220-df146c51d45f", // the assistant's reply
    "ee7a663e-3a50-40c9-8357-5ff4ba48302f", // the unrelated marker
    previousCeiling,
    correction,
  ]) {
    expect(() =>
      assertRecoveryCitations(`${evidence}\nProposta pendente [${wrong}]`, sources),
    ).toThrow();
  }
  expect(() =>
    assertRecoveryCitations(`${evidence}\nOutra referência [${previousCeiling}]`, sources),
  ).toThrow();
  expect(() =>
    assertRecoveryCitations(evidence.replace(correction, previousCeiling), sources),
  ).toThrow();
});

it("resolves the pilot's original declarations even when the history contains a question and an assistant reply", () => {
  const marker = "ee7a663e-3a50-40c9-8357-5ff4ba48302f";
  const ids = [marker, previousCeiling, correction, offer];
  const conversation = seedMessages.map((text, index) => ({
    text,
    author: "user",
    id: ids[index],
  }));
  const question = {
    id: "8644c8d5-53ca-4306-9569-55c76adddc82",
    text: "Qual foi o marcador?",
    author: "user",
  };
  const assistant = {
    id: "4dbfcc4f-9b0f-4a56-8220-df146c51d45f",
    text: seedMessages[2],
    author: "assistant",
  };
  conversation.push(question, assistant);
  const verified = verifySeedSources(conversation, ids);
  for (const message of [question, assistant]) {
    expect(() => assertRecoveryCitations(`${evidence}\nFonte: ${message.id}`, verified)).toThrow();
    expect(() =>
      verifySeedSources(conversation, [marker, previousCeiling, message.id, offer]),
    ).toThrow();
  }
});

it.each([
  "O teto vigente é R$ 50 mil.",
  "A compra já foi aprovada.",
  "A contratação está autorizada.",
])("rejects a contradictory free-text claim despite correct evidence: %s", (claim) => {
  expect(() => assertRecoveryCitations(`${evidence}\n${claim}`, sources)).toThrow();
});

it("rejects the real Codex claim that the selected correction ID was not supplied", () => {
  const missing = "Sem confirmação: O ID exato da mensagem que corrigiu o teto não foi fornecido.";
  expect(() => assertRecoveryCitations(`${evidence}\n${missing}`, sources)).toThrow();
  expect(() =>
    assertRecoveryCitations(`${evidence}\nSem confirmação: purchase approval status`, sources),
  ).toThrow();
  const unknown = "Sem confirmação: O identificador da nota fiscal não foi fornecido.";
  expect(() => assertRecoveryCitations(`${evidence}\n${unknown}`, sources)).not.toThrow();
});

it("rejects the LM Studio gap about an already recorded pending status", () => {
  expect(() =>
    assertRecoveryCitations(`${evidence}\nSem confirmação: status: pending`, sources),
  ).toThrow();
  expect(() =>
    assertRecoveryCitations(`${evidence}\nSem confirmação: data de entrega da proposta`, sources),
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
        assertRecoveryCitations(rendered, sources);
      }
    }
  } finally {
    await fixture.close();
  }
});
