// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResearchRequest } from "../shared/research";
import { ResearchService } from "./research-service";

let root: string;
let service: ResearchService;
const urls = ["https://fixture.invalid/a", "https://fixture.invalid/b"];
const request: ResearchRequest = {
  botId: "main",
  urls,
  mode: "required",
  question: "Compare deadlines",
  tokenLimit: 24000,
  timeoutSeconds: 90,
};
const profiles: Record<string, { name: string; instructions: string }> = {
  main: { name: "main", instructions: "" },
  expert: { name: "expert", instructions: "Compare quotes" },
};
const rawMark = "PRIVATE_SOURCE_X";
const pages = ["12 April", "19 April"];
const reply = {
  summary: "Conflicting deadlines",
  findings: urls.map((url, i) => ({ url, quote: pages[i] })),
  pending: [],
};
const ask = vi.fn(async (prompt: string) => ({
  text: JSON.stringify(
    prompt.startsWith("Choose") ? { route: "ephemeral", reason: "Many pages" } : reply,
  ),
  inputTokens: 90,
  outputTokens: 30,
}));
const host = {
  profile: (id: string) => profiles[id],
  model: () => ({ ask }),
  page: async (_id: string, url: string) => pages[urls.indexOf(url)] + " " + rawMark.repeat(40),
};
const finished = (id: string) =>
  vi.waitFor(() => {
    const run = service.list("main").find((r) => r.id === id);
    expect(run?.status).not.toBe("running");
    return run;
  });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-research-"));
  ask.mockClear();
  service = new ResearchService(root, host);
});
afterEach(async () => {
  service.close();
  await rm(root, { recursive: true, force: true });
});
it.each(["off", "auto", "required"] as const)(
  "G01/G05/G06 · %s dispatches within the conversation and preserves sources through restart",
  async (mode) => {
    const id = service.start({ ...request, mode });
    const run = await finished(id);
    expect(run?.status).toBe("completed");
    expect(run?.findings).toEqual(reply.findings);
    expect(run?.route).toBe(mode === "off" ? "direct" : "ephemeral");
    service.close();
    service = new ResearchService(root, host);
    expect(service.list("main")[0].id).toBe(id);
    expect(service.context("main").includes(rawMark)).toBe(mode === "off");
    expect(service.context("main")).toContain("19 April");
    expect(service.list("other")).toEqual([]);
    expect(Object.keys(profiles)).toHaveLength(2);
  },
);
it("G04 reads parent memory only for routes that consume it", async () => {
  service.close();
  const context = vi.fn(async () => {
    throw Error("Parent context unavailable");
  });
  service = new ResearchService(root, { ...host, context });
  for (const profileId of [undefined, "expert"]) {
    const run = await finished(service.start({ ...request, profileId }));
    expect(run?.status).toBe("completed");
    expect(run?.findings).toEqual(reply.findings);
  }
  expect(context).not.toHaveBeenCalled();
  for (const input of [
    { ...request, mode: "off" },
    { ...request, mode: "auto" },
    { ...request, urls: [] },
  ]) {
    const run = await finished(service.start(input));
    expect(run?.status).toBe("partial");
    expect(run?.pending).toContain("Parent context unavailable");
  }
  expect(context).toHaveBeenCalledTimes(3);
});

it("G04 carries the price in reais alongside its verified quote across a delegated handoff", async () => {
  const quote = "Oferta em R$ 4,5 mil.";
  ask.mockResolvedValueOnce({
    text: JSON.stringify({ summary: "Oferta", findings: [{ url: urls[0], quote }], pending: [] }),
    inputTokens: 40,
    outputTokens: 16,
  });
  service.close();
  service = new ResearchService(root, { ...host, page: async () => quote + " " + rawMark });
  await finished(service.start({ ...request, urls: [urls[0]] }));
  expect(service.context("main")).toContain('"R$ 4,5 mil":4500');
  expect(service.context("main")).toContain(quote);
  expect(service.context("main")).not.toContain(rawMark);
});

it("G02/G06 enforces caller policies; a saved specialist gets its instructions and only this task's evidence", async () => {
  service.setCaller("expert", "people");
  expect(() => service.start({ ...request, profileId: "expert" })).toThrow("unavailable");
  service.setCaller("expert", "agents");
  expect(() => service.start({ ...request, botId: "expert" })).toThrow("people");
  const run = await finished(service.start({ ...request, profileId: "expert" }));
  expect(run?.route).toBe("profile");
  expect(ask.mock.calls.at(-1)?.[0]).toContain("Compare quotes");
  await finished(
    service.start({
      ...request,
      profileId: "expert",
      question: "Only one new source",
      urls: [urls[0]],
    }),
  );
  expect(ask.mock.calls.at(-1)?.[0]).not.toContain(urls[1]);
});
it("G03/G07 cancels partial research, rejects excess children, ignores late output, and revokes retained evidence", async () => {
  let finish: ((value: string) => void) | undefined;
  service.close();
  service = new ResearchService(root, {
    ...host,
    page: async (_id, url) =>
      url === urls[0]
        ? "12 April"
        : new Promise<string>((resolve) => {
            finish = resolve;
          }),
  });
  const id = service.start(request);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(() => service.start(request)).toThrow("already running");
  service.cancel("other", id);
  expect(service.list("main")[0].status).toBe("running");
  service.cancel("main", id);
  finish?.("late");
  await Promise.resolve();
  expect(service.list("main")[0].status).toBe("cancelled");
  expect(service.list("main")[0].sources).toHaveLength(1);
  expect(service.context("main")).toContain("Page not examined");
  expect(service.context("main")).toContain(urls[0]);
  service.revokePage("main", id, urls[1]);
  expect(service.list("main")[0].status).toBe("cancelled");
  expect(service.list("main")[0].pending).toContain(
    "Research cancelled. Reading permission revoked.",
  );
  expect(service.list("main")[0].sources.map((s) => s.url)).toEqual([urls[0]]);
  expect(service.context("main")).not.toContain(urls[1]);
  service.revoke("main", id);
  expect(service.context("main")).toBe("");
  expect(service.list("main")).toEqual([]);
});
it("G07 fails closed for unavailable isolation, invalid citations and a restricted budget", async () => {
  const small = await finished(service.start({ ...request, tokenLimit: 128 }));
  expect(small?.pending.join(" ")).toMatch(/budget/i);
  expect(ask).not.toHaveBeenCalled();
  const retry = await finished(service.start({ ...request, retryOf: small?.id }));
  expect(retry?.tokenLimit).toBe(128);
  expect(() => service.start({ ...request, retryOf: small?.id })).toThrow("cannot be retried");
  ask.mockResolvedValueOnce({
    text: JSON.stringify({ ...reply, findings: [{ url: urls[0], quote: "invented" }] }),
    inputTokens: 11,
    outputTokens: 10,
  });
  const bad = await finished(service.start(request));
  expect(bad?.findings).toEqual([]);
  expect(bad?.pending).toContain("Unverified citation returned by model.");
  service.close();
  service = new ResearchService(root, { ...host, model: () => null });
  expect(() => service.start(request)).toThrow("isolated local");
});

it("G06 gives the router measured sizes without leaking page bodies, and G07 stops a disconnected specialist", async () => {
  const completed = await finished(service.start({ ...request, mode: "auto" }));
  const routerPrompt = ask.mock.calls[0][0];
  expect(routerPrompt).toContain("totalPageCharacters");
  expect(routerPrompt).not.toContain(rawMark);
  expect(completed?.status).toBe("completed");
  expect(service.conversationRuns("main")[0]).not.toHaveProperty("sources");
  let resume: ((text: string) => void) | undefined;
  service.close();
  service = new ResearchService(root, {
    ...host,
    page: () =>
      new Promise<string>((resolve) => {
        resume = resolve;
      }),
  });
  ask.mockClear();
  const id = service.start({ ...request, profileId: "expert" });
  await vi.waitFor(() => expect(resume).toBeTypeOf("function"));
  service.runtimeChanged("expert");
  resume?.("late");
  const run = await finished(id);
  expect(run?.route).toBe("profile");
  expect(run?.status).toBe("cancelled");
  expect(run?.pending).toContain("The configured executor changed or disconnected.");
  expect(ask).not.toHaveBeenCalled();
});

it("G01/G06 validates local history citations independently of web findings", async () => {
  service.close();
  service = new ResearchService(root, {
    ...host,
    context: async () =>
      JSON.stringify({ kind: "decision", sourceId: "source-27", text: "Teto de R$ 35 mil" }) +
      "\n" +
      JSON.stringify({ recent: "irrelevant", text: "PRIVATE_RECENT" }),
  });
  const answer = { summary: "Teto de R$ 35 mil", sourceIds: ["source-27"], pending: [] };
  ask.mockResolvedValueOnce({ text: JSON.stringify(answer), inputTokens: 70, outputTokens: 10 });
  const good = await finished(service.start({ ...request, urls: [] }));
  expect(good?.status).toBe("completed");
  expect(good?.summary).toContain("source-27");
  expect(good?.findings).toEqual([]);
  expect(ask.mock.calls.at(-1)?.[0]).not.toContain("PRIVATE_RECENT");
  ask.mockResolvedValueOnce({
    text: JSON.stringify({ ...answer, sourceIds: ["other-task"] }),
    inputTokens: 70,
    outputTokens: 10,
  });
  const bad = await finished(service.start({ ...request, urls: [], mode: "off" }));
  expect(bad?.status).toBe("partial");
  expect(bad?.pending).toContain("Unverified task source returned by model.");
});

it("G06/G07 keeps raw pages out of the coordinator when routing ends before a decision", async () => {
  ask.mockResolvedValueOnce({ text: "{}", inputTokens: 5, outputTokens: 2 });
  const result = await finished(service.start({ ...request, mode: "auto" }));
  expect(result?.status).toBe("partial");
  expect(result?.sources.length).toBe(2);
  expect(service.context("main")).not.toContain(rawMark);
});

it("G06 honors a chosen specialist and allows automatic selection from callable profiles only", async () => {
  service.close();
  service = new ResearchService(root, {
    ...host,
    profiles: () => [{ id: "expert", name: "Expert", role: "Suppliers" }],
  });
  const explicit = await finished(service.start({ ...request, mode: "auto", profileId: "expert" }));
  expect(explicit?.route).toBe("profile");
  expect(ask).toHaveBeenCalledTimes(1);
  ask.mockResolvedValueOnce({
    text: JSON.stringify({ route: "profile", profileId: "expert", reason: "Supplier expertise" }),
    inputTokens: 30,
    outputTokens: 10,
  });
  const auto = await finished(service.start({ ...request, mode: "auto" }));
  expect(auto?.status).toBe("completed");
  expect(auto?.profileId).toBe("expert");
  service.setCaller("expert", "people");
  ask.mockResolvedValueOnce({
    text: JSON.stringify({ route: "profile", profileId: "expert", reason: "Supplier expertise" }),
    inputTokens: 30,
    outputTokens: 10,
  });
  expect((await finished(service.start({ ...request, mode: "auto" })))?.status).toBe("partial");
});

it("G07 charges only active elapsed milliseconds after an idle period and reuses only permitted snapshots", async () => {
  service.close();
  const page = vi.fn(host.page);
  service = new ResearchService(root, { ...host, page });
  const first = await finished(service.start({ ...request, timeoutSeconds: 1 }));
  expect(first?.status).toBe("completed");
  if (!first || first.elapsedMs === undefined) throw Error("Missing elapsed time");
  expect(first.elapsedMs).toBeLessThan(1000);
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  try {
    service.revokePage("main", first.id, urls[1]);
    const prior = service.list("main")[0];
    expect(prior.finished).toBe(first.finished);
    service.close();
    service = new ResearchService(root, { ...host, page });
    expect(() => service.start({ ...request, retryOf: prior.id })).toThrow("permissions");
    const surviving = reply.findings[0];
    ask.mockResolvedValueOnce({
      text: JSON.stringify({
        summary: "Only remaining source",
        findings: [surviving],
        pending: [],
      }),
      inputTokens: 20,
      outputTokens: 10,
    });
    const retry = await finished(service.start({ ...request, retryOf: prior.id, urls: [urls[0]] }));
    expect(retry?.timeBudgetMs).toBe(1000 - first.elapsedMs);
    expect(retry?.tokenLimit).toBe(first.tokenLimit - first.reservedTokens);
    expect(retry?.findings).toEqual([surviving]);
    expect(retry?.status).toBe("partial");
    expect(retry?.pending.join(" ")).toMatch(/original page scope/);
    expect(ask.mock.calls.at(-1)?.[0]).not.toContain(urls[1]);
    expect(page).toHaveBeenCalledTimes(2);
    if (!retry) throw Error("Missing retry");
    service.revokePage("main", prior.id, urls[0]);
    expect(() => service.start({ ...request, retryOf: retry.id, urls: [] })).toThrow(
      "authorized page",
    );
  } finally {
    time.mockRestore();
  }
});

it("G04 selects the related receipt or the explicit reply while keeping a standalone transformation isolated", async () => {
  const first = await finished(service.start(request));
  const second = await finished(
    service.start({ ...request, question: "Calculer le poids net", mode: "off" }),
  );
  expect(service.select("main", "What were the deadlines?")?.id).toBe(first?.id);
  expect(service.select("main", "Mostre os dois trechos")?.id).toBe(second?.id);
  expect(service.select("main", "Traduza para francês: Compare deadlines.")).toBeUndefined();
  expect(service.select("main", "How tall is Everest?")).toBeUndefined();
  expect(service.select("main", "Qual o plural da palavra deadlines?")).toBeUndefined();
  expect(service.select("main", "O que significa a palavra deadlines?")).toBeUndefined();
  expect(
    service.select("other", "What were the deadlines?", `research-${first?.id}`),
  ).toBeUndefined();
  expect(service.select("main", "Explain", `research-${first?.id}`)?.id).toBe(first?.id);
  expect(service.select("other", "Explain", `research-${first?.id}`)).toBeUndefined();
});

it("P01/G05 budgets UTF-8 research records atomically and revocation invalidates an earlier selection", async () => {
  const run = await finished(service.start({ ...request, mode: "off" }));
  if (!run) throw Error("Missing receipt");
  const full = service.evidence("main", run, Infinity);
  expect(full.urls).toEqual(urls);
  expect(full.text).not.toContain(run.id);
  const small = service.evidence("main", run, 330);
  expect(small.text).not.toContain(run.id);
  expect(Buffer.byteLength(small.text)).toBeLessThanOrEqual(330);
  const data = JSON.parse(small.text.split("\n")[1]);
  expect(data.omittedForBudget).toBe(true);
  expect(small.urls).toEqual(data.findings.map((f: { url: string }) => f.url));
  expect(small.urls.length).toBeGreaterThan(0);
  expect(small.text).not.toContain(rawMark);
  expect(service.evidence("main", run, 8)).toEqual({ text: "", urls: [] });
  service.revokePage("main", run.id, urls[0]);
  expect(service.evidence("main", run, Infinity).urls).toEqual([urls[1]]);
  expect(service.evidence("main", run, Infinity).text).not.toContain(urls[0]);
});

it("G05 migrates an old completed receipt with no quote for its second page and indexes the surviving evidence", async () => {
  const run = await finished(service.start(request));
  if (!run) throw Error("No research receipt");
  service.close();
  const db = new DatabaseSync(join(root, "research.sqlite"));
  db.exec(
    "DROP INDEX research_state; DROP INDEX research_parent; DROP TRIGGER research_index_update; DROP TRIGGER research_index_remove; DROP VIEW research_terms; DROP TABLE research_search; PRAGMA user_version=0",
  );
  const old = { ...run, findings: [run.findings[0]], pending: [] };
  db.prepare("UPDATE research SET body=? WHERE id=?").run(JSON.stringify(old), old.id);
  db.close();
  service = new ResearchService(root, host);
  const migrated = service.select("main", "deadlines");
  expect(migrated?.id).toBe(old.id);
  expect(migrated?.status).toBe("partial");
  expect(service.conversationRuns("main")[0].pending).toEqual([`No verified passage: ${urls[1]}`]);
  service.revoke("main", old.id);
  expect(service.select("main", "deadlines")).toBeUndefined();
});

it("G06 runs the same saved specialist from two conversations with only that requester's allowed evidence", async () => {
  const firstPage = "https://fixtures.invalid/supplier-a";
  const secondPage = "https://fixtures.invalid/supplier-b";
  const marks = new Map([
    [firstPage, "AZUL-31"],
    [secondPage, "VERDE-92"],
  ]);
  service.close();
  service = new ResearchService(root, {
    ...host,
    profile: (id) => (id === "second" ? { name: "Second", instructions: "" } : host.profile(id)),
    page: async (_, url) => marks.get(url) ?? "",
  });
  service.setCaller("expert", "agents");
  const entries = [
    [request.botId, firstPage],
    ["second", secondPage],
  ];
  for (const [botId, url] of entries) {
    const quote = marks.get(url);
    ask.mockResolvedValueOnce({
      text: JSON.stringify({ summary: "Resultado", findings: [{ url, quote }], pending: [] }),
      inputTokens: 15,
      outputTokens: 5,
    });
    service.start({ ...request, botId, profileId: "expert", urls: [url] });
    await vi.waitFor(() => expect(service.list(botId)[0].status).toBe("completed"));
    const run = service.list(botId)[0];
    expect(run.profileId).toBe("expert");
    expect(run.botId).toBe(botId);
    const prompt = ask.mock.calls.at(-1)?.[0];
    expect(prompt).toContain(quote);
    for (const [otherUrl, otherMark] of marks) {
      if (otherUrl === url) continue;
      expect(prompt).not.toContain(otherUrl);
      expect(prompt).not.toContain(otherMark);
    }
  }
});

it("references repeated and nested research passages by Unicode position", async () => {
  const { researchPassages } = await import("./research-passages");
  const snippets = [
    { quote: "15 dias" },
    { quote: "🟠 Entrega em 15 dias." },
    { quote: "15 dias" },
  ];
  const { locations, refer } = researchPassages(snippets);
  const short = locations.get("15 dias");
  expect(short).toEqual({ quoteRef: "#/findings/1/quote", range: [13, 20] });
  expect(refer("Pelo contrato: 🟠 Entrega em 15 dias. O prazo é de 15 dias.")).toBe(
    "Pelo contrato: #/findings/1/quote O prazo é de #/findings/1/quote [13,20).",
  );
});

it("requires topical overlap beyond a homonym before reusing a research receipt", async () => {
  const run = await finished(
    service.start({
      ...request,
      question: "Arquivo digital da cotação de fornecedores do projeto Farol.",
    }),
  );
  expect(
    service.select("main", "Qual equipamento é necessário para digitalizar um arquivo de papel?"),
  ).toBeUndefined();
  expect(service.select("main", "Onde fica o hotel Farol em Recife?")).toBeUndefined();
  expect(
    service.select("main", "Quais fornecedores enviaram cotação para o projeto Farol?")?.id,
  ).toBe(run?.id);
});
