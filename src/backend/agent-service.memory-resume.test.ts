// @vitest-environment node

import { readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPendingRestore,
  stageRestore,
  writeProfileBackup,
  writeRestorePending,
} from "../main/profile-backup";
import { LoopbackMcpBridge } from "./acp-mcp-bridge";
import type { AgentServiceOptions, ExtraTools } from "./agent-service";
import { AppServerError, CodexAppServerClient } from "./app-server-client";
import {
  MEMORY_STANDING_INSTRUCTIONS,
  MEMORY_UNAVAILABLE_CODE,
  NOTEBOOK_STANDING_INSTRUCTIONS,
  RESUME_NOTICE_STANDING_INSTRUCTIONS,
} from "./memory/agent-memory";
import { instructionsBlock } from "./memory/turn-head";
import { fakeClaudeRuntime, protocolMessages, waitFor } from "./testing/agent-service-fakes";
import { type Bastion, lookupLines, MemoryBench } from "./testing/memory-bench";
import {
  lateMemoryNamespace,
  type MemoryProvider,
  type ScriptedCall,
  turnItems,
} from "./testing/memory-providers";
import { screenAtRest } from "./testing/screen";

/**
 * A Codex session keeps the tools it was started with. One that was started without the memory
 * tools gets them from Bastion's MCP bridge at every resume, over real HTTP here, and loses
 * nothing: not its thread, not what was said on it.
 */

const TOOLS = ["search", "open", "timeline"];
const OFF = { memory: { mode: "off" as const } };
/** What the instructions of an agent say of its memory. */
const PARAGRAPHS = [
  MEMORY_STANDING_INSTRUCTIONS,
  RESUME_NOTICE_STANDING_INSTRUCTIONS,
  NOTEBOOK_STANDING_INSTRUCTIONS,
];

let bench: MemoryBench;
let codex: MemoryProvider;

beforeEach(async () => {
  bench = await MemoryBench.open();
  codex = await bench.provider("codex");
});

afterEach(async () => {
  await bench.close();
  vi.restoreAllMocks();
});

const search = (query: string, more: object = {}): ScriptedCall => ({
  tool: "search",
  arguments: { query, ...more },
});
/** The same, as the model calls it on a session that has the tools through the bridge. */
const bridged = (query: string, more: object = {}): ScriptedCall => ({
  ...search(query, more),
  namespace: lateMemoryNamespace("codex"),
});

const requests = async (method: string) =>
  (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string))
    .filter((message) => message.method === method)
    .map((message) => message.params as Record<string, unknown>);
interface GivenServer {
  url: string;
  http_headers: Record<string, string>;
}
/** The memory server each resume gave, null for a resume that gave none. */
const givenServers = async (): Promise<Array<GivenServer | null>> =>
  (await requests("thread/resume")).map(({ config }) => {
    const { mcp_servers = {} } = (config ?? {}) as { mcp_servers?: Record<string, GivenServer> };
    return mcp_servers.bastion_memory ?? null;
  });
const lastAnswer = async () => (await codex.answers()).at(-1);
const warnings = (bastion: Bastion) =>
  bastion.events.filter(
    (event) => event.type === "error" && event.code === MEMORY_UNAVAILABLE_CODE,
  );

/** An agent whose session is older than the memory tools. Bastion is closed when it returns. */
async function olderSession(
  botId = "chief",
  text = "The code is WOMBAT",
  more: AgentServiceOptions = {},
): Promise<string> {
  const before = await bench.start(codex, { ...more, ...OFF });
  await before.agent(botId);
  await before.turn(botId, text);
  await before.agents.stop();
  const threadId = before.store.find(botId)?.threadId;
  if (!threadId) throw new Error("No session.");
  return threadId;
}

/** What the bridge answers a request that has the route and the secret of this server. */
async function statusOf({ url, http_headers }: GivenServer): Promise<number> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  return (await fetch(url, { method: "POST", headers: http_headers, body })).status;
}

/** The connection to Codex that is in use, to say on it what Codex would. */
function codexConnection(): () => CodexAppServerClient {
  const request = vi.spyOn(CodexAppServerClient.prototype, "request");
  return () => request.mock.contexts.at(-1) as CodexAppServerClient;
}

describe.sequential("a Codex session that was started without the memory tools", () => {
  it("searches after the update and after another restart, on the same session, recorded once as trace", async () => {
    const threadId = await olderSession();
    for (const run of [1, 2]) {
      const bastion = await bench.start(codex);
      await bastion.turn("chief", `Which code, ${run}?`, {
        calls: [bridged("WOMBAT", { types: ["person"] })],
        answer: "It is that one.",
      });
      expect(await lastAnswer()).toMatchObject({
        success: true,
        text: expect.stringContaining("person: The code is WOMBAT"),
      });
      expect(bastion.store.find("chief")?.threadId).toBe(threadId);
      const turnId = `turn-${run + 1}`;
      const line = { id: `memory-lookup-${turnId}`, turnId, text: "Consulted memory" };
      await screenAtRest(bastion, "chief");
      expect(lookupLines(bastion.shown("chief")?.messages).at(-1)).toMatchObject(line);
      const { messages } = await bastion.agents.readConversation("chief");
      expect(lookupLines(messages)).toHaveLength(run);
      expect(messages.map((message) => message.text).slice(-3)).toEqual([
        `Which code, ${run}?`,
        "Consulted memory",
        "It is that one.",
      ]);
      expect(warnings(bastion)).toEqual([]);
      await bastion.agents.stop();
    }

    expect(
      (await codex.sessions()).map(({ how, id, memoryTools }) => [how, id, memoryTools]),
    ).toEqual([
      ["started", null, []],
      ["resumed", threadId, TOOLS],
      ["resumed", threadId, TOOLS],
    ]);
    const record = await bench.record("chief");
    expect(
      record
        .filter((event) => event.kind.startsWith("tool"))
        .map((event) => [event.turnId, event.kind, event.tool, event.visibility]),
    ).toEqual(
      ["turn-2", "turn-3"].flatMap((turnId) => [
        [turnId, "tool_call", "bastion_memory.search", "trace"],
        [turnId, "tool_result", "bastion_memory.search", "trace"],
      ]),
    );
    expect(
      record.filter((event) => event.kind === "marker").map(({ meta }) => meta.marker),
    ).toEqual([
      "session_started",
      "session_resumed",
      "app_restarted",
      "session_resumed",
      "app_restarted",
    ]);
  });

  // A session from before Bastion kept what each one was told has no record of its instructions.
  it.each(["known", "not known"])(
    "gets the standing paragraphs once, with its tools, in the same resume (its instructions %s)",
    async (known) => {
      const threadId = await olderSession();
      const path = process.env.OPENBOT_FAKE_CODEX_LOG as string;
      const { length: earlier } = await protocolMessages(path);
      const bastion = await bench.start(codex, {}, async ({ store }) => {
        await store.initialize();
        expect(store.find("chief")?.sessionInstructions).toMatch(/^[0-9a-f]{64}$/);
        if (known === "not known") await store.setSessionInstructions("chief", null);
      });
      await bastion.turn("chief", "Good afternoon");
      await bastion.turn("chief", "Good evening");

      const sent = (await protocolMessages(path))
        .slice(earlier)
        .filter(({ method }) =>
          /^(?:thread\/(?:start|resume|inject_items)|turn\/start)$/.test(String(method)),
        );
      expect(sent.map(({ method }) => method)).toEqual([
        ...["thread/resume", "thread/inject_items", "turn/start"],
        "turn/start",
      ]);
      const [resume, inject] = sent.map(({ params }) => params as Record<string, unknown>);
      expect(resume).toMatchObject({
        threadId,
        config: {
          mcp_servers: {
            bastion_memory: { url: expect.any(String) },
            bastion_notebook: { url: expect.any(String) },
          },
        },
      });
      // Codex ignores the instructions of a resume: they reach the model only as this item.
      const items = inject?.items as Array<{ role: string; content: Array<{ text: string }> }>;
      expect(items).toHaveLength(1);
      expect(items[0]?.role).toBe("developer");
      const told = items[0]?.content.map(({ text }) => text).join("") ?? "";
      for (const paragraph of PARAGRAPHS) expect(told.split(paragraph)).toHaveLength(2);
      expect(bastion.store.find("chief")?.threadId).toBe(threadId);
      expect(warnings(bastion)).toEqual([]);
    },
  );

  it("gives the bridge's address in the resume request only, a new one in each run", async () => {
    await olderSession();
    for (let run = 0; run < 2; run += 1) {
      const bastion = await bench.start(codex);
      await bastion.turn("chief", `Look ${run}`, { calls: [bridged("WOMBAT")] });
      await bastion.agents.stop();
    }
    const servers = (await givenServers()) as GivenServer[];
    expect(servers).toHaveLength(2);
    expect(new Set(servers.map(({ url }) => url)).size).toBe(2);
    const secrets = servers.map(({ url, http_headers }) => {
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f-]{36}$/);
      expect(http_headers.Authorization).toMatch(/^Bearer [0-9a-f]{64}$/);
      return [url.split("/").at(-1) as string, http_headers.Authorization.slice(7)];
    });
    // Nothing Bastion keeps holds the route or the secret.
    const files = (await readdir(bench.userData, { recursive: true, withFileTypes: true })).filter(
      (entry) => entry.isFile(),
    );
    expect(files.length).toBeGreaterThan(2);
    for (const file of files) {
      const held = await readFile(join(file.parentPath, file.name), "latin1");
      for (const secret of secrets.flat()) expect(held).not.toContain(secret);
    }
    // And nothing answers there once Bastion stopped.
    for (const { url } of servers) await expect(fetch(url, { method: "POST" })).rejects.toThrow();
  });

  it("keeps one route while Codex has the session loaded: it ignores the setting of a second resume", async () => {
    await olderSession();
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Look once", { calls: [bridged("WOMBAT")] });
    // An edited prompt is given by resuming the session again.
    await bastion.agents.updateBot({ botId: "chief", description: "Be brief." });
    await bastion.turn("chief", "Look twice", { calls: [bridged("WOMBAT"), bridged("once")] });
    expect((await codex.answers()).map(({ success }) => success)).toEqual([true, true, true]);
    const [first, second] = await givenServers();
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
    await screenAtRest(bastion, "chief");
    expect(lookupLines(bastion.shown("chief")?.messages).map(({ text }) => text)).toEqual([
      "Consulted memory",
      "Consulted memory (2 lookups)",
    ]);
  });

  it("reads the record of the agent whose session called, whatever the arguments say", async () => {
    const chief = await olderSession("chief", "The chief's word is WOMBAT");
    const sales = await olderSession("sales", "The seller's word is QUOKKA");
    expect(sales).not.toBe(chief);
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Look for both", {
      calls: [bridged("QUOKKA"), bridged("QUOKKA", { botId: "sales" }), bridged("WOMBAT")],
    });
    await bastion.turn("sales", "Look too", { calls: [bridged("seller")] });
    const [none, refused, own, theirs] = await codex.answers();
    expect(none?.text).toMatch(/^Nothing found in memory for "QUOKKA"/);
    expect(refused?.text).not.toContain("The seller's word");
    expect(own?.text).toContain("The chief's word is WOMBAT");
    expect(theirs?.text).toContain("The seller's word is QUOKKA");
    const [one, other] = (await givenServers()) as GivenServer[];
    expect(one.url).not.toBe(other.url);
    expect(one.http_headers).not.toEqual(other.http_headers);
  });

  it("answers nothing on the route of an agent that was deleted", async () => {
    await olderSession();
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Look once", { calls: [bridged("WOMBAT")] });
    const [server] = (await givenServers()) as GivenServer[];
    const ask = async () => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      return (await fetch(server.url, { method: "POST", headers: server.http_headers, body }))
        .status;
    };
    expect(await ask()).toBe(200);
    await bastion.agents.deleteBot("chief");
    expect(await ask()).toBe(401);
  });

  it("answers nothing on the route of a session that was dropped", async () => {
    const dropped = await olderSession();
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Look once", { calls: [bridged("WOMBAT")] });
    const [server] = (await givenServers()) as GivenServer[];
    expect(await statusOf(server)).toBe(200);
    await bastion.agents.dropSession("chief");
    expect(await statusOf(server)).toBe(401);
    // The session that takes its place has the tools as its own.
    await bastion.turn("chief", "Look again", { calls: [search("WOMBAT")] });
    expect((await lastAnswer())?.text).toContain("The code is WOMBAT");
    expect(bastion.store.find("chief")?.threadId).not.toBe(dropped);
  });

  // Codex tells it at the resume, or, of a session it still lists as archived, when it is to be
  // unarchived: only the first is also a refusal of the setting, which closes the route by itself.
  it.each(["thread/resume", "thread/unarchive"])(
    "answers nothing on the route of a session that %s finds missing when its agent comes back",
    async (finds) => {
      const lost = await olderSession();
      const claude = await bench.provider("claude");
      const bastion = await bench.start(codex, claude.options);
      await bastion.turn("chief", "Look once", { calls: [bridged("WOMBAT")] });
      const [server] = (await givenServers()) as GivenServer[];
      await bastion.agents.updateBot({ botId: "chief", model: claude.model });
      await bastion.turn("chief", "On Claude", {}, claude);
      expect(await statusOf(server)).toBe(200);

      const ask = CodexAppServerClient.prototype.request;
      vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(function (
        this: CodexAppServerClient,
        ...args
      ) {
        const [method] = args;
        if (method !== "thread/resume" && method !== finds) return ask.apply(this, args);
        const says =
          method === finds
            ? `no rollout found for thread id ${lost}`
            : `session ${lost} is archived. Run codex unarchive ${lost} to unarchive it first.`;
        return Promise.reject(new AppServerError(says, -32600));
      });
      await bastion.agents.updateBot({ botId: "chief", model: codex.model });
      await bastion.turn("chief", "Back here", { calls: [search("WOMBAT")] });
      expect(bastion.store.find("chief")?.threadId).not.toBe(lost);
      expect((await lastAnswer())?.text).toContain("The code is WOMBAT");
      expect(await statusOf(server)).toBe(401);
      expect(warnings(bastion)).toEqual([]);
    },
  );

  it("answers the other tools and what is refused with the same texts", async () => {
    await olderSession();
    const bastion = await bench.start(codex);
    const namespace = lateMemoryNamespace("codex");
    await bastion.turn("chief", "Try the others", {
      calls: [
        { namespace, tool: "open", arguments: { id: 999_999 } },
        { namespace, tool: "timeline", arguments: { from: "2020-01-01", to: "2020-01-02" } },
        bridged("x", { from: "19/12/2026" }),
        { namespace, tool: "forget", arguments: {} },
        // The name of the tools of a session started with them: this one has none.
        search("WOMBAT"),
      ],
    });
    const answers = await codex.answers();
    expect(answers[0]).toEqual({ success: false, text: "No entry #999999 in memory." });
    expect(answers[1]?.text).toContain("Nothing in memory between 2020-01-01 and 2020-01-02.");
    expect(answers[2]?.text).toMatch(/^Invalid date "19\/12\/2026"/);
    expect(answers[3]?.text).toBe("unsupported call: mcp__bastion_memoryforget");
    expect(answers[4]?.text).toBe("unsupported call: bastion_memorysearch");
    // What was refused before the record was read is no lookup.
    await screenAtRest(bastion, "chief");
    expect(lookupLines(bastion.shown("chief")?.messages)).toMatchObject([
      { text: "Consulted memory (2 lookups)" },
    ]);
  });

  it("finds and opens a job it did, by its number, over the bridge", async () => {
    const extraTools: ExtraTools = {
      namespaces: [
        {
          type: "namespace",
          name: "scenario",
          description: "The scenario's tools.",
          tools: [
            { name: "sales", description: "The sales.", inputSchema: { type: "object" } },
            { name: "save_report", description: "Saves it.", inputSchema: { type: "object" } },
          ],
        },
      ],
      handle: () => ({ contentItems: [{ type: "inputText", text: "ok" }], success: true }),
    };
    const threadId = await olderSession("chief", "Bom dia", { extraTools });
    const bastion = await bench.start(codex, { extraTools });
    await bastion.turn("chief", "Monte o relatório semanal", {
      calls: ["sales", "save_report"].map((tool) => ({
        namespace: "scenario",
        tool,
        arguments: {},
      })),
      answer: "Está em report.md.",
    });
    await waitFor(async () => (await bastion.agents.jobMemories("chief")).length === 1);
    const [job] = await bastion.agents.jobMemories("chief");
    if (!job) throw new Error("No job.");
    const namespace = lateMemoryNamespace("codex");
    const ids = [job.number, `job ${job.number}`, String(job.number), job.id];
    await bastion.turn("chief", "Faz de novo", {
      calls: [
        bridged("relatório semanal"),
        ...ids.map((id) => ({ namespace, tool: "open", arguments: { id } })),
      ],
    });
    const [found, ...opened] = (await codex.answers()).slice(-5);
    expect(found?.text).toMatch(
      new RegExp(`\\njob ${job.number} \\[.*\\] not grouped yet: "Monte o relatório semanal"\\n`),
    );
    for (const answer of opened.slice(0, 3)) {
      expect(answer).toEqual(opened[0]);
      expect(answer.success).toBe(true);
      expect(answer.text).toContain(
        "\nHow to use them: first compare this request with the jobs below.",
      );
      expect(answer.text).toContain(`\nRequest (#${job.id}): "Monte o relatório semanal"\n`);
    }
    expect(opened[3]?.text).toContain(`bastion_memory.open with id ${job.number} shows how`);
    expect(bastion.store.find("chief")?.threadId).toBe(threadId);
    await screenAtRest(bastion, "chief");
    expect(lookupLines(bastion.shown("chief")?.messages)).toMatchObject([
      { text: "Consulted memory (5 lookups)" },
    ]);
    expect(warnings(bastion)).toEqual([]);
  });

  it("gives nothing in mode off", async () => {
    await olderSession();
    const bastion = await bench.start(codex, OFF);
    await bastion.turn("chief", "Look anyway", { calls: [bridged("WOMBAT")] });
    expect(await givenServers()).toEqual([null]);
    expect((await codex.sessions()).map(({ memoryTools }) => memoryTools)).toEqual([[], []]);
    expect(JSON.stringify(await requests("thread/resume"))).not.toMatch(/bastion_memory/);
    expect((await codex.turnTexts()).join("\n")).not.toContain("[Bastion clock]");
    expect(await lastAnswer()).toEqual({
      success: false,
      text: "unsupported call: mcp__bastion_memorysearch",
    });
    await screenAtRest(bastion, "chief");
    expect(lookupLines(bastion.shown("chief")?.messages)).toEqual([]);
  });

  it("gets them again on the session it returns to after another provider", async () => {
    const threadId = await olderSession();
    const claude = await bench.provider("claude");
    const bastion = await bench.start(codex, claude.options);
    await bastion.turn("chief", "Look here", { calls: [bridged("WOMBAT")] });
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", "On Claude", { calls: [search("WOMBAT")] }, claude);
    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.turn("chief", "Back here", { calls: [bridged("On Claude")] });
    expect((await claude.answers()).map(({ success }) => success)).toEqual([true]);
    expect((await codex.answers()).map(({ success }) => success)).toEqual([true, true]);
    expect(bastion.store.find("chief")).toMatchObject({
      threadId,
      memoryToolThreads: [bastion.store.find("chief")?.providerThreads?.claude],
    });
  });
});

describe.sequential("a session of another provider that was started without the memory tools", () => {
  it.each(["claude", "copilot", "gemini"] as const)(
    "has them at its next resume on %s, and never the bridge",
    async (name) => {
      const provider = await bench.provider(name);
      const before = await bench.start(provider, OFF);
      await before.agent("chief");
      await before.turn("chief", "The code is WOMBAT");
      await before.agents.stop();
      const register = vi.spyOn(LoopbackMcpBridge.prototype, "register");
      const bastion = await bench.start(provider);
      await bastion.turn("chief", "Which code?", { calls: [search("WOMBAT")] });
      expect((await provider.answers()).at(-1)?.text).toContain("The code is WOMBAT");
      // An ACP agent gets every tool of Bastion's through a bridge, under other names.
      expect(register.mock.calls.filter(([, , server]) => server === "bastion_memory")).toEqual([]);
      expect(warnings(bastion)).toEqual([]);
    },
  );

  it("gets the standing paragraphs once, before the first message (Claude)", async () => {
    const claude = await bench.provider("claude");
    const before = await bench.start(claude, OFF);
    await before.agent("chief");
    await before.turn("chief", "The code is WOMBAT");
    await before.agents.stop();
    const bastion = await bench.start(claude);
    await bastion.turn("chief", "Good afternoon");
    await bastion.turn("chief", "Good evening");

    const instructions = (await claude.sessions()).at(-1)?.instructions ?? "";
    for (const paragraph of PARAGRAPHS) expect(instructions.split(paragraph)).toHaveLength(2);
    const [, first, second] = await turnItems(claude);
    expect(first).toEqual([
      instructionsBlock(instructions),
      expect.stringMatching(/^\[Bastion clock\] [\s\S]*Good afternoon$/),
    ]);
    expect(second).toEqual([expect.stringMatching(/^\[Bastion clock\] [\s\S]*Good evening$/)]);
  });
});

describe.sequential("a Codex session that was started with the memory tools", () => {
  it("has its own and no bridge, new and at every resume", async () => {
    const register = vi.spyOn(LoopbackMcpBridge.prototype, "register");
    const first = await bench.start(codex);
    await first.agent("chief");
    await first.turn("chief", "The code is WOMBAT", { calls: [search("nothing")] });
    await first.agents.stop();
    const second = await bench.start(codex);
    await second.turn("chief", "Which code?", { calls: [search("WOMBAT"), bridged("WOMBAT")] });
    const [, own, none] = await codex.answers();
    expect(own?.text).toContain("The code is WOMBAT");
    expect(none?.text).toBe("unsupported call: mcp__bastion_memorysearch");
    expect((await codex.sessions()).map(({ memoryTools }) => memoryTools)).toEqual([TOOLS, TOOLS]);
    expect(await givenServers()).toEqual([null]);
    expect((await requests("thread/start"))[0]).not.toHaveProperty("config");
    expect(register).not.toHaveBeenCalled();
  });

  it("is still known as one after a backup and a restore, and so is one without them", async () => {
    await olderSession("older");
    const before = await bench.start(codex);
    await before.agent("newer");
    await before.turn("newer", "The newer one says QUOKKA");
    const { sharedRoot } = before.store;
    await before.agents.stop();
    const started = before.store.find("newer")?.threadId;
    expect(before.store.find("newer")?.memoryToolThreads).toEqual([started]);
    expect(before.store.find("older")).not.toHaveProperty("memoryToolThreads");

    const profile = { userDataDir: bench.userData, workspaceRoot: dirname(sharedRoot) };
    const zipPath = join(bench.root, "backup.zip");
    await writeProfileBackup(zipPath, { ...profile, appVersion: "0.1.11", platform: "darwin" });
    await rm(join(bench.userData, "bots.json"));
    const staged = await stageRestore({ ...profile, zipPath, currentVersion: "0.1.11" });
    await writeRestorePending(bench.userData, staged);
    const outcome = await applyPendingRestore({ ...profile, appVersion: "0.1.11" });
    expect(outcome.kind).toBe("restored");

    const after = await bench.start(codex);
    expect(after.store.find("newer")?.memoryToolThreads).toEqual([started]);
    await after.turn("newer", "Which word?", { calls: [search("QUOKKA")] });
    expect((await lastAnswer())?.text).toContain("The newer one says QUOKKA");
    await after.turn("older", "Which code?", { calls: [bridged("WOMBAT")] });
    expect((await lastAnswer())?.text).toContain("The code is WOMBAT");
    expect((await givenServers()).map((server) => server !== null)).toEqual([false, true]);
  });
});

describe.sequential("when the bridge fails", () => {
  const WARNING = {
    type: "error",
    botId: "chief",
    code: MEMORY_UNAVAILABLE_CODE,
    message:
      "Bastion could not give this agent its memory search right now. The conversation continues; the agent may not find what was said earlier.",
  };

  it("resumes without it when it cannot start, warns once, and has it back at the next start", async () => {
    await olderSession();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const register = vi
      .spyOn(LoopbackMcpBridge.prototype, "register")
      .mockRejectedValue(new Error("listen EADDRINUSE PRIVATE-DETAIL"));
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Go on", { calls: [bridged("WOMBAT")], answer: "Gone on." });
    await bastion.agents.updateBot({ botId: "chief", description: "Be brief." });
    await bastion.turn("chief", "And on", { answer: "Still here." });
    await screenAtRest(bastion, "chief");
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Still here.");
    expect(await givenServers()).toEqual([null, null]);
    expect(warnings(bastion)).toEqual([WARNING]);
    expect(JSON.stringify([warned.mock.calls, bastion.events])).not.toContain("PRIVATE-DETAIL");
    await bastion.agents.stop();

    register.mockRestore();
    const again = await bench.start(codex);
    await again.turn("chief", "Look now", { calls: [bridged("WOMBAT")] });
    expect(await lastAnswer()).toMatchObject({ success: true });
    expect(warnings(again)).toEqual([]);
  });

  it("completes the turn and warns once when Codex says that the server failed, without its address", async () => {
    await olderSession();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Codex gets an address where nothing listens, and tells it in its error.
    const url = "http://127.0.0.1:9/mcp/PRIVATE-ROUTE";
    vi.spyOn(LoopbackMcpBridge.prototype, "register").mockResolvedValue({
      server: {
        type: "http",
        name: "bastion_memory",
        url,
        headers: [{ name: "Authorization", value: "Bearer PRIVATE-SECRET" }],
      },
      update: () => undefined,
      dispose: () => undefined,
    });
    const bastion = await bench.start(codex);
    for (const text of ["Go on", "And on"]) {
      await bastion.turn("chief", text, { calls: [bridged("WOMBAT")], answer: "Gone on." });
    }
    expect(await lastAnswer()).toMatchObject({ success: false });
    await screenAtRest(bastion, "chief");
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Gone on.");
    expect(lookupLines(bastion.shown("chief")?.messages)).toEqual([]);
    expect(warnings(bastion)).toEqual([WARNING]);
    const told = JSON.stringify([warned.mock.calls, failed.mock.calls, bastion.events]);
    expect(told).not.toMatch(/PRIVATE-ROUTE|PRIVATE-SECRET/);
    expect(warned.mock.calls).toEqual([["Memory tools unavailable (bridge)."]]);
    // Codex printed the address too: its line became no error of its own.
    expect(bastion.errors()).toEqual([MEMORY_UNAVAILABLE_CODE]);
  });

  it("warns again of a failure that comes after the server was ready", async () => {
    const threadId = await olderSession();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const connection = codexConnection();
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Go on");
    const say = (status: string) =>
      connection().emit("notification", {
        method: "mcpServer/startupStatus/updated",
        params: { threadId, name: "bastion_memory", status, error: null },
      });
    say("failed");
    say("failed");
    expect(warnings(bastion)).toEqual([WARNING]);
    say("ready");
    expect(warnings(bastion)).toEqual([WARNING]);
    say("failed");
    say("failed");
    expect(warnings(bastion)).toEqual([WARNING, WARNING]);
  });

  it("tells no line that Codex prints with the route, whole or apart from its host, and every other", async () => {
    await olderSession();
    const connection = codexConnection();
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Go on");
    const [server] = (await givenServers()) as GivenServer[];
    const { pathname } = new URL(server.url);
    const route = pathname.split("/").at(-1) as string;
    const apart = `WARN http_client: post_message failed endpoint_host="127.0.0.1" endpoint_path="${pathname}"`;
    const whole = `ERROR rmcp: error sending request for url (${server.url})`;
    const diagnostics = () =>
      bastion.events.flatMap((event) =>
        event.type === "error" && event.code === "codex_diagnostic" ? [event.message] : [],
      );
    for (const line of [apart, whole, `ERROR route=${route} failed`]) {
      connection().emit("diagnostic", line);
    }
    expect(diagnostics()).toEqual([]);
    // Another server's line with the same shape is told, also when it comes together with one.
    const other = apart.replace(pathname, "/mcp/docs");
    connection().emit("diagnostic", other);
    connection().emit("diagnostic", [apart, "ERROR disk failed", whole].join("\n"));
    expect(diagnostics()).toEqual([other, "ERROR disk failed"]);
    expect(JSON.stringify(bastion.events)).not.toContain(route);
  });

  it("resumes without it when Codex refuses the setting, and warns once", async () => {
    const threadId = await olderSession();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    process.env.OPENBOT_FAKE_OWN_MCP_SERVER = "bastion_memory";
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Go on", { answer: "Gone on." });
    await screenAtRest(bastion, "chief");
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Gone on.");
    expect(bastion.store.find("chief")?.threadId).toBe(threadId);
    expect((await givenServers()).map((server) => server !== null)).toEqual([true, false]);
    expect(warnings(bastion)).toEqual([WARNING]);
    expect(bastion.errors()).toEqual([MEMORY_UNAVAILABLE_CODE]);
    expect(warned.mock.calls).toEqual([["Memory tools unavailable (bridge)."]]);
  });

  it("resumes an archived session with it", async () => {
    await olderSession();
    process.env.OPENBOT_FAKE_ARCHIVED_THREAD = "1";
    const bastion = await bench.start(codex);
    await bastion.turn("chief", "Which code?", { calls: [bridged("WOMBAT")] });
    expect(await lastAnswer()).toMatchObject({ success: true });
    const [first, second] = await givenServers();
    expect(second).toEqual(first);
    expect(warnings(bastion)).toEqual([]);
  });
});

describe.sequential("a conversation read while a turn says the same twice", () => {
  /** What the second turn shows after a reading that held `read` of its first commentaries. */
  async function shownAfter(read: number): Promise<string[]> {
    const fake = fakeClaudeRuntime(bench.root);
    const parts = ["Waiting for the tests.", "Waiting for the tests.", "Passed."];
    fake.onTurn = async (turnId) => {
      const { client, threadId } = fake;
      for (const [index, text] of parts.entries()) {
        const phase = index < 2 ? "commentary" : "final_answer";
        const item = { id: `msg_${turnId}_${index}`, type: "agentMessage", text, phase };
        client?.emit("notification", {
          method: "item/completed",
          params: { threadId, turnId, item },
        });
      }
      const turn = { id: turnId, status: "completed" };
      client?.emit("notification", { method: "turn/completed", params: { threadId, turn } });
    };
    const claude = await bench.provider("claude");
    const bastion = await bench.start({
      ...claude,
      options: { providers: { claude: fake.runtime } },
    });
    await bastion.agent("chief");
    await bastion.turn("chief", "One");
    fake.readTurns.push({
      id: "claude-turn-2",
      status: "inProgress",
      items: parts
        .slice(0, read)
        .map((text, index) => ({ type: "agentMessage", id: `item-${index + 6}`, text })),
    });
    let open = () => {};
    fake.readGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const reading = bastion.agents.readConversation("chief");
    await waitFor(() => fake.reads === 1);
    await bastion.turn("chief", "Two");
    open();
    const { messages } = await reading;
    return messages
      .filter(({ turnId, author }) => turnId === "claude-turn-2" && author === "assistant")
      .map(({ text }) => text)
      .sort();
  }

  it.each([0, 1, 2, 3])(
    "shows both and the answer when %i of the three had been read",
    async (read) => {
      expect(await shownAfter(read)).toEqual([
        "Passed.",
        "Waiting for the tests.",
        "Waiting for the tests.",
      ]);
    },
  );
});
