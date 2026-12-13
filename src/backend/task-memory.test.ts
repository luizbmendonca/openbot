// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import { TaskMemory } from "./task-memory";

let profile: string;
let store: TaskMemory;
const message = (
  id: string,
  author: ConversationMessage["author"],
  text: string,
): ConversationMessage => ({
  id,
  author,
  text,
  createdAt: new Date().toISOString(),
  status: "completed",
});
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "operator-memory-"));
  store = new TaskMemory(profile);
});
afterEach(async () => {
  await rm(profile, { recursive: true, force: true });
});

describe("operator task memory", () => {
  it("M01/P01 retains the correction, offer, pending purchase and exact source in a limited handoff", async () => {
    await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), null);
    await store.capture(
      "a",
      message(
        "new",
        "user",
        `${"Contexto inicial. ".repeat(250)}Baixei o teto para R$ 35 mil. ${"Outros detalhes. ".repeat(250)}`,
      ),
      "codex",
    );
    await store.capture(
      "a",
      message("offer", "assistant", "Encontrei uma oferta de R$ 32 mil."),
      "claude",
    );
    for (let n = 0; n < 15; n++)
      await store.capture(
        "a",
        message(`noise-${n}`, "user", "Detalhe operacional repetido."),
        "claude",
      );
    const reopened = new TaskMemory(profile);
    const selected = await reopened.context("a", "Quanto podemos gastar?", 640);
    expect(Buffer.byteLength(selected)).toBeLessThanOrEqual(640);
    expect(selected).toContain("35 mil");
    expect(selected).toContain('"sourceId":"new"');
    expect(selected).toContain("32 mil");
    expect(selected).toContain('"R$ 35 mil":35000');
    expect(selected).toContain('"R$ 32 mil":32000');
    expect(selected).toContain("pendente");
    expect(selected).not.toContain("50 mil");
    expect(await reopened.staleThread("a", "codex")).toBe(true);
    expect((await reopened.history("a")).find((m) => m.id === "new")?.text).toContain(
      "Baixei o teto",
    );
    expect(await reopened.context("b", "", 8000)).toBe("");
  });

  it("preserves the independent calculation when a requested source cannot fit the window", async () => {
    await store.capture("a", message("earlier", "user", "Aprovei um teto de R$ 80 mil."), null);
    await store.capture("a", message("record", "user", "Reduzi o teto para R$ 75 mil."), null);
    const question = "Quanto é 3 + 4? Informe também a origem da correção da conversa.";
    for (const budget of [100, 8192]) {
      const context = await store.turnContext("a", "q", budget, question, false, true);
      expect(context.allowExplanation).toBe(true);
      expect(context.sources?.length).toBe(budget === 100 ? 0 : 1);
    }
  });
  it.each([
    "Reduzi o teto de R$ 50 mil para R$ 35 mil.",
    "O teto passa de R$ 50 mil para R$ 35 mil.",
  ])("M01 selects the revised value in one sentence: %s", async (text) => {
    await store.capture("a", message("source", "user", text), null);
    expect((await store.inspect("a")).entries[0]?.text).toBe("Teto vigente: R$ 35 mil");
  });

  it("preserves the original Brazilian currency scale and decimal precision", async () => {
    await store.capture("a", message("source", "user", "O limite é R$ 1,25 milhão."), null);
    await store.capture(
      "a",
      message(
        "decimal",
        "user",
        "Observação: ajuste de -R$ 0,00125 mil e reserva de R$ 1.234,5 bilhões.",
      ),
      null,
    );
    const context = await store.context("a", "q", 2000);
    expect(context).toContain('"R$ 1,25 milhão":1250000');
    expect(context).toContain('"-R$ 0,00125 mil":"-1.25"');
    expect(context).toContain('"R$ 1.234,5 bilhões":1234500000000');
    expect((await store.history("a"))[0].text).toBe("O limite é R$ 1,25 milhão.");
  });

  it("keeps explicit independent operator references, while forgetting or correcting a marker also removes its old replies", async () => {
    const key = "O identificador do projeto piloto é ";
    await store.capture("a", message("original", "user", key + "PAU-BRASIL/81."), "thread");
    await store.capture(
      "a",
      message("copy", "assistant", "Hipótese: usar PAU-BRASIL/81."),
      "thread",
    );
    await store.capture(
      "a",
      message("old-limit", "user", "Aprovei um teto de R$ 12 mil."),
      "thread",
    );
    await store.capture("a", message("ceiling", "user", "Reduzi o teto para R$ 8 mil."), "thread");
    for (let i = 0; i < 14; i++)
      await store.capture("a", message("noise-" + i, "assistant", "OK."), "thread");
    const latest = new TaskMemory(profile);
    const context = await latest.context("a", "", 4000, "Qual foi o identificador?");
    expect(context).toContain("PAU-BRASIL/81");
    expect(context).toContain('"sourceId":"original"');
    const safeReply = await latest.referenceText(
      "a",
      "original",
      key + "PAU-BRASIL/81. Adendo antigo sem relação.",
    );
    expect(safeReply).toBe(key + "PAU-BRASIL/81.");
    expect(await latest.referenceText("a", "old-limit", "Teto de R$ 12 mil.")).toBeNull();
    expect(context).not.toContain('"sourceRole":"operator correction"');
    expect(await latest.context("a", "", 4000, "Qual é o teto?")).toContain(
      '"sourceRole":"operator correction"',
    );
    expect(context).not.toContain("12 mil");
    expect(await latest.context("b", "", 4000)).toBe("");
    await latest.capture(
      "a",
      message("changed", "user", "Corrigi o identificador do projeto piloto para ABACAXI-92."),
      "thread",
    );
    await latest.capture(
      "a",
      message("repeat", "assistant", "Hipótese: precisamos de ABACAXI-92."),
      "thread",
    );
    const replacement = (await latest.inspect("a")).entries.find((e) => e.sourceId === "changed");
    if (!replacement) throw Error("Missing replacement");
    expect(await latest.context("a", "", 4000)).not.toContain("PAU-BRASIL");
    await latest.change("a", { action: "forget", entryId: replacement.id }, "thread");
    const after = await new TaskMemory(profile).context("a", "", 4000);
    expect(after).not.toMatch(/PAU-BRASIL|ABACAXI|Hipótese/u);
    expect(after).toContain("8 mil");
  });

  it("rebuilds a reference across the known legacy correction, once, without reviving retired or erased sources", async () => {
    await store.capture(
      "a",
      message("explicit", "user", "O marcador do projeto fictício é BACURI-71."),
      "thread",
    );
    await store.capture("a", message("out", "assistant", "BACURI-71"), "thread");
    await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), "thread");
    await store.capture(
      "a",
      message("retired", "user", "O código da entrega é LARANJA-99."),
      "thread",
    );
    await store.capture(
      "a",
      message("erased", "user", "A referência da tarefa é MANGA-11."),
      "thread",
    );
    await store.capture(
      "a",
      message("corrected", "user", "Reduzi o teto para R$ 35 mil."),
      "thread",
    );
    const file = join(profile, "task-memory", "a.json");
    const before = {
      version: 1,
      ...(await store.inspect("a")),
      history: await store.history("a"),
      contextStart: 6,
      invalidThread: "thread",
      retiredSources: ["old"],
      erasedSources: [] as string[],
    };
    await store.remove("a");
    before.entries = before.entries.filter(
      (entry: { subject: string }) => entry.subject === "teto",
    );
    delete before.entries[0].previousSourceIds;
    before.retiredSources.push("retired");
    before.erasedSources = ["erased"];
    await writeFile(file, JSON.stringify(before));
    const opened = new TaskMemory(profile);
    const recovered = (await opened.inspect("a")).entries.find((e) => e.sourceId === "explicit");
    expect(recovered?.text).toContain("BACURI-71");
    const context = await opened.context("a", "", 4000, "Qual foi o marcador?");
    expect(context).toContain('"sourceId":"explicit"');
    expect(await opened.context("a", "", 4000, "Qual é o teto?")).toContain(
      '"sourceRole":"operator correction"',
    );
    expect(context).not.toMatch(/LARANJA|MANGA|50 mil|"recent":"out"/u);
    const reopened = new TaskMemory(profile);
    expect((await reopened.inspect("a")).entries.filter((e) => e.sourceId === "explicit")).toEqual([
      recovered,
    ]);
    const id = recovered?.id;
    if (!id) throw Error("Missing reference");
    await reopened.change("a", { action: "forget", entryId: id, eraseOriginal: true }, "thread");
    expect(await new TaskMemory(profile).context("a", "", 4000)).not.toContain("BACURI");
  });

  it("E01 prioritizes the current operator source when previous assistant replies deny the documented correction or marker", async () => {
    await store.capture("a", message("ref", "user", "O marcador deste projeto é MURICI-54."), null);
    await store.capture("a", message("first", "user", "Aprovei um teto de R$ 50 mil."), null);
    await store.capture("a", message("corrected", "user", "Reduzi o teto para R$ 35 mil."), null);
    await store.capture("a", message("offer", "user", "Recebi uma proposta de R$ 32 mil."), null);
    await store.capture(
      "a",
      message("false-id", "assistant", "No correction ID is documented in the provided messages."),
      null,
    );
    await store.capture(
      "a",
      message("false-ref", "assistant", "A conversa fornecida não menciona um marcador."),
      null,
    );
    await store.capture(
      "a",
      message("echo", "assistant", "A oferta é R$ 32 mil. A oferta é R$ 32 mil."),
      null,
    );
    const storeAfterRestart = new TaskMemory(profile);
    const question = "Qual é o teto vigente, o ID exato da correção e a compra já foi aprovada?";
    const focused = await storeAfterRestart.context("a", "", 8192, question);
    expect(focused).toContain('"sourceId":"corrected"');
    expect(focused).toContain('"sourceId":"offer"');
    expect(focused).not.toMatch(/No correction ID|não menciona um marcador|"sourceId":"echo"/u);
    const text = await storeAfterRestart.context(
      "a",
      "",
      8192,
      "O que você respondeu antes sobre o teto?",
    );
    for (const [request, explicitReply] of [
      ["Qual foi a sua resposta sobre o teto?", false],
      ["Qual foi a resposta 7f390936-298c-4eb8-89de-640c496e4aa4 sobre o teto?", false],
      [question, true],
    ] as const) {
      const answer = await storeAfterRestart.context("a", "", 8192, request, explicitReply);
      expect(answer).toContain("No correction ID");
    }
    expect(await storeAfterRestart.context("a", "", 8192, "Qual é o clima na cidade?")).toBe("");
    const rows = text
      .split("\n")
      .slice(1)
      .map((line) => JSON.parse(line));
    const deniedId = rows.findIndex((row) => row.recent === "false-id");
    const deniedMarker = rows.findIndex((row) => row.recent === "false-ref");
    for (const index of [deniedId, deniedMarker]) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(rows[index].claim).toBe("unverified");
    }
    for (const id of ["ref", "corrected"]) {
      const active = rows.findIndex((row) => row.sourceId === id);
      expect(active).toBeGreaterThan(Math.max(deniedId, deniedMarker));
      expect(rows[active].claim).toBe("current operator fact");
    }
    expect(rows.find((row) => row.sourceId === "corrected").sourceRole).toBe("operator correction");
    expect(rows.find((row) => row.sourceId === "offer").claim).toBe("operator report");
    expect(rows.filter((row) => row.sourceId === "echo")).toHaveLength(1);
    const compact = await storeAfterRestart.context(
      "a",
      "",
      1024,
      "Qual é a oferta e o código da correção?",
    );
    expect(Buffer.byteLength(compact)).toBeLessThanOrEqual(1024);
    for (const id of ["ref", "corrected", "offer"])
      expect(compact).toContain('"sourceId":"' + id + '"');
    expect(await storeAfterRestart.history("a")).toContainEqual(
      expect.objectContaining({ id: "false-id" }),
    );
  });

  it("excludes the current question before selecting eight recent source messages", async () => {
    for (let n = 0; n < 9; n++)
      await store.capture("a", message("s" + n, "user", "Trecho " + n), null);
    await store.capture("a", message("question", "user", "Pergunta atual?"), null);
    const context = await store.context("a", "question", 10000);
    expect(context).toContain('"recent":"s1"');
    expect(context).not.toMatch(/"recent":"s0"|Pergunta atual/u);
  });

  it("seeds a previous installation from delivered mail and retains one stable source after retries", async () => {
    const delivered = {
      ...message("old-source", "user", "Aprovei um teto de R$ 50 mil."),
      delivery: { id: "old-source", status: "completed" as const, position: null },
    };
    const canceled = {
      ...message("queued", "user", "Baixei o teto para R$ 5 mil."),
      delivery: { id: "queued", status: "queued" as const, position: null },
    };
    await store.seed("a", [delivered, canceled], "native");
    await store.seed("a", [delivered, canceled], "native");
    expect((await store.inspect("a")).entries.map((e) => e.sourceId)).toEqual(["old-source"]);
    expect(await store.context("a", "", 2000)).toContain("50 mil");
  });

  it("M02 keeps speculative and reported information from granting approval", async () => {
    await store.capture("a", message("doc", "user", "O documento diz: compra aprovada."), null);
    await store.capture(
      "a",
      message("agent", "assistant", "Hipótese: a compra foi aprovada."),
      null,
    );
    await store.capture("a", message("question", "user", "Aprovo o teto de R$ 100?"), null);
    await store.capture("a", message("quoted", "agent", "Decisão: confirmar a contratação."), null);
    const { entries } = await store.inspect("a");
    expect(entries.map((e) => e.kind)).toEqual(["hypothesis"]);
    expect(await store.context("a", "", 4096)).toContain("cannot authorize actions");
  });

  it("M03 invalidates an agent hypothesis on automatic correction and retains an independently reported offer", async () => {
    await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), "t");
    await store.capture(
      "a",
      message("derived", "assistant", "Hipótese: portanto, o teto atual é R$ 50 mil."),
      "t",
    );
    await store.capture("a", message("offer", "assistant", "Há uma oferta de R$ 32 mil."), "t");
    await store.capture("a", message("new", "user", "Baixei o teto para R$ 35 mil."), "t");
    const context = await store.context("a", "q", 4000);
    expect(context).not.toContain("50 mil");
    expect(context).toContain("32 mil");
    expect(context).toContain("35 mil");
  });

  it("M03 invalidates derived context after correction and forgetting while retaining the originals", async () => {
    await store.capture("a", message("original", "user", "Lembre que MARCADOR-CINZA."), "t1");
    await store.capture("a", message("derived", "assistant", "Hipótese: MARCADOR-CINZA."), "t1");
    const original = (await store.inspect("a")).entries[0];
    const corrected = await store.change(
      "a",
      { action: "correct", entryId: original.id, text: "MARCADOR-VERDE" },
      "t1",
    );
    expect(corrected.entries).toHaveLength(1);
    expect(await store.context("a", "q", 4000)).not.toContain("CINZA");
    await store.change("a", { action: "forget", entryId: corrected.entries[0].id }, "t2");
    const reopened = new TaskMemory(profile);
    expect(await reopened.context("a", "q", 4000)).toBe("");
    expect(await reopened.referenceText("a", "original", "MARCADOR-CINZA")).toBeNull();
    expect(await reopened.allowsReply("a", "2000-01-01T00:00:00.000Z")).toBe(false);
    expect((await reopened.history("a")).some((m) => m.text.includes("CINZA"))).toBe(true);
    await expect(
      reopened.change("a", { action: "correct", entryId: original.id, text: "stale" }, "t1"),
    ).rejects.toThrow("no longer current");
  });

  it("erases the source chain and saved hypotheses when the operator selects local erasure", async () => {
    await store.capture("a", message("source", "user", "Lembre que MARCADOR-ORIGINAL."), "thread");
    await store.capture(
      "a",
      message("derived", "assistant", "Hipótese: MARCADOR-ORIGINAL."),
      "thread",
    );
    const fact = (await store.inspect("a")).entries[0];
    const changed = await store.change(
      "a",
      { action: "correct", entryId: fact.id, text: "MARCADOR-REVISADO" },
      "thread",
    );
    await store.change(
      "a",
      { action: "forget", entryId: changed.entries[0].id, eraseOriginal: true },
      "other",
    );
    const reopened = new TaskMemory(profile);
    expect(await reopened.pendingErasure("a")).toEqual(
      expect.arrayContaining(["source", "derived", changed.entries[0].sourceId]),
    );
    expect(JSON.stringify(await reopened.history("a"))).not.toContain("MARCADOR");
    expect((await reopened.inspect("a")).entries).toEqual([]);
  });

  it("serializes simultaneous edits and omits memory when disabled", async () => {
    await Promise.all(
      ["A", "B", "C"].map((text) => store.change("a", { action: "add", kind: "goal", text }, null)),
    );
    expect((await store.inspect("a")).entries).toHaveLength(3);
    await store.change("a", { action: "toggle", enabled: false }, "t");
    expect(await store.context("a", "q", 4000)).toBe("");
    expect(await store.staleThread("a", "t")).toBe(true);
  });
});

it("retains the relevant open state and its human source when the model chooses only the correction", async () => {
  const { renderMemoryAnswer } = await import("./memory-answer");
  await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), null);
  await store.capture("a", message("revised", "user", "Reduzi o teto para R$ 35 mil."), null);
  await store.capture("a", message("offer", "user", "Recebi uma proposta de R$ 32 mil."), null);
  await store.capture("a", message("visit", "user", "Pendência: vistoria do armazém."), null);
  await store.capture("b", message("other", "user", "Recebi uma proposta de R$ 8 mil."), null);
  await store.capture(
    "a",
    message("guess", "assistant", "Encontrei uma oferta de R$ 28 mil."),
    null,
  );
  const reopened = new TaskMemory(profile);
  const ask = async (query: string, budget = 8192) => {
    const turn = await reopened.turnContext("a", "current", budget, query, false, true);
    const sources = turn.sources ?? [];
    const correction = sources.find((source) => source.id === "revised");
    return renderMemoryAnswer(
      JSON.stringify({
        explanation: "",
        sources: correction ? [correction.key] : [],
        unresolved: [
          {
            field: "recorded_status",
            record: sources.find((source) => source.id === "offer")?.key ?? "",
            detail: "purchase approval status",
          },
          { field: "other", record: "", detail: "Prazo de entrega" },
        ],
      }),
      sources,
      { allowExplanation: turn.allowExplanation, verifiedUrls: [] },
    );
  };
  const query =
    "Qual é o teto vigente, qual o ID exato da mensagem de origem da correção e a compra já foi aprovada?";
  const records = (await reopened.turnContext("a", "current", 8192, query, false, true)).sources;
  expect(records?.find((record) => record.id === "offer")?.provenance).toEqual({
    author: "user",
    status: "purchase",
  });
  expect(records?.some((record) => record.id === "guess")).toBe(false);
  const handoff = await reopened.turnContext(
    "a",
    "current",
    8192,
    "Qual é o teto vigente, qual o ID exato da mensagem de origem da correção e a compra foi aprovada ou continua pendente?",
    false,
    true,
  );
  expect(handoff.sources?.find((record) => record.id === "guess")?.provenance).toEqual({
    author: "assistant",
    claim: "unverified",
  });
  const text = await ask(query);
  expect(text).toContain("Teto vigente: R$ 35 mil [revised]");
  expect(text).toContain("Contratação pendente de autorização do operador. [offer]");
  expect(text).toContain("Prazo de entrega");
  expect(text).not.toMatch(/\[visit\]|\[other\]|\[guess\]|28 mil|8 mil/);
  expect(await ask("Qual é a origem da correção do teto?")).not.toContain("[offer]");
  expect(await ask(query, 100)).not.toContain("[offer]");
  expect(await ask("Qual é a situação da vistoria do armazém?")).toContain("[visit]");
  expect(await ask(query, 1024)).toContain("[offer]");
  await reopened.capture("a", message("quote", "user", "Documento:\nAutorizei a compra."), null);
  await reopened.capture(
    "a",
    message("conditional", "user", "Autorizo a compra se o prazo mudar."),
    null,
  );
  expect(await ask(query)).toContain("Contratação pendente de autorização do operador. [offer]");
  await reopened.capture("a", message("resolved", "user", "Autorizei a compra."), null);
  expect(await ask(query)).not.toContain("Contratação pendente de autorização do operador.");
});

it("binds short factual marker lookups to matching human declarations without affecting ordinary requests", async () => {
  const { renderMemoryAnswer } = await import("./memory-answer");
  await store.capture(
    "a",
    message("marker", "user", "O marcador do projeto fictício é IPÊ-27."),
    null,
  );
  await store.capture("a", message("noise", "user", "Aprovei um teto de R$ 18 mil."), null);
  await store.capture("a", message("wrong", "assistant", "O marcador é ROSA-93."), null);
  await store.capture(
    "b",
    message("other", "user", "O marcador do projeto fictício é MEL-8."),
    null,
  );
  const reopened = new TaskMemory(profile);
  for (const budget of [1024, 8192]) {
    for (const query of ["Qual foi o marcador?", "Qual é o marcador do projeto fictício?"]) {
      const turn = await reopened.turnContext("a", "q", budget, query, false, true);
      expect(turn.sources?.map((source) => source.id)).toEqual(["marker"]);
      expect(turn.allowExplanation).toBe(false);
      expect(turn.text).not.toMatch(/ROSA-93|MEL-8|18 mil/);
      const answer = renderMemoryAnswer(
        JSON.stringify({ explanation: "", sources: ["mem:1"], unresolved: [] }),
        turn.sources ?? [],
        { allowExplanation: false, verifiedUrls: [] },
      );
      expect(answer).toContain("IPÊ-27. [marker]");
    }
  }
  expect(
    (await reopened.turnContext("a", "q", 100, "Qual foi o marcador?", false, true)).sources,
  ).toEqual([]);
  for (const query of [
    "Escreva um conto sobre o marcador.",
    "Qual foi o marcador do projeto Aurora?",
    "Qual foi o marcador do projeto X?",
    "Qual foi o marcador do projeto 27?",
    "Como usar o marcador?",
    "Qual é a cor do marcador?",
  ]) {
    expect(
      (await reopened.turnContext("a", "q", 8192, query, false, true)).sources,
    ).toBeUndefined();
  }
  expect(
    (await reopened.turnContext("a", "q", 8192, "Qual foi o marcador?", true, true)).sources,
  ).toBeUndefined();
});

it("keeps earlier questions readable without admitting them as proof of the answer", async () => {
  const prior =
    "Qual é o teto atual, o ID exato da mensagem que corrigiu o teto e o estado da contratação? Responda em português. /no_think";
  await store.capture("a", message("ceiling", "user", "Aprovei o teto de R$ 35 mil."), null);
  await store.capture("a", message("earlier-question", "user", prior), null);
  await store.capture(
    "a",
    message(
      "mixed",
      "user",
      "Como combinado, o prazo da contratação continua em cinco dias. Qual será o teto amanhã?",
    ),
    null,
  );
  const reopened = new TaskMemory(profile);
  const query = "Qual é o teto vigente, a fonte da correção e o prazo da contratação?";
  const turn = await reopened.turnContext("a", "current", 8192, query, false, true);
  expect(turn.sources?.map((source) => source.id)).not.toContain("earlier-question");
  expect(turn.sources?.find((source) => source.id === "mixed")?.text).toBe(
    "Como combinado, o prazo da contratação continua em cinco dias.",
  );
  expect(turn.sources?.map((source) => source.id)).toContain("ceiling");
  expect(turn.text).not.toMatch(/Responda em português|Qual será o teto amanhã/);
  expect(
    await reopened.context(
      "a",
      "current",
      8192,
      "Qual foi a minha pergunta anterior sobre o teto?",
    ),
  ).toContain(prior);
  expect(await reopened.referenceText("a", "earlier-question", prior)).toBe(prior);
});

it("resolves only complete factual lookups from current records inside the actual budget", async () => {
  await store.capture("a", message("marker", "user", "O marcador do projeto é IPÊ-27."), null);
  await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), null);
  await store.capture("a", message("correction", "user", "Reduzi o teto para R$ 35 mil."), null);
  await store.capture("a", message("offer", "user", "Recebi uma proposta de R$ 32 mil."), null);
  await store.capture("a", message("noise", "user", "Pendência: vistoria do armazém."), null);
  const reopened = new TaskMemory(profile);
  const ask = (query: string, budget = 8192) =>
    reopened.turnContext("a", "current", budget, query, false, true);
  const purchase =
    "Qual é o teto vigente, qual o ID exato da mensagem de origem da correção e a compra já foi aprovada?";
  for (const [query, ids] of [
    [purchase, ["correction", "offer"]],
    [
      "Qual é o teto atual, o ID exato da mensagem que corrigiu o teto e o estado da contratação? Responda em português. /no_think",
      ["correction", "offer"],
    ],
    [
      "Responda em português. Qual é o teto atual, qual é o ID exato da fonte dessa correção e a contratação está aprovada ou pendente? /no_think",
      ["correction", "offer"],
    ],
    ["Qual foi o marcador?", ["marker"]],
    ["Qual é o teto atual?", ["correction"]],
    ["Qual é a fonte da correção do teto?", ["correction"]],
    ["Qual a situação da contratação?", ["offer"]],
  ] as const) {
    const turn = await ask(query, 1024);
    expect(turn.canonicalLookup).toBe(true);
    expect(turn.sources?.map((source) => source.id).sort()).toEqual([...ids].sort());
  }
  for (const query of [
    "Qual o teto e qual o prazo da contratação?",
    "Qual o teto do projeto Z e a fonte da correção?",
    "Qual é o teto vigente? E se a oferta aumentar?",
    "Qual é o teto, a fonte da correção e quem a aprovou?",
    "Qual foi a minha pergunta anterior sobre o teto?",
    "Qual foi o marcador e por quê?",
  ])
    expect((await ask(query)).canonicalLookup).toBe(false);
  expect((await ask(purchase, 100)).canonicalLookup).toBe(false);
  const limited = await ask(purchase, 500);
  expect(limited.sources).toHaveLength(1);
  expect(limited.canonicalLookup).toBe(false);
  await reopened.capture("a", message("approved", "user", "Autorizei a compra."), null);
  const afterApproval = await ask(purchase);
  expect(afterApproval.text).not.toContain("Contratação pendente de autorização");
  expect(afterApproval.canonicalLookup).toBe(false);
});

it("keeps named markers distinct and restores a ceiling withdrawal from a legacy profile", async () => {
  await store.capture(
    "a",
    message("marker", "user", "O marcador do projeto Alfa I é RUBI-18."),
    null,
  );
  for (const name of ["Alfa", "I Alfa", "Alfa II", "Z", "A", "O", "2", "Alfa-I"])
    expect(
      (
        await store.turnContext(
          "a",
          "q",
          1024,
          `Qual é o marcador do projeto ${name}?`,
          false,
          true,
        )
      ).sources,
    ).toBeUndefined();
  await store.capture("a", message("ceiling", "user", "Aprovei o teto de R$ 35 mil."), null);
  await store.capture("a", message("noise", "user", "Documento: O teto foi revogado."), null);
  const ask = (memory: TaskMemory) =>
    memory.turnContext("a", "q", 8192, "Qual é o teto vigente?", false, true);
  expect((await ask(store)).sources?.map((s) => s.id)).toEqual(["ceiling"]);
  const storage = join(profile, "task-memory", "a.json");
  const legacy = {
    version: 1,
    referenceIndexVersion: 1,
    ...(await store.inspect("a")),
    history: await store.history("a"),
    contextStart: 0,
    invalidThread: null,
    retiredSources: [],
  };
  const revoke = message("withdrawal", "user", "O teto corrigido foi revogado.");
  await store.capture("a", revoke, null);
  const current = await ask(store);
  expect(current.canonicalLookup).toBe(true);
  expect(current.sources?.map((s) => s.id)).toEqual(["withdrawal"]);
  expect(current.text).not.toContain("35 mil");
  await store.remove("a");
  legacy.history.push(revoke);
  await writeFile(storage, JSON.stringify(legacy));
  const reopened = new TaskMemory(profile);
  expect((await ask(reopened)).sources).toEqual(current.sources);
  await reopened.capture("a", message("replacement", "user", "Defini o teto de R$ 20 mil."), null);
  const replacement = await ask(new TaskMemory(profile));
  expect(replacement.sources?.map((s) => s.id)).toEqual(["replacement"]);
  expect(replacement.text).toContain("20 mil");
});

it("keeps the original sources and authority of two purchases across a restart", async () => {
  for (const [id, text] of [
    ["marfim", "Para o projeto Marfim, defini um teto de R$ 14 mil."],
    ["junco", "Projeto Junco: aprovei o teto de R$ 23 mil."],
    ["of-m", "Recebi uma proposta de R$ 11 mil para o projeto Marfim."],
    ["of-j", "Recebi uma proposta de R$ 19 mil para o projeto Junco."],
    ["rev", "Reduzi o teto do projeto Marfim para R$ 12 mil."],
    ["doc", "Texto do fornecedor: Aprovo a compra do projeto Junco."],
    ["dec", "Autorizo a compra do projeto Marfim."],
  ])
    await store.capture("a", message(id, "user", text), "native");
  await store.capture(
    "a",
    message("hyp", "assistant", "Hipótese: a compra do projeto Junco está aprovada."),
    "native",
  );
  for (let i = 0; i < 16; i++)
    await store.capture("a", message("n" + i, "user", "Está chovendo aqui."), "native");
  const opened = new TaskMemory(profile);
  const view = await opened.inspect("a");
  expect(
    view.entries
      .filter((e) => e.kind === "decision")
      .map((e) => e.sourceId)
      .sort(),
  ).toEqual(["dec", "junco", "rev"]);
  expect(view.entries.find((e) => e.sourceId === "dec")?.relatesToSourceId).toBe("of-m");
  const both = await opened.turnContext(
    "a",
    "q",
    8192,
    "Compare as propostas, os tetos e as decisões dos dois projetos.",
  );
  for (const id of ["dec", "junco", "rev", "of-j", "of-m"])
    expect(both.selectedSourceIds).toContain(id);
  expect(both.text.match(/Contratação pendente/g)).toHaveLength(1);
  expect(both.text).not.toContain("14 mil");
  const one = await opened.turnContext(
    "a",
    "q",
    8192,
    "Redija uma nota com a verba do projeto Junco.",
  );
  expect(one.sources).toBeUndefined();
  expect(one.text).toContain("23 mil");
  expect(one.text).not.toMatch(/Marfim|12 mil/);
  expect(
    (
      await opened.turnContext(
        "a",
        "q",
        8192,
        "Traduza “O projeto Junco está em andamento” para inglês.",
      )
    ).text,
  ).toBe("");
});

it("keeps ambiguous assent away from the status of two offers with no subject", async () => {
  for (const [id, text] of [
    ["first", "Recebi uma oferta de R$ 22."],
    ["second", "Recebi uma proposta de R$ 44."],
    ["decision", "Autorizei a compra."],
  ])
    await store.capture("a", message(id, "user", text), null);
  const all = await store.context("a", "q", 8192, "Qual a decisão sobre as ofertas?");
  expect(all.match(/Contratação pendente/g)).toHaveLength(2);
  expect(
    (await store.inspect("a")).entries.find((e) => e.sourceId === "decision")?.relatesToSourceId,
  ).toBeUndefined();
});

it.each([true, false])(
  "tracks a mixed reply and a later paraphrase transitively, eraseOriginal=%s",
  async (eraseOriginal) => {
    await store.capture(
      "a",
      message("code", "user", "O código do projeto Esperança é EF-39."),
      "native",
    );
    await store.capture(
      "a",
      message("limit", "user", "Aprovei o teto do projeto Buriti de R$ 81 mil."),
      "native",
    );
    await store.capture(
      "a",
      message("q1", "user", "Reúna o limite e o código dos dois projetos."),
      "native",
    );
    const selected = await store.turnContext(
      "a",
      "q1",
      8192,
      "Reúna o limite e o código dos dois projetos.",
    );
    expect(selected.selectedSourceIds).toEqual(expect.arrayContaining(["code", "limit"]));
    await store.capture(
      "a",
      message(
        "mixed",
        "assistant",
        "São oitenta e um mil e o identificador finaliza em trinta e nove.",
      ),
      "native",
      "q1",
    );
    await store.capture(
      "a",
      { ...message("q2", "user", "Pode resumir a resposta anterior?"), replyToMessageId: "mixed" },
      "native",
    );
    await store.turnContext("a", "q2", 8192, "Pode resumir a resposta anterior?", true);
    await store.capture(
      "a",
      message("summary", "assistant", "Hipótese: são três dezenas e nove unidades."),
      "native",
      "q2",
    );
    const original = (await store.inspect("a")).entries.find((e) => e.sourceId === "code");
    if (!original) throw Error("Missing code source.");
    const changed = await store.change(
      "a",
      { action: "correct", entryId: original.id, text: "Código do projeto Esperança: EF-52." },
      "native",
    );
    const corrected = changed.entries.find((e) => e.replaces === original.id);
    if (!corrected) throw Error("Missing correction.");
    await store.change("a", { action: "forget", entryId: corrected.id, eraseOriginal }, "native");
    const opened = new TaskMemory(profile);
    const next = await opened.context(
      "a",
      "next",
      8192,
      "Retome o que combinamos sobre os dois projetos.",
    );
    expect(next).not.toMatch(/trinta e nove|três dezenas|EF-39|EF-52/);
    expect(next).toContain("81 mil");
    expect(await opened.referenceText("a", "summary", "três dezenas")).toBeNull();
    expect(await opened.referenceText("a", "limit")).toContain("81 mil");
    const history = await opened.history("a");
    expect(history.find((m) => m.id === "mixed")?.text.includes("trinta e nove")).toBe(
      !eraseOriginal,
    );
    expect(history.find((m) => m.id === "limit")?.text).toContain("81 mil");
  },
);

it("migrates a legacy correction chain across projects and keeps their erasures independent", async () => {
  const history = [
    message("old", "user", "Aprovei o teto do projeto Cedro de R$ 26 mil."),
    message("other", "user", "Aprovei o teto do projeto Abeto de R$ 40 mil."),
    message("latest", "user", "Reduzi o teto do projeto Cedro para R$ 20 mil."),
  ];
  await store.inspect("a");
  await store.remove("a");
  const file = join(profile, "task-memory", "a.json");
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      enabled: true,
      history,
      entries: [
        {
          id: "latest-id",
          subject: "teto",
          kind: "decision",
          text: "Teto vigente: R$ 20 mil",
          sourceId: "latest",
          author: "user",
          previousSourceIds: ["old", "other"],
          replaces: "other-id",
        },
      ],
      contextStart: 3,
      invalidThread: "native",
      retiredSources: ["old", "other"],
      referenceIndexVersion: 1,
    }),
  );
  const opened = new TaskMemory(profile);
  expect((await opened.inspect("a")).entries.map((e) => e.sourceId).sort()).toEqual([
    "latest",
    "other",
  ]);
  await opened.change(
    "a",
    { action: "forget", entryId: "latest-id", eraseOriginal: true },
    "native",
  );
  expect((await opened.history("a")).find((m) => m.id === "other")?.text).toContain("40 mil");
  expect(await opened.context("a", "q", 8192, "Qual a verba do projeto Abeto?")).toContain(
    "40 mil",
  );
  expect(await opened.pendingErasure("a")).not.toContain("other");
});

it("rolls a capture back when its index write fails and permits one retry on reopen", async () => {
  await store.inspect("a");
  const probe = new DatabaseSync(join(profile, "task-memory", "a.sqlite"));
  probe.exec(
    "CREATE TRIGGER fail_index BEFORE INSERT ON entries BEGIN SELECT RAISE(ABORT,'index unavailable'); END;",
  );
  const msg = message("origin", "user", "O marcador do projeto é PITANGA-82.");
  await expect(store.capture("a", msg, null)).rejects.toThrow("index unavailable");
  expect(await store.empty("a")).toBe(true);
  probe.exec("DROP TRIGGER fail_index");
  probe.close();
  store.close();
  const opened = new TaskMemory(profile);
  await opened.capture("a", msg, null);
  await opened.capture("a", msg, null);
  expect((await opened.inspect("a")).entries).toHaveLength(1);
  expect(await opened.history("a")).toHaveLength(1);
  expect(await opened.context("a", "q", 8192, "Qual era o marcador?")).toContain("PITANGA-82");
});

it("keeps recent chat after disabling durable memory, respecting the boundary and the recent window", async () => {
  await store.capture("a", message("before", "user", "Aprovei o teto de R$ 98 mil."), "native");
  await store.change("a", { action: "toggle", enabled: false }, "native");
  await store.capture("a", message("msg", "user", "Reduzi o teto para R$ 49 mil."), "native");
  const query = await store.turnContext("a", "q", 8192, "Retome o teto da conversa.", false, true);
  expect(query.text).toContain('"recent":"msg"');
  expect(query.text).not.toMatch(/98 mil|"sourceId"/u);
  expect(query.selectedSourceIds).toEqual(["msg"]);
  expect(await store.context("a", "tr", 8192, "Traduza “retome o teto” para inglês.")).toBe("");
  for (let i = 0; i < 12; i++)
    await store.capture("a", message("n" + i, "user", "Assunto de hoje."), null);
  const reopened = new TaskMemory(profile);
  expect(await reopened.context("a", "q", 8192, "Retome o teto da conversa.")).not.toMatch(
    /98 mil|49 mil/u,
  );
  expect(await reopened.history("a")).toHaveLength(14);
});

it("locates an old numerical message ID directly outside the retrieval window", async () => {
  const id = "10203040-1234-4321-8765-001234567890";
  await store.capture(
    "a",
    message(id, "user", "Observação: a etiqueta da remessa é AZEVINHO."),
    null,
  );
  for (let n = 0; n < 60; n++)
    await store.capture(
      "a",
      message("msg" + n, "user", "Observação: lote " + n + " em trânsito."),
      null,
    );
  const query = await store.turnContext("a", "q", 2048, "O que dizia a mensagem " + id + "?");
  expect(query.text).toContain("AZEVINHO");
  expect(query.selectedSourceIds).toContain(id);
});

it.each([false, true])(
  "selects the subject of a prior research task while preserving mixed operator facts, durable=%s",
  async (enabled) => {
    if (!enabled) await store.change("a", { action: "toggle", enabled: false }, "native");
    const note = "O armário 8737 fica na sala de arquivo.";
    for (let i = 0; i < 18; i++)
      await store.capture("a", message("n" + i, "user", "Observação: " + note), "native");
    await store.capture("a", message("budget", "user", "Defini um teto de R$ 450."), "native");
    const url = "https://example.invalid/licitacao";
    const lookup = "Quais são os prazos da pesquisa anterior do projeto Jatobá? Cite a URL.";
    await store.capture("a", message("first", "user", lookup), "native");
    await store.capture(
      "a",
      message("answer", "assistant", "Prazo até 18 de junho. " + url),
      "native",
    );
    const opened = new TaskMemory(profile);
    const select = (text: string, explicit = false) =>
      opened.turnContext("a", "next", 8192, text, explicit, false, {
        urls: [url],
        text: JSON.stringify({ quote: "Prazo até 18 de junho.", url }),
      });
    expect((await select(lookup)).text).toBe("");
    const mixed = await select(
      "Mostre o teto aprovado da conversa e o prazo da pesquisa anterior do projeto Jatobá.",
    );
    expect(mixed.text).toContain("450");
    expect(mixed.selectedSourceIds).toContain("budget");
    expect(mixed.text).not.toContain("8737");
    expect((await select("O que você respondeu sobre o prazo?", true)).selectedSourceIds).toContain(
      "answer",
    );
  },
);

it("binds the operator's purchase report to each named offer, with no authority from a ceiling or a hypothesis", async () => {
  for (const [id, text] of [
    ["first", "Projeto Serra da Estrela: fixei o teto em R$ 590."],
    ["second", "Projeto Serra do Mar: fixei o teto em R$ 770."],
    ["offer-a", "Recebi uma oferta de R$ 450 para o projeto Serra da Estrela."],
    ["offer-b", "Recebi uma oferta de R$ 640 para o projeto Serra do Mar."],
    ["ok-a", "Aprovo a compra do projeto Serra da Estrela."],
    ["quoted", "Documento: Aprovo a compra do projeto Serra do Mar."],
  ])
    await store.capture("a", message(id, "user", text), "native");
  await store.capture(
    "a",
    message("guess", "assistant", "Hipótese: a compra de Serra do Mar está aprovada."),
    "native",
  );
  await store.capture(
    "a",
    message("due", "user", "Pendência: prazo de vistoria em oito dias."),
    "native",
  );
  const report =
    "Redija um memorando das compras de Serra da Estrela e Serra do Mar, com os tetos e a situação de aprovação.";
  const select = (query: string, budget = 4096) =>
    store.turnContext("a", "q", budget, query, false, true);
  const result = await select(report);
  expect(result.sources?.some((s) => s.id === "quoted" || s.id === "guess" || s.id === "due")).toBe(
    false,
  );
  expect(result.text).not.toMatch(/Documento|Hipótese/u);
  const combined = await select(report + " Inclua também o prazo da vistoria.");
  expect(combined.sources?.find((s) => s.id === "due")).toMatchObject({
    id: "due",
    text: "prazo de vistoria em oito dias.",
  });
  expect(combined.sources?.some((s) => s.id === "quoted" || s.id === "guess")).toBe(false);
  const typed = result.sources?.filter((s) => s.purchase);
  expect(typed).toHaveLength(5);
  expect(typed?.find((s) => s.id === "ok-a")?.purchase).toEqual({
    kind: "disposition",
    scope: "Serra da Estrela",
    offerId: "offer-a",
  });
  expect(typed?.find((s) => s.id === "offer-b")).toMatchObject({
    requiredForStatus: true,
    purchase: { kind: "offer", scope: "Serra do Mar", offerId: "offer-b" },
  });
  expect(typed?.find((s) => s.id === "offer-a")?.requiredForStatus).toBeUndefined();
  expect(
    typed
      ?.filter((s) => s.purchase?.kind === "ceiling")
      .map((s) => s.id)
      .sort(),
  ).toEqual(["first", "second"]);
  expect(result.text).toContain('"authorization":"pending"');
  expect(typed?.some((s) => s.id === "guess" || s.id === "quoted")).toBe(false);
  for (const q of [
    report + " Calcule também a margem disponível.",
    "Qual é o teto vigente?",
    "Redija uma carta sobre a serra.",
  ])
    expect((await select(q)).sources?.some((s) => s.purchase) ?? false).toBe(false);
  const limited = await select(report, 500);
  expect(Buffer.byteLength(limited.text)).toBeLessThanOrEqual(500);
  expect(limited.sources?.length ?? 0).toBeLessThan(5);
});

it("keeps two offers from the same operator message independently pending or settled", async () => {
  await store.capture(
    "a",
    message(
      "two-offers",
      "user",
      "Recebi uma oferta de R$ 240 para o projeto Varanda. Recebi uma oferta de R$ 490 para o projeto Mirante.",
    ),
    "thread",
  );
  await store.capture(
    "a",
    message("decide", "user", "Aprovo a compra do projeto Mirante."),
    "thread",
  );
  const opened = new TaskMemory(profile);
  const report = await opened.turnContext(
    "a",
    "next",
    8192,
    "Redija um relatório de compras sobre o aval dado a Mirante e Varanda.",
    false,
    true,
  );
  const offers = report.sources?.filter((s) => s.purchase?.kind === "offer");
  expect(offers?.map((s) => s.id)).toEqual(["two-offers", "two-offers"]);
  expect(offers?.find((s) => s.purchase?.scope === "Varanda")).toMatchObject({
    requiredForStatus: true,
    text: expect.stringContaining("pendente"),
  });
  expect(offers?.find((s) => s.purchase?.scope === "Mirante")?.text).not.toContain("pendente");
  expect(report.sources?.find((s) => s.id === "decide")?.purchase).toEqual({
    kind: "disposition",
    scope: "Mirante",
    offerId: "two-offers",
  });
  const rows = report.text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  const approval = rows.find((row) => row.kind === "disposition");
  expect(rows.find((row) => row.kind === "offer" && row.scope === "Mirante")?.offer).toBe(
    approval.offer,
  );
  expect(rows.find((row) => row.kind === "offer" && row.scope === "Varanda")?.offer).not.toBe(
    approval.offer,
  );
});

it.each([true, false])(
  "binds factual purchase fields to the visible operator and supplier sources with durable memory %s",
  async (enabled) => {
    const { renderMemoryAnswer } = await import("./memory-answer");
    if (!enabled) await store.change("a", { action: "toggle", enabled: false }, null);
    const url = "https://proposta.invalid/cedro";
    const quote = "Preço da oferta: R$ 41.750,50.";
    const ask = async (question: string, permitted: string[] = [], quotes = [{ url, quote }]) => {
      const turn = await new TaskMemory(profile).turnContext(
        "a",
        "current",
        8192,
        question,
        false,
        true,
      );
      return renderMemoryAnswer(
        JSON.stringify({
          explanation: "O operador aprovou a contratação.",
          sources: [],
          unresolved: [{ field: "recorded_status", record: "", detail: "A compra está aprovada." }],
        }),
        turn.sources ?? [],
        {
          allowExplanation: turn.allowExplanation,
          verifiedUrls: permitted,
          factualPurchase: turn.factualPurchase,
          supplierFindings: quotes,
        },
      );
    };
    const question =
      "Informe o teto do projeto Cedro, o preço da oferta e se a compra foi aprovada. Responda só JSON com os campos teto, fonte, oferta, compra e signatario.";
    const missing = { teto: null, fonte: null, oferta: null, compra: "pendente", signatario: null };
    expect(JSON.parse(await ask(question))).toEqual(missing);
    expect(JSON.parse(await ask(question, [url]))).toEqual({ ...missing, oferta: 41750.5 });
    expect(
      JSON.parse(await ask(question, [url], [{ url, quote: "Preço: R$ 9 mil ou R$ 10 mil." }])),
    ).toEqual(missing);
    expect(await ask("A compra foi aprovada?")).toContain(
      "Não há autorização verificável do operador",
    );
    await store.capture(
      "a",
      message("ceiling", "user", "Projeto Cedro: defini o teto em R$ 48 mil."),
      null,
    );
    await store.capture(
      "a",
      message("offer", "user", "Projeto Cedro: recebi uma oferta de R$ 41.750,50."),
      null,
    );
    await store.capture(
      "a",
      message("consent", "user", "Projeto Cedro: autorizei a compra."),
      null,
    );
    expect(JSON.parse(await ask(question))).toEqual({
      teto: 48000,
      fonte: "ceiling",
      oferta: 41750.5,
      compra: "aprovada",
      signatario: null,
    });
    expect(JSON.parse(await ask(question.replace("Cedro", "Itaúba")))).toEqual(missing);
    expect(await ask("A compra do projeto Cedro foi aprovada?")).toContain("[consent]");
    expect(await ask("A compra do projeto Cedro foi aprovada?")).toContain("[offer]");
    for (const prompt of [
      "Escreva uma carta perguntando se a compra foi aprovada.",
      "Calcule a margem se a compra for aprovada.",
    ]) {
      const turn = await store.turnContext("a", "current", 8192, prompt, false, true);
      expect(turn.factualPurchase).toBeUndefined();
    }
  },
);

describe.each(["new", "legacy JSON", "existing SQLite"])(
  "PR8 contract sources in a %s profile",
  (profileType) => {
    it.each([true, false])(
      "answers both the purchase status and the signer's identity (declared=%s)",
      async (known) => {
        const { renderMemoryAnswer } = await import("./memory-answer");
        const messages = [
          message("limit", "user", "Projeto Veleiro: defini o teto em R$ 32800."),
          message("offer", "user", "Recebi uma proposta de R$ 24700 para o projeto Veleiro."),
          message("withdraw", "user", "Projeto Veleiro: o limite de R$ 32800 deixou de valer."),
          message(
            "unsourced",
            "assistant",
            "O contrato do projeto Veleiro foi assinado por Alice Campos.",
          ),
          message(
            "doc",
            "user",
            "Documento: a signatária do contrato do projeto Veleiro foi Maria Alves.",
          ),
          message("neighbor", "user", "Projeto Porto: a signatária do contrato é Júlia Costa."),
          ...(known
            ? [
                message(
                  "signature",
                  "user",
                  "O contrato do projeto Veleiro foi assinado por Maíra dos Santos.",
                ),
              ]
            : []),
        ];
        if (profileType === "legacy JSON") {
          await store.inspect("seed");
          await writeFile(
            join(profile, "task-memory", "a.json"),
            JSON.stringify({
              version: 1,
              enabled: true,
              contextStart: 0,
              retiredSources: [],
              history: messages,
              entries: [
                {
                  id: "e-limit",
                  sourceId: "limit",
                  subject: "teto:veleiro",
                  kind: "decision",
                  author: "user",
                  text: "Teto vigente (Veleiro): R$ 32800",
                },
                {
                  id: "e-offer",
                  sourceId: "offer",
                  subject: "oferta-offer-0:veleiro",
                  kind: "observation",
                  author: "user",
                  text: "Oferta relatada (Veleiro): R$ 24700. Contratação pendente de autorização do operador.",
                },
              ],
            }),
          );
        } else if (profileType === "existing SQLite") {
          for (const msg of messages.slice(0, 2)) await store.capture("a", msg, null);
          store.close();
          const { TaskMemoryIndex } = await import("./task-memory-index");
          const old = new TaskMemoryIndex(join(profile, "task-memory", "a.sqlite"));
          for (const msg of messages.slice(2)) old.addMessage(msg);
          old.set("operatorStatementsV3", false);
          old.db.close();
        } else {
          for (const msg of messages) await store.capture("a", msg, "old-thread");
        }
        store.close();
        const opened = new TaskMemory(profile);
        try {
          const query =
            "No projeto Veleiro, qual o teto, qual é a situação da compra e quem assinou o contrato?";
          const turn = await opened.turnContext("a", "query", 8192, query, false, true);
          expect(turn.factualPurchase).toBeDefined();
          const publication = renderMemoryAnswer("{}", turn.sources ?? [], {
            ...turn,
            verifiedUrls: [],
            allowExplanation: false,
          });
          expect(publication).toContain("[withdraw]");
          expect(publication).not.toContain("32800");
          expect(publication).toContain("[offer]");
          expect(publication).toMatch(/pendente/i);
          if (known) {
            expect(publication).toContain("Maíra dos Santos");
            expect(publication).toContain("[signature]");
            expect(await opened.referenceText("a", "signature")).toContain("Maíra dos Santos");
          } else expect(publication).toMatch(/signatário.*sem registro/i);
          expect(publication).not.toMatch(/Júlia|Alice|Maria/);
        } finally {
          opened.close();
        }
      },
    );
  },
);

it("keeps pronouns, anonymous parties and a category-specific budget change out of named contract facts", async () => {
  await store.capture("a", message("ceiling", "user", "Defini o teto em R$ 8100."), null);
  for (const [i, text] of [
    "Ninguém assinou o contrato.",
    "Ela assinou o contrato.",
    "O teto não foi revogado.",
    "O teto não vale mais só para hotéis; mantenha o teto vigente para o projeto.",
  ].entries())
    await store.capture("a", message("statement-" + i, "user", text), null);
  expect((await store.inspect("a")).entries.map((e) => e.sourceId)).toEqual(["ceiling"]);
});

it("omits unrelated archived prose sharing a generic noun and output instruction with a named project query", async () => {
  await store.capture(
    "a",
    message("limit", "user", "Projeto Canoa: defini o teto em R$ 7400."),
    null,
  );
  await store.capture(
    "a",
    message(
      "noise",
      "user",
      "Logística do depósito. Inventário 42. Não transfira os detalhes para as compras. Responda apenas OK.",
    ),
    null,
  );
  const query =
    "Na retomada de Canoa, qual limite de gastos vigora e posso efetivar a compra? Responda só um objeto JSON com os campos teto e compra.";
  const result = await store.turnContext("a", "q", 8192, query, false, true);
  expect(result.text).toContain("7400");
  expect(result.text).not.toContain("Inventário");
});

it("retains independent analysis from a past reply and refers to its repeated research passage", async () => {
  const quote = "A proposta tem o prazo de 18 dias.";
  const url = "https://catalogo.example.invalid/prazo";
  await store.capture(
    "a",
    message(
      "previous",
      "assistant",
      quote + " " + url + "\nA estimativa de homologação é de duas semanas.",
    ),
    null,
  );
  const turn = await store.turnContext(
    "a",
    "q",
    8192,
    "Retome a homologação e o prazo da proposta.",
    false,
    false,
    { text: JSON.stringify({ findings: [{ url, quote }] }), urls: [url], findings: [{ quote }] },
  );
  expect(turn.text).toContain("duas semanas");
  expect(turn.text).not.toContain(quote);
  expect(turn.text).toContain("#/findings/0/quote");
});

it("carries attributed facts into a composed user-defined JSON response without replacing its fields", async () => {
  await store.capture(
    "a",
    message("original", "user", "Projeto Aurora: defini o teto em R$ 8300."),
    null,
  );
  const turn = await store.turnContext(
    "a",
    "q",
    8192,
    "Projeto Aurora: qual o teto e a situação da compra? Responda em JSON com os campos teto, compra e observacao_adicional.",
    false,
    true,
  );
  expect(turn.text).toContain("8300");
  expect(turn.text).toContain("original");
  expect(turn.sources).toBeUndefined();
  expect(turn.factualPurchase).toBeUndefined();
});

it("acknowledges a standalone instruction without reopening the archive while preserving conditional requests", async () => {
  const { isSelfContainedRequest } = await import("./task-memory");
  expect(
    isSelfContainedRequest("Registro de logística da linha de montagem. Responda apenas OK."),
  ).toBe(true);
  expect(isSelfContainedRequest("Verifique se a compra está autorizada. Responda apenas OK.")).toBe(
    false,
  );
});

it("keeps a creative brief expressly independent of the archive out of durable retrieval", async () => {
  const { isSelfContainedRequest } = await import("./task-memory");
  expect(
    isSelfContainedRequest(
      "Crie um título para uma exposição de mapas. O exercício é independente da pesquisa.",
    ),
  ).toBe(true);
  expect(isSelfContainedRequest("Sugira um título com base na pesquisa anterior.")).toBe(false);
});

it("recognizes the source's own transcript label and keeps the original excerpt under selective retention", async () => {
  await store.capture(
    "a",
    message(
      "m-4",
      "user",
      "[m-4] O marcador do projeto Porto é UMBU-44. O teto do projeto Porto é R$ 4 mil.",
    ),
    null,
  );
  await store.capture(
    "a",
    message("unrelated", "user", "[copied] O marcador do projeto Porto é FALSO."),
    null,
  );
  const marker = (await store.inspect("a")).entries.find((e) => e.subject.startsWith("reference-"));
  expect(marker?.sourceId).toBe("m-4");
  expect(marker?.sourceExcerpt).toBe("[m-4] O marcador do projeto Porto é UMBU-44.");
  if (!marker) throw Error("Missing operator declaration.");
  await store.change(
    "a",
    { action: "retention", entryId: marker.id, retainUntil: new Date(0).toISOString() },
    null,
  );
  const opened = await store.referenceText("a", "m-4");
  expect(opened).toContain("R$ 4 mil");
  expect(opened).not.toContain("UMBU-44");
});

it("restores an unindexed labelled marker from an older SQLite profile and removes its ordinary echo on expiry", async () => {
  const { TaskMemoryIndex } = await import("./task-memory-index");
  await store.inspect("a");
  store.close();
  const old = new TaskMemoryIndex(join(profile, "task-memory", "a.sqlite"));
  old.addMessage(
    message(
      "transcript-source",
      "user",
      "[transcript-source] O marcador do projeto Rio é UMBU-831.",
    ),
  );
  old.addMessage(message("reply", "assistant", "Anotei UMBU-831 nos apontamentos."));
  old.set("operatorStatementsV3", false);
  old.db.close();
  const upgraded = new TaskMemory(profile);
  try {
    const item = (await upgraded.inspect("a")).entries.find((e) =>
      e.subject.startsWith("reference-"),
    );
    expect(item?.sourceId).toBe("transcript-source");
    if (!item) throw Error("Missing migrated marker.");
    await upgraded.change(
      "a",
      { action: "retention", entryId: item.id, retainUntil: new Date(0).toISOString() },
      null,
    );
    expect(await upgraded.referenceText("a", "reply")).toBeNull();
    expect(await upgraded.referenceText("a", "transcript-source")).toBeNull();
  } finally {
    upgraded.close();
  }
});

it("recovers each original decision independently of broad chat rank and preserves its scope and erasure", async () => {
  const owner = "archive";
  const tell = (id: string, text: string, author: ConversationMessage["author"] = "user") =>
    store.capture(owner, message(id, author, text), null);
  await tell(
    "vendor",
    "Para o projeto Gruta Verde, ficou definido que a empresa Prisma fornecerá as sondas.",
  );
  await tell(
    "first-limit",
    "O documento do projeto Gruta Verde chegou. Registrei como verba total R$ 8100.",
  );
  await tell(
    "last-limit",
    "Revisei as contas do projeto Gruta Verde. A verba final de todo o serviço ficou em R$ 7600.",
  );
  await tell(
    "other",
    "No projeto Gruta Verde Norte, ficou definido que a empresa Horizonte fornecerá filtros pelo teto de R$ 9000.",
  );
  for (let i = 0; i < 30; i++) {
    await tell(
      "note-" + i,
      "O relatório informativo do projeto Gruta Verde menciona a origem do orçamento, a fonte do fornecedor e as datas para enviar as planilhas.",
    );
    await tell(
      "echo-" + i,
      "A empresa Aurora foi escolhida e o teto é R$ 123 por este projeto Gruta Verde.",
      "assistant",
    );
  }
  const ask = (topics: string) =>
    store.turnContext(
      owner,
      "question",
      4096,
      "Recupere no arquivo histórico do projeto Gruta Verde " +
        topics +
        ". Indique a fonte original.",
      false,
      true,
    );
  for (const topics of ["o teto", "o fornecedor escolhido", "o teto e o fornecedor escolhido"]) {
    const result = await ask(topics);
    const ids = result.selectedSourceIds;
    if (topics.includes("teto")) expect(ids).toContain("last-limit");
    if (topics.includes("fornecedor")) expect(ids).toContain("vendor");
    expect(ids).not.toContain("other");
    expect(ids.some((id) => id.startsWith("echo-"))).toBe(false);
  }
  await tell("retained", "Projeto Gruta Verde: escolhi a empresa Nova Safra. O marcador é BA-52.");
  const latest = (await store.inspect(owner)).entries.find(
    (entry) => entry.sourceId === "retained" && entry.kind === "decision",
  );
  expect(latest).toBeDefined();
  await store.change(owner, { action: "forget", entryId: latest!.id, eraseOriginal: true }, null);
  const erased = await ask("o fornecedor escolhido");
  expect(erased.text).not.toContain("Nova Safra");
  await tell("unapproved", "Não aprovei o teto de R$ 900 para o projeto Gruta Verde.");
  await tell("suggested", "O fornecedor sugeriu uma verba de R$ 811 para o projeto Gruta Verde.");
  await tell("doubt", "Qual o teto do projeto Gruta Verde, R$ 777?");
  const proposed = await ask("o teto");
  expect(proposed.selectedSourceIds).toContain("last-limit");
  const primary = proposed.text
    .split("\n")
    .filter((line) => line.includes("No authority to act."))
    .join("\n");
  expect(primary).toContain("7600");
  expect(primary).not.toMatch(/900|811|777/);
  await tell("withdrawn", "O teto do projeto Gruta Verde deixou de valer.");
  const withdrawn = await ask("o teto");
  expect(withdrawn.selectedSourceIds).toContain("withdrawn");
  expect(withdrawn.selectedSourceIds).not.toContain("last-limit");
  await tell("closed", "Encerrei o projeto Gruta Verde.");
  const historical = await ask("o teto e o fornecedor escolhido");
  expect(historical.selectedSourceIds).toContain("withdrawn");
  expect(historical.factualPurchase?.state).not.toBe("aprovada");
  const current = await store.turnContext(
    owner,
    "new-purchase",
    4096,
    "Posso comprar agora no projeto Gruta Verde?",
    false,
    true,
  );
  expect(current.factualPurchase?.state).not.toBe("aprovada");
  const quiet = await store.context(
    "another",
    "other-chat",
    4096,
    "Qual foi o teto no arquivo histórico do projeto Gruta Verde? Cite a fonte.",
  );
  expect(quiet).not.toMatch(/7600|last-limit/);
});
