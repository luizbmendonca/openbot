// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  expect(service.list("main")[0].pending).toEqual([
    "Research cancelled. Reading permission revoked.",
  ]);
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
