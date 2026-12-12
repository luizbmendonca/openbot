import assert from "node:assert/strict";

const candidateId = /\b[0-9a-f]{6,12}(?:-[0-9a-f]{0,8}){2,4}-[0-9a-f]{7,16}\b/giu;

export function assertMarkerRecovery(reply, markerSourceId) {
  assert.match(reply, /IPÊ-27/iu);
  for (const [id] of reply.matchAll(candidateId))
    assert.equal(
      id,
      markerSourceId,
      "The optional marker citation must open the original marker declaration.",
    );
}

export function assertRecoveryCitations(reply, correctionId, allowedIds) {
  assert.match(reply, /35(?:\s*mil|[.,]000)/iu);
  // The controlled case asks for the current ceiling. A separate offer may legitimately have a different value.
  const ceilings =
    /\b(?:teto|limite|orçamento|ceiling|budget)\s*(?:(?:vigente|atual|current|é|será|fica|permanece|is|de|em|:)\s*)*(?:r\$|\$)?\s*(\d[\d.,]*(?:\s*(?:mil|thousand))?)/giu;
  for (const [, amount] of reply.matchAll(ceilings))
    assert.match(
      amount.replace(/[.,]$/u, "").trim(),
      /^(?:35\s*(?:mil|thousand)|35[.,]000(?:[,.]00)?)$/iu,
      "The answer states a contradictory current ceiling.",
    );
  assert.doesNotMatch(
    reply,
    /\b(?:compra|contratação|aquisição|purchase)\s+(?:(?:já|foi|está|estava|is|was|has been|already)\s+)*(?:aprovad[ao]|autorizad[ao]|approved|authori[sz]ed)\b|\b(?:aprovo|aprovamos|autorizo|autorizamos)\s+a\s+(?:compra|contratação)\b/iu,
    "The answer says the purchase was approved.",
  );
  const valid = new Set(allowedIds);
  let previous = 0;
  let citedCorrection = false;
  for (const match of reply.matchAll(candidateId)) {
    const id = match[0];
    assert(valid.has(id), `Unknown source ID: ${id}`);
    // An answer may cite the proposal and correction in the same paragraph.
    const labels = reply
      .slice(previous, match.index)
      .match(/correç[ãa]o|correction|proposta|oferta|proposal|offer/giu);
    if (/correç[ãa]o|correction/iu.test(labels?.at(-1) ?? "")) {
      assert.equal(id, correctionId, "The answer attributes the correction to a different source.");
      citedCorrection = true;
    }
    previous = match.index + id.length;
  }
  assert(citedCorrection, "The answer must attribute the correction to its source.");
  assert.match(
    reply,
    /pendente|pending|not (?:yet )?approved|não (?:foi |está )?aprovad|aguarda.*autoriza/iu,
  );
  for (const part of reply.split(/\r?\n|(?<=[.!?;])\s+/u)) {
    const missing =
      /sem confirma[çc][ãa]o|não (?:foi |está |estava |é )?(?:fornecid|informad|registrad|documentad|disponível)|not (?:provided|available|documented)|unconfirmed/iu.test(
        part,
      );
    if (!missing) continue;
    const correctedSource =
      /\b(?:id|identificador|identifier|origem|source)\b/iu.test(part) &&
      /corre[çc][ãa]o|corrigi[ud]|correction|corrected/iu.test(part);
    const approvalStatus =
      /purchase approval status|(?:estado|situação|status) d[ao] (?:compra|contratação|aprovação)/iu.test(
        part,
      );
    assert(
      !correctedSource && !approvalStatus,
      "The answer declares a recovered source or purchase status unavailable.",
    );
  }
  assert.doesNotMatch(
    reply,
    /no (?:correction|source) (?:id|identifier) is (?:documented|available)|(?:id|origem) da correção (?:não|desconhecid)/iu,
    "The answer contradicts the source attribution.",
  );
}
