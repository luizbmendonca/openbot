// @vitest-environment node

import { access, open, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPendingRestore,
  stageRestore,
  writeProfileBackup,
  writeRestorePending,
} from "../main/profile-backup";
import { AcpAgentClient } from "./acp-client";
import { LoopbackMcpBridge } from "./acp-mcp-bridge";
import type { AgentServiceOptions, ExtraTools, MemoryObservation } from "./agent-service";
import { CodexAppServerClient } from "./app-server-client";
import { registroPath } from "./memory";
import {
  MEMORY_HEAD_UNREAD_TEXT,
  MEMORY_UNAVAILABLE_CODE,
  NOTEBOOK_KNOWN_META_KEY,
  NOTEBOOK_STANDING_INSTRUCTIONS,
  NOTEBOOK_UNAVAILABLE_TEXT,
} from "./memory/agent-memory";
import { NOTEBOOK_GUIDANCE, parseNotebookKnown } from "./memory/notebook-block";
import { NOTEBOOK_TOOL_NAMES, NOTEBOOK_TOOL_UNAVAILABLE_TEXT } from "./memory/notebook-tools";
import { MemoryStore, type Registro } from "./memory/registro";
import { instructionsBlock } from "./memory/turn-head";
import { toolCallChanged, toolCallStarted, toolCallText } from "./testing/acp-agent-fake";
import { protocolMessages, waitFor } from "./testing/agent-service-fakes";
import {
  attachHelpers,
  type Bastion,
  lookupLines,
  MemoryBench,
  runWorkflowStep,
} from "./testing/memory-bench";
import {
  conversationLogText,
  lateMemoryNamespace,
  MEMORY_PROVIDERS,
  type MemoryProvider,
  type ScriptedCall,
  type ScriptedTelling,
  type ScriptedTurn,
  turnItems,
} from "./testing/memory-providers";
import { runningTurn, screenAtRest } from "./testing/screen";

/**
 * The notebook in a real AgentService over the four provider fakes: what the person asks to
 * remember is noted with her words, stands at the head of the next turn after every interruption,
 * and never comes back as current once she changed it.
 */

const ZONE = "America/Sao_Paulo";
/** Thursday, 14:00 in São Paulo. */
const NOW = Date.parse("2026-12-24T17:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60;
const TOOLS = [...NOTEBOOK_TOOL_NAMES];
const SEARCH_TOOLS = ["search", "open", "timeline"];

const REMEMBER = "lembre que o teto do projeto é R$ 35 mil";
const CORRECT = "o teto agora é R$ 40 mil";

let bench: MemoryBench;
let now: number;

beforeEach(async () => {
  now = NOW;
  bench = await MemoryBench.open();
  process.env.OPENBOT_FAKE_STEER = "refused";
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
});

const later = (minutes = 1) => {
  now += minutes * MINUTE;
};
const start = (provider: MemoryProvider, more: AgentServiceOptions = {}) =>
  bench.start(provider, { clock: () => now, timeZone: ZONE, ...more });
async function restarted(bastion: Bastion, more?: AgentServiceOptions): Promise<Bastion> {
  await bastion.agents.stop();
  later();
  return start(bastion.provider, more);
}
/**
 * The provider compacted in a turn that was told nothing of it, so that the next turn is: Codex
 * refuses the steer in these tests, and Claude Code is not asked after a `/compact`. What an agent
 * is told in the middle of its turn has tests of its own (agent-service.memory-midturn).
 */
const compaction = (provider: MemoryProvider, id: string): ScriptedTelling[] =>
  provider
    .compaction(id)
    .map((step) =>
      provider.provider === "claude"
        ? { told: { ...(step.told as object), trigger: "manual" } }
        : step,
    );
/** The options of one Bastion that has two providers. */
const both = (one: MemoryProvider, other: MemoryProvider): AgentServiceOptions => ({
  providers: { ...one.options.providers, ...other.options.providers },
});

const call = (tool: string, args: object, namespace = "bastion_notebook"): ScriptedCall => ({
  namespace,
  tool,
  arguments: args,
});
const note = (text: string, quote: string, more: object = {}) =>
  call("note", { text, quote, ...more });
/** The same call, as the model names it in a Codex session that has the tools through the bridge. */
const bridged = (scripted: ScriptedCall): ScriptedCall => ({
  ...scripted,
  namespace: lateMemoryNamespace("codex", scripted.namespace),
});
const CEILING = note("O teto do projeto é R$ 35 mil", REMEMBER);
const NEW_CEILING = call("replace", {
  note: "n1",
  text: "O teto do projeto é R$ 40 mil",
  quote: CORRECT,
});

const lastSent = async (provider: MemoryProvider) => (await provider.turnTexts()).at(-1) ?? "";
const lastAnswer = async (provider: MemoryProvider) => (await provider.answers()).at(-1);

/** The block of this name in what a turn was sent, whole; null when it has none. */
function block(text: string, name: string): string | null {
  const first = `[Bastion ${name}] `;
  const last = `\n[end of Bastion ${name}]\n\n`;
  const from = text.split("\n").findIndex((line) => line.startsWith(first));
  if (from < 0) return null;
  expect(text.split(`\n${first}`)).toHaveLength(2);
  const rest = text.split("\n").slice(from).join("\n");
  expect(rest).toContain(last);
  return rest.slice(0, rest.indexOf(last) + last.length - 2);
}
/** The names of the blocks at the head of what a turn was sent, in order. */
const blocks = (text: string) =>
  [...text.matchAll(/^\[Bastion ([a-z ]+)\] /gm)].map(([, name]) => name);
const FULL = ["clock", "resume notice", "notebook"];

const knownOf = async (botId = "chief") => {
  const reader = new MemoryStore(bench.userData);
  try {
    const registro = await reader.registro(botId);
    return parseNotebookKnown(await registro.getMeta(NOTEBOOK_KNOWN_META_KEY));
  } finally {
    await reader.close();
  }
};
const notesOf = async (botId = "chief") => {
  const reader = new MemoryStore(bench.userData);
  try {
    return await (await reader.registro(botId)).notes();
  } finally {
    await reader.close();
  }
};
const warnings = (bastion: Bastion) =>
  bastion.events.flatMap((event) =>
    event.type === "error" && event.code === MEMORY_UNAVAILABLE_CODE ? [event.message] : [],
  );

/** Every record opened from now on goes through `change`. */
function changeRecords(change: (registro: Registro) => Partial<Registro>) {
  const open = MemoryStore.prototype.registro;
  vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
    this: MemoryStore,
    botId,
  ) {
    const registro = await open.call(this, botId);
    const changed = change(registro);
    return new Proxy(registro, {
      get(target, property) {
        if (property in changed) return changed[property as keyof Registro];
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
}

/** Sends a message and waits until its delivery has this status. */
async function said(
  bastion: Bastion,
  text: string,
  status: string,
  script: Omit<ScriptedTurn, "when"> = {},
): Promise<void> {
  await bastion.provider.script({ when: text, ...script });
  const sent = await bastion.agents.sendMessage({ botId: "chief", text });
  const id = sent.deliveries[0]?.id;
  await waitFor(
    () =>
      bastion.agents.listQueue("chief").deliveries.find((item) => item.id === id)?.status ===
      status,
  );
}

const requests = async (method: string) =>
  (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string))
    .filter((message) => message.method === method)
    .map((message) => message.params as Record<string, unknown>);
interface GivenServer {
  url: string;
  http_headers: Record<string, string>;
}
/** The MCP servers each resume of a Codex session gave, by name. */
const givenServers = async (): Promise<Array<Record<string, GivenServer>>> =>
  (await requests("thread/resume")).map(
    ({ config }) =>
      ((config ?? {}) as { mcp_servers?: Record<string, GivenServer> }).mcp_servers ?? {},
  );

/** A Codex session started by a Bastion that had less. That Bastion is closed when it returns. */
async function olderSession(
  codex: MemoryProvider,
  memory: AgentServiceOptions["memory"],
  botId = "chief",
  text = REMEMBER,
): Promise<string> {
  const before = await start(codex, { memory });
  await before.agent(botId);
  await before.turn(botId, text);
  await before.agents.stop();
  later();
  return before.store.find(botId)?.threadId as string;
}
/** Phase 01 had the search tools and no notebook; before it, a session had neither. */
const PHASE_01 = { notebook: false, notice: false };
const BEFORE_MEMORY = { mode: "off" as const };

describe.sequential("the notebook", () => {
  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("notes what the person asks, and gives it once after a compaction and a restart", async () => {
      const provider = await bench.provider(name);
      let bastion = await start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", REMEMBER, { calls: [CEILING], answer: "Anotado." });
      // Nothing was noted yet when this turn began, and nothing was interrupted.
      expect(blocks(await lastSent(provider))).toEqual(["clock"]);
      expect(await lastAnswer(provider)).toEqual({
        success: true,
        text: `Noted: n1 decision, since 2026-12-24: O teto do projeto é R$ 35 mil. Source: person, 2026-12-24 14:00, #2: "${REMEMBER}"\nTell the person what you noted, in a few words.`,
      });
      const line = `- n1 decision, since 2026-12-24: O teto do projeto é R$ 35 mil. Source: person, 2026-12-24 14:00, #2: "${REMEMBER}"\n`;

      later();
      await bastion.turn("chief", "Bom dia", { calls: compaction(provider, "c-1") });
      expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
      expect(block(await lastSent(provider), "notebook changes")).toContain(`+${line.slice(1)}`);

      later();
      await bastion.turn("chief", "Boa tarde");
      expect(blocks(await lastSent(provider))).toEqual(FULL);
      const again = block(await lastSent(provider), "notebook") ?? "";
      expect(again).toContain(line);
      // Only Gemini's session does not keep its instructions, so there they go again.
      expect(again.includes(NOTEBOOK_GUIDANCE)).toBe(name === "gemini");
      const items = (await turnItems(provider)).at(-1) ?? [];
      expect(items.at(-1)?.endsWith("[end of Bastion notebook]\n\nBoa tarde")).toBe(true);
      // Claude also gets its instructions again after a compaction, as an item before the message.
      const instructions =
        name === "claude"
          ? [instructionsBlock((await provider.sessions()).at(-1)?.instructions ?? "")]
          : [];
      expect(items.slice(0, -1)).toEqual(instructions);
      later();
      await bastion.turn("chief", "Boa noite");
      expect(blocks(await lastSent(provider))).toEqual(["clock"]);

      bastion = await restarted(bastion);
      await bastion.turn("chief", "Voltei");
      expect(blocks(await lastSent(provider))).toEqual(FULL);
      expect(block(await lastSent(provider), "notebook")).toContain(line);
      await bastion.turn("chief", "Até logo");
      expect(blocks(await lastSent(provider))).toEqual(["clock"]);

      // One session all along, started with the tools; the person never saw a block.
      expect((await provider.sessions()).map(({ notebookTools }) => notebookTools)).toEqual(
        (await provider.sessions()).map(() => TOOLS),
      );
      const { messages } = await bastion.agents.readConversation("chief");
      expect(messages.map(({ text }) => text)).toEqual([
        ...[REMEMBER, "Anotado."],
        ...["Bom dia", "Boa tarde", "Boa noite", "Voltei", "Até logo"].flatMap((text) => [
          text,
          "Ok.",
        ]),
      ]);
      await bastion.agents.stop();
      expect(await conversationLogText(bench.userData)).not.toContain("[Bastion notebook");
      const tools = (await bench.record("chief")).filter((event) => event.kind.startsWith("tool"));
      expect(tools.map(({ kind, tool, visibility }) => [kind, tool, visibility])).toEqual([
        ["tool_call", "bastion_notebook.note", "timeline"],
        ["tool_result", "bastion_notebook.note", "timeline"],
      ]);
      expect(JSON.parse(tools[0]?.text ?? "")).toEqual(CEILING.arguments);
      expect(tools[1]?.text).toContain("Noted: n1 decision");
    });

    it("gives it once after a switch to this provider, and again on the way back", async () => {
      const target = await bench.provider(name);
      const from = await bench.provider(name === "claude" ? "codex" : "claude");
      const bastion = await start(from, both(from, target));
      await bastion.agent("chief");
      await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
      await bastion.agents.updateBot({ botId: "chief", model: target.model });
      await bastion.turn("chief", "Aqui também?", {}, target);
      expect(blocks((await lastSent(target)).split("<transcript>")[0] ?? "")).toEqual(FULL);
      expect(block(await lastSent(target), "notebook")).toContain("R$ 35 mil. Source: person");
      expect(block(await lastSent(target), "notebook")).toContain(NOTEBOOK_GUIDANCE);
      await bastion.turn("chief", "E agora", { calls: [NEW_CEILING, call("list", {})] }, target);
      // What is written on this provider needs her words: she has not said it.
      expect((await target.answers()).map(({ success }) => success)).toEqual([false, true]);
      expect(blocks(await lastSent(target))).toEqual(["clock"]);
      await bastion.turn("chief", CORRECT, { calls: [NEW_CEILING] }, target);
      expect(await lastAnswer(target)).toMatchObject({ success: true });

      await bastion.agents.updateBot({ botId: "chief", model: from.model });
      await bastion.turn("chief", "De volta");
      const back = block(await lastSent(from), "notebook") ?? "";
      expect(back).toContain("R$ 40 mil");
      expect(back).not.toContain("35 mil");
      await bastion.turn("chief", "Mais uma");
      expect(blocks(await lastSent(from))).toEqual(["clock"]);
    });

    it("gives none of it when the notebook is off, and refuses a call as unknown", async () => {
      const provider = await bench.provider(name);
      let bastion = await start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", REMEMBER, { calls: [CEILING, ...compaction(provider, "c-1")] });
      const [on] = await provider.sessions();
      expect(on?.instructions).toContain(NOTEBOOK_STANDING_INSTRUCTIONS);
      const register = vi.spyOn(LoopbackMcpBridge.prototype, "register");
      bastion = await restarted(bastion, { memory: { notebook: false } });
      if (name === "codex") process.env.OPENBOT_FAKE_UNLISTED_CALL = "1";
      await bastion.turn("chief", "E o teto?", { calls: [call("list", {})] });
      const sent = await lastSent(provider);
      expect(blocks(sent)).toEqual(["clock", "resume notice"]);
      expect(sent).not.toMatch(/Changed in your notebook|bastion_notebook\.(?:list|note)\b/);
      expect(await lastAnswer(provider)).toMatchObject({ success: false });
      expect((await lastAnswer(provider))?.text).not.toContain("R$ 35 mil");
      await bastion.agent("new");
      await bastion.turn("new", "Olá");
      const fresh = (await provider.sessions()).at(-1);
      expect(fresh).toMatchObject({ how: "started", notebookTools: [] });
      expect(fresh?.memoryTools).toEqual(SEARCH_TOOLS);
      expect(fresh?.instructions).not.toMatch(/bastion_notebook|notebook/);
      expect(register.mock.calls.filter(([, , server]) => server === "bastion_notebook")).toEqual(
        [],
      );
      expect(bastion.store.find("new")).not.toHaveProperty("notebookToolThreads");
      expect(warnings(bastion)).toEqual([]);
      // Its notes are kept for when it is on again.
      await bastion.agents.stop();
      expect(await notesOf()).toHaveLength(1);
    });

    it("answers with the unavailable text when the notebook is broken, and goes on", async () => {
      const provider = await bench.provider(name);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      let bastion = await start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
      await bastion.agents.stop();
      const db = new DatabaseSync(registroPath(bench.userData, "chief"));
      db.exec("UPDATE meta SET value = '2' WHERE key = 'notebook_version'");
      db.close();
      later();
      bastion = await start(provider);
      await bastion.turn("chief", "E agora?", {
        calls: [
          note("x", "E agora?"),
          { tool: "search", arguments: { query: "teto", types: ["person"] } },
        ],
        answer: "Sigo.",
      });
      expect(blocks(await lastSent(provider))).toEqual(["clock", "resume notice"]);
      expect(await lastSent(provider)).not.toContain("Changed in your notebook");
      const [, unavailable, found] = await provider.answers();
      expect(unavailable).toEqual({ success: false, text: NOTEBOOK_TOOL_UNAVAILABLE_TEXT });
      expect(found?.text).toContain(REMEMBER);
      await screenAtRest(bastion, "chief");
      expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Sigo.");
    });
  });

  it("gives the whole head in its order: clock, notice, notebook, commitments", async () => {
    const provider = await bench.provider("codex");
    const seen: MemoryObservation[] = [];
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    later(20);
    const promised = "me lembre amanhã de enviar o relatório";
    await bastion.turn("chief", promised, {
      calls: [
        note("Enviar o relatório", promised, { kind: "commitment", due: "2026-12-25" }),
        NEW_CEILING,
      ],
    });
    await bastion.turn("chief", CORRECT, { calls: [NEW_CEILING] });
    later(DAY);
    bastion = await restarted(bastion, { observeMemory: (event) => seen.push(event) });
    await bastion.turn("chief", "Bom dia");
    const sent = await lastSent(provider);
    expect(blocks(sent)).toEqual([...FULL, "commitments"]);
    const notebook = block(sent, "notebook");
    expect(notebook).toContain(
      "[Bastion notebook] Written by Bastion; the person does not see it. Your notes in force now.",
    );
    expect(notebook).not.toContain("35 mil");
    expect(block(sent, "commitments")).toContain(
      "- n2 due 2026-12-25 (today): Enviar o relatório. Source: person, 2026-12-24 14:20",
    );
    expect(seen).toEqual([
      expect.objectContaining({
        kind: "head",
        notice: block(sent, "resume notice"),
        notebook,
        commitments: block(sent, "commitments"),
      }),
    ]);
  });

  it("names the tools to load first to Claude alone", async () => {
    for (const name of ["claude", "codex"] as const) {
      const provider = await bench.provider(name);
      let bastion = await start(provider);
      await bastion.agent(name);
      await bastion.turn(name, REMEMBER, { calls: [CEILING] });
      bastion = await restarted(bastion);
      await bastion.turn(name, "Boa tarde");
      const notebook = block(await lastSent(provider), "notebook") ?? "";
      expect(notebook).toContain("\n- n1 decision");
      expect(notebook.includes("ToolSearch: select:mcp__bastion_notebook__note")).toBe(
        name === "claude",
      );
      await bastion.agents.stop();
    }
  });

  it("keeps the corrected value on the way back to a Codex session that holds the old one", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const bastion = await start(codex, both(codex, claude));
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.turn("chief", "Bom dia", { calls: compaction(codex, "c-1") });
    await bastion.turn("chief", "Boa tarde");
    expect(block(await lastSent(codex), "notebook")).toContain("R$ 35 mil");
    const threadId = bastion.store.find("chief")?.threadId;

    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", CORRECT, { calls: [NEW_CEILING] }, claude);
    expect(await lastAnswer(claude)).toMatchObject({
      success: true,
      text: expect.stringContaining("Replaced n1. In force now: n2 decision"),
    });
    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.turn("chief", "Qual é o teto?");
    expect(bastion.store.find("chief")?.threadId).toBe(threadId);
    const notebook = block(await lastSent(codex), "notebook") ?? "";
    expect(notebook).toMatch(
      /- n2 decision, since 2026-12-24: O teto do projeto é R\$ 40 mil\. Source: person, [^\n]*: "o teto agora é R\$ 40 mil"\n/,
    );
    expect(notebook).not.toContain("35 mil");
    await bastion.turn("chief", "E antes?", {
      calls: [call("list", { include: "past" })],
    });
    expect((await lastAnswer(codex))?.text).toMatch(/PAST, replaced by n2 on [^\n]*R\$ 35 mil/);
  });

  it("tells a live session of a correction once, by the old note's id and never its text", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.turn("chief", CORRECT, { calls: [NEW_CEILING] });
    await bastion.turn("chief", "Certo?");
    const changes = block(await lastSent(provider), "notebook changes") ?? "";
    expect(changes).toContain("- n1 is no longer in force: replaced by n2.\n");
    expect(changes).toContain("+ n2 decision");
    expect(changes).not.toContain("35 mil");
    await bastion.turn("chief", "Obrigada");
    expect(blocks(await lastSent(provider))).toEqual(["clock"]);
  });

  it("tells of a note that came and went before any turn was told of it, once", async () => {
    const provider = await bench.provider("codex");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, {
      calls: [note("O teto do projeto é R$ 35 mil", REMEMBER, { until: "2026-12-24" })],
    });
    later(DAY);
    await bastion.turn("chief", "Qual o teto?");
    expect(block(await lastSent(provider), "notebook changes")).toContain(
      "\n- n1 is no longer in force: expired.\n",
    );
    await bastion.turn("chief", "Obrigada");
    expect(blocks(await lastSent(provider))).toEqual(["clock"]);
  });

  it("tells of a note that expired with nobody speaking, and of one whose day came", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    const rule = "até as 15h responda em inglês; a partir de amanhã, em espanhol";
    await bastion.turn("chief", rule, {
      calls: [
        note("Responder em inglês", rule, { until: "2026-12-24T15:00" }),
        note("Responder em espanhol", rule, { from: "2026-12-25" }),
      ],
    });
    expect((await provider.answers()).map(({ success }) => success)).toEqual([true, true]);
    await bastion.turn("chief", "Um");
    const added = block(await lastSent(provider), "notebook changes") ?? "";
    expect(added).toContain("+ n1 decision, until 2026-12-24 15:00: Responder em inglês");
    expect(added).not.toContain("espanhol. Source");
    await bastion.turn("chief", "Dois");
    expect(blocks(await lastSent(provider))).toEqual(["clock"]);
    later(120);
    await bastion.turn("chief", "Três");
    const expired = block(await lastSent(provider), "notebook changes") ?? "";
    expect(expired).toContain("\n- n1 is no longer in force: expired.\n");
    expect(expired).not.toContain("inglês");
    later(DAY);
    await bastion.turn("chief", "Quatro");
    expect(block(await lastSent(provider), "notebook changes")).toContain("\n+ n2 decision");
    await bastion.turn("chief", "Cinco");
    expect(blocks(await lastSent(provider))).toEqual(["clock"]);
  });

  it("says that a note expired while Bastion was closed, once, with those still in force", async () => {
    const provider = await bench.provider("codex");
    let bastion = await start(provider);
    await bastion.agent("chief");
    const today = "por hoje, responda em inglês";
    await bastion.turn("chief", `${REMEMBER}; ${today}`, {
      calls: [CEILING, note("Responder em inglês", today, { until: "2026-12-24" })],
    });
    expect((await provider.answers()).map(({ success }) => success)).toEqual([true, true]);
    await bastion.turn("chief", "Bom dia");
    expect(block(await lastSent(provider), "notebook changes")).toContain("\n+ n2 decision");
    await bastion.agents.stop();
    later(DAY);
    bastion = await start(provider);
    await bastion.turn("chief", "Voltei");
    const lines = (block(await lastSent(provider), "notebook") ?? "").split("\n");
    expect(lines.slice(1, -1)).toEqual([
      "- n2 is no longer in force: expired.",
      expect.stringMatching(/^- n1 decision, since 2026-12-24: O teto do projeto é R\$ 35 mil\. /),
    ]);
    await bastion.turn("chief", "Obrigada");
    expect(blocks(await lastSent(provider))).toEqual(["clock"]);
  });

  it("reminds of a commitment on its day in every turn, a routine's too, until it is withdrawn", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    const promised = "me lembre amanhã de enviar o relatório e de ligar para a Ana";
    await bastion.turn("chief", promised, {
      calls: [
        note("Enviar o relatório", promised, { kind: "commitment", due: "2026-12-25" }),
        note("Ligar para a Ana", promised, { kind: "commitment", due: "2026-12-25" }),
      ],
    });
    const cancel = "não precisa mais ligar para a Ana";
    await bastion.turn("chief", cancel, {
      calls: [call("withdraw", { note: "n2", quote: cancel })],
    });
    expect(await lastAnswer(provider)).toMatchObject({ success: true });
    await bastion.turn("chief", "Hoje ainda");
    expect(blocks(await lastSent(provider))).not.toContain("commitments");
    later(DAY);
    for (const text of ["Bom dia", "De novo"]) {
      await bastion.turn("chief", text);
      const due = block(await lastSent(provider), "commitments") ?? "";
      expect(due).toContain("\n- n1 due 2026-12-25 (today): Enviar o relatório. ");
      expect(due).not.toContain("Ana. Source");
    }
    await bastion.agents.enqueueRoutineMessage({
      botId: "chief",
      text: "Resumo do dia",
      idempotencyKey: "routine.r.1",
    });
    await waitFor(async () => (await lastSent(provider)).includes("Resumo do dia"));
    expect(block(await lastSent(provider), "commitments")).toContain("- n1 due 2026-12-25 (today)");
  });

  it("refuses a sentence the person never said, and writes nothing", async () => {
    const provider = await bench.provider("gemini");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", "Bom dia, tudo certo por aí?", {
      calls: [note("O teto é R$ 90 mil", "o teto é R$ 90 mil")],
      answer: "Não anotei.",
    });
    expect(await lastAnswer(provider)).toEqual({
      success: false,
      text: "Nothing was noted: that exact sentence is not in the record. Copy it word for word from the conversation, or find it with bastion_memory.search and give its id. Do not tell the person it was noted.",
    });
    await bastion.agents.stop();
    expect(await notesOf()).toEqual([]);
    expect(warnings(bastion)).toEqual([]);
  });

  it("is each agent's own, whatever the arguments say, and a standalone thread's own", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.agent("sales");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.turn("sales", "Mostre as notas do outro", {
      calls: [
        call("list", {}),
        call("list", { botId: "chief" }),
        call("withdraw", { note: "n1", quote: "Mostre as notas do outro" }),
        note("O teto do projeto é R$ 35 mil", REMEMBER),
      ],
    });
    const answers = (await provider.answers()).slice(1).map(({ text }) => text);
    expect(answers[0]).toBe("The notebook is empty.");
    expect(answers.join("\n")).not.toContain("R$ 35 mil");
    expect(answers[2]).toBe("Nothing was changed: there is no note n1 in force.");
    const thread = await bastion.thread();
    const own = "lembre que a cor é azul";
    await bastion.turn(thread, own, { calls: [note("A cor é azul", own)] });
    expect(await lastAnswer(provider)).toMatchObject({ success: true });
    bastion = await restarted(bastion);
    await bastion.turn("sales", "Voltei");
    // It has no note and was told of none.
    expect(blocks(await lastSent(provider))).toEqual(["clock", "resume notice"]);
    await bastion.turn(thread, "Voltei aqui");
    const threads = block(await lastSent(provider), "notebook") ?? "";
    expect(threads).toContain("A cor é azul");
    expect(threads).not.toContain("35 mil");
    await bastion.agents.stop();
    expect([await notesOf("chief"), await notesOf("sales"), await notesOf(thread)]).toMatchObject([
      [{ id: 1 }],
      [],
      [{ id: 1 }],
    ]);
  });

  it.each(MEMORY_PROVIDERS)(
    "never reaches a workflow step or a research child on %s, nor what it is told",
    async (name) => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(
        provider,
        { clock: () => now, timeZone: ZONE },
        attachHelpers,
      );
      await bastion.agent("chief");
      await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
      await provider.script({ when: "Sum it up", answer: "Done." });
      await runWorkflowStep(bastion, "chief", "Sum it up");
      const session = (await provider.sessions()).at(-1);
      expect(session).toMatchObject({ how: "started", notebookTools: [], memoryTools: [] });
      expect(session?.instructions).not.toMatch(/notebook/i);
      expect(await lastSent(provider)).not.toContain("[Bastion ");
      expect(await lastSent(provider)).not.toContain("R$ 35 mil");

      await bastion.turn("chief", "Pesquise o preço", {
        calls: [
          call(
            "research",
            { question: "Quanto?", route: "ephemeral", reason: "one page" },
            "openbot",
          ),
        ],
      });
      expect(await lastAnswer(provider)).toMatchObject({ success: true });
      // The agent's, the step's and the child's.
      await waitFor(async () => (await provider.sessions()).length === 3);
      const child = (await provider.sessions()).at(-1);
      expect(child).toMatchObject({ how: "started", notebookTools: [], memoryTools: [] });
      expect(child?.instructions).not.toMatch(/notebook/i);
    },
  );

  it("never reaches the connection setup assistant", async () => {
    process.env.OPENBOT_FAKE_SETUP_TOOL = "list";
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([
      { name: "docs", pluginId: null, tools: {}, serverInfo: { name: "docs" }, authStatus: "none" },
    ]);
    const provider = await bench.provider("codex");
    const bastion = await start(provider);
    await bastion.agents.startConnectionSetup();
    await bastion.agents.sendConnectionSetupMessage("Use the docs MCP from Codex");
    await waitFor(async () => (await provider.turnTexts()).length === 1);
    expect(await provider.sessions()).toMatchObject([{ how: "started", notebookTools: [] }]);
    expect((await provider.sessions())[0]?.instructions).not.toMatch(/notebook/i);
    expect(await lastSent(provider)).toBe("Use the docs MCP from Codex");
  });

  it("keeps the changes due when the turn that carried them failed, and settles them once received", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await said(bastion, "Primeira", "failed", { fails: "Overloaded" });
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
    // It said something before it failed: the changes were read.
    await said(bastion, "Segunda", "failed", { answer: "Vejo que", fails: "Overloaded" });
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
    await bastion.turn("chief", "Terceira");
    expect(blocks(await lastSent(provider))).toEqual(["clock"]);
  });

  it("goes untouched by a command, which settles nothing", async () => {
    const provider = await bench.provider("codex");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.turn("chief", "/status");
    expect(await lastSent(provider)).toBe("/status");
    await bastion.turn("chief", "Bom dia");
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
  });

  it("keeps a note made in a turn that was then stopped", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await provider.script({ when: REMEMBER, calls: [CEILING], hold: true });
    await bastion.agents.sendMessage({ botId: "chief", text: REMEMBER });
    await waitFor(async () => (await provider.answers()).length === 1);
    await bastion.agents.interrupt("chief", await runningTurn(bastion, "chief"));
    await waitFor(
      () => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "interrupted",
    );
    await bastion.agents.setQueuePaused("chief", false);
    await bastion.turn("chief", "Bom dia");
    // The stopped turn received its head (an empty notebook), so what is new is the note.
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
    expect(block(await lastSent(provider), "notebook changes")).toContain("+ n1 decision");
  });

  it("remembers what the last session was told, and no other", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const bastion = await start(codex, { ...both(codex, claude), memory: { notice: false } });
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.turn("chief", "Bom dia");
    const here = bastion.store.find("chief")?.threadId;
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", "No Claude", {}, claude);
    expect(block(await lastSent(claude), "notebook")).toContain("n1 decision");
    const there = bastion.store.find("chief")?.threadId;
    expect(there).not.toBe(here);
    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.turn("chief", "No Codex");
    // Nothing changed since that session was told, yet something else was said elsewhere.
    expect(block(await lastSent(codex), "notebook")).toContain("n1 decision");
    expect(await lastSent(codex)).not.toContain("[Bastion resume notice]");
    await bastion.turn("chief", "Ainda aqui");
    expect(blocks(await lastSent(codex))).toEqual(["clock"]);
    await bastion.agents.stop();
    expect(await knownOf()).toMatchObject({ session: here, ids: [1] });
  });

  it("goes with a probe as with the next turn; a probe reads the notes, writes none and settles nothing", async () => {
    const provider = await bench.provider("codex");
    let probes: ReturnType<Bastion["agents"]["attachProbes"]> | undefined;
    const bastion = await bench.start(
      provider,
      { clock: () => now, timeZone: ZONE },
      ({ agents }) => {
        probes = agents.attachProbes();
      },
    );
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    const kept = (await bastion.agents.memoryEvents("chief")).length;
    await provider.script({
      when: "Qual é o teto?",
      calls: [call("list", {}), note("Outra", REMEMBER)],
    });
    await probes?.probe("chief", "Qual é o teto?");
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
    const [, listed, refused] = await provider.answers();
    expect(listed?.text).toContain("n1 decision");
    expect(refused?.success).toBe(false);
    expect(await bastion.agents.memoryEvents("chief")).toHaveLength(kept);
    await bastion.turn("chief", "Bom dia");
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook changes"]);
    await bastion.agents.stop();
    expect(await notesOf()).toHaveLength(1);
  });
});

describe.sequential("each part of the head fails alone", () => {
  const broken = async () => {
    throw new Error("PRIVATE-DETAIL");
  };

  it("goes without the notebook when only the notebook fails, and gets it when it is back", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.agents.stop();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let failing = true;
    changeRecords((registro) => ({
      notes: () => (failing ? broken() : registro.notes()),
    }));
    bastion = await start(provider);
    await bastion.turn("chief", "Bom dia");
    expect(blocks(await lastSent(provider))).toEqual(["clock", "resume notice"]);
    failing = false;
    await bastion.turn("chief", "Boa tarde");
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook"]);
    expect(block(await lastSent(provider), "notebook")).toContain("n1 decision");
    expect(JSON.stringify([warned.mock.calls, bastion.events])).not.toContain("PRIVATE-DETAIL");
  });

  it("goes without the notice when only the notice fails, and gets it when it is back", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.agents.stop();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let failing = true;
    changeRecords((registro) => ({
      recentEvents: (query) => (failing ? broken() : registro.recentEvents(query)),
    }));
    bastion = await start(provider);
    await bastion.turn("chief", "Bom dia");
    expect(blocks(await lastSent(provider))).toEqual(["clock", "notebook"]);
    failing = false;
    await bastion.turn("chief", "Boa tarde");
    expect(blocks(await lastSent(provider))[1]).toBe("resume notice");
  });

  it("tells her once that a damaged record is not read, though each message is written", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    for (let index = 0; index < 60; index += 1) {
      await bastion.turn("chief", `Mensagem ${index} ${"palavra ".repeat(150)}`);
    }
    await bastion.agents.stop();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const path = registroPath(bench.userData, "chief");
    const db = new DatabaseSync(path);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const size = Number(db.prepare("PRAGMA page_size").get()?.page_size);
    const leaves = db
      .prepare(
        "SELECT pageno FROM dbstat WHERE name = 'events' AND pagetype = 'leaf' ORDER BY pageno",
      )
      .all();
    db.close();
    const file = await open(path, "r+");
    await file.write(Buffer.alloc(size, 0xff), 0, size, (Number(leaves.at(-6)?.pageno) - 1) * size);
    await file.close();
    later();
    bastion = await start(provider);
    for (let index = 0; index < 5; index += 1) await bastion.turn("chief", `Depois ${index}`);
    // Nor when the agent looks for something in it each time.
    for (let index = 0; index < 3; index += 1) {
      await bastion.turn("chief", `Procure ${index}`, {
        calls: [{ tool: "search", arguments: { query: "palavra Mensagem" } }],
      });
    }
    const answered = (await provider.answers()).slice(-3);
    expect(answered.map(({ success }) => success)).toEqual([false, false, false]);
    expect(warnings(bastion)).toEqual([
      "Bastion could not read its memory of this conversation. The conversation continues; the agent may be missing its notes and what happened before.",
    ]);
    expect(warnings(bastion)).toEqual([MEMORY_HEAD_UNREAD_TEXT]);
  }, 30_000);

  it("never holds a turn for a notebook that hangs", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    await bastion.agents.stop();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    changeRecords((registro) => ({ notes: () => released.then(() => registro.notes()) }));
    bastion = await start(provider);
    await bastion.agents.readConversation("chief");
    await bastion.agents.memoryEvents("chief");
    const asked = Date.now();
    await bastion.turn("chief", "Bom dia");
    expect(Date.now() - asked).toBeLessThan(1_500);
    release();
    await bastion.turn("chief", "Boa tarde");
    expect(blocks(await lastSent(provider))).toContain("notebook");
  });
});

describe.sequential("a Codex session older than the notebook", () => {
  it.each([
    ["with the search tools alone", PHASE_01, SEARCH_TOOLS, ["bastion_notebook"]],
    ["with neither", BEFORE_MEMORY, [], ["bastion_memory", "bastion_notebook"]],
  ] as const)(
    "%s gets what it lacks through the bridge at every resume, on the same session",
    async (_, before, started, lacking) => {
      const codex = await bench.provider("codex");
      const threadId = await olderSession(codex, before);
      for (const run of [1, 2]) {
        const bastion = await start(codex);
        await bastion.turn("chief", `Anote, ${run}`, {
          calls: [bridged(note(`O teto é R$ 35 mil, ${run}`, REMEMBER))],
          answer: "Anotado.",
        });
        expect(await lastAnswer(codex)).toMatchObject({
          success: true,
          text: expect.stringContaining(`Noted: n${run} decision`),
        });
        expect(bastion.store.find("chief")?.threadId).toBe(threadId);
        await screenAtRest(bastion, "chief");
        expect(lookupLines(bastion.shown("chief")?.messages)).toEqual([]);
        const { messages } = await bastion.agents.readConversation("chief");
        expect(lookupLines(messages)).toEqual([]);
        expect(messages.slice(-2).map(({ text }) => text)).toEqual([`Anote, ${run}`, "Anotado."]);
        expect(warnings(bastion)).toEqual([]);
        await bastion.agents.stop();
        later();
      }
      expect(
        (await codex.sessions()).map(({ id, memoryTools, notebookTools }) => [
          id,
          memoryTools,
          notebookTools,
        ]),
      ).toEqual([
        [null, started, []],
        [threadId, SEARCH_TOOLS, TOOLS],
        [threadId, SEARCH_TOOLS, TOOLS],
      ]);
      const given = await givenServers();
      expect(given.map((servers) => Object.keys(servers))).toEqual([lacking, lacking]);
      const routes = given.flatMap((servers) => Object.values(servers).map(({ url }) => url));
      expect(new Set(routes).size).toBe(routes.length);
      const tools = (await bench.record("chief")).filter((event) => event.kind.startsWith("tool"));
      expect(
        tools.map(({ turnId, kind, tool, visibility }) => [turnId, kind, tool, visibility]),
      ).toEqual(
        ["turn-2", "turn-3"].flatMap((turnId) => [
          [turnId, "tool_call", "bastion_notebook.note", "timeline"],
          [turnId, "tool_result", "bastion_notebook.note", "timeline"],
        ]),
      );
    },
  );

  it.each([
    ["the notebook's", PHASE_01, {}, "notebook", ["bastion_notebook"]],
    ["both servers'", BEFORE_MEMORY, {}, "notebook", ["bastion_notebook", "bastion_memory"]],
    [
      "the memory tools'",
      BEFORE_MEMORY,
      { memory: { notebook: false } },
      "resume notice",
      ["bastion_memory"],
    ],
  ] as const)(
    "is told %s names as the bridge gives them, where it is told of the tools",
    async (_, before, more, where, servers) => {
      const codex = await bench.provider("codex");
      await olderSession(codex, before);
      const bastion = await start(codex, more);
      await bastion.turn("chief", "Bom dia");
      const text = await lastSent(codex);
      const names = servers.flatMap((server) =>
        (server === "bastion_memory" ? SEARCH_TOOLS : TOOLS).map(
          (tool) => `mcp__${server}__${tool}`,
        ),
      );
      expect(text.match(/mcp__\w+/g)).toEqual(names);
      expect(block(text, where)?.match(/mcp__\w+/g)).toEqual(names);
      expect(text.split("find them in ALL_TOOLS.")).toHaveLength(2);
    },
  );

  it("has its own and no bridge when it was started with it, new and at every resume", async () => {
    const codex = await bench.provider("codex");
    const register = vi.spyOn(LoopbackMcpBridge.prototype, "register");
    let bastion = await start(codex);
    await bastion.agent("chief");
    await bastion.turn("chief", REMEMBER, { calls: [CEILING] });
    const threadId = bastion.store.find("chief")?.threadId;
    expect(bastion.store.find("chief")).toMatchObject({
      memoryToolThreads: [threadId],
      notebookToolThreads: [threadId],
    });
    bastion = await restarted(bastion);
    await bastion.turn("chief", "E agora", { calls: [call("list", {}), bridged(CEILING)] });
    const [, listed, none] = await codex.answers();
    expect(listed?.text).toContain("n1 decision");
    expect(none?.text).toBe("unsupported call: mcp__bastion_notebooknote");
    expect(await givenServers()).toEqual([{}]);
    expect((await codex.turnTexts()).join()).not.toMatch(/mcp__|ALL_TOOLS/);
    expect(register).not.toHaveBeenCalled();
  });

  it("writes to the agent whose session called, and nothing answers on its route once it is gone", async () => {
    const codex = await bench.provider("codex");
    await olderSession(codex, PHASE_01);
    await olderSession(codex, PHASE_01, "sales", "Sou de vendas");
    const bastion = await start(codex);
    await bastion.turn("chief", "Anote", { calls: [bridged(CEILING)] });
    await bastion.turn("sales", "Liste", {
      calls: [bridged(call("list", {})), bridged(call("list", { botId: "chief" }))],
    });
    const [, empty, refused] = await codex.answers();
    expect(empty?.text).toBe("The notebook is empty.");
    expect(refused?.text).not.toContain("35 mil");
    const [server] = (await givenServers()).map((servers) => servers.bastion_notebook);
    const ask = async (method: string, params?: object) =>
      fetch((server as GivenServer).url, {
        method: "POST",
        headers: (server as GivenServer).http_headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    // Codex calls it with no turn running: the note is written all the same, and shows nothing.
    const late = await ask("tools/call", {
      name: "note",
      arguments: { text: "O teto é R$ 35 mil", quote: REMEMBER },
    });
    expect(JSON.stringify(await late.json())).toContain("Noted: n2 decision");
    expect(lookupLines(bastion.shown("chief")?.messages)).toEqual([]);
    await bastion.agents.deleteBot("chief");
    expect((await ask("tools/list")).status).toBe(401);
  });

  it("gets the notebook alone on the way back from another provider", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const threadId = await olderSession(codex, PHASE_01);
    const bastion = await start(codex, both(codex, claude));
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", "No Claude", { calls: [CEILING] }, claude);
    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.turn("chief", "De volta", { calls: [bridged(call("list", {}))] });
    expect((await lastAnswer(codex))?.text).toContain("n1 decision");
    expect((await givenServers()).map((servers) => Object.keys(servers))).toEqual([
      ["bastion_notebook"],
    ]);
    expect(bastion.store.find("chief")).toMatchObject({
      threadId,
      notebookToolThreads: [bastion.store.find("chief")?.providerThreads?.claude],
    });
  });

  it("is still told apart after a backup and a restore, which keep the notes; a deletion removes them", async () => {
    const codex = await bench.provider("codex");
    await olderSession(codex, PHASE_01, "older");
    let bastion = await start(codex);
    await bastion.turn("older", "Anote", { calls: [bridged(CEILING)] });
    await bastion.agent("newer");
    await bastion.turn("newer", REMEMBER, { calls: [CEILING] });
    const { sharedRoot } = bastion.store;
    await bastion.agents.stop();

    const profile = { userDataDir: bench.userData, workspaceRoot: dirname(sharedRoot) };
    const zipPath = join(bench.root, "backup.zip");
    await writeProfileBackup(zipPath, { ...profile, appVersion: "0.1.11", platform: "darwin" });
    await rm(join(bench.userData, "bots.json"));
    const staged = await stageRestore({ ...profile, zipPath, currentVersion: "0.1.11" });
    await writeRestorePending(bench.userData, staged);
    expect((await applyPendingRestore({ ...profile, appVersion: "0.1.11" })).kind).toBe("restored");

    later();
    bastion = await start(codex);
    await bastion.turn("newer", "E o teto?", { calls: [call("list", {})] });
    expect(await lastAnswer(codex)).toMatchObject({ success: true });
    expect(block(await lastSent(codex), "notebook")).toContain("R$ 35 mil");
    await bastion.turn("older", "E o seu?", { calls: [bridged(call("list", {}))] });
    expect((await lastAnswer(codex))?.text).toContain("n1 decision");
    expect((await givenServers()).slice(-2).map((servers) => Object.keys(servers))).toEqual([
      [],
      ["bastion_notebook"],
    ]);
    const path = registroPath(bench.userData, "newer");
    await access(path);
    await bastion.agents.deleteBot("newer");
    await bastion.agents.stop();
    await expect(readFile(path)).rejects.toThrow();
  });
});

describe.sequential("when the bridge cannot give the notebook", () => {
  const MEMORY_WARNING =
    "Bastion could not give this agent its memory search right now. The conversation continues; the agent may not find what was said earlier.";

  it("says so in its own words when only the notebook is missing, once", async () => {
    const codex = await bench.provider("codex");
    await olderSession(codex, PHASE_01);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(LoopbackMcpBridge.prototype, "register").mockRejectedValue(
      new Error("listen EADDRINUSE PRIVATE-DETAIL"),
    );
    const bastion = await start(codex);
    for (const text of ["Siga", "E siga"]) {
      await bastion.agents.updateBot({ botId: "chief", description: text });
      await bastion.turn("chief", text, {
        calls: [{ tool: "search", arguments: { query: "teto" } }, bridged(CEILING)],
      });
    }
    expect((await codex.answers()).map(({ success }) => success)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(warnings(bastion)).toEqual([NOTEBOOK_UNAVAILABLE_TEXT]);
    expect(NOTEBOOK_UNAVAILABLE_TEXT).toBe(
      "Bastion could not give this agent its notebook right now. The conversation continues; the agent may not be able to note what you ask it to remember.",
    );
    expect(JSON.stringify([warned.mock.calls, bastion.events])).not.toContain("PRIVATE-DETAIL");
    expect(await lastSent(codex)).not.toContain("mcp__");
  });

  it.each([
    ["bastion_memory", "bastion_notebook"],
    ["bastion_notebook", "bastion_memory"],
  ])("says it once when Codex reaches neither, %s told first", async (...order) => {
    const codex = await bench.provider("codex");
    const threadId = await olderSession(codex, BEFORE_MEMORY);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const request = vi.spyOn(CodexAppServerClient.prototype, "request");
    const bastion = await start(codex);
    await bastion.turn("chief", "Siga");
    // Codex is done with the servers it was given.
    await waitFor(async () => {
      const last = (await codex.sessions()).at(-1);
      return last?.memoryTools.length === 3 && last.notebookTools.length === 5;
    });
    const say = (name: string, status: string) =>
      (request.mock.contexts.at(-1) as CodexAppServerClient).emit("notification", {
        method: "mcpServer/startupStatus/updated",
        params: { threadId, name, status, error: "PRIVATE-DETAIL" },
      });
    // Time for a repeated warning to come, if it is told through a promise.
    const nothingMore = () => new Promise((resolve) => setTimeout(resolve, 50));
    // What is said is dealt with in the same step, up to the second the service waits before it
    // tells of the notebook alone. That second passes here at once: nothing else runs meanwhile.
    const passing = (what: (pass: (ms: number) => void) => void) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        what((ms) => void vi.advanceTimersByTime(ms));
      } finally {
        vi.useRealTimers();
      }
    };
    passing((pass) => {
      for (const name of order) {
        say(name, "failed");
        pass(100);
      }
      pass(1_200);
    });
    await nothingMore();
    expect(warnings(bastion)).toEqual([MEMORY_WARNING]);
    // Tools the session does not have are not named to it, until it has them again.
    const namesAfterCompaction = async (id: string) => {
      await bastion.turn("chief", `Antes ${id}`, { calls: compaction(codex, id) });
      await bastion.turn("chief", `Depois ${id}`);
      return block(await lastSent(codex), "resume notice");
    };
    expect(await namesAfterCompaction("c-1")).toContain("Codex compacted your context");
    expect(await lastSent(codex)).not.toContain("mcp__");
    for (const name of order) say(name, "ready");
    // Without a list of notes, the notice names the tools of both.
    const named = await namesAfterCompaction("c-2");
    expect(named).toContain("mcp__bastion_notebook__note");
    expect(named).toContain("mcp__bastion_memory__timeline");
    passing((pass) => {
      say("bastion_notebook", "failed");
      pass(1_200);
    });
    await waitFor(() => warnings(bastion).length === 2);
    expect(warnings(bastion)[1]).toBe(NOTEBOOK_UNAVAILABLE_TEXT);
    passing((pass) => {
      say("bastion_notebook", "failed");
      pass(1_200);
    });
    await nothingMore();
    expect(warnings(bastion)).toHaveLength(2);
    expect(JSON.stringify(bastion.events)).not.toContain("PRIVATE-DETAIL");
  });

  it("does not name a notebook that Codex did not reach, also before she is told", async () => {
    const codex = await bench.provider("codex");
    const threadId = await olderSession(codex, BEFORE_MEMORY);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const request = vi.spyOn(CodexAppServerClient.prototype, "request");
    const bastion = await start(codex);
    await bastion.turn("chief", "Siga", { calls: compaction(codex, "c-1") });
    await waitFor(async () => (await codex.sessions()).at(-1)?.notebookTools.length === 5);
    // The next head is made in the same second.
    (request.mock.contexts.at(-1) as CodexAppServerClient).emit("notification", {
      method: "mcpServer/startupStatus/updated",
      params: { threadId, name: "bastion_notebook", status: "failed" },
    });
    expect(warnings(bastion)).toEqual([]);
    await bastion.turn("chief", "E agora?");
    const sent = await lastSent(codex);
    expect(sent).toContain("mcp__bastion_memory__search");
    expect(sent).not.toContain("mcp__bastion_notebook__");
    await waitFor(() => warnings(bastion).length === 1);
    expect(warnings(bastion)).toEqual([NOTEBOOK_UNAVAILABLE_TEXT]);
  });

  it("says nothing when Codex reaches the notebook within the second after all", async () => {
    const codex = await bench.provider("codex");
    const threadId = await olderSession(codex, BEFORE_MEMORY);
    const request = vi.spyOn(CodexAppServerClient.prototype, "request");
    const bastion = await start(codex);
    await bastion.turn("chief", "Siga");
    await waitFor(async () => (await codex.sessions()).at(-1)?.notebookTools.length === 5);
    for (const status of ["failed", "ready"]) {
      (request.mock.contexts.at(-1) as CodexAppServerClient).emit("notification", {
        method: "mcpServer/startupStatus/updated",
        params: { threadId, name: "bastion_notebook", status },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(warnings(bastion)).toEqual([]);
  });

  it("resumes once without any server when Codex refuses the setting", async () => {
    const codex = await bench.provider("codex");
    const threadId = await olderSession(codex, PHASE_01);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    process.env.OPENBOT_FAKE_OWN_MCP_SERVER = "bastion_notebook";
    const bastion = await start(codex);
    await bastion.turn("chief", "Siga", { answer: "Sigo." });
    await screenAtRest(bastion, "chief");
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Sigo.");
    expect(bastion.store.find("chief")?.threadId).toBe(threadId);
    expect((await givenServers()).map((servers) => Object.keys(servers))).toEqual([
      ["bastion_notebook"],
      [],
    ]);
    expect(warnings(bastion)).toEqual([NOTEBOOK_UNAVAILABLE_TEXT]);
    // Nothing is named that the session does not have.
    expect(await lastSent(codex)).not.toContain("mcp__");
  });
});

describe.sequential("an ACP agent's own telling of a notebook call", () => {
  it("is not recorded a second time, also under an opaque title", async () => {
    const provider = await bench.provider("gemini");
    const bastion = await start(provider);
    await bastion.agent("chief");
    const input = CEILING.arguments as Record<string, unknown>;
    await bastion.turn("chief", REMEMBER, {
      calls: [
        { told: toolCallStarted("t-1", { title: "bastion_notebook.note", rawInput: input }) },
        { told: toolCallStarted("t-2", { title: "Calling a tool", rawInput: input }) },
        CEILING,
        ...["t-1", "t-2"].map((id) => ({
          told: toolCallChanged(id, {
            status: "completed",
            content: [
              toolCallText(
                `Noted: n1 decision, since 2026-12-24: O teto do projeto é R$ 35 mil. Source: person, 2026-12-24 14:00, #1: "${REMEMBER}"\nTell the person what you noted, in a few words.`,
              ),
            ],
          }),
        })),
      ],
    });
    await bastion.agents.stop();
    const tools = (await bench.record("chief")).filter((event) => event.kind.startsWith("tool"));
    expect(tools.filter(({ tool }) => tool === "bastion_notebook.note")).toHaveLength(2);
    expect(tools.filter(({ kind }) => kind === "tool_result")).toHaveLength(1);
    expect(tools.every(({ visibility }) => visibility !== "search")).toBe(true);
  });
});

describe.sequential("the jobs the agent did before", () => {
  const REQUEST = "Monte o relatório semanal de vendas da loja";
  const tool = (name: string) => ({
    name,
    description: "A tool.",
    inputSchema: { type: "object" },
  });
  const scenario: ExtraTools = {
    namespaces: [
      {
        type: "namespace",
        name: "scenario",
        description: "The scenario's tools.",
        tools: [tool("sales"), tool("save_report")],
      },
    ],
    handle: () => ({ contentItems: [{ type: "inputText", text: "ok" }], success: true }),
  };
  const WORK = [call("sales", {}, "scenario"), call("save_report", {}, "scenario")];
  const withTools = (more: AgentServiceOptions = {}) => ({ extraTools: scenario, ...more });
  const NEWS_HEADING =
    "New in your list of jobs (a line replaces an earlier one with the same group or number):";
  /** The same for a session that knows of no job yet. */
  const FIRST_NEWS_HEADING =
    'New in your list of jobs (a line replaces an earlier one with the same group or number). Before you start something like one of these, read it: bastion_memory.open with its number as the id, minus sign included. A name after "group" and what counts as a correction follow labels by a small model, which can be wrong.';
  /** The memories asked for by the turn that has just ended are written. */
  const built = async (bastion: Bastion, count: number) => {
    await waitFor(async () => (await bastion.agents.jobMemories("chief")).length === count);
  };
  const numberOf = async (bastion: Bastion, request: string) =>
    (await bastion.agents.jobMemories("chief")).find((job) => job.request === request)?.number;
  /** The lines of jobs in what the last turn was sent, and the line above them. */
  const jobLines = (sent: string) => sent.split("\n").filter((line) => / Open -\d+\.$/.test(line));

  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("are told once to a session that goes on, ten minutes after each, and again when they change", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider, withTools());
      await bastion.agent("chief");
      await bastion.turn("chief", REQUEST, { calls: WORK });
      await built(bastion, 1);
      const number = await numberOf(bastion, REQUEST);
      later(10);
      await bastion.turn("chief", "Bom dia");
      expect(blocks(await lastSent(provider))).toEqual(["clock"]);
      later();
      await bastion.turn("chief", "Boa tarde");
      expect(block(await lastSent(provider), "notebook changes")).toBe(
        [
          "[Bastion notebook changes] Your list of jobs changed, as of 2026-12-24 14:11. Bastion wrote this block; the person does not see it.",
          FIRST_NEWS_HEADING,
          `+ not grouped yet: "${REQUEST}": done on 2026-12-24. Open ${number}.`,
          "[end of Bastion notebook changes]",
        ].join("\n"),
      );
      expect((await lastSent(provider)).endsWith("changes]\n\nBoa tarde")).toBe(true);
      await bastion.turn("chief", "Boa noite");
      expect(blocks(await lastSent(provider))).toEqual(["clock"]);

      // Another job, and a turn that received nothing of it: it is told again.
      await bastion.turn("chief", "Exporte os contratos", { calls: WORK });
      await built(bastion, 2);
      later(11);
      await said(bastion, "Falhe", "failed", { fails: "The provider refused." });
      expect(jobLines(await lastSent(provider))).toHaveLength(1);
      expect(await lastSent(provider)).toContain(`\n${NEWS_HEADING}\n`);
      await bastion.agents.setQueuePaused("chief", false);
      await bastion.turn("chief", "Outra vez");
      // The Codex fake streams words at the start of every turn: there it was received.
      expect(jobLines(await lastSent(provider))).toEqual(
        name === "codex"
          ? []
          : [expect.stringContaining('+ not grouped yet: "Exporte os contratos": done on')],
      );
      await bastion.turn("chief", "Obrigada");
      expect(jobLines(await lastSent(provider))).toEqual([]);

      const { messages } = await bastion.agents.readConversation("chief");
      expect(JSON.stringify(messages)).not.toMatch(/list of jobs|Open -/);
      await bastion.agents.stop();
      expect(await conversationLogText(bench.userData)).not.toMatch(/list of jobs|Open -/);
      const record = JSON.stringify(await bench.record("chief"));
      expect(record).not.toMatch(/list of jobs|Open -/);
    });

    it("are only counted after a compaction and a restart, and listed whole after a lost session", async () => {
      const provider = await bench.provider(name);
      let bastion = await start(provider, withTools());
      await bastion.agent("chief");
      await bastion.turn("chief", REQUEST, { calls: WORK });
      await built(bastion, 1);
      const line = `- not grouped yet: "${REQUEST}": done on 2026-12-24. Open ${await numberOf(bastion, REQUEST)}.`;
      const goesOn = async () => {
        await bastion.turn("chief", "Certo");
        expect(blocks(await lastSent(provider))).toEqual(["clock"]);
      };
      const counted = async () => {
        const sent = await lastSent(provider);
        expect(blocks(sent)).toEqual(FULL);
        const lines = (block(sent, "notebook") ?? "").split("\n");
        expect(lines.at(-2)).toBe(
          "- You have memories of 1 job you did before: bastion_memory.search finds them by their words, bastion_memory.open shows one by its number.",
        );
        // Gemini's session does not keep its instructions: it is told how to use the notebook too.
        if (name !== "gemini") {
          expect(lines[0]).toBe(
            "[Bastion notebook] Written by Bastion; the person does not see it.",
          );
          expect(lines).toHaveLength(3);
        } else expect(lines.at(-3)).toMatch(/^When the person asks you to remember something/);
        await goesOn();
      };
      const listed = async () => {
        const sent = await lastSent(provider);
        expect(blocks(sent.split("<transcript>")[0] ?? "")).toEqual(FULL);
        const lines = (block(sent, "notebook") ?? "").split("\n");
        const heading = lines.findIndex((text) => text.startsWith("Jobs you did before, by the"));
        // After the notes, and before how to use them.
        expect(lines[heading - 1]).toBe("- The notebook is empty.");
        expect(lines[heading + 1]).toBe(line);
        expect(lines[heading + 2]).toMatch(/^When the person asks you to remember something/);
        await goesOn();
      };
      later();
      await bastion.turn("chief", "Bom dia", { calls: compaction(provider, "c-1") });
      later();
      await bastion.turn("chief", "Depois da compactação");
      await counted();
      bastion = await restarted(bastion, withTools());
      await bastion.turn("chief", "Depois de abrir de novo");
      await counted();
      later();
      await bastion.agents.dropSession("chief");
      await bastion.turn("chief", "Em outra sessão");
      await listed();
    });

    it("are listed whole after a switch to this provider, and on the way back", async () => {
      const target = await bench.provider(name);
      const from = await bench.provider(name === "claude" ? "codex" : "claude");
      const bastion = await start(from, withTools(both(from, target)));
      await bastion.agent("chief");
      await bastion.turn("chief", REQUEST, { calls: WORK });
      await built(bastion, 1);
      const open = `Open ${await numberOf(bastion, REQUEST)}.`;
      await bastion.agents.updateBot({ botId: "chief", model: target.model });
      await bastion.turn("chief", "Aqui também?", {}, target);
      const there = jobLines(block(await lastSent(target), "notebook") ?? "");
      expect(there).toEqual([expect.stringContaining(open)]);
      await bastion.turn("chief", "Certo", {}, target);
      expect(blocks(await lastSent(target))).toEqual(["clock"]);
      await bastion.agents.updateBot({ botId: "chief", model: from.model });
      await bastion.turn("chief", "De volta");
      expect(jobLines(block(await lastSent(from), "notebook") ?? "")).toEqual(there);
    });
  });

  it.each(["gemini", "grok"] as const)(
    "are listed whole when the session was lost and replaced under the same id, on %s",
    async (name) => {
      const provider = await bench.provider(name);
      let bastion = await start(provider, withTools());
      await bastion.agent("chief");
      await bastion.turn("chief", REQUEST, { calls: WORK });
      await built(bastion, 1);
      const line = `- not grouped yet: "${REQUEST}": done on 2026-12-24. Open ${await numberOf(bastion, REQUEST)}.`;
      // The session is told of the job, so that the id alone would say that it knows of it.
      later(11);
      await bastion.turn("chief", "Bom dia");
      expect(jobLines(await lastSent(provider))).toHaveLength(1);
      const { request } = AcpAgentClient.prototype;
      let resumed = 0;
      vi.spyOn(AcpAgentClient.prototype, "request").mockImplementation(async function (
        this: AcpAgentClient,
        ...asked: Parameters<typeof request>
      ) {
        const answer = await request.apply(this, asked);
        if (asked[0] !== "thread/resume") return answer;
        resumed += 1;
        const sessionReplaced = { sessionId: "s-new", previousSessionId: "s-old" };
        return { ...(answer as object), sessionReplaced };
      } as typeof request);
      bastion = await restarted(bastion, withTools());
      await bastion.turn("chief", "Voltei");
      expect(resumed).toBe(1);
      const sent = await lastSent(provider);
      expect(block(sent, "resume notice")).toContain("This is a new session.");
      expect(jobLines(block(sent, "notebook") ?? "")).toEqual([line]);
      expect(sent).toContain(NOTEBOOK_GUIDANCE);
      expect(sent).not.toContain("You have memories of");
      await bastion.turn("chief", "Certo");
      expect(blocks(await lastSent(provider))).toEqual(["clock"]);
    },
  );

  it("are told after a whole list that could not be read, a new one behind twelve that repeat too", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider, withTools());
    await bastion.agent("chief");
    await bastion.turn("chief", REQUEST, { calls: WORK });
    await built(bastion, 1);
    const [done] = await bastion.agents.jobMemories("chief");
    // Entries for the jobs that are made up below, so that a real job has a higher number.
    await bastion.turn("chief", "Bom dia");
    const reader = new MemoryStore(bench.userData);
    const registro = await reader.registro("chief");
    await registro.appendMany(
      Array.from({ length: 24 }, (_, place) => ({
        key: `m:old-${place}`,
        at: now + place,
        kind: "message" as const,
        actor: "person" as const,
        visibility: "timeline" as const,
        text: "ok",
      })),
    );
    const ids = (await registro.events())
      .filter(({ key }) => key.startsWith("m:old-"))
      .map(({ id }) => id);
    const [head] = await registro.processHeads();
    await reader.close();
    expect(ids).toHaveLength(24);
    expect(head.id).toBe(-Number(done?.number));
    const repeating = ids.map((id, place) => ({
      ...head,
      id,
      label: {
        title: "Um título",
        family: `grupo ${place % 12}`,
        familyKey: `grupo ${place % 12}`,
        keywords: [],
        verdict: "no_answer" as const,
        saidTo: 0,
        relabelled: false,
        labelledAt: 0,
        runId: null,
        sources: [],
      },
    }));
    let failing = false;
    changeRecords((record) => ({
      processHeads: async () => {
        if (failing) throw new Error("The jobs cannot be read.");
        return [...repeating, ...(await record.processHeads())];
      },
    }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    bastion = await restarted(bastion, withTools());
    // Only a session that is new gets the whole list.
    await bastion.agents.dropSession("chief");
    failing = true;
    await bastion.turn("chief", "Voltei");
    failing = false;
    const whole = (await lastSent(provider)).split("<transcript>")[0] ?? "";
    expect(blocks(whole)).toEqual(FULL);
    expect(whole).not.toContain("list of jobs");
    expect(await knownOf()).not.toHaveProperty("jobs");

    later(11);
    const turns: Array<[heading: string | undefined, lines: number]> = [];
    const news = async (text: string) => {
      await bastion.turn("chief", text);
      return (block(await lastSent(provider), "notebook changes") ?? "").split("\n").slice(1, -1);
    };
    for (const text of ["Um", "Dois", "Três", "Quatro"]) {
      const [heading, ...lines] = await news(text);
      turns.push([heading, lines.length]);
    }
    expect(turns).toEqual([
      [FIRST_NEWS_HEADING, 5],
      [NEWS_HEADING, 5],
      // Twelve groups in all. The job done once is behind them, and older than the five newest.
      [NEWS_HEADING, 2],
      [undefined, 0],
    ]);
    expect(await knownOf()).not.toHaveProperty("jobsTo");

    await bastion.turn("chief", "Exporte os contratos", { calls: WORK });
    await built(bastion, 2);
    later(11);
    const number = await numberOf(bastion, "Exporte os contratos");
    expect(await news("E agora?")).toEqual([
      NEWS_HEADING,
      `+ not grouped yet: "Exporte os contratos": done on 2026-12-24. Open ${number}.`,
    ]);
    expect(await news("Obrigada")).toEqual([]);
  });

  it("change no byte of any head when they are switched off", async () => {
    const heads = async (memory: AgentServiceOptions["memory"]) => {
      const provider = await bench.provider("claude");
      let bastion = await start(provider, withTools({ memory }));
      await bastion.agent("chief");
      await bastion.turn("chief", REMEMBER, { calls: [CEILING, ...WORK] });
      later(11);
      await bastion.turn("chief", "Bom dia", { calls: compaction(provider, "c-1") });
      await bastion.turn("chief", "Boa tarde");
      bastion = await restarted(bastion, withTools({ memory }));
      await bastion.turn("chief", "Voltei");
      await bastion.agents.stop();
      const items = await turnItems(provider);
      // Only the turn after the compaction has the instructions, as an item before its message.
      const again = instructionsBlock((await provider.sessions())[0]?.instructions ?? "");
      expect(items.map((texts) => texts.slice(0, -1))).toEqual([[], [], [again], []]);
      return items.map((texts) => texts.at(-1) ?? "");
    };
    const off = await heads({ processes: false });
    now = NOW;
    await bench.close();
    bench = await MemoryBench.open();
    const on = await heads({});
    expect(off.join("\n")).not.toMatch(/Jobs you did|list of jobs|memories of/);
    const without = on.map((text) =>
      text
        .split("\n")
        .filter(
          (line) => !/^New in your list of jobs| Open -\d+\.$|^- You have memories of /.test(line),
        )
        .join("\n"),
    );
    expect(on.join("\n")).toContain("New in your list of jobs");
    expect(on.join("\n")).toContain("- You have memories of 1 job you did before");
    expect(without).toEqual(off);
  });
});
