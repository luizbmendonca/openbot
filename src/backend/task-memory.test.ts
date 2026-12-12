// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    await store.capture("a", message("record", "user", "Aprovei um teto de R$ 75 mil."), null);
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
    expect(context).toContain('"sourceRole":"operator correction"');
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
    const before = JSON.parse(await readFile(file, "utf8"));
    delete before.referenceIndexVersion;
    delete before.invalidatedAt;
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
    expect(context).toContain('"sourceRole":"operator correction"');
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
      ["Qual é o clima na cidade?", false],
      [question, true],
    ] as const) {
      const answer = await storeAfterRestart.context("a", "", 8192, request, explicitReply);
      expect(answer).toContain("No correction ID");
    }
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
  const legacy = JSON.parse(await readFile(storage, "utf8"));
  const revoke = message("withdrawal", "user", "O teto corrigido foi revogado.");
  await store.capture("a", revoke, null);
  const current = await ask(store);
  expect(current.canonicalLookup).toBe(true);
  expect(current.sources?.map((s) => s.id)).toEqual(["withdrawal"]);
  expect(current.text).not.toContain("35 mil");
  legacy.history.push(revoke);
  await writeFile(storage, JSON.stringify(legacy));
  const reopened = new TaskMemory(profile);
  expect((await ask(reopened)).sources).toEqual(current.sources);
  await reopened.capture("a", message("replacement", "user", "Defini o teto de R$ 20 mil."), null);
  const replacement = await ask(new TaskMemory(profile));
  expect(replacement.sources?.map((s) => s.id)).toEqual(["replacement"]);
  expect(replacement.text).toContain("20 mil");
});
