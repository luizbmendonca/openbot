// @vitest-environment node

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONVERSATION_LOG_MAX_ENTRIES,
  type ConversationLogEntry,
  ConversationLogStore,
} from "./conversation-log-store";
import { buildTranscript } from "./conversation-transcript";

const roots: string[] = [];

afterEach(async () => {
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

  it("makes no transcript when only the provider's own messages are new", () => {
    expect(buildTranscript([entry({ id: "own", provider: "claude" })], options)).toEqual({
      text: null,
      omitted: 0,
    });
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
  });
});

describe("ConversationLogStore", () => {
  async function store() {
    const root = await mkdtemp(join(tmpdir(), "openbot-log-"));
    roots.push(root);
    const log = new ConversationLogStore(root);
    await log.initialize();
    return { log, root };
  }

  it("never retags a logged message, keeps at most the newest entries, and survives a restart", async () => {
    const { log, root } = await store();
    const at = "2026-12-14T15:30:00.000Z";
    log.upsert("chief", [{ ...entry({ id: "a" }) }], at);
    log.upsert("chief", [{ ...entry({ id: "a", provider: "claude", text: "Edited" }) }], at);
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
    await reopened.initialize();
    const entries = reopened.entries("chief");
    expect(entries).toHaveLength(CONVERSATION_LOG_MAX_ENTRIES);
    expect(entries[0]?.id).toBe("m5");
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
    await log.initialize();
    expect(log.entries("chief").map((item) => item.id)).toEqual(["ok"]);
    await writeFile(path, JSON.stringify({ version: 2, bots: {} }));
    await expect(new ConversationLogStore(root).initialize()).rejects.toThrow(/newer/);
    expect(JSON.parse(await readFile(path, "utf8")).version).toBe(2);
  });
});
