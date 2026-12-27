// @vitest-environment node

import { copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentServiceOptions,
  ExtraTools,
  MemoryHeadObservation,
  MemoryJobsObservation,
  MemoryObservation,
} from "./agent-service";
import type { JobMemory } from "./memory/agent-memory";
import type { MemoryEventInput } from "./memory/events";
import { snapshotRegistro } from "./memory/profile";
import { MemoryStore, registroPath } from "./memory/registro";
import { fakeCopilot, startCopilotRoutine, waitFor } from "./testing/agent-service-fakes";
import { copilotEvent, copilotToolComplete, copilotToolStart } from "./testing/copilot-sdk-fake";
import { breakProcessIndex } from "./testing/damaged-record";
import { attachHelpers, type Bastion, MemoryBench, runWorkflowStep } from "./testing/memory-bench";
import {
  MEMORY_PROVIDERS,
  type MemoryProvider,
  type ScriptedTurn,
} from "./testing/memory-providers";

/**
 * The memories of jobs in a real AgentService over the four provider fakes: a turn that ends a job
 * leaves one, and nobody asked for it. What the agent is given of them is tested elsewhere.
 */

const ZONE = "America/Sao_Paulo";
const NOW = Date.parse("2027-01-04T12:00:00Z");
const MINUTE = 60_000;
const REQUEST = "Monte o relatório semanal de vendas da loja";
const CORRECTION = "faltou a coluna de variação, e ordene por valor";
const SALES = { namespace: "scenario", tool: "sales", arguments: { week: "2026-W53" } };
const SAVE = { namespace: "scenario", tool: "save_report", arguments: { text: "loja A 120" } };

let bench: MemoryBench;
let now: number;
let observed: MemoryJobsObservation[];
let warned: string[];

beforeEach(async () => {
  now = NOW;
  // The queue dates her messages with the system's clock: as in the app, it is the one of memory.
  // Timers run on.
  vi.setSystemTime(now);
  observed = [];
  warned = [];
  vi.spyOn(console, "warn").mockImplementation((...said) => {
    warned.push(said.join(" "));
  });
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.useRealTimers();
  await bench.close();
  vi.restoreAllMocks();
});

const tool = (name: string) => ({
  name,
  description: "A tool of the scenario.",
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
  handle: ({ tool }) => ({
    contentItems: [{ type: "inputText", text: tool === "sales" ? "loja A 120" : "ok report.md" }],
    success: true,
  }),
};

const start = (provider: MemoryProvider, more: AgentServiceOptions = {}) =>
  bench.start(provider, {
    clock: () => now,
    timeZone: ZONE,
    extraTools: scenario,
    observeMemory: (event: MemoryObservation) => {
      if (event.kind === "jobs") observed.push(event);
    },
    ...more,
  });

const later = (minutes = 1) => {
  now += minutes * MINUTE;
  vi.setSystemTime(now);
};

async function restarted(bastion: Bastion, more?: AgentServiceOptions): Promise<Bastion> {
  await bastion.agents.stop();
  later();
  return start(bastion.provider, more);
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

/** A turn that does two steps and that the person then stops. */
async function stopped(bastion: Bastion, text: string): Promise<void> {
  const answers = (await bastion.provider.answers()).length;
  await bastion.provider.script({ when: text, calls: [SALES, SAVE], hold: true });
  await bastion.agents.sendMessage({ botId: "chief", text });
  await waitFor(async () => (await bastion.provider.answers()).length === answers + 2);
  await waitFor(() => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "running");
  const running = bastion.agents.listQueue("chief").deliveries.at(-1);
  await bastion.agents.interrupt("chief", running?.turnId as string);
  await waitFor(
    () => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "interrupted",
  );
  await bastion.agents.setQueuePaused("chief", false);
}

/** A routine asks for this, and the turn is played by `script` to its end. */
async function routine(
  bastion: Bastion,
  text: string,
  script: Omit<ScriptedTurn, "when">,
): Promise<void> {
  await bastion.provider.script({ when: text, ...script });
  await bastion.agents.enqueueRoutineMessage({
    botId: "chief",
    text,
    idempotencyKey: `routine.r.${text}`,
  });
  await waitFor(() => {
    const last = bastion.agents.listQueue("chief").deliveries.at(-1);
    return last?.text === text && last.status === "completed";
  });
}

/** The memories once they are as `done` says: no test asks for a build unless it says so. */
async function jobsWhen(
  bastion: Bastion,
  done: (jobs: JobMemory[]) => boolean,
  botId = "chief",
): Promise<JobMemory[]> {
  let jobs: JobMemory[] = [];
  await waitFor(async () => {
    jobs = await bastion.agents.jobMemories(botId);
    return done(jobs);
  });
  return jobs;
}

const numbers = (jobs: JobMemory[]) => jobs.map(({ number }) => number);

/** Two past turns that make a job each, and what she said to the first. */
const PLANTED: MemoryEventInput[] = ["2026-11-02T13:00:00Z", "2026-11-09T13:00:00Z"].flatMap(
  (day, index) => {
    const at = Date.parse(day);
    const turnId = `seed-${index}`;
    const common = { visibility: "search" as const, turnId };
    return [
      { ...common, key: `${turnId}:m`, at, kind: "message", actor: "person", text: REQUEST },
      ...["sales", "save_report"].flatMap((name, step): MemoryEventInput[] => {
        const call = { ...common, at: at + (step + 1) * MINUTE, callId: name, tool: name };
        return [
          { ...call, key: `${turnId}:${name}:c`, kind: "tool_call", actor: "agent", text: "{}" },
          { ...call, key: `${turnId}:${name}:r`, kind: "tool_result", actor: "tool", text: "ok" },
        ];
      }),
      {
        ...common,
        key: `${turnId}:a`,
        at: at + 5 * MINUTE,
        kind: "answer",
        actor: "agent",
        text: "Pronto.",
      },
    ] satisfies MemoryEventInput[];
  },
);

describe.sequential("a memory of each job", () => {
  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("is left by a turn of two steps, holds the correction, and comes from no plain question", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", "Que horas são em Lisboa?", {
        calls: [SALES],
        answer: "Meio-dia",
      });
      later();
      await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE], answer: "Está em report.md." });
      const [made] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      expect(made).toMatchObject({ ended: "finished", steps: 2, provider: name, zone: ZONE });
      expect(made?.request).toBe(REQUEST);
      expect(made?.body).toContain("Asked by the person.\nHow it ended: the agent finished");
      expect(made?.body).toMatch(
        /1\. scenario\.sales \{\\"week\\":\\"2026-W53\\"\} -> done: "loja A 120" \(#\d+, #\d+\)\n/,
      );
      expect(made?.body).toContain('"Está em report.md."\nThe person said nothing after it.');

      later(15);
      await bastion.turn("chief", CORRECTION, { calls: [SAVE], answer: "Corrigi." });
      const jobs = await jobsWhen(bastion, ([job]) => job?.body.includes("Corrigi.") === true);
      expect(numbers(jobs)).toEqual([made?.number]);
      expect(jobs[0]?.number).toBeLessThan(0);
      expect(jobs[0]?.body).toMatch(
        new RegExp(`- 2027-01-04 09:16 Mon \\(#\\d+\\): "${CORRECTION}" You then did 1 step: `),
      );
      expect(jobs[0]?.lastSaid).toBeGreaterThan(jobs[0]?.id ?? 0);
      // What was told of it: codes and numbers.
      expect(observed.map(({ kind, botId }) => [kind, botId])).toEqual([
        ["jobs", "chief"],
        ["jobs", "chief"],
      ]);
      expect(observed.flatMap(({ jobs }) => jobs)).toEqual([
        {
          id: made?.number,
          rebuilt: false,
          steps: 2,
          ended: "finished",
          chars: made?.body.length,
          entries: made?.sources.length,
        },
        {
          id: made?.number,
          rebuilt: true,
          steps: 2,
          ended: "finished",
          chars: jobs[0]?.body.length,
          entries: jobs[0]?.sources.length,
        },
      ]);
      expect(warned).toEqual([]);
    });

    it("is named right before a message that asks for the job again, and before no other", async () => {
      const heads: MemoryHeadObservation[] = [];
      const provider = await bench.provider(name);
      const bastion = await start(provider, {
        observeMemory: (event) => {
          if (event.kind === "head") heads.push(event);
        },
      });
      await bastion.agent("chief");
      await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
      const [made] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      later(15);
      /** Sends it, and gives what the provider got and what the test seam was told. */
      const sends = async (text: string) => {
        await bastion.turn("chief", text);
        const sent = (await provider.turnTexts()).at(-1) ?? "";
        expect(sent.endsWith(text)).toBe(true);
        return { sent, job: heads.at(-1)?.job };
      };
      const others = ["perfeito, obrigada", "o relatório ficou ótimo"];
      for (const text of others) {
        const { sent, job } = await sends(text);
        expect(sent).not.toContain("[Bastion job]");
        expect(job).toBeNull();
      }
      later(7 * 24 * 60);
      const AGAIN = "faça o relatório desta semana";
      const { sent, job } = await sends(AGAIN);
      expect(job).toMatch(/^\[Bastion job\] .*\n- .*\n.*\n\[end of Bastion job\]$/);
      expect(job).toContain(
        `\n- not grouped yet: "${REQUEST}": done on 2027-01-04. Open ${made?.number}.\nIf it does, `,
      );
      expect(job?.includes("select:mcp__bastion_memory__open.")).toBe(name === "claude");
      expect(sent.endsWith(`\n\n${job}\n\n${AGAIN}`)).toBe(true);
      // Told again, for nothing remembers it. The person and the record never see it.
      expect((await sends("gera o relatório de vendas")).job).toBe(job);
      expect(JSON.stringify(bastion.shown("chief"))).not.toContain("Bastion job");
      expect(JSON.stringify(await bastion.agents.memoryEvents("chief"))).not.toContain(
        "[Bastion job]",
      );
      expect(warned).toEqual([]);
    });

    it("is named before a message that calls the agent by its name, in a thread by its words alone", async () => {
      const heads: MemoryHeadObservation[] = [];
      const provider = await bench.provider(name);
      const bastion = await start(provider, {
        observeMemory: (event) => {
          if (event.kind === "head") heads.push(event);
        },
      });
      /** What is told before each message, once a job was done at the request. */
      const told = async (botId: string, request: string, ...messages: string[]) => {
        await bastion.turn(botId, request, { calls: [SALES, SAVE] });
        const [made] = await jobsWhen(bastion, (jobs) => jobs.length > 0, botId);
        later(15);
        const blocks = [];
        for (const text of messages) {
          await bastion.turn(botId, text);
          blocks.push(heads.at(-1)?.job?.includes(`Open ${made?.number}.`) ?? null);
        }
        return blocks;
      };
      await bastion.agent("chief", "Ana Lúcia");
      expect(
        await told("chief", `Ana, m${REQUEST.slice(1)}`, "ana lucia, faz o relatório", "Oi, Ana!"),
      ).toEqual([true, null]);
      // A thread is titled with its first message: those words are of its work, and no name.
      const thread = await bastion.thread();
      expect(await told(thread, REQUEST, "faz o relatório")).toEqual([true]);
      expect(bastion.store.find(thread)?.name).toContain("relatório");
      expect(warned).toEqual([]);
    });

    it("begins with what she said after it when the agent opens it, without a label", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE], answer: "Está em report.md." });
      const [made] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      later(15);
      await bastion.turn("chief", CORRECTION, { calls: [SAVE], answer: "Corrigi." });
      later(5);
      await routine(bastion, "Confira os prazos do dia", { answer: "Nada vence hoje." });
      later(5);
      await bastion.turn("chief", "agora sim, obrigada", { answer: "De nada." });
      const [job] = await jobsWhen(bastion, ([one]) => one?.body.includes("agora sim") === true);
      expect(job?.label).toBeNull();
      later(7 * 24 * 60);
      await bastion.turn("chief", "faça o relatório desta semana", {
        calls: [{ namespace: "bastion_memory", tool: "open", arguments: { id: made?.number } }],
      });
      const events = await bastion.agents.memoryEvents("chief");
      const entry = (text: string) => events.find((event) => event.text === text)?.id;
      const lines = (await provider.answers()).at(-1)?.text.split("\n") ?? [];
      const how = lines.findIndex((line) => line.startsWith("How to use them: "));
      expect(lines.slice(0, how)).toEqual([
        "A job you did before, on 2027-01-04. Bastion wrote it from the record.",
        "Times are local: America/Sao_Paulo (UTC-03:00). Now: 2027-01-11 09:25 Monday.",
        `What the person said after job ${made?.number}, newest first (Bastion does not know if it is about that job, or a correction):`,
        `- 2027-01-04 (#${entry("agora sim, obrigada")}): "agora sim, obrigada"`,
        `- 2027-01-04 (#${entry(CORRECTION)}): "${CORRECTION}"`,
        "These are the person's words. Some may be about something else, or ask for another job: those are no correction of this one. A correction, or what a refusal says was wrong, holds for this request too, unless the words limit it to that time or this request says otherwise. Ask only when the words can be read both ways and the answer would change what you do.",
      ]);
      // What follows is the memory as it is kept.
      expect(lines.join("\n")).toContain(`\n${job?.body}\n=== end of the jobs ===\n`);
      expect(warned).toEqual([]);
    });

    it("says how the turn ended when it failed", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      await bastion.agent("chief");
      await said(bastion, REQUEST, "failed", {
        calls: [SALES, SAVE],
        answer: "Vejo que",
        fails: "Overloaded",
      });
      const [job] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      expect(job).toMatchObject({ ended: "failed", steps: 2 });
      expect(job?.body).toContain("How it ended: NOT FINISHED: the turn failed.\n");
    });

    it("says so when the provider died", async () => {
      const provider = await bench.provider(name);
      const bastion = await start(provider);
      await bastion.agent("chief");
      await said(bastion, REQUEST, "interrupted", { calls: [SALES, SAVE], exits: true });
      const [job] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      expect(job?.ended).not.toBe("finished");
      expect(job?.body).toContain("How it ended: NOT FINISHED: ");
    });

    it.each(["stop", "restart", "switch", "compaction"] as const)(
      "is one, with the same number, when the person only says to go on after a %s",
      async (interruption) => {
        const provider = await bench.provider(name);
        const other = await bench.provider(name === "claude" ? "codex" : "claude");
        const both = { providers: { ...provider.options.providers, ...other.options.providers } };
        let bastion = await start(provider, both);
        await bastion.agent("chief");
        await stopped(bastion, REQUEST);
        const [before] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
        expect(before?.ended).not.toBe("finished");
        expect(before?.body).toContain("How it ended: NOT FINISHED: ");
        if (interruption === "restart") bastion = await restarted(bastion, both);
        const goesTo = interruption === "switch" ? other : provider;
        if (interruption === "switch") {
          await bastion.agents.updateBot({ botId: "chief", model: other.model });
        }
        later();
        await bastion.turn(
          "chief",
          "continue",
          {
            calls: [...(interruption === "compaction" ? provider.compaction("c-1") : []), SAVE],
            answer: "Agora sim.",
          },
          goesTo,
        );
        const jobs = await jobsWhen(bastion, ([job]) => job?.steps === 3);
        expect(numbers(jobs)).toEqual([before?.number]);
        expect(jobs[0]).toMatchObject({ ended: "finished", request: REQUEST });
        expect(jobs[0]?.body).toContain("- The person (#");
      },
    );
  });

  describe("when a Codex turn does not complete after a completed text", () => {
    // The text that the fake began to stream, completed: the turn leaves no partial answer, whose
    // own status would tell.
    const SAID = {
      told: {
        method: "item/completed",
        item: { type: "agentMessage", id: "message-turn-1", text: "Agora vou salvar o arquivo." },
      },
    };
    const answers = async (bastion: Bastion) =>
      (await bastion.agents.memoryEvents("chief"))
        .filter(({ kind }) => kind === "answer")
        .map(({ text, meta }) => [text, meta]);
    const marks = async (bastion: Bastion) =>
      (await bastion.agents.memoryEvents("chief"))
        .filter(({ meta }) => meta.marker === "turn_unfinished")
        .map(({ meta, text, turnId }) => [meta.status, text, typeof turnId]);

    it("says that the turn failed", async () => {
      const bastion = await start(await bench.provider("codex"));
      await bastion.agent("chief");
      await said(bastion, REQUEST, "failed", { calls: [SALES, SAVE, SAID], fails: "Usage limit" });
      const [job] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      expect(job).toMatchObject({ ended: "failed", steps: 2 });
      expect(job?.body).toContain("How it ended: NOT FINISHED: the turn failed.\n");
      expect(job?.body).toContain('"Agora vou salvar o arquivo."');
      expect(await answers(bastion)).toEqual([["Agora vou salvar o arquivo.", {}]]);
      expect(await marks(bastion)).toEqual([
        ["failed", "The turn failed before it finished.", "string"],
      ]);
      // The agent reads the mark where it looks at the day.
      const day = { from: "2027-01-04", to: "2027-01-04" };
      await bastion.turn("chief", "E então?", {
        calls: [{ namespace: "bastion_memory", tool: "timeline", arguments: day }],
      });
      expect((await bastion.provider.answers()).at(-1)?.text).toMatch(
        /\] bastion: The turn failed before it finished\.\n/,
      );
    });

    it("says that it was interrupted, and is one finished job once she says to go on", async () => {
      const bastion = await start(await bench.provider("codex"));
      await bastion.agent("chief");
      await bastion.provider.script({ when: REQUEST, calls: [SALES, SAVE, SAID], hold: true });
      await bastion.agents.sendMessage({ botId: "chief", text: REQUEST });
      await waitFor(async () =>
        (await bastion.agents.memoryEvents("chief")).some(
          ({ text }) => text === SAID.told.item.text,
        ),
      );
      const running = bastion.agents.listQueue("chief").deliveries.at(-1);
      await bastion.agents.interrupt("chief", running?.turnId as string);
      await waitFor(
        () => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "interrupted",
      );
      await bastion.agents.setQueuePaused("chief", false);
      const [stopped] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
      expect(stopped).toMatchObject({ ended: "interrupted", steps: 2 });
      expect(stopped?.body).toContain("How it ended: NOT FINISHED: it was interrupted.\n");
      expect(await answers(bastion)).toEqual([["Agora vou salvar o arquivo.", {}]]);
      expect(await marks(bastion)).toEqual([
        ["interrupted", "The turn was interrupted before it finished.", "string"],
      ]);
      later();
      await bastion.turn("chief", "continue", { calls: [SALES, SAVE], answer: "Está salvo." });
      const jobs = await jobsWhen(bastion, ([job]) => job?.steps === 4);
      expect(numbers(jobs)).toEqual([stopped?.number]);
      expect(jobs[0]?.body).toContain("How it ended: the agent finished and answered.\n");
    });

    it("leaves no mark, and nothing else, with the memories of jobs off", async () => {
      const bastion = await start(await bench.provider("codex"), { memory: { processes: false } });
      await bastion.agent("chief");
      await said(bastion, REQUEST, "failed", { calls: [SALES, SAVE, SAID], fails: "Usage limit" });
      expect(await marks(bastion)).toEqual([]);
      expect((await bastion.agents.memoryEvents("chief")).at(-1)?.kind).toBe("answer");
      const day = { from: "2027-01-04", to: "2027-01-04" };
      await bastion.turn("chief", "E então?", {
        calls: [{ namespace: "bastion_memory", tool: "timeline", arguments: day }],
      });
      const timeline = (await bastion.provider.answers()).at(-1)?.text;
      expect(timeline).toContain("Agora vou salvar o arquivo.");
      expect(timeline).not.toContain("before it finished");
    });

    it("gives her job what her message to go on led to, and not the routine's done in between", async () => {
      const bastion = await start(await bench.provider("codex"));
      await bastion.agent("chief");
      await said(bastion, REQUEST, "failed", { calls: [SALES, SAVE, SAID], fails: "Usage limit" });
      later(60);
      const news = "Resumo diário das notícias";
      await routine(bastion, news, { calls: [SALES, SAVE], answer: "Enviado." });
      later(60);
      await bastion.turn("chief", "continue", {
        calls: [SALES, SAVE],
        answer: "Está em report.md.",
      });
      const jobs = await jobsWhen(bastion, ([job]) => job?.steps === 4);
      expect(jobs.map(({ request, steps, ended }) => [request, steps, ended])).toEqual([
        [REQUEST, 4, "finished"],
        [news, 2, "finished"],
      ]);
      expect(jobs[1]?.body).not.toContain("Está em report.md.");
    });

    it.each([
      ["a report she stopped", REQUEST, 1],
      ["a question of hers that failed three days before", "Que horas são em Tóquio?", 70],
    ])("gives her yes to the routine that asked, and not to %s (O39)", async (_, text, hours) => {
      const bastion = await start(await bench.provider("codex"));
      await bastion.agent("chief");
      const isReport = text === REQUEST;
      if (isReport) await stopped(bastion, text);
      else await said(bastion, text, "failed", { fails: "Usage limit" });
      later(hours * 60);
      const bills = "Confira as faturas do dia";
      const question = "Há 3 faturas vencendo hoje. Posso pagar?";
      await routine(bastion, bills, { calls: [SALES, SAVE], answer: question });
      later(5);
      await bastion.turn("chief", "sim", { calls: [SALES, SAVE], answer: "Paguei as 3 faturas." });
      const jobs = await jobsWhen(bastion, (all) => all.some((job) => job.steps === 4));
      expect(jobs.map(({ request, steps, ended }) => [request, steps, ended])).toEqual([
        ...(isReport ? [[REQUEST, 2, "interrupted"]] : []),
        [bills, 4, "finished"],
      ]);
      expect(jobs.at(-1)?.body).toContain('"Paguei as 3 faturas."');
      if (isReport) expect(jobs[0]?.body).not.toContain("Paguei");
    });

    it("leaves no such mark in the record of another provider", async () => {
      const bastion = await start(await bench.provider("claude"));
      await bastion.agent("chief");
      await said(bastion, REQUEST, "failed", {
        calls: [SALES, SAVE],
        answer: "Vejo que",
        fails: "Overloaded",
      });
      expect((await jobsWhen(bastion, (jobs) => jobs.length > 0))[0]?.ended).toBe("failed");
      expect(await marks(bastion)).toEqual([]);
    });
  });

  it("says that it finished when the provider died right after the last answer (O40)", async () => {
    const copilot = fakeCopilot(bench.root);
    const provider = { ...(await bench.provider("copilot")), options: copilot.options };
    const bastion = await start(provider);
    const deliveryId = await startCopilotRoutine(
      bastion.agents,
      bastion.store,
      copilot.sdks,
      REQUEST,
    );
    const [sdk] = copilot.sdks;
    const session = sdk?.sessions.at(-1);
    for (const id of ["c1", "c2"]) {
      session?.emit(copilotToolStart(id, "bash", { command: "make" }));
      session?.emit(copilotToolComplete(id, { content: "ok" }));
    }
    const recorded = () => bastion.agents.memoryEvents("chief");
    await waitFor(
      async () => (await recorded()).filter(({ kind }) => kind === "tool_result").length === 2,
    );
    // What the provider kept: the answer was written before its program ended.
    copilot.nextHistory = [
      copilotEvent("user.message", { content: REQUEST, clientTurnId: deliveryId }),
      copilotEvent("assistant.message", { messageId: "m", content: "Está em report.md." }),
    ];
    sdk?.exit();
    await waitFor(async () => (await recorded()).some(({ text }) => text === "Está em report.md."));
    // The answer can come after the build of the turn's end. No turn need end for it to be read:
    // the next one would else be told that the job did not finish.
    const [job, ...none] = await jobsWhen(bastion, ([found]) => found?.ended === "finished");
    expect(none).toEqual([]);
    expect(job).toMatchObject({ steps: 2, request: REQUEST, ended: "finished" });
    expect(job?.body).toContain("How it ended: the agent finished and answered.\n");
    expect(job?.body).toContain('"Está em report.md."');
    const events = await recorded();
    const mark = events.find(({ meta }) => meta.marker === "provider_stopped");
    expect(mark).toMatchObject({ turnId: null });
    expect(events.find(({ kind }) => kind === "answer")).toMatchObject({
      origin: "sweep",
      turnId: mark?.key.slice("mk:provider_stopped:".length),
    });
  });

  it("keeps apart what she sent while it was being done (O43)", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let isHeld = false;
    const bastion = await start(await bench.provider("claude"), {
      extraTools: {
        ...scenario,
        handle: async (...args) => {
          if (args[0].tool === "save_report" && !isHeld) {
            isHeld = true;
            await gate;
          }
          return scenario.handle(...args);
        },
      },
    });
    await bastion.agent("chief");
    const thanks = "perfeito, obrigada!";
    const { provider, agents } = bastion;
    await provider.script({ when: REQUEST, calls: [SALES, SAVE], answer: "Está em report.md." });
    await provider.script({ when: thanks, answer: "De nada." });
    await agents.sendMessage({ botId: "chief", text: REQUEST });
    await waitFor(() => isHeld);
    // Seconds: the fake gives a call up when three have passed.
    later(1 / 60);
    const sent = await agents.sendMessage({ botId: "chief", text: thanks });
    later(1 / 60);
    release();
    await bastion.ended("chief", sent.deliveries[0]?.id);
    const [early] = await jobsWhen(bastion, ([job]) => job?.body.includes(thanks) === true);
    expect(early?.body).toMatch(
      /\nSent by the person before this job ended, taken by you after it \(said without seeing the result\):\n- 2027-01-04 09:00 Mon \(#\d+\): "perfeito, obrigada!"$/,
    );
    expect(early?.lastSaid).toBe(0);
    later();
    await bastion.turn("chief", CORRECTION, { answer: "Certo." });
    const [job] = await jobsWhen(bastion, ([found]) => found?.lastSaid !== 0);
    expect(job?.body).toMatch(
      new RegExp(
        `"${thanks}"\nWhat the person said after it, oldest first:\n- 2027-01-04 09:01 Mon \\(#\\d+\\): "${CORRECTION}"$`,
      ),
    );
  });

  it("is of what she asked for in steps, and not of the note she gave on the way (O51)", async () => {
    const bastion = await start(await bench.provider("codex"));
    await bastion.agent("chief");
    const inSteps = "Faça o relatório em três passos e espere por mim depois do passo 1";
    const ceiling = "Lembre que o teto do projeto é R$ 57 mil";
    await bastion.turn("chief", inSteps, { calls: [SALES], answer: "Passo 1 feito." });
    later();
    const noted = { text: "O teto do projeto é R$ 57 mil", quote: ceiling };
    await bastion.turn("chief", ceiling, {
      calls: [{ namespace: "bastion_notebook", tool: "note", arguments: noted }],
      answer: "Anotado.",
    });
    expect((await bastion.provider.answers()).at(-1)?.text).toContain("Noted: n1");
    later();
    await bastion.turn("chief", "continue", { calls: [SALES, SAVE], answer: "Está pronto." });
    const [job, ...none] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
    expect(none).toEqual([]);
    expect(job).toMatchObject({ request: inSteps, steps: 3, ended: "finished" });
    expect(job?.body).toContain('"Está pronto."');
  });

  it("is of the job alone when Bastion closes in the middle of it, and is made by the next turn", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await provider.script({ when: REQUEST, calls: [SALES, SAVE], hold: true });
    await bastion.agents.sendMessage({ botId: "chief", text: REQUEST });
    await waitFor(async () => (await provider.answers()).length === 2);
    expect(await bastion.agents.jobMemories("chief")).toEqual([]);
    bastion = await restarted(bastion);
    await bastion.turn("chief", "Bom dia");
    const [job] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
    expect(job).toMatchObject({ steps: 2, request: REQUEST });
    expect(job?.body).toContain("NOT FINISHED");
  });

  it("is kept by an agent and by a standalone thread, each its own, and by nobody else", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(
      provider,
      { clock: () => now, timeZone: ZONE, extraTools: scenario },
      attachHelpers,
    );
    await bastion.agent("chief");
    await bastion.agent("sales");
    const thread = await bastion.thread();
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
    await bastion.turn("sales", "Só da Vendas", { calls: [SALES, SAVE] });
    await bastion.turn(thread, "Só da conversa", { calls: [SALES, SAVE] });
    await runWorkflowStep(bastion, "chief", "Resume the survey");
    for (const [botId, request] of [
      ["chief", REQUEST],
      ["sales", "Só da Vendas"],
      [thread, "Só da conversa"],
    ] as const) {
      const jobs = await jobsWhen(bastion, (found) => found.length > 0, botId);
      expect(jobs.map((job) => job.request)).toEqual([request]);
    }
  });

  it("is made of no job from before it was switched on, and of the first one after", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider, { memory: { processes: false } });
    await bastion.agent("chief");
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
    // A record as phase 02 left it: with no word of jobs in it.
    bastion = await restarted(bastion);
    await bastion.turn("chief", "Bom dia");
    expect(await bastion.agents.buildJobMemories("chief")).toEqual({ built: 0, rebuilt: 0 });
    expect(await bastion.agents.jobMemories("chief")).toEqual([]);
    await bastion.turn("chief", "Outro relatório", { calls: [SALES, SAVE] });
    const jobs = await jobsWhen(bastion, (found) => found.length > 0);
    expect(jobs.map(({ request }) => request)).toEqual(["Outro relatório"]);
  });

  it("is made of planted history only when the seam asks, with its dates", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.agents.seedMemory("chief", PLANTED);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await bastion.agents.jobMemories("chief")).toEqual([]);
    expect(await bastion.agents.buildJobMemories("chief")).toEqual({ built: 2, rebuilt: 0 });
    const jobs = await bastion.agents.jobMemories("chief");
    expect(jobs.map(({ origin, startedAt }) => [origin, startedAt])).toEqual([
      ["seed", Date.parse("2026-11-02T13:00:00Z")],
      ["seed", Date.parse("2026-11-09T13:00:00Z")],
    ]);
    expect(jobs[0]?.body).toContain("When: 2026-11-02 10:00 Mon to 10:05 (America/Sao_Paulo)");
    expect(await bastion.agents.buildJobMemories("chief")).toEqual({ built: 0, rebuilt: 0 });
  });

  it.each([{ processes: false }, { notebook: false }, { mode: "off" as const }])(
    "is not made with %j: no table of theirs is read or written",
    async (memory) => {
      const provider = await bench.provider("claude");
      const bastion = await start(provider, { memory });
      await bastion.agent("chief");
      const open = MemoryStore.prototype.registro;
      const used: string[] = [];
      vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
        this: MemoryStore,
        botId,
      ) {
        const registro = await open.call(this, botId);
        return new Proxy(registro, {
          get: (target, key) => {
            if (/process|eventParts|changeLabels/i.test(String(key))) used.push(String(key));
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      });
      await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
      await bastion.turn("chief", CORRECTION, { calls: [SAVE] });
      expect(await bastion.agents.buildJobMemories("chief")).toEqual({ built: 0, rebuilt: 0 });
      expect(await bastion.agents.jobMemories("chief")).toEqual([]);
      expect(observed).toEqual([]);
      expect(used).toEqual([]);
      await bastion.agents.stop();
      vi.mocked(MemoryStore.prototype.registro).mockRestore();
      const store = new MemoryStore(bench.userData);
      const registro = await store.registro("chief");
      expect(await registro.processState()).toMatchObject({ state: null });
      expect(await registro.processHeads()).toEqual([]);
      await store.close();
    },
  );

  it("is not made while its index is damaged, says so once without a word of it, and is made later", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", "Primeiro relatório", { calls: [SALES, SAVE] });
    const [first] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
    await bastion.agents.stop();
    const path = registroPath(bench.userData, "chief");
    const whole = join(bench.root, "whole.sqlite");
    await copyFile(path, whole);
    breakProcessIndex(path);
    bastion = await start(provider);
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE], answer: "Está em report.md." });
    await waitFor(() => warned.includes("Job memory not made (corrupt)."));
    await bastion.turn("chief", CORRECTION, { calls: [SAVE] });
    await expect(bastion.agents.buildJobMemories("chief")).rejects.toThrow(
      "The memories of jobs were not made (corrupt).",
    );
    // Once each, over two turns: nor can her messages be compared with the jobs.
    expect(warned).toEqual([
      "A message was not compared with the jobs (corrupt).",
      "Job memory not made (corrupt).",
    ]);
    expect(await bastion.agents.jobMemories("chief")).toEqual([first]);
    expect(bastion.errors()).toEqual([]);
    // The conversation is whole.
    expect((await bastion.agents.memoryEvents("chief")).map(({ text }) => text)).toEqual(
      expect.arrayContaining([REQUEST, "Está em report.md.", CORRECTION]),
    );
  });

  it("is made by the next turn when a write failed", async () => {
    const provider = await bench.provider("codex");
    const bastion = await start(provider);
    await bastion.agent("chief");
    const open = MemoryStore.prototype.registro;
    let failing = true;
    vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
      this: MemoryStore,
      botId,
    ) {
      const registro = await open.call(this, botId);
      return new Proxy(registro, {
        get: (target, key) => {
          if (key === "writeProcesses" && failing) {
            return () => Promise.reject(new Error(`disk full: ${REQUEST}`));
          }
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
    await waitFor(() => warned.length > 0);
    expect(warned).toEqual(["Job memory not made (internal)."]);
    expect(await bastion.agents.jobMemories("chief")).toEqual([]);
    failing = false;
    await bastion.turn("chief", "obrigada");
    const [job] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
    expect(job?.body).toContain('"obrigada"');
    expect(bastion.errors()).toEqual([]);
  });

  it("is named to a routine that asks for it, before the message alone and not for the transcript of a switch", async () => {
    const provider = await bench.provider("codex");
    const other = await bench.provider("claude");
    const bastion = await start(provider, {
      providers: { ...provider.options.providers, ...other.options.providers },
    });
    await bastion.agent("chief");
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
    await jobsWhen(bastion, (jobs) => jobs.length > 0);
    later(15);
    const AGAIN = "faça o relatório desta semana";
    await routine(bastion, AGAIN, {});
    const asked = (await provider.turnTexts()).at(-1) ?? "";
    expect(asked).toMatch(/\[end of Bastion job\]\n\n[\s\S]*faça o relatório desta semana$/);
    // The transcript holds the words of the job; her message does not.
    await bastion.agents.updateBot({ botId: "chief", model: other.model });
    await bastion.turn("chief", "bom dia", {}, other);
    const first = (await other.turnTexts()).at(-1) ?? "";
    expect(first).toContain("<transcript>");
    expect(first).toContain(REQUEST);
    expect(first).not.toContain("[Bastion job]");
    await bastion.agents.updateBot({ botId: "chief", model: provider.model });
    await bastion.turn("chief", AGAIN);
    const back = (await provider.turnTexts()).at(-1) ?? "";
    expect(back).toMatch(/\[end of Bastion job\]\n\n\[Bastion\] [^\n]*\n<transcript>/);
  });

  it("goes with a backup and comes back with it, and leaves with its agent", async () => {
    const provider = await bench.provider("codex");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.agent("sales");
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
    await bastion.turn("sales", "Só da Vendas", { calls: [SALES, SAVE] });
    const kept = await jobsWhen(bastion, (jobs) => jobs.length > 0);
    const others = await jobsWhen(bastion, (jobs) => jobs.length > 0, "sales");
    // The copy a backup of the profile makes, while the agents go on.
    const path = registroPath(bench.userData, "chief");
    const backup = join(bench.root, "backup", "registro.sqlite");
    await snapshotRegistro(path, backup);
    await bastion.turn("chief", "Depois da cópia", { calls: [SALES, SAVE] });
    await jobsWhen(bastion, (jobs) => jobs.length === 2);
    await bastion.agents.stop();
    for (const suffix of ["", "-wal", "-shm"]) await rm(`${path}${suffix}`, { force: true });
    await copyFile(backup, path);
    bastion = await start(provider);
    expect(await bastion.agents.jobMemories("chief")).toEqual(kept);
    // It goes on from where the copy was made.
    await bastion.turn("chief", "obrigada");
    const [job] = await jobsWhen(bastion, ([first]) => first?.body.includes("obrigada") === true);
    expect(job?.number).toBe(kept[0]?.number);

    await bastion.agents.deleteBot("chief");
    await expect(bastion.agents.jobMemories("chief")).rejects.toThrow();
    await bastion.agent("chief");
    expect(await bastion.agents.jobMemories("chief")).toEqual([]);
    expect(await bastion.agents.jobMemories("sales")).toEqual(others);
  });

  it("is written when Bastion closes right after the turn", async () => {
    const provider = await bench.provider("codex");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", REQUEST, { calls: [SALES, SAVE] });
    bastion = await restarted(bastion);
    expect((await bastion.agents.jobMemories("chief")).map(({ request }) => request)).toEqual([
      REQUEST,
    ]);
  });
});
