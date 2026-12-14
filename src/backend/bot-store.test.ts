// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BotStore } from "./bot-store";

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

  it("starts a new thread when the model changes provider", async () => {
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

    const codex = await store.updateBot({ botId: "chief", model: "gpt-5.6-sol" });
    expect(codex.threadId).toBeNull();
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
      if (bot.id === "chief") bot.fallbackModel = "gemini:future-model";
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

  it("keeps a valid stored conversation break and drops a malformed one instead of refusing the state", async () => {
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
      "bad-from": { ...valid, fromModel: "gemini:future-model" },
      "bad-to": { ...valid, toModel: 42 },
      "bad-ids": { ...valid, carriedDeliveryIds: ["delivery-1", 7] },
      "no-ids": { ...valid, carriedDeliveryIds: "delivery-1" },
      "not-a-record": "2026-12-14T10:00:00.000Z",
    };
    for (const id of ["valid", ...Object.keys(malformed)]) await store.getOrCreate(id);
    await store.setConversationBreak("valid", valid as never);
    await store.flush();
    const statePath = join(userData, "bots.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const bot of state.bots) {
      if (bot.id in malformed) bot.conversationBreak = malformed[bot.id];
    }
    await writeFile(statePath, JSON.stringify(state));

    const reopened = new BotStore(userData, join(root, "home"));
    await reopened.initialize();
    const breaks = new Map(reopened.list().map((bot) => [bot.id, bot.conversationBreak]));
    expect(breaks.get("valid")).toEqual(valid);
    for (const id of Object.keys(malformed)) expect(breaks.get(id)).toBeUndefined();
    expect(reopened.list()).toHaveLength(Object.keys(malformed).length + 1);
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
