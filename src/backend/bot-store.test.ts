// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { templatePrompt } from "../shared/agent-setup";
import { BotStore } from "./bot-store";

/** How many of the next state writes fail. */
const failing = vi.hoisted(() => ({ renames: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (failing.renames > 0) {
        failing.renames -= 1;
        throw new Error("disk full");
      }
      await fs.rename(from, to);
    },
  };
});

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })));
});

describe("BotStore", () => {
  it("starts a new user with no agents", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "user-data"), join(root, "home"));

    await store.initialize();

    expect(store.list()).toEqual([]);
  });

  it("creates separate bot workspaces and a shared directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const store = new BotStore(userData, home);

    await store.initialize();
    const chief = await store.getOrCreate("chief");
    const sales = await store.getOrCreate("sales-outbound");

    expect(chief.workspacePath).toBe(join(home, "OpenBot", "Bots", "chief"));
    expect(chief.description).toBe("");
    expect(chief.preview).toBe("No messages yet");
    expect(chief.model).toBe("gpt-5.6-luna");
    expect(chief.reasoningEffort).toBe("medium");
    expect(sales.workspacePath).toBe(join(home, "OpenBot", "Bots", "sales-outbound"));
    expect(store.sharedRoot).toBe(join(home, "OpenBot", "Shared"));
    expect(chief.workspacePath).not.toBe(sales.workspacePath);
  });

  it("persists thread ids with a complete JSON state file", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();

    await store.getOrCreate("chief");
    await store.setThreadId("chief", "thread-123");
    const parsed = JSON.parse(await readFile(join(userData, "bots.json"), "utf8"));

    expect(parsed.version).toBe(1);
    expect(parsed.bots.find((bot: { id: string }) => bot.id === "chief").threadId).toBe(
      "thread-123",
    );
  });

  it("creates unique new agents at the top of the persistent list", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();

    const first = await store.createBot();
    const second = await store.createBot();

    expect(first.id).not.toBe(second.id);
    expect(first.name).toBe("New agent");
    expect(second.name).toBe("New agent");
    expect(
      store
        .list()
        .slice(0, 2)
        .map((bot) => bot.id),
    ).toEqual([second.id, first.id]);

    const reloaded = new BotStore(userData, join(root, "home"));
    await reloaded.initialize();
    expect(
      reloaded
        .list()
        .slice(0, 2)
        .map((bot) => bot.id),
    ).toEqual([second.id, first.id]);
  });

  it("rejects path traversal bot ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "data"), join(root, "home"));
    await store.initialize();

    await expect(store.getOrCreate("../outside")).rejects.toThrow("Invalid bot id");
  });

  it("fails closed instead of overwriting agent state from a newer version", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const statePath = join(userData, "bots.json");
    const unsupported = '{"version":999,"examplesInitialized":true,"bots":[]}\n';
    await mkdir(userData, { recursive: true });
    await writeFile(statePath, unsupported);

    const store = new BotStore(userData, join(root, "home"));
    await expect(store.initialize()).rejects.toThrow("refusing to overwrite");
    await expect(readFile(statePath, "utf8")).resolves.toBe(unsupported);
  });

  it("reads legacy avatar shapes as Bastion shapes and never rewrites stored colors", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const legacyBot = (id: string, avatarShape: string, avatarColor: string) => ({
      id,
      name: id,
      role: "Teammate",
      description: "",
      notifications: true,
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
      threadId: null,
      workspacePath: join(home, "OpenBot", "Bots", id),
      preview: "No messages yet",
      updatedAt: null,
      avatarShape,
      avatarColor,
    });
    const legacyShapes = {
      blob: "cercle",
      pebble: "galet",
      squircle: "squircle",
      tablet: "capsule",
      wedge: "triangle",
      hex: "hexagone",
      cloud: "nuage",
      teardrop: "fantome",
    };
    const namedColors = [
      "black",
      "brown",
      "red",
      "orange",
      "yellow",
      "green",
      "cyan",
      "blue",
      "violet",
      "magenta",
      "gray",
    ];
    const stored = [
      ...Object.keys(legacyShapes).map((shape) =>
        legacyBot(`legacy-${shape}`, shape, legacyDefaultColor(`legacy-${shape}`)),
      ),
      // The color assigned automatically before Bastion is kept, not switched to `auto`.
      legacyBot("auto-colored", "cloud", legacyDefaultColor("auto-colored")),
      legacyBot("bastion", "poulpe", legacyDefaultColor("bastion")),
      // `squircle` is both a legacy and a Bastion id: every explicit color survives.
      ...namedColors.map((color) => legacyBot(`squircle-${color}`, "squircle", color)),
      legacyBot("squircle-auto", "squircle", "auto"),
    ];
    await mkdir(userData, { recursive: true });
    await writeFile(
      join(userData, "bots.json"),
      JSON.stringify({ version: 1, examplesInitialized: true, bots: stored }),
    );

    const store = new BotStore(userData, home);
    await store.initialize();
    const expectColorsKept = (bots: Map<string, { avatarColor: string }>) => {
      for (const bot of stored) expect(bots.get(bot.id)?.avatarColor).toBe(bot.avatarColor);
    };
    const bots = new Map(store.list().map((bot) => [bot.id, bot]));
    for (const [legacy, bastion] of Object.entries(legacyShapes)) {
      expect(bots.get(`legacy-${legacy}`)?.avatarShape).toBe(bastion);
    }
    expect(bots.get("auto-colored")).toMatchObject({
      avatarShape: "nuage",
      avatarColor: legacyDefaultColor("auto-colored"),
    });
    expect(bots.get("bastion")?.avatarShape).toBe("poulpe");
    expectColorsKept(bots);
    // Agents saved before delegated research do not accept research until the person opts in.
    expect([...bots.values()].every((bot) => bot.acceptsResearch === false)).toBe(true);

    const created = await store.createBot();
    expect(created.avatarColor).toBe("auto");
    await expect(
      store.updateBot({ botId: created.id, avatarShape: "meduse", avatarColor: "auto" }),
    ).resolves.toMatchObject({ avatarShape: "meduse", avatarColor: "auto" });

    // Saving and reloading twice still keeps every stored color.
    for (let reload = 0; reload < 2; reload += 1) {
      const reloaded = new BotStore(userData, home);
      await reloaded.initialize();
      const reloadedBots = new Map(reloaded.list().map((bot) => [bot.id, bot]));
      expectColorsKept(reloadedBots);
      expect(reloadedBots.get("legacy-blob")?.avatarShape).toBe("cercle");
      expect(reloadedBots.get(created.id)?.avatarColor).toBe("auto");
      await reloaded.createBot();
    }
  });

  it("refuses unknown avatar shapes instead of overwriting the state", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    await writeStateWithUnknownShape(userData);
    const store = new BotStore(userData, join(root, "home"));
    await expect(store.initialize()).rejects.toThrow("refusing to overwrite");
  });

  it("persists editable agent settings", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();

    await store.getOrCreate("chief");
    await store.updateBot({
      botId: "chief",
      name: "Coordinator",
      role: "Operations lead",
      description: "Keeps the team aligned",
      notifications: false,
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
    });
    const restored = new BotStore(userData, join(root, "home"));
    await restored.initialize();
    expect(restored.list().find((bot) => bot.id === "chief")).toMatchObject({
      name: "Coordinator",
      role: "Operations lead",
      description: "Keeps the team aligned",
      notifications: false,
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
    });
  });

  it("caps the prompt and records later edits as instruction updates", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");

    // Before the first conversation the prompt is still being written: no update line.
    const drafted = await store.updateBot({ botId: "chief", description: "x".repeat(9_000) });
    expect(drafted.description).toHaveLength(8_000);
    expect(drafted.instructionsUpdatedAt).toEqual(expect.any(String));
    expect(drafted.instructionUpdates ?? []).toEqual([]);

    await store.setThreadId("chief", "thread-1");
    const edited = await store.updateBot({ botId: "chief", description: "Review contracts." });
    expect(edited.instructionUpdates).toHaveLength(1);
    expect(edited.instructionsUpdatedAt).toBe(edited.instructionUpdates?.[0]);

    // Saving the same text, or other fields, is not an instruction change.
    const same = await store.updateBot({ botId: "chief", description: "  Review contracts.  " });
    expect(same.instructionUpdates).toHaveLength(1);
    await store.updateBot({ botId: "chief", name: "Reviewer" });
    expect(store.find("chief")?.instructionUpdates).toHaveLength(1);

    const restored = new BotStore(userData, join(root, "home"));
    await restored.initialize();
    expect(restored.find("chief")).toMatchObject({
      description: "Review contracts.",
      instructionUpdates: edited.instructionUpdates,
      instructionsUpdatedAt: edited.instructionsUpdatedAt,
    });
    const parsed = JSON.parse(await readFile(join(userData, "bots.json"), "utf8"));
    expect(parsed.version).toBe(1);
  });

  it("keeps guided creation progress until the prompt is saved, and resumes it after a restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const store = new BotStore(userData, home);
    await store.initialize();

    const created = await store.createBot();
    expect(created.setup).toEqual({ stage: "model", updatedAt: expect.any(String) });
    await expect(store.saveSetupStep({ botId: created.id, stage: "review" })).rejects.toThrow(
      "Give the agent a name and a purpose first.",
    );

    const purpose = `Reviews supplier contracts before signing ${"and flags risks ".repeat(8)}`;
    const named = await store.saveSetupStep({
      botId: created.id,
      stage: "identity",
      name: "  Contract reviewer ",
      purpose,
    });
    expect(named.name).toBe("Contract reviewer");
    expect(named.role.length).toBeLessThanOrEqual(120);
    expect(named.role.startsWith("Reviews supplier contracts before signing")).toBe(true);
    expect(named.setup).toMatchObject({ stage: "identity", name: "Contract reviewer" });
    expect(named.description).toBe("");

    // Closing the app resumes the stage with the real name, never "New agent".
    const resumed = new BotStore(userData, home);
    await resumed.initialize();
    expect(resumed.find(created.id)).toMatchObject({
      name: "Contract reviewer",
      setup: { stage: "identity", name: "Contract reviewer", purpose: purpose.trim() },
    });

    const review = await resumed.saveSetupStep({ botId: created.id, stage: "review" });
    expect(review.setup?.proposal).toBe(
      templatePrompt({ name: "Contract reviewer", purpose: purpose.trim() }),
    );
    // The proposal is not the prompt: nothing is saved as instructions before confirmation.
    expect(review.description).toBe("");
    expect(review.instructionsUpdatedAt).toBeUndefined();

    const confirmed = await resumed.confirmSetup({
      botId: created.id,
      prompt: `  Always point out the penalty clause. ${"x".repeat(9_000)}`,
    });
    expect(confirmed.setup).toBeUndefined();
    expect(confirmed.description).toHaveLength(8_000);
    expect(confirmed.instructionsUpdatedAt).toEqual(expect.any(String));
    expect(confirmed.instructionUpdates ?? []).toEqual([]);
    await expect(resumed.saveSetupStep({ botId: created.id, stage: "review" })).rejects.toThrow(
      "already set up",
    );
    await expect(resumed.confirmSetup({ botId: created.id, prompt: "Again" })).rejects.toThrow(
      "already set up",
    );

    const parsed = JSON.parse(await readFile(join(userData, "bots.json"), "utf8"));
    expect(parsed.version).toBe(1);
    expect(parsed.bots[0]).not.toHaveProperty("setup");
  });

  it("refuses to finish a guided creation before the agent has a name and purpose", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "user-data"), join(root, "home"));
    await store.initialize();
    const created = await store.createBot();
    await expect(store.confirmSetup({ botId: created.id, prompt: "Hello" })).rejects.toThrow(
      "Give the agent a name and a purpose first.",
    );
    expect(store.find(created.id)?.description).toBe("");
    // Agents that never had the guided creation cannot enter it.
    await store.getOrCreate("chief");
    await expect(store.saveSetupStep({ botId: "chief", stage: "model" })).rejects.toThrow(
      "already set up",
    );
  });

  it("loads legacy agents and drops malformed context fields instead of failing", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const bot = (id: string, extra: Record<string, unknown>) => ({
      id,
      name: id,
      role: "Teammate",
      description: `Prompt of ${id}`,
      notifications: true,
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
      threadId: "thread",
      workspacePath: join(home, "OpenBot", "Bots", id),
      preview: "No messages yet",
      updatedAt: null,
      avatarShape: "cercle",
      avatarColor: "auto",
      ...extra,
    });
    await mkdir(userData, { recursive: true });
    await writeFile(
      join(userData, "bots.json"),
      JSON.stringify({
        version: 1,
        examplesInitialized: true,
        bots: [
          bot("legacy", {}),
          bot("malformed", {
            instructionsUpdatedAt: 42,
            instructionUpdates: "yesterday",
            setup: { stage: "nowhere" },
          }),
          bot("bad-answers", {
            setup: { stage: "review", updatedAt: "2026-12-01", answers: { a: [1] } },
          }),
          bot("resumable", {
            setup: {
              stage: "review",
              updatedAt: "2026-12-01T00:00:00.000Z",
              name: "resumable",
              purpose: "Helps",
              proposal: "Draft",
            },
          }),
          bot("mixed", { instructionUpdates: ["2026-12-01T00:00:00.000Z", 7] }),
        ],
      }),
    );

    const store = new BotStore(userData, home);
    await store.initialize();
    const legacy = store.find("legacy");
    expect(legacy?.description).toBe("Prompt of legacy");
    expect(legacy?.instructionUpdates).toBeUndefined();
    expect(legacy?.setup).toBeUndefined();
    const malformed = store.find("malformed");
    expect(malformed?.description).toBe("Prompt of malformed");
    expect(malformed).not.toHaveProperty("instructionsUpdatedAt");
    expect(malformed).not.toHaveProperty("instructionUpdates");
    expect(malformed).not.toHaveProperty("setup");
    expect(store.find("mixed")?.instructionUpdates).toEqual(["2026-12-01T00:00:00.000Z"]);
    expect(store.find("bad-answers")).not.toHaveProperty("setup");
    expect(store.find("resumable")?.setup).toMatchObject({ stage: "review", proposal: "Draft" });
  });

  it("keeps each provider's session and resumes it when the agent switches back", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "user-data"), join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "codex-thread");

    const claude = await store.updateBot({ botId: "chief", model: "claude-sonnet-5" });
    expect(claude.threadId).toBeNull();
    await store.setThreadId("chief", "claude-thread");

    const opus = await store.updateBot({ botId: "chief", model: "claude-opus-5" });
    expect(opus.threadId).toBe("claude-thread");

    const copilot = await store.updateBot({ botId: "chief", model: "copilot:claude-sonnet-4.6" });
    expect(copilot.threadId).toBeNull();
    await store.setThreadId("chief", "copilot-session");

    // GPT and Claude inside Copilot share the Copilot session.
    const copilotGpt = await store.updateBot({ botId: "chief", model: "copilot:gpt-5.4" });
    expect(copilotGpt.threadId).toBe("copilot-session");

    // Back on Codex: its own session, and every provider's is kept, also after a restart.
    const codex = await store.updateBot({ botId: "chief", model: "gpt-5.6-sol" });
    expect(codex.threadId).toBe("codex-thread");
    expect(codex.providerThreads).toEqual({
      codex: "codex-thread",
      claude: "claude-thread",
      copilot: "copilot-session",
    });
    // What a provider has seen moves only when a transcript reaches it, never on a switch.
    expect(codex).not.toHaveProperty("providerSeenUntil");
    await store.setProviderSeenUntil("chief", "claude", "2026-12-14T10:00:00.000Z");
    await store.flush();
    const reopened = new BotStore(join(root, "user-data"), join(root, "home"));
    await reopened.initialize();
    expect(reopened.find("chief")).toMatchObject({
      threadId: "codex-thread",
      providerThreads: codex.providerThreads,
      providerSeenUntil: { claude: "2026-12-14T10:00:00.000Z" },
    });

    // A session that cannot resume is forgotten with what its provider saw.
    const back = await reopened.updateBot({ botId: "chief", model: "claude-opus-5" });
    expect(back.threadId).toBe("claude-thread");
    const cleared = await reopened.clearThreadId("chief");
    expect(cleared.threadId).toBeNull();
    expect(cleared.providerThreads).not.toHaveProperty("claude");
    expect(cleared.providerSeenUntil).not.toHaveProperty("claude");
  });

  it("marks a session its provider replaced as one that has seen nothing, across a restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "user-data"), join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.updateBot({ botId: "chief", model: "gemini:auto" });
    await store.setThreadId("chief", "gemini-thread");
    await store.setProviderSeenUntil("chief", "gemini", "2026-12-24T10:00:00.000Z");
    await store.setProviderSeenUntil("chief", "codex", "2026-12-24T09:00:00.000Z");
    await store.markFreshSession("chief", "gemini");
    await store.markFreshSession("chief", "gemini");

    const reopened = new BotStore(join(root, "user-data"), join(root, "home"));
    await reopened.initialize();
    // The thread keeps its id: only what the provider saw is forgotten.
    expect(reopened.find("chief")).toMatchObject({
      threadId: "gemini-thread",
      providerThreads: { gemini: "gemini-thread" },
      providerFreshSessions: ["gemini"],
      providerSeenUntil: { codex: "2026-12-24T09:00:00.000Z" },
    });
    expect(reopened.find("chief")?.providerSeenUntil).not.toHaveProperty("gemini");
    await reopened.clearFreshSession("chief", "gemini");
    expect(reopened.find("chief")).not.toHaveProperty("providerFreshSessions");
  });

  it("keeps the session and records nothing on a model change within the provider", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "user-data"), join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "codex-thread");
    const sol = await store.updateBot({ botId: "chief", model: "gpt-5.6-sol" });
    expect(sol.threadId).toBe("codex-thread");
    expect(sol.providerThreads).toEqual({ codex: "codex-thread" });
    expect(sol).not.toHaveProperty("providerSeenUntil");
  });

  it("keeps which sessions were started with the memory tools, while they are a provider's", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "codex-old");
    expect(store.find("chief")).not.toHaveProperty("memoryToolThreads");
    await store.updateBot({ botId: "chief", model: "claude-opus-5" });
    await store.setThreadId("chief", "claude-thread", { memoryTools: true });
    await store.updateBot({ botId: "chief", model: "gpt-5.6-sol" });
    await store.clearThreadId("chief");
    await store.setThreadId("chief", "codex-new", { memoryTools: true });
    expect(store.find("chief")?.memoryToolThreads).toEqual(["claude-thread", "codex-new"]);
    await store.flush();

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    expect(reopened.find("chief")?.memoryToolThreads).toEqual(["claude-thread", "codex-new"]);
    // A session that is lost, or replaced by one without the tools, is dropped.
    expect((await reopened.clearThreadId("chief")).memoryToolThreads).toEqual(["claude-thread"]);
    await reopened.setThreadId("chief", "codex-third");
    expect(reopened.find("chief")?.memoryToolThreads).toEqual(["claude-thread"]);
    await reopened.flush();

    // Malformed or stale: what is not a session of the agent goes, and nothing is refused.
    const statePath = join(userData, "bots.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const [stored, read] of [
      [["codex-third", "codex-third", "gone", 7], ["codex-third"]],
      ["codex-third", undefined],
      [[null], undefined],
    ]) {
      state.bots[0].memoryToolThreads = stored;
      await writeFile(statePath, JSON.stringify(state));
      const next = new BotStore(userData, join(root, "home"));
      await next.initialize();
      expect(next.find("chief")?.memoryToolThreads).toEqual(read);
    }
  });

  it("keeps the sessions started with the notebook tools apart from those with the memory tools", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "codex-old", { memoryTools: true });
    expect(store.find("chief")).not.toHaveProperty("notebookToolThreads");
    await store.updateBot({ botId: "chief", model: "claude-opus-5" });
    await store.setThreadId("chief", "claude-thread", { memoryTools: true, notebookTools: true });
    await store.flush();
    const statePath = join(userData, "bots.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.bots[0].notebookToolThreads.push("gone", 7);
    await writeFile(statePath, JSON.stringify(state));

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    expect(reopened.find("chief")).toMatchObject({
      memoryToolThreads: ["codex-old", "claude-thread"],
      notebookToolThreads: ["claude-thread"],
    });
    const cleared = await reopened.clearThreadId("chief");
    expect(cleared.memoryToolThreads).toEqual(["codex-old"]);
    expect(cleared).not.toHaveProperty("notebookToolThreads");
  });

  it("reads per-provider sessions of older and malformed state without refusing it", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    for (const id of ["legacy", "mixed", "garbage"]) await store.getOrCreate(id);
    await store.flush();
    const statePath = join(userData, "bots.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const bot of state.bots) {
      if (bot.id === "legacy") bot.threadId = "codex-legacy";
      if (bot.id === "mixed") {
        bot.threadId = "codex-now";
        bot.providerThreads = { claude: "claude-old", copilot: 7, future: "x", codex: "" };
        bot.providerSeenUntil = { claude: "2026-12-14T10:00:00.000Z", codex: "not a time" };
      }
      if (bot.id === "garbage") {
        bot.providerThreads = "nope";
        bot.providerSeenUntil = ["nope"];
      }
    }
    await writeFile(statePath, JSON.stringify(state));

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    expect(reopened.find("legacy")?.providerThreads).toEqual({ codex: "codex-legacy" });
    expect(reopened.find("mixed")).toMatchObject({
      providerThreads: { codex: "codex-now", claude: "claude-old" },
      providerSeenUntil: { claude: "2026-12-14T10:00:00.000Z" },
    });
    expect(reopened.find("garbage")).not.toHaveProperty("providerThreads");
    expect(reopened.find("garbage")).not.toHaveProperty("providerSeenUntil");
  });

  it("keeps stored Copilot agents across restarts", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.updateBot({ botId: "chief", model: "copilot:gpt-5.4" });
    await store.flush();

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    expect(reopened.list().find((bot) => bot.id === "chief")?.model).toBe("copilot:gpt-5.4");
  });

  it("stores a fallback model across restarts, clears it and swaps it on a switch", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    const created = await store.getOrCreate("chief");
    expect(created.fallbackModel).toBeNull();
    await store.updateBot({ botId: "chief", model: "copilot:gpt-5.4" });
    await store.setThreadId("chief", "copilot-session");
    const withFallback = await store.updateBot({ botId: "chief", fallbackModel: "gpt-5.6-sol" });
    expect(withFallback.fallbackModel).toBe("gpt-5.6-sol");
    await store.flush();

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    expect(reopened.list().find((bot) => bot.id === "chief")?.fallbackModel).toBe("gpt-5.6-sol");

    await expect(
      reopened.updateBot({ botId: "chief", fallbackModel: "copilot:gpt-5.4" }),
    ).rejects.toThrow("must differ");
    await expect(
      reopened.updateBot({ botId: "chief", fallbackModel: "not-a-model" as never }),
    ).rejects.toThrow("Invalid fallback model");

    // Switching to the fallback clears the native session and keeps the pair the other way round.
    const switched = await reopened.updateBot({ botId: "chief", model: "gpt-5.6-sol" });
    expect(switched).toMatchObject({
      model: "gpt-5.6-sol",
      fallbackModel: "copilot:gpt-5.4",
      threadId: null,
    });

    const cleared = await reopened.updateBot({ botId: "chief", fallbackModel: null });
    expect(cleared.fallbackModel).toBeNull();
  });

  it("reads an unknown or invalid stored fallback as none instead of refusing the state", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.getOrCreate("legacy");
    await store.getOrCreate("same");
    await store.flush();
    const statePath = join(userData, "bots.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const bot of state.bots) {
      if (bot.id === "chief") bot.fallbackModel = "mistral:future-model";
      if (bot.id === "legacy") delete bot.fallbackModel;
      if (bot.id === "same") bot.fallbackModel = bot.model;
    }
    await writeFile(statePath, JSON.stringify(state));

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    expect(reopened.list().map((bot) => [bot.id, bot.fallbackModel])).toEqual(
      expect.arrayContaining([
        ["chief", null],
        ["legacy", null],
        ["same", null],
      ]),
    );
  });

  it("keeps valid stored conversation breaks, reads the legacy single one, and drops malformed ones", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    const valid = {
      at: "2026-12-14T10:00:00.000Z",
      fromModel: "copilot:gpt-5.4",
      toModel: "claude-opus-5",
      carriedDeliveryIds: ["delivery-1"],
    };
    const malformed: Record<string, unknown> = {
      "bad-time": { ...valid, at: "not a time" },
      "no-time": { ...valid, at: undefined },
      "bad-from": { ...valid, fromModel: "mistral:future-model" },
      "bad-to": { ...valid, toModel: 42 },
      "bad-ids": { ...valid, carriedDeliveryIds: ["delivery-1", 7] },
      "no-ids": { ...valid, carriedDeliveryIds: "delivery-1" },
      "not-a-record": "2026-12-14T10:00:00.000Z",
    };
    for (const id of ["valid", "legacy", "listed", ...Object.keys(malformed)]) {
      await store.getOrCreate(id);
    }
    const second = { ...valid, at: "2026-12-14T11:00:00.000Z", omittedCount: 3 };
    await store.addConversationBreak("valid", valid as never);
    await store.addConversationBreak("valid", second as never);
    // Two switches within a millisecond still get two notes.
    await store.addConversationBreak("valid", second as never);
    await store.flush();
    const statePath = join(userData, "bots.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const bot of state.bots) {
      if (bot.id in malformed) bot.conversationBreak = malformed[bot.id];
      if (bot.id === "legacy") bot.conversationBreak = valid;
      if (bot.id === "listed") {
        bot.conversationBreaks = [valid, { ...valid, omittedCount: -1 }, "bad"];
      }
    }
    await writeFile(statePath, JSON.stringify(state));

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    const breaks = new Map(reopened.list().map((bot) => [bot.id, bot.conversationBreaks]));
    expect(breaks.get("valid")).toEqual([
      valid,
      second,
      { ...second, at: "2026-12-14T11:00:00.001Z" },
    ]);
    expect(breaks.get("legacy")).toEqual([valid]);
    expect(breaks.get("listed")).toEqual([valid]);
    for (const id of Object.keys(malformed)) expect(breaks.get(id)).toBeUndefined();
    expect(reopened.list().every((bot) => !("conversationBreak" in bot))).toBe(true);
    expect(reopened.list()).toHaveLength(Object.keys(malformed).length + 3);
  });

  it("keeps the instruction update lines with the conversation on a provider switch", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const store = new BotStore(join(root, "user-data"), join(root, "home"));
    await store.initialize();
    await store.getOrCreate("chief");
    await store.setThreadId("chief", "codex-thread");
    const edited = await store.updateBot({ botId: "chief", description: "Review contracts." });
    expect(edited.instructionUpdates).toHaveLength(1);

    // Same provider: the conversation and its lines stay.
    const terra = await store.updateBot({ botId: "chief", model: "gpt-5.6-terra" });
    expect(terra.instructionUpdates).toHaveLength(1);

    const claude = await store.updateBot({ botId: "chief", model: "claude-sonnet-5" });
    expect(claude.threadId).toBeNull();
    expect(claude.instructionUpdates).toEqual(edited.instructionUpdates);
    expect(claude.instructionsUpdatedAt).toBe(edited.instructionsUpdatedAt);
  });

  it("stores drafted questions and proposal only while the creation is at the questions stage", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    const bot = await store.createBot();
    const identity = { name: "Contract reviewer", purpose: "Reviews supplier contracts" };
    await store.saveSetupStep({ botId: bot.id, stage: "identity", ...identity });
    const questions = [
      { id: "tone", header: "Tone", question: "Which tone?", isSecret: false, options: null },
    ];

    // Not at the questions stage yet: a late draft is dropped.
    expect((await store.saveSetupDraft(bot.id, identity, { questions })).setup).not.toHaveProperty(
      "questions",
    );

    await store.saveSetupStep({ botId: bot.id, stage: "questions" });
    const asked = await store.saveSetupDraft(bot.id, identity, { questions });
    expect(asked.setup).toMatchObject({ stage: "questions", questions });
    // A draft made for another identity is dropped.
    await store.saveSetupDraft(
      bot.id,
      { ...identity, name: "Other" },
      { proposal: "Stale.", fallback: false },
    );
    expect(store.find(bot.id)?.setup?.proposal).toBeUndefined();

    // Answers to questions that were never asked are not kept.
    const answered = await store.saveSetupStep({
      botId: bot.id,
      stage: "questions",
      answers: { tone: ["Formal"], stray: ["Kept?"] },
    });
    expect(answered.setup?.answers).toEqual({ tone: ["Formal"] });
    // A proposal drafted from other answers is dropped.
    await store.saveSetupDraft(
      bot.id,
      { ...identity, answers: { tone: ["Casual"] } },
      { proposal: "Stale answers.", fallback: false },
    );
    expect(store.find(bot.id)?.setup).toMatchObject({ stage: "questions" });
    expect(store.find(bot.id)?.setup?.proposal).toBeUndefined();
    const proposed = await store.saveSetupDraft(
      bot.id,
      { ...identity, answers: { tone: ["Formal"] } },
      {
        proposal: ` ${"p".repeat(9_000)} `,
        fallback: true,
      },
    );
    expect(proposed.setup).toMatchObject({
      stage: "review",
      answers: { tone: ["Formal"] },
      proposalFallback: true,
    });
    expect(proposed.setup?.proposal).toHaveLength(8_000);
    expect(proposed.description).toBe("");

    const restored = new BotStore(userData, join(root, "home"));
    await restored.initialize();
    expect(restored.find(bot.id)?.setup).toMatchObject({ stage: "review", proposalFallback: true });

    // "Write it myself" drops the questions, answers and drafted proposal for the template.
    const mine = await restored.saveSetupStep({
      botId: bot.id,
      stage: "review",
      useTemplate: true,
    });
    expect(mine.setup).toMatchObject({ stage: "review", proposal: templatePrompt(identity) });
    expect(mine.setup).not.toHaveProperty("questions");
    expect(mine.setup).not.toHaveProperty("answers");
    expect(mine.setup).not.toHaveProperty("proposalFallback");
  });

  it("creates standalone threads in Threads, without setup, and keeps them across restarts", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const store = new BotStore(userData, home);
    await store.initialize();
    expect(store.threadsRoot).toBe(join(home, "OpenBot", "Threads"));
    await expect(stat(store.threadsRoot)).resolves.toBeTruthy();

    const agent = await store.createBot();
    const thread = await store.createThread();

    expect(thread.id).toMatch(/^thread-[0-9a-f-]{36}$/);
    expect(thread).toMatchObject({
      kind: "thread",
      titlePending: true,
      name: "New thread",
      role: "",
      description: "",
      acceptsResearch: false,
      threadId: null,
      workspacePath: join(home, "OpenBot", "Threads", thread.id),
    });
    expect(thread.setup).toBeUndefined();
    expect(thread.updatedAt).not.toBeNull();
    expect((await stat(thread.workspacePath)).isDirectory()).toBe(true);
    expect(store.list().map((bot) => bot.id)).toEqual([thread.id, agent.id]);
    expect(store.listAgents().map((bot) => bot.id)).toEqual([agent.id]);

    const reloaded = new BotStore(userData, home);
    await reloaded.initialize();
    expect(reloaded.find(thread.id)).toEqual(thread);
    expect(reloaded.listAgents().map((bot) => bot.id)).toEqual([agent.id]);
  });

  it("names a thread once: a rename clears the pending title; agent-only settings are refused", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    const thread = await store.createThread();

    await expect(store.updateBot({ botId: thread.id, role: "Analyst" })).rejects.toThrow("no role");
    await expect(store.updateBot({ botId: thread.id, avatarColor: "red" })).rejects.toThrow(
      "no avatar",
    );
    await expect(store.updateBot({ botId: thread.id, acceptsResearch: true })).rejects.toThrow(
      "does not accept research",
    );
    const prompted = await store.updateBot({ botId: thread.id, description: "Use bullets." });
    expect(prompted).toMatchObject({ description: "Use bullets.", titlePending: true });

    const renamed = await store.updateBot({ botId: thread.id, name: "  Suppliers  " });
    expect(renamed.name).toBe("Suppliers");
    expect(renamed.titlePending).toBeUndefined();
    const parsed = JSON.parse(await readFile(join(userData, "bots.json"), "utf8"));
    expect(parsed.bots[0]).not.toHaveProperty("titlePending");
    expect(parsed.bots[0].kind).toBe("thread");

    // An agent still takes a role and an avatar.
    const agent = await store.createBot();
    await expect(
      store.updateBot({ botId: agent.id, role: "Analyst", avatarColor: "red" }),
    ).resolves.toMatchObject({ role: "Analyst", avatarColor: "red" });
  });

  it("refuses a state with an unknown record kind instead of overwriting it", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const store = new BotStore(userData, join(root, "home"));
    await store.initialize();
    await store.createBot();
    const statePath = join(userData, "bots.json");
    const parsed = JSON.parse(await readFile(statePath, "utf8"));
    parsed.bots[0].kind = "team";
    const unsupported = `${JSON.stringify(parsed)}\n`;
    await writeFile(statePath, unsupported);

    const reloaded = new BotStore(userData, join(root, "home"));
    await expect(reloaded.initialize()).rejects.toThrow("refusing to overwrite");
    await expect(readFile(statePath, "utf8")).resolves.toBe(unsupported);
  });

  it("leaves a state without threads unchanged and drops a stray pending title", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const store = new BotStore(userData, home);
    await store.initialize();
    await store.createBot();
    await store.getOrCreate("chief");
    const statePath = join(userData, "bots.json");
    const before = await readFile(statePath, "utf8");
    expect(before).not.toContain('"kind"');
    expect(before).not.toContain("titlePending");

    const reloaded = new BotStore(userData, home);
    await reloaded.initialize();
    await expect(readFile(statePath, "utf8")).resolves.toBe(before);

    // Only a thread can wait for its title.
    const parsed = JSON.parse(before);
    parsed.bots[1].titlePending = true;
    await writeFile(statePath, JSON.stringify(parsed));
    const again = new BotStore(userData, home);
    await again.initialize();
    expect(again.find("chief")).not.toHaveProperty("titlePending");
  });

  describe("a thread's agent", () => {
    async function setup() {
      const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
      temporaryRoots.push(root);
      const open = async () => {
        const store = new BotStore(join(root, "user-data"), join(root, "home"));
        await store.initialize();
        return store;
      };
      const store = await open();
      await store.getOrCreate("lia", "Lia");
      await store.getOrCreate("rui", "Rui");
      return { root, store, open, statePath: join(root, "user-data", "bots.json") };
    }

    it("starts a thread with an agent and refuses what cannot be followed", async () => {
      const { root, store, open } = await setup();
      const thread = await store.createThread({ agentId: "lia" });
      expect(thread.agentId).toBe("lia");
      expect(thread).not.toHaveProperty("agentChanges");
      const draft = await store.createBot();

      const folders = await readdir(join(root, "home", "OpenBot", "Threads"));
      for (const agentId of ["nobody", thread.id, draft.id]) {
        await expect(store.createThread({ agentId })).rejects.toThrow();
        await expect(store.setThreadAgent(thread.id, agentId)).rejects.toThrow();
      }
      await expect(readdir(join(root, "home", "OpenBot", "Threads"))).resolves.toEqual(folders);
      await expect(store.setThreadAgent("lia", "rui")).rejects.toThrow("Only a thread");
      expect((await open()).find(thread.id)).toEqual(thread);
    });

    it("records a change only when asked, each later than the last", async () => {
      const { store } = await setup();
      const thread = await store.createThread();
      const at = "2026-12-20T10:00:00.000Z";
      const silent = await store.setThreadAgent(thread.id, "lia");
      expect(silent).toMatchObject({ agentId: "lia" });
      expect(silent).not.toHaveProperty("agentChanges");
      const same = await store.setThreadAgent(thread.id, "lia", { at });
      expect(same).not.toHaveProperty("agentChanges");

      await store.setThreadAgent(thread.id, "rui", { at });
      const removed = await store.setThreadAgent(thread.id, null, { at });
      expect(removed).not.toHaveProperty("agentId");
      const lia = { id: "lia", name: "Lia" };
      const rui = { id: "rui", name: "Rui" };
      expect(removed.agentChanges).toEqual([
        { at, from: lia, to: rui },
        { at: "2026-12-20T10:00:00.001Z", from: rui, to: null },
      ]);
      for (let index = 0; index < 60; index += 1) {
        await store.setThreadAgent(thread.id, index % 2 ? "rui" : "lia", { at });
      }
      expect(store.find(thread.id)?.agentChanges).toHaveLength(50);
    });

    it("leaves the threads of a deleted agent loose, in the same write", async () => {
      const { store, open } = await setup();
      const first = await store.createThread({ agentId: "lia" });
      const second = await store.createThread({ agentId: "lia" });
      const other = await store.createThread({ agentId: "rui" });
      await expect(store.deleteBot("lia")).resolves.toEqual([second.id, first.id]);

      const reloaded = await open();
      for (const id of [first.id, second.id]) {
        expect(reloaded.find(id)).not.toHaveProperty("agentId");
        expect(reloaded.find(id)?.agentChanges).toEqual([
          { at: expect.any(String), from: { id: "lia", name: "Lia" }, to: null, deleted: true },
        ]);
      }
      expect(reloaded.find(other.id)).toEqual(other);
    });

    it("marks a prompt edit in the threads that follow the agent and have a session", async () => {
      const { store } = await setup();
      const started = await store.createThread({ agentId: "lia" });
      await store.setThreadId(started.id, "session-1");
      const fresh = await store.createThread({ agentId: "lia" });
      const edited = await store.updateBot({ botId: "lia", description: "Use bullets." });
      expect(store.find(started.id)?.instructionUpdates).toEqual([edited.instructionsUpdatedAt]);
      expect(store.find(fresh.id)?.instructionUpdates).toBeUndefined();

      // Its own prompt is saved but not in use, so it adds no line.
      const own = await store.updateBot({ botId: started.id, description: "Mine." });
      expect(own).toMatchObject({ description: "Mine." });
      expect(own.instructionUpdates).toHaveLength(1);
    });

    it("forgets what the session was told when the session is no longer the current one", async () => {
      const { store } = await setup();
      await store.setThreadId("lia", "session-1");
      await store.setSessionInstructions("lia", "digest");
      expect(store.find("lia")?.sessionInstructions).toBe("digest");
      await store.updateBot({ botId: "lia", model: "gpt-5.6-terra" });
      expect(store.find("lia")?.sessionInstructions).toBe("digest");
      await store.updateBot({ botId: "lia", model: "claude-opus-5" });
      expect(store.find("lia")).not.toHaveProperty("sessionInstructions");
      await store.setSessionInstructions("lia", "digest");
      await store.clearThreadId("lia");
      expect(store.find("lia")).not.toHaveProperty("sessionInstructions");
    });

    it("turns a thread into an agent in one write, keeping its notes after a restart", async () => {
      const { store, open } = await setup();
      const thread = await store.createThread({ agentId: "lia" });
      await store.setThreadId(thread.id, "session-1");
      const at = "2026-12-20T10:00:00.000Z";
      await store.setThreadAgent(thread.id, "rui", { at });
      const input = {
        botId: thread.id,
        name: " Nina ",
        role: "Researcher",
        description: "Use tables.",
        avatarShape: "galet",
        avatarColor: "blue",
      } as const;
      await expect(store.convertThread({ ...input, name: " " })).rejects.toThrow("Agent name");
      await expect(store.convertThread({ ...input, botId: "lia" })).rejects.toThrow("already");
      const agent = await store.convertThread(input, { at });
      expect(agent).toMatchObject({
        id: thread.id,
        name: "Nina",
        role: "Researcher",
        description: "Use tables.",
        avatarShape: "galet",
        avatarColor: "blue",
        acceptsResearch: false,
        threadId: "session-1",
        codexMessagingSession: "session-1",
        workspacePath: thread.workspacePath,
        instructionsUpdatedAt: expect.any(String),
      });
      for (const field of ["kind", "titlePending", "agentId", "instructionUpdates"]) {
        expect(agent).not.toHaveProperty(field);
      }
      expect(agent.agentChanges).toHaveLength(2);
      expect(agent.agentChanges?.at(-1)).toEqual({
        at: "2026-12-20T10:00:00.001Z",
        from: { id: "rui", name: "Rui" },
        to: { id: thread.id, name: "Nina" },
        became: true,
      });
      const reloaded = await open();
      expect(reloaded.find(thread.id)).toEqual(agent);
      expect(reloaded.listAgents().map((bot) => bot.id)).toContain(thread.id);
      // It is an agent like any other: a thread can follow it.
      await expect(reloaded.createThread({ agentId: thread.id })).resolves.toMatchObject({
        agentId: thread.id,
      });
    });

    it("stays a thread when the conversion cannot be saved", async () => {
      const { store, open, statePath } = await setup();
      const thread = await store.createThread({ agentId: "lia" });
      const saved = await readFile(statePath, "utf8");
      await rm(statePath);
      await mkdir(statePath);
      await expect(
        store.convertThread({
          botId: thread.id,
          name: "Nina",
          role: "",
          description: "",
          avatarShape: "galet",
          avatarColor: "auto",
        }),
      ).rejects.toThrow();
      expect(store.find(thread.id)).toEqual(thread);
      await rm(statePath, { recursive: true });
      await writeFile(statePath, saved);
      expect((await open()).find(thread.id)).toEqual(thread);
    });

    it("keeps what else changed while a conversion failed to save, in memory and on disk", async () => {
      const { store, open } = await setup();
      const thread = await store.createThread({ agentId: "lia" });
      failing.renames = 1;
      const conversion = store.convertThread(
        {
          botId: thread.id,
          name: "Nina",
          role: "Researcher",
          description: "Use tables.",
          avatarShape: "galet",
          avatarColor: "blue",
        },
        { at: "2026-12-20T10:00:00.000Z" },
      );
      const [failed] = await Promise.allSettled([
        conversion,
        store.setThreadId(thread.id, "session-1"),
        store.deleteBot("lia"),
      ]);
      expect(failed).toMatchObject({ status: "rejected", reason: new Error("disk full") });

      const kept = store.find(thread.id);
      const { agentId: _agentId, ...unfollowed } = thread;
      expect(kept).toEqual({
        ...unfollowed,
        threadId: "session-1",
        codexMessagingSession: "session-1",
        providerThreads: { codex: "session-1" },
        updatedAt: expect.any(String),
      });
      expect((await open()).find(thread.id)).toEqual(kept);
    });

    it("drops orphan and malformed values when it loads", async () => {
      const { store, open, statePath } = await setup();
      const draft = await store.createBot();
      const threads = [];
      for (let index = 0; index < 5; index += 1) {
        threads.push(await store.createThread({ agentId: "lia" }));
      }
      const [orphan, ofThread, ofDraft, malformed, good] = threads.map((thread) => thread.id);
      const parsed = JSON.parse(await readFile(statePath, "utf8"));
      const patch = (id: string | undefined, values: Record<string, unknown>) =>
        Object.assign(
          parsed.bots.find((bot: { id: string }) => bot.id === id),
          values,
        );
      const change = { at: "2026-12-20T10:00:00.000Z", from: null, to: { id: "lia", name: "Lia" } };
      patch(orphan, { agentId: "gone" });
      patch(ofThread, { agentId: good });
      patch(ofDraft, { agentId: draft.id });
      patch(malformed, { agentId: 7, agentChanges: "x", sessionInstructions: 3 });
      patch(good, {
        agentChanges: [change, { ...change, at: "never" }, { at: change.at, from: null, to: null }],
      });
      patch("rui", { agentId: "lia", agentChanges: [change] });
      await writeFile(statePath, JSON.stringify(parsed));

      const reloaded = await open();
      for (const id of [orphan, ofThread, ofDraft, malformed, "rui"]) {
        expect(reloaded.find(id as string)).not.toHaveProperty("agentId");
        expect(reloaded.find(id as string)).not.toHaveProperty("agentChanges");
      }
      expect(reloaded.find(malformed as string)).not.toHaveProperty("sessionInstructions");
      expect(reloaded.find(good as string)).toMatchObject({
        agentId: "lia",
        agentChanges: [change],
      });
    });
  });

  it("deletes agents persistently without reseeding examples", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-store-"));
    temporaryRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const store = new BotStore(userData, home);
    await store.initialize();

    await store.createBot();
    for (const bot of store.list()) await store.deleteBot(bot.id);
    expect(store.list()).toEqual([]);

    const restored = new BotStore(userData, home);
    await restored.initialize();
    expect(restored.list()).toEqual([]);
  });
});

/** The color bots created before the Bastion avatars received automatically at creation. */
function legacyDefaultColor(id: string): string {
  const colors = [
    "black",
    "brown",
    "red",
    "orange",
    "yellow",
    "green",
    "cyan",
    "blue",
    "violet",
    "magenta",
    "gray",
  ];
  let hash = 0;
  for (const character of `${id}:color`) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length] ?? "orange";
}

async function writeStateWithUnknownShape(userData: string): Promise<void> {
  await mkdir(userData, { recursive: true });
  await writeFile(
    join(userData, "bots.json"),
    JSON.stringify({
      version: 1,
      examplesInitialized: true,
      bots: [
        {
          id: "chief",
          name: "Chief",
          role: "",
          description: "",
          notifications: true,
          model: "gpt-5.6-luna",
          reasoningEffort: "medium",
          threadId: null,
          workspacePath: "/tmp/chief",
          preview: "",
          updatedAt: null,
          avatarShape: "dodecahedron",
          avatarColor: "red",
        },
      ],
    }),
  );
}
