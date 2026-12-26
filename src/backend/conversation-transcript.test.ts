// @vitest-environment node

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ConversationMessage,
  type ConversationSnapshot,
  MEMORY_LOOKUP_ITEM_TYPE,
} from "../shared/ipc";
import {
  CONVERSATION_LOG_MAX_CHARS,
  CONVERSATION_LOG_MAX_ENTRIES,
  type ConversationLogEntry,
  ConversationLogStore,
} from "./conversation-log-store";
import { buildTranscript, logInputsFromSnapshot } from "./conversation-transcript";
import { memoryLookupMessage } from "./memory/lookup-mark";

const roots: string[] = [];

const openLogs: ConversationLogStore[] = [];

afterEach(async () => {
  // Pending writes finish before their folder goes, or removing it races the last write.
  await Promise.all(openLogs.splice(0).map((log) => log.flush()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function entry(overrides: Partial<ConversationLogEntry> & { id: string }): ConversationLogEntry {
  return {
    author: "user",
    text: `Text of ${overrides.id}`,
    createdAt: "2026-12-14T15:30:00.000Z",
    loggedAt: "2026-12-14T15:30:01.000Z",
    provider: "codex",
    ...overrides,
  };
}

const options = {
  provider: "claude" as const,
  excludedIds: new Set<string>(),
  agentName: "Chief",
  nameOf: (botId: string) => (botId === "scout" ? "Scout" : undefined),
};

describe("buildTranscript", () => {
  it("carries only what another provider saw after the provider's seen time, oldest first", () => {
    const transcript = buildTranscript(
      [
        entry({ id: "late", createdAt: "2026-12-14T16:00:00.000Z", author: "assistant" }),
        entry({ id: "early", attachmentNames: ["deck.pdf"] }),
        entry({ id: "own", provider: "claude" }),
        entry({ id: "seen", loggedAt: "2026-12-14T10:00:00.000Z" }),
        entry({ id: "waiting" }),
        entry({ id: "agent", author: "agent", senderBotId: "scout" }),
      ],
      {
        ...options,
        seenUntil: "2026-12-14T12:00:00.000Z",
        excludedIds: new Set(["waiting"]),
      },
    );
    expect(transcript.omitted).toBe(0);
    expect(transcript.text).toContain(
      "<transcript>\n[2026-12-14 15:30 UTC] Person: Text of early [attachments: deck.pdf]\n[2026-12-14 15:30 UTC] Scout (agent): Text of agent\n[2026-12-14 16:00 UTC] Chief (Codex): Text of late\n</transcript>\n\n",
    );
    for (const left of ["own", "seen", "waiting"]) {
      expect(transcript.text).not.toContain(`Text of ${left}`);
    }
  });

  it("names who answered by time, or by the name kept with the turn", () => {
    const text = (id: string, createdAt: string, authorName?: string) =>
      entry({ id, createdAt, author: "assistant", ...(authorName ? { authorName } : {}) });
    const transcript = buildTranscript(
      [
        text("one", "2026-12-14T15:00:00.000Z"),
        text("two", "2026-12-14T17:00:00.000Z"),
        text("three", "2026-12-14T17:01:00.000Z", "Lia"),
      ],
      { ...options, agentName: (at) => (at < "2026-12-14T16:00:00.000Z" ? "Lia" : "Rui") },
    );
    expect(transcript.text).toContain("Lia (Codex): Text of one");
    expect(transcript.text).toContain("Rui (Codex): Text of two");
    expect(transcript.text).toContain("Lia (Codex): Text of three");
  });

  it("makes no transcript when only the provider's own messages are new", () => {
    expect(buildTranscript([entry({ id: "own", provider: "claude" })], options)).toEqual({
      text: null,
      omitted: 0,
      cut: false,
    });
  });

  it("carries the provider's own messages to a session that replaced a lost one", () => {
    const transcript = buildTranscript([entry({ id: "own", provider: "claude" })], {
      ...options,
      includeOwn: true,
    });
    expect(transcript.text).toContain("Your earlier session of this conversation was lost");
    expect(transcript.text).toContain("Text of own");
  });

  it("keeps the end of the newest message when even it does not fit", () => {
    const transcript = buildTranscript(
      [entry({ id: "old" }), entry({ id: "huge", text: `start ${"y".repeat(500)} END` })],
      { ...options, maxChars: 100 },
    );
    expect(transcript.omitted).toBe(1);
    expect(transcript.text).toContain("The beginning was cut: 1 earlier message is not included.");
    expect(transcript.text).toContain("y END\n</transcript>");
    expect(transcript.text).not.toContain("Text of old");
    expect(transcript.cut).toBe(true);
    expect(transcript.text).toContain("The newest message was too long: only its end is included");
  });

  it("says the newest message was cut even when it is the only one", () => {
    const transcript = buildTranscript([entry({ id: "huge", text: `start ${"y".repeat(500)}` })], {
      ...options,
      maxChars: 100,
    });
    expect(transcript).toMatchObject({ omitted: 0, cut: true });
    expect(transcript.text).toContain("its beginning is cut");
    expect(transcript.text).not.toContain("The beginning was cut:");
  });
});

describe("ConversationLogStore", () => {
  async function store() {
    const root = await mkdtemp(join(tmpdir(), "openbot-log-"));
    roots.push(root);
    const log = new ConversationLogStore(root);
    openLogs.push(log);
    await log.initialize();
    return { log, root };
  }

  it("never retags a logged message, keeps at most the newest entries, and survives a restart", async () => {
    const { log, root } = await store();
    const at = "2026-12-14T15:30:00.000Z";
    log.upsert("chief", [{ ...entry({ id: "a" }) }], at);
    log.upsert("chief", [{ ...entry({ id: "a", text: "Edited" }) }], at);
    expect(log.entries("chief")).toMatchObject([{ id: "a", provider: "codex", text: "Edited" }]);
    log.exclude("chief", "a");
    log.upsert("chief", [entry({ id: "a" })], at);
    expect(log.entries("chief")).toEqual([]);

    const many = Array.from({ length: CONVERSATION_LOG_MAX_ENTRIES + 5 }, (_, index) =>
      entry({
        id: `m${index}`,
        createdAt: new Date(Date.UTC(2026, 11, 14, 0, 0, index)).toISOString(),
      }),
    );
    log.upsert("chief", many, at);
    await log.flush();
    const reopened = new ConversationLogStore(root);
    openLogs.push(reopened);
    await reopened.initialize();
    const entries = reopened.entries("chief");
    expect(entries).toHaveLength(CONVERSATION_LOG_MAX_ENTRIES);
    expect(entries[0]?.id).toBe("m5");
  });

  it("never lets another provider's message overwrite one logged under the same id", async () => {
    const { log } = await store();
    const at = "2026-12-14T15:30:00.000Z";
    log.upsert("chief", [entry({ id: "item-1", text: "Said on Codex" })], at);
    expect(
      log.upsert(
        "chief",
        [
          entry({
            id: "item-1",
            provider: "claude",
            text: "Said on Claude",
            attachmentNames: ["x"],
          }),
        ],
        at,
      ),
    ).toBe(false);
    expect(log.entries("chief")).toEqual([
      expect.objectContaining({ id: "item-1", provider: "codex", text: "Said on Codex" }),
    ]);
    expect(log.entries("chief")[0]).not.toHaveProperty("attachmentNames");
  });

  it("never logs again what the caps dropped, and writes nothing when nothing changed", async () => {
    const { log, root } = await store();
    const many = Array.from({ length: CONVERSATION_LOG_MAX_ENTRIES + 3 }, (_, index) =>
      entry({
        id: `m${index}`,
        createdAt: new Date(Date.UTC(2026, 11, 14, 0, 0, index)).toISOString(),
      }),
    );
    expect(log.upsert("chief", many, "2026-12-14T15:30:00.000Z")).toBe(true);
    await log.flush();
    const path = join(root, "conversation-log.json");
    const written = (await stat(path)).mtimeMs;
    // The whole snapshot comes again, the dropped messages included: nothing changes.
    expect(log.upsert("chief", many, "2026-12-14T18:00:00.000Z")).toBe(false);
    await log.flush();
    expect((await stat(path)).mtimeMs).toBe(written);
    const entries = log.entries("chief");
    expect(entries).toHaveLength(CONVERSATION_LOG_MAX_ENTRIES);
    expect(entries.map((item) => item.id)).not.toContain("m0");
    expect(entries.every((item) => item.loggedAt === "2026-12-14T15:30:00.000Z")).toBe(true);

    // Also after a restart, and a newer message is still logged.
    const reopened = new ConversationLogStore(root);
    openLogs.push(reopened);
    await reopened.initialize();
    expect(reopened.upsert("chief", many.slice(0, 3), "2026-12-14T19:00:00.000Z")).toBe(false);
    const newer = entry({ id: "new", createdAt: "2026-12-15T00:00:00.000Z" });
    expect(reopened.upsert("chief", [newer], "2026-12-15T00:00:01.000Z")).toBe(true);
    expect(reopened.entries("chief").at(-1)?.id).toBe("new");
    expect(reopened.entries("chief").map((item) => item.id)).not.toContain("m0");
  });

  it("keeps the log under its total size, dropping the oldest text first", async () => {
    const { log } = await store();
    const big = "z".repeat(CONVERSATION_LOG_MAX_CHARS / 2);
    log.upsert(
      "chief",
      ["old", "middle", "new"].map((id, index) =>
        entry({
          id,
          text: big,
          createdAt: new Date(Date.UTC(2026, 11, 14, index)).toISOString(),
        }),
      ),
      "2026-12-14T15:30:00.000Z",
    );
    expect(log.entries("chief").map((item) => item.id)).toEqual(["middle", "new"]);
  });

  it("drops the stop markers of Claude Code logged before, and only those", async () => {
    const { root } = await store();
    const interrupted = "[Request interrupted by user]";
    const noResponse = "No response requested.";
    const claude = { provider: "claude" as const };
    const entries = [
      entry({ ...claude, id: "stop", text: interrupted }),
      entry({ ...claude, id: "stop-tool", text: "[Request interrupted by user for tool use]" }),
      entry({ ...claude, id: "resume", author: "assistant", text: noResponse }),
      entry({ ...claude, id: "quoted", text: `Why do I see ${interrupted}?` }),
      entry({ ...claude, id: "typed", text: noResponse }),
      entry({ ...claude, id: "partial", author: "assistant", text: "Half a rep" }),
      entry({ id: "codex-user", text: interrupted }),
      entry({ id: "codex-reply", author: "assistant", text: noResponse }),
    ];
    await writeFile(
      join(root, "conversation-log.json"),
      JSON.stringify({ version: 1, bots: { chief: { entries } } }),
    );
    const log = new ConversationLogStore(root);
    openLogs.push(log);
    await log.initialize();
    expect(log.entries("chief").map((item) => item.id)).toEqual([
      "quoted",
      "typed",
      "partial",
      "codex-user",
      "codex-reply",
    ]);
  });

  it("drops what Claude Code wrote at a compaction, with the replies it repeated", async () => {
    const { root } = await store();
    const summary =
      "This session is being continued from a previous conversation that ran out of context. More.";
    const output = "<local-command-stdout>Compacted </local-command-stdout>";
    const claude = { provider: "claude" as const };
    const reply = (id: string, turnId: string, text: string) =>
      entry({ ...claude, id, turnId, text, author: "assistant" });
    const entries = [
      reply("turn-1:assistant", "turn-1", "Looking.\n\nDone."),
      entry({ ...claude, id: "summary-1", turnId: "summary-1", text: summary }),
      reply("repeated-part", "summary-1", "Done."),
      reply("only-copy", "summary-1", "Said before the log"),
      reply("piece", "summary-1", "Look"),
      // Said after the compaction: a new reply, though an older one has the same text.
      reply("repeated-later", "summary-1", "Done."),
      entry({ ...claude, id: "output", turnId: "output", text: output }),
      entry({ ...claude, id: "summary-2", turnId: "summary-2", text: summary }),
      reply("second-copy", "summary-2", "Said before the log"),
      reply("turn-2:assistant", "turn-2", "Done."),
      // The person pasted a summary: the reply is a real one, said live.
      entry({ ...claude, id: "pasted", turnId: "pasted", text: summary }),
      reply("pasted:assistant", "pasted", "Done."),
      entry({ ...claude, id: "quoted", text: `What is ${output}?` }),
      entry({ ...claude, id: "usage", text: "<local-command-stdout>$0</local-command-stdout>" }),
      entry({ id: "codex-summary", turnId: "codex", text: summary }),
      entry({ id: "codex-reply", turnId: "codex", author: "assistant", text: "Done." }),
      entry({ id: "codex-output", text: output }),
    ];
    await writeFile(
      join(root, "conversation-log.json"),
      JSON.stringify({ version: 1, bots: { chief: { entries } } }),
    );
    const log = new ConversationLogStore(root);
    openLogs.push(log);
    await log.initialize();
    expect(log.entries("chief").map((item) => item.id)).toEqual([
      "turn-1:assistant",
      "only-copy",
      "piece",
      "repeated-later",
      "turn-2:assistant",
      "pasted:assistant",
      "quoted",
      "usage",
      "codex-summary",
      "codex-reply",
      "codex-output",
    ]);
  });

  it("drops unreadable entries and refuses a newer version", async () => {
    const { root } = await store();
    const path = join(root, "conversation-log.json");
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        bots: { chief: { entries: [entry({ id: "ok" }), { id: 7 }] } },
      }),
    );
    const log = new ConversationLogStore(root);
    openLogs.push(log);
    await log.initialize();
    expect(log.entries("chief").map((item) => item.id)).toEqual(["ok"]);
    await writeFile(path, JSON.stringify({ version: 2, bots: {} }));
    await expect(new ConversationLogStore(root).initialize()).rejects.toThrow(/newer/);
    expect(JSON.parse(await readFile(path, "utf8")).version).toBe(2);
  });
});

describe("logInputsFromSnapshot", () => {
  function message(id: string, fields: Partial<ConversationMessage> = {}): ConversationMessage {
    return {
      id,
      turnId: "turn-1",
      author: "assistant",
      text: `Text of ${id}`,
      createdAt: "2026-12-14T15:30:00.000Z",
      status: "completed",
      itemType: "agentMessage",
      ...fields,
    };
  }

  function snapshot(messages: ConversationMessage[]): ConversationSnapshot {
    return { botId: "chief", threadId: "thread-1", activeTurnId: null, revision: 1, messages };
  }

  const logged = (messages: ConversationMessage[]) =>
    logInputsFromSnapshot(snapshot(messages), "codex", [], options.nameOf);

  it("never logs the line that says memory was consulted, so no transcript carries it", () => {
    const mark = memoryLookupMessage("turn-1", 2, Date.parse("2026-12-14T15:30:05.000Z"));
    if (!mark) throw new Error("The turn made a lookup: it has a line.");
    expect(mark.text).toBe("Consulted memory (2 lookups)");
    const inputs = logged([
      message("question", { author: "user", source: "user", itemType: undefined }),
      mark,
      message("answer", { createdAt: "2026-12-14T15:30:09.000Z" }),
    ]);
    expect(inputs.map((input) => [input.id, input.author])).toEqual([
      ["question", "user"],
      ["answer", "assistant"],
    ]);
    const transcript = buildTranscript(
      inputs.map((input) => ({ ...input, loggedAt: "2026-12-14T15:31:00.000Z" })),
      options,
    );
    expect(transcript.text).toContain(
      "<transcript>\n[2026-12-14 15:30 UTC] Person: Text of question\n[2026-12-14 15:30 UTC] Chief (Codex): Text of answer\n</transcript>",
    );
    expect(transcript.text).not.toContain("Consulted memory");
  });

  it("knows the line by its type, whoever is named as its author", () => {
    // Nothing the agent said has this type: an assistant item that carries it is Bastion's line.
    const asAssistant = message("memory-lookup-turn-1", {
      itemType: MEMORY_LOOKUP_ITEM_TYPE,
      text: "Consulted memory",
    });
    expect(logged([asAssistant])).toEqual([]);
    // The same message under an answer's type is logged: the type is what keeps the line out.
    expect(logged([{ ...asAssistant, itemType: "agentMessage" }])).toEqual([
      {
        id: "memory-lookup-turn-1",
        text: "Consulted memory",
        createdAt: "2026-12-14T15:30:00.000Z",
        provider: "codex",
        turnId: "turn-1",
        author: "assistant",
      },
    ]);
    // Bastion's other lines stay out as before.
    expect(
      logged([
        message("instructions-1", { itemType: "instructionsUpdated" }),
        message("step", { itemType: "tool" }),
        message("warning", { itemType: "notice" }),
      ]),
    ).toEqual([]);
  });
});
