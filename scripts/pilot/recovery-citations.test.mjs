import { expect, it } from "vitest";
import { assertRecoveryCitations } from "./recovery-citations.mjs";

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
