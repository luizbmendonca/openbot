// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import { parseTaskMemoryChange, REMOVED_SOURCE_TEXT } from "../shared/task-memory";
import { renderMemoryAnswer } from "./memory-answer";
import { TaskMemory } from "./task-memory";

let directory: string;
let store: TaskMemory;
const msg = (
  id: string,
  text: string,
  author: ConversationMessage["author"] = "user",
): ConversationMessage => ({
  id,
  text,
  author,
  status: "completed",
  createdAt: new Date().toISOString(),
});
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "task-retention-"));
  store = new TaskMemory(directory);
});
afterEach(async () => {
  vi.useRealTimers();
  store.close();
  await rm(directory, { recursive: true, force: true });
});

it("keeps the original source ID and its permitted sentence as soon as one claim expires, before mailbox cleanup and after restart", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-03-10T10:00:00.000Z");
  const original = "Aprovei o teto de R$ 8 mil. O marcador do projeto é MANDACARU-72.";
  await store.capture("main", msg("mixed", original), "old-native");
  const entries = (await store.inspect("main")).entries;
  const marker = entries.find((item) => item.subject.startsWith("reference-"))!;
  const ceiling = entries.find((item) => item.subject === "teto")!;
  await store.change(
    "main",
    parseTaskMemoryChange({
      action: "retention",
      entryId: marker.id,
      retainUntil: "2026-03-10T10:01:00Z",
    }),
    "old-native",
  );
  await store.change(
    "main",
    parseTaskMemoryChange({
      action: "retention",
      entryId: ceiling.id,
      retainUntil: "2027-03-10T10:00:00Z",
    }),
    "old-native",
  );
  const q = "Qual é o teto e qual é o marcador?";
  await store.capture("main", msg("first", q), "old-native");
  const before = await store.turnContext("main", "first", 8192, q, false, true);
  expect(before.text).toContain("MANDACARU-72");
  expect(before.text).toContain("8 mil");
  expect(await store.referenceText("main", "mixed", original)).toBe(original);
  await store.capture(
    "main",
    msg("echo", "O resumo informa MANDACARU-72.", "assistant"),
    "old-native",
    "first",
  );
  await store.capture(
    "main",
    { ...msg("rq", "Resuma a mensagem anterior."), replyToMessageId: "echo" },
    "old-native",
  );
  await store.turnContext("main", "rq", 8192, "Resuma a mensagem anterior.", true);
  await store.capture(
    "main",
    msg("summary", "Confirmei a chave da revisão.", "assistant"),
    "old-native",
    "rq",
  );
  vi.setSystemTime("2026-03-10T10:01:00Z");
  for (let pass = 0; pass < 2; pass++) {
    const turn = await store.turnContext("main", "next", 8192, q, false, true);
    expect(turn.text).not.toContain("MANDACARU");
    expect(turn.text).toContain("8 mil");
    const published = renderMemoryAnswer('{"explanation":"invented"}', turn.sources ?? [], {
      ...turn,
      verifiedUrls: [],
    });
    expect(published).toMatch(/8 mil.*\[mixed\]/);
    expect(published).toMatch(/marcador indisponível/i);
    expect(await store.referenceText("main", "mixed", original)).toBe(
      "Aprovei o teto de R$ 8 mil.",
    );
    expect(await store.referenceText("main", "summary")).toBeNull();
    expect((await store.history("main")).find((m) => m.id === "echo")?.text).toBe(
      REMOVED_SOURCE_TEXT,
    );
    expect(await store.pendingErasure("main")).toEqual(
      expect.arrayContaining(["mixed", "echo", "summary"]),
    );
    expect(await store.staleThread("main", "old-native")).toBe(true);
    expect(
      (await readFile(join(directory, "task-memory", "main.sqlite"))).includes(
        Buffer.from("MANDACARU"),
      ),
    ).toBe(false);
    store.close();
    store = new TaskMemory(directory);
  }
});

it.each(["json", "sqlite"])(
  "keeps ordinary operator prose and removes an unindexed legacy assistant echo after a source is erased (%s)",
  async (format) => {
    await mkdir(join(directory, "task-memory"));
    const source = msg("marker", "O identificador do projeto é MURICI-834.");
    const unrelated = msg("independent", "A equipe de manutenção ficará no galpão de Sorocaba.");
    const echo = msg("reply", "Segundo a conversa, vamos usar MURICI-834.", "assistant");
    await writeFile(
      join(directory, "task-memory", "main.json"),
      JSON.stringify({
        version: 1,
        history: [source, unrelated, echo],
        enabled: true,
        contextStart: 0,
        invalidThread: null,
        retiredSources: [],
        entries: [],
      }),
    );
    if (format === "sqlite") {
      await store.inspect("main");
      store.close();
      // The preceding release imported the JSON, removed it and did not persist echo dependencies.
      const db = new DatabaseSync(join(directory, "task-memory", "main.sqlite"));
      db.exec("DELETE FROM dependencies; DELETE FROM settings WHERE key='legacyDependenciesV1'");
      db.close();
      store = new TaskMemory(directory);
    }
    const reference = (await store.inspect("main")).entries.find(
      (item) => item.sourceId === "marker",
    )!;
    await store.change(
      "main",
      { action: "forget", entryId: reference.id, eraseOriginal: true },
      "stale-thread",
    );
    store.close();
    store = new TaskMemory(directory);
    expect(await store.referenceText("main", "reply", echo.text)).toBeNull();
    expect(await store.referenceText("main", "independent")).toBe(unrelated.text);
    const context = await store.context(
      "main",
      "next",
      8192,
      "Onde ficará a equipe de manutenção?",
    );
    expect(context).toContain("Sorocaba");
    expect(context).toContain("independent");
    expect(JSON.stringify(await store.history("main"))).not.toContain("MURICI");
  },
);

it("shares only the scoped operator choice and presentation preference, correcting and closing independently", async () => {
  await store.capture(
    "one",
    msg("research", "A pesquisa encontrou os fornecedores B, C e D.", "assistant"),
    "old",
  );
  await store.capture("one", msg("choice", "Escolhemos B para o projeto Farol."), "old");
  await store.capture("one", msg("format", "Prefiro relatórios em tópicos."), "old");
  await store.capture("two", msg("local", "Para o Farol, use tabelas."), null);
  let context = await store.context("two", "turn", 8192, "Prepare o relatório do projeto Farol.");
  expect(context).toContain("choice");
  expect(context).not.toContain("format");
  expect(context).toContain("local");
  expect(context).not.toContain("fornecedores B, C e D");
  await store.capture("two", msg("elsewhere", "Prepare o relatório do projeto Orvalho."), null);
  context = await store.context(
    "two",
    "elsewhere",
    8192,
    "Prepare o relatório do projeto Orvalho.",
  );
  expect(context).toContain("format");
  expect(context).not.toContain("choice");
  expect(context).not.toContain("tabelas");
  expect(await store.referenceText("two", "format")).toBe("Prefiro relatórios em tópicos.");
  await store.capture("one", msg("revised", "Agora prefiro relatórios em texto corrido."), "old");
  await store.capture("two", msg("closed", "Encerramos o projeto Farol."), null);
  context = await store.context("two", "last", 8192, "Prepare o relatório do projeto Farol.");
  expect(context).toContain("texto corrido");
  expect(context).not.toMatch(/em tópicos|use tabelas|Escolhemos B/u);
  const agent = await store.turnContext(
    "three",
    "agent",
    8192,
    "Prepare o relatório do projeto Farol.",
    false,
    false,
    undefined,
    false,
  );
  expect(agent.text).not.toContain("texto corrido");
  expect(await store.referenceText("one", "research")).toContain("fornecedores B, C e D");
});

it("distinguishes shared prefixes and supports explicit simultaneous mentions", async () => {
  await store.capture("main", msg("one", "O teto do projeto Sol é R$ 4 mil."), null);
  await store.capture("main", msg("two", "O teto do projeto Sol Nascente é R$ 8 mil."), null);
  for (const [project, own, other] of [
    ["Sol", "4 mil", "8 mil"],
    ["Sol Nascente", "8 mil", "4 mil"],
  ]) {
    const text = await store.context(
      "main",
      "q",
      8192,
      "Qual é o teto do projeto " + project + "?",
    );
    expect(text).toContain(own);
    expect(text).not.toContain(other);
  }
  const both = await store.context(
    "main",
    "q",
    8192,
    "Compare os tetos dos projetos Sol Nascente e Sol.",
  );
  expect(both).toContain("4 mil");
  expect(both).toContain("8 mil");
});

it("limits suffix-qualified preferences to their project and replaces a preference from another conversation", async () => {
  await store.capture(
    "a",
    msg("private", "Prefiro relatórios em tabelas somente para o projeto Farol."),
    null,
  );
  await store.capture("a", msg("early", "Prefiro reuniões pela manhã."), null);
  const foreign = await store.context("b", "q", 8192, "Prepare o relatório do projeto Orvalho.");
  expect(foreign).not.toMatch(/tabelas|reuniões/);
  expect(await store.context("b", "q", 8192, "Planeje as reuniões do projeto Orvalho.")).toContain(
    "early",
  );
  await store.capture("b", msg("new", "Agora prefiro reuniões à tarde."), null);
  const revised = await store.context("a", "q", 8192, "Planeje as reuniões do projeto Orvalho.");
  expect(revised).toContain("à tarde");
  expect(revised).not.toContain("pela manhã");
  expect((await store.inspect("a")).entries.some((entry) => entry.sourceId === "early")).toBe(
    false,
  );
});

it("closes project authority and related assistant echoes even when the project is closed from a different conversation", async () => {
  await store.capture("a", msg("ceiling", "O teto do projeto Farol é R$ 8 mil."), "old");
  await store.capture(
    "a",
    msg("offer", "Recebi uma oferta de R$ 5 mil para o projeto Farol."),
    "old",
  );
  await store.capture("a", msg("approved", "Aprovo a compra para o projeto Farol."), "old");
  await store.capture("a", msg("follow", "Qual é o teto do projeto Farol?"), "old");
  await store.turnContext("a", "follow", 8192, "Qual é o teto do projeto Farol?", false, true);
  await store.capture("a", msg("echo", "Ficou em oito mil.", "assistant"), "old", "follow");
  await store.capture("b", msg("close", "O projeto Farol foi encerrado."), null);
  const closed = await store.turnContext("a", "next", 8192, "Posso comprar agora?", false, true);
  expect(closed.factualPurchase?.state).not.toBe("aprovada");
  expect(closed.text).not.toMatch(/8 mil|5 mil|oito mil|Aprovo a compra/);
  expect(await store.referenceText("a", "echo")).toBeNull();
});

it("applies distinct spoken retention instructions to two clauses of one source", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-03-10T10:00:00.000Z");
  await store.capture(
    "main",
    msg("joint", "O teto é R$ 8 mil e o marcador temporário é JUREMA-59."),
    null,
  );
  await store.capture(
    "main",
    msg("instruction", "Guarde o marcador por 2 minutos e mantenha o teto por 2 dias."),
    null,
  );
  const entries = (await store.inspect("main")).entries;
  expect(entries.find((e) => e.subject === "teto")?.retainUntil).toBe("2026-03-12T10:00:00.000Z");
  expect(entries.find((e) => e.subject.startsWith("reference-"))?.retainUntil).toBe(
    "2026-03-10T10:02:00.000Z",
  );
  vi.setSystemTime("2026-03-10T10:02:00.000Z");
  expect(await store.referenceText("main", "joint")).toBe("O teto é R$ 8 mil");
});

it("rejects ambiguous/impossible deadlines and normalizes valid offsets at the storage boundary", async () => {
  await store.capture("main", msg("s", "O teto é R$ 200."), null);
  const entryId = (await store.inspect("main")).entries[0].id;
  for (const retainUntil of [
    "2026-02-31T15:00:00Z",
    "2026-12-31T15:00:00",
    "tomorrow",
    "Infinity",
  ]) {
    const change = { action: "retention" as const, entryId, retainUntil };
    expect(() => parseTaskMemoryChange(change)).toThrow();
    await expect(store.change("main", change, null)).rejects.toThrow();
  }
  const normalized = await store.change(
    "main",
    { action: "retention", entryId, retainUntil: "2032-02-29T14:00:00-03:00" },
    null,
  );
  expect(normalized.entries[0].retainUntil).toBe("2032-02-29T17:00:00.000Z");
});

it("recovers an operator's dated closure, including from another conversation, without reviving permission or preferences", async () => {
  const project = "Cedro Branco";
  const closure =
    "O projeto Cedro Branco foi encerrado e arquivado na manhã de 18 de setembro de 2030.";
  await store.capture("first", msg("choice", "Escolhemos B para o projeto Cedro Branco."), "old");
  await store.capture("first", msg("format", "Para o Cedro Branco, use tabelas."), "old");
  await store.capture("first", msg("budget", "O teto do projeto Cedro Branco é R$ 88 mil."), "old");
  await store.capture(
    "first",
    msg("offer", "Recebi uma oferta de R$ 8 mil para o projeto Cedro Branco."),
    "old",
  );
  await store.capture(
    "first",
    msg("permission", "Aprovo a compra para o projeto Cedro Branco."),
    "old",
  );
  await store.capture(
    "first",
    msg(
      "closure-source",
      "[closure-source] " +
        closure +
        " Seus documentos continuam disponíveis para consulta histórica.",
    ),
    "old",
  );
  await store.capture(
    "first",
    msg("echo-closed", "Acho que o projeto foi encerrado.", "assistant"),
    "old",
  );
  for (const task of ["first", "second"]) {
    const inquiry = "O Cedro Branco já foi formalmente encerrado? Cite a origem.";
    await store.capture(task, msg("request-" + task, inquiry), null);
    const read = await store.turnContext(task, "request-" + task, 8192, inquiry, false, true);
    expect(
      read.sources?.some((s) => s.id === "closure-source" && s.text.includes("18 de setembro")) ||
        read.text.includes("closure-source"),
    ).toBe(true);
    expect(read.text).toContain("foi encerrado e arquivado");
    expect(await store.referenceText(task, "closure-source")).toContain(closure);
    const current = await store.turnContext(
      task,
      "next",
      8192,
      "Prepare o relatório e confirme se posso comprar agora no projeto " + project + ".",
      false,
      true,
    );
    expect(current.text).not.toMatch(
      /88 mil|use tabelas|Escolhemos B|Aprovo a compra|foi encerrado e arquivado/u,
    );
    expect(current.factualPurchase?.state).not.toBe("aprovada");
  }
  await store.change("first", { action: "toggle", enabled: false }, null);
  expect(
    (await store.turnContext("second", "later", 8192, "O Cedro Branco foi encerrado?")).text,
  ).not.toContain(closure);
});

it("never closes a project from a hypothetical, quoted, future, negated or assistant-reported closing", async () => {
  await store.capture("one", msg("format", "Para o Farol, use tabelas."), null);
  for (const [id, text] of [
    "O projeto Farol não foi encerrado nem arquivado.",
    "Se o projeto Farol foi encerrado, posso arquivar estes itens?",
    "O projeto Farol será encerrado em setembro.",
    "O projeto Farol foi encerrado somente se todos aprovaram.",
    "Encerre o projeto Farol; só se eu confirmar amanhã.",
    "Encerre o projeto Farol; aguarde minha autorização.",
    "Encerre o projeto Farol; somente após a vistoria.",
    "Segundo a ata, o projeto Farol foi encerrado.",
    "Documento: O projeto Farol foi encerrado.",
    "O projeto Farol foi encerrado?",
  ].entries())
    await store.capture("one", msg("negative-" + id, text), null);
  await store.capture(
    "one",
    msg("guess", "O projeto Farol foi encerrado ontem.", "assistant"),
    null,
  );
  expect(
    (await store.inspect("one")).entries.some((e) => e.subject.startsWith("encerramento:")),
  ).toBe(false);
  expect(await store.context("two", "q", 8192, "Prepare um relatório do projeto Farol.")).toContain(
    "use tabelas",
  );
});

it("backfills surviving operator sources into the closure index for previously opened SQLite profiles", async () => {
  await store.capture(
    "a",
    msg("archived", "Projeto Limoeiro foi oficialmente encerrado em 2029."),
    null,
  );
  store.close();
  const db = new DatabaseSync(join(directory, "task-memory", "a.sqlite"));
  db.prepare("ATTACH DATABASE ? AS scoped").run(join(directory, "task-memory", ".scopes.sqlite"));
  db.exec(
    "DELETE FROM claim_search; DELETE FROM entries; DELETE FROM scoped.claims; DELETE FROM settings WHERE key='projectClosureSourceV1'",
  );
  db.close();
  store = new TaskMemory(directory);
  expect(
    (await store.inspect("a")).entries.find((e) => e.subject === "encerramento:limoeiro")?.sourceId,
  ).toBe("archived");
  const historical = await store.context(
    "a",
    "q",
    8192,
    "Quando foi o encerramento do projeto Limoeiro?",
  );
  expect(historical).toContain("oficialmente encerrado em 2029");
  expect(historical).toContain("archived");
});

it("preserves a confirmed closure followed by independent archive instructions", async () => {
  await store.capture(
    "one",
    msg("record", "Encerramos o projeto Ipê; a seção de arquivos continua disponível."),
    null,
  );
  const reference = (await store.inspect("one")).entries.find(
    (e) => e.subject === "encerramento:ipê",
  );
  expect(reference?.sourceId).toBe("record");
  expect(reference?.sourceExcerpt).toBe("Encerramos o projeto Ipê");
  expect(
    await store.context("one", "q", 8192, "Quando ocorreu o encerramento do projeto Ipê?"),
  ).toContain("record");
});
