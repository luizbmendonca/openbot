// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  endOf,
  exchangesIn,
  isProcessStep,
  jobsIn,
  lastSaidOf,
  PROCESS_AFTER_MS,
  PROCESS_BEFORE_MS,
  type ProcessEntry,
  type ProcessTalk,
  processSources,
  sentBeforeEnd,
} from "./process-jobs";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A record as it grows: each message begins a turn, as the service records them. */
class Log {
  entries: ProcessEntry[] = [];
  id = 0;
  at = Date.parse("2027-01-04T12:00:00Z");
  origin: ProcessEntry["origin"] = "live";
  turn: string | null = "t0";
  #turns = 0;

  add(text: string, more: Partial<ProcessEntry>): number {
    this.id += 1;
    this.at += 20_000;
    this.entries.push({
      id: this.id,
      key: `msg:${this.id}`,
      at: this.at,
      kind: "message",
      actor: "person",
      visibility: "search",
      origin: this.origin,
      turnId: null,
      callId: null,
      tool: null,
      provider: "codex",
      meta: {},
      length: [...text].length,
      head: [...text].slice(0, 240).join(""),
      ...more,
    });
    return this.id;
  }
  say(text: string, more: Partial<ProcessEntry> = {}): number {
    this.#turns += 1;
    this.turn = `t${this.#turns}`;
    return this.add(text, more);
  }
  call(tool: string, more: Partial<ProcessEntry> = {}, given = "{}"): number {
    const callId = `c${this.id + 1}`;
    return this.add(given, {
      kind: "tool_call",
      actor: "agent",
      turnId: this.turn,
      callId,
      tool,
      ...more,
    });
  }
  /** Calls with their results; returns the ids of the calls. */
  work(count = 2, tool = "scenario.x"): number[] {
    return Array.from({ length: count }, () => {
      const id = this.call(tool);
      const { turnId, callId } = this.entries[this.entries.length - 1];
      this.add("ok", { kind: "tool_result", actor: "tool", turnId, callId, tool });
      return id;
    });
  }
  answer(text = "feito", meta: ProcessEntry["meta"] = {}, turnId = this.turn): number {
    return this.add(text, { kind: "answer", actor: "agent", turnId, meta });
  }
  marker(meta: ProcessEntry["meta"] = {}, turnId: string | null = null): number {
    return this.add("", { kind: "marker", actor: "bastion", visibility: "timeline", meta, turnId });
  }
  /** The mark of a turn that did not complete, as Codex's are recorded. */
  unfinished(status: "failed" | "interrupted", turnId = this.turn): number {
    return this.marker({ marker: "turn_unfinished", status }, turnId);
  }
}

function log(write: (log: Log) => void): ProcessEntry[] {
  const made = new Log();
  write(made);
  return made.entries;
}

const talk = ({ message, answer, steps, job, later }: ProcessTalk) => ({
  id: message.id,
  answer: answer?.id ?? null,
  steps: steps.map(({ id }) => id),
  ...(job ? { job } : {}),
  ...(later ? { later } : {}),
});
/** The jobs with ids in place of entries. */
const told = (entries: ProcessEntry[]) =>
  jobsIn(entries).map(({ request, steps, ended, before, after }) => ({
    id: request.id,
    steps: steps.map(({ id }) => id),
    ended,
    before: before.map(talk),
    after: after.map(talk),
  }));
const ids = (entries: ProcessEntry[]) => jobsIn(entries).map(({ request }) => request.id);

describe("the case table", () => {
  it("1: a job, a correction that led to one step, and thanks", () => {
    const entries = log((l) => {
      l.say("Monte o relatório semanal de vendas da loja");
      l.work();
      l.answer();
      l.say("faltou a coluna de variação, e ordene por valor");
      l.work(1);
      l.answer();
      l.say("perfeito, obrigada");
      l.answer("De nada.");
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [
          { id: 7, answer: 10, steps: [8] },
          { id: 11, answer: 12, steps: [] },
        ],
      },
    ]);
    expect(jobsIn(entries)[0].endedAt).toBe(entries[5].at);
  });

  it("1b: a redo of two steps is a job of its own, and the first says so", () => {
    const entries = log((l) => {
      l.say("Monte o relatório");
      l.work();
      l.answer();
      l.say("faltou a variação");
      l.work();
      l.answer();
      l.say("obrigada");
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [
          { id: 7, answer: 12, steps: [8, 10], job: true },
          { id: 13, answer: null, steps: [], later: true },
        ],
      },
      {
        id: 7,
        steps: [8, 10],
        ended: "finished",
        before: [],
        after: [{ id: 13, answer: null, steps: [] }],
      },
    ]);
  });

  it("2: a correction of the first of two jobs is after both, and later for the first", () => {
    const entries = log((l) => {
      l.say("A");
      l.work();
      l.answer();
      l.say("B");
      l.work();
      l.answer();
      l.say("no primeiro faltou X");
      l.answer();
    });
    expect(told(entries).map(({ id, after }) => ({ id, after }))).toEqual([
      {
        id: 1,
        after: [
          { id: 7, answer: 12, steps: [8, 10], job: true },
          { id: 13, answer: 14, steps: [], later: true },
        ],
      },
      { id: 7, after: [{ id: 13, answer: 14, steps: [] }] },
    ]);
  });

  it("3: the answer to a question of the agent is the request, with what was said before", () => {
    const entries = log((l) => {
      l.say("Faça o relatório");
      l.answer("Qual período?");
      l.say("a última semana");
      l.work();
      l.answer();
    });
    expect(told(entries)).toEqual([
      {
        id: 3,
        steps: [4, 6],
        ended: "finished",
        before: [{ id: 1, answer: 2, steps: [] }],
        after: [],
      },
    ]);
  });

  it("3b: a bare yes joins the request it answers", () => {
    const entries = log((l) => {
      l.say("Faça o relatório");
      l.answer("Posso começar?");
      l.say("sim");
      l.work();
      l.answer();
    });
    expect(told(entries)).toEqual([
      { id: 1, steps: [4, 6], ended: "finished", before: [], after: [] },
    ]);
    expect(jobsIn(entries)[0].own.map(({ id }) => id)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("4: an interruption, a mark and a bare continue are one job", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work();
      l.answer("parei", { status: "interrupted" });
      l.marker();
      l.say("continue");
      l.work();
      l.answer();
    });
    expect(told(entries)).toEqual([
      { id: 1, steps: [2, 4, 9, 11], ended: "finished", before: [], after: [] },
    ]);
  });

  it("4b: an ok after a finished job is said after it, and is not its result", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work();
      l.answer();
      l.say("ok");
      l.answer("De nada");
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [{ id: 7, answer: 8, steps: [] }],
      },
    ]);
  });

  it("5: a question answered inside the turn is part of the job", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1);
      l.call("ask_user", { key: "prompt:t1:r:q", callId: null });
      l.add("Centro", { key: "prompt:t1:r:a", turnId: "t1" });
      l.work(1);
      l.answer();
    });
    expect(told(entries)).toEqual([
      { id: 1, steps: [2, 6], ended: "finished", before: [], after: [] },
    ]);
    const roles = processSources(jobsIn(entries)[0]).map(({ role }) => role);
    expect(roles).toEqual(["request", "step", "step", "step", "said", "step", "step", "result"]);
  });

  it("6: a routine asks, and the person's words are after it", () => {
    const entries = log((l) => {
      l.say("Resumo diário", { actor: "routine", meta: { routineKey: "r" } });
      l.work();
      l.answer();
      l.say("ficou bom");
      l.answer();
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [{ id: 7, answer: 8, steps: [] }],
      },
    ]);
  });

  it("7: no call, one search, or one search after looking for the tool leave no job", () => {
    for (const tools of [[], ["WebSearch"], ["ToolSearch", "WebSearch"]]) {
      const entries = log((l) => {
        l.say("Cotação do dólar?");
        for (const tool of tools) l.work(1, tool);
        l.answer("5,40");
      });
      expect(ids(entries)).toEqual([]);
    }
  });

  it("8: late entries of an earlier turn go to its job", () => {
    const entries = log((l) => {
      l.say("A");
      l.work(1);
      l.say("espere, inclua Y");
      l.call("scenario.x", { turnId: "t1" });
      l.answer("fim de A", {}, "t1");
      l.work();
      l.answer("feito Y");
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 5],
        ended: "finished",
        before: [],
        after: [{ id: 4, answer: 11, steps: [7, 9], job: true }],
      },
      { id: 4, steps: [7, 9], ended: "finished", before: [], after: [] },
    ]);
  });

  it("9: another request with steps is another job", () => {
    const entries = log((l) => {
      l.say("Faça o relatório");
      l.work();
      l.answer();
      l.say("agora gere o PDF");
      l.work();
      l.answer();
    });
    expect(told(entries).map(({ id, after }) => ({ id, after }))).toEqual([
      { id: 1, after: [{ id: 7, answer: 12, steps: [8, 10], job: true }] },
      { id: 7, after: [] },
    ]);
  });

  it("10: a failed turn, an interrupted one and one with no answer say so", () => {
    const ended = (write: (l: Log) => void) =>
      told(
        log((l) => {
          l.say("Faça");
          l.work();
          write(l);
        }),
      ).map((job) => job.ended);
    expect(ended((l) => l.answer("erro", { status: "failed" }))).toEqual(["failed"]);
    expect(ended((l) => l.answer("parei", { status: "interrupted" }))).toEqual(["interrupted"]);
    expect(ended(() => {})).toEqual(["no_answer"]);
    // Something said on the way is not the result, and neither is an answer before the last step.
    expect(ended((l) => l.answer("vou salvar", { phase: "commentary" }))).toEqual(["no_answer"]);
    expect(
      ended((l) => {
        l.answer("quase");
        l.work(1);
      }),
    ).toEqual(["no_answer"]);
  });

  it("11: planted history without turn ids, then a live message after it", () => {
    const entries = log((l) => {
      l.origin = "seed";
      l.say("Faça");
      l.turn = null;
      l.work();
      l.answer();
      l.origin = "live";
      l.at += 24 * HOUR;
      l.say("obrigada");
      l.answer();
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [{ id: 7, answer: 8, steps: [] }],
      },
    ]);
  });

  it("12: imported entries make no job", () => {
    const entries = log((l) => {
      l.origin = "import";
      l.say("Faça");
      l.work();
      l.answer();
    });
    expect(ids(entries)).toEqual([]);
  });

  it("13: what another agent or a research run sends back joins the job", () => {
    for (const more of [
      { actor: "other_agent", meta: { replyToMessageId: "m", senderName: "Scout" } },
      { actor: "research", meta: { runId: "r" } },
    ] as const) {
      const entries = log((l) => {
        l.say("Peça os dados ao Scout e monte");
        l.work(1);
        l.answer("pedi");
        l.say("Dados: 1, 2", more);
        l.work(1);
        l.answer();
      });
      expect(told(entries)).toEqual([
        { id: 1, steps: [2, 6], ended: "finished", before: [], after: [] },
      ]);
    }
  });
});

describe("what begins an exchange and what belongs to it", () => {
  it("lets another agent's own request, and a reply to nothing, begin one", () => {
    const entries = log((l) => {
      l.say("Resultado", { actor: "research" });
      l.work();
      l.answer();
      l.say("Some isto", { actor: "other_agent", meta: { senderName: "Scout" } });
      l.work();
      l.answer();
    });
    expect(ids(entries)).toEqual([1, 7]);
    // Words of others are never among what is said after a job.
    expect(jobsIn(entries)[0].after).toEqual([]);
  });

  it("ends an exchange at a command, which begins none", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1);
      l.say("/compact");
      l.work(3);
      l.say("e agora isto");
      l.work();
    });
    expect(ids(entries)).toEqual([11]);
  });

  it("does not make a job of a bare continuation with nothing before it", () => {
    const entries = log((l) => {
      l.say("continue");
      l.work(3);
      l.answer();
    });
    expect(ids(entries)).toEqual([]);
  });

  it("joins one continuation after another", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1);
      l.say("continue");
      l.answer("parei", { status: "interrupted" });
      l.say("continue");
      l.work(1);
      l.answer();
    });
    expect(told(entries)).toEqual([
      { id: 1, steps: [2, 7], ended: "finished", before: [], after: [] },
    ]);
  });

  it("keeps entries in order when a late one stands after the message that joins", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1);
      l.say("continue");
      l.call("scenario.x", { turnId: "t1" });
      l.answer("fim");
    });
    expect(jobsIn(entries)[0].own.map(({ id }) => id)).toEqual([2, 3, 4, 5, 6]);
  });

  it("does not read lookups, notes, traces and marks", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1, "bastion_memory.search");
      l.work(1, "bastion_notebook.remember");
      l.call("Read", { visibility: "trace" });
      l.marker();
      l.work(1);
      l.answer();
    });
    expect(ids(entries)).toEqual([]);
    expect(exchangesIn(entries)[0].own.map(({ id }) => id)).toEqual([8, 9, 10]);
  });

  it("knows a turn by its lookups too, when the rest of it comes late", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.call("bastion_memory.search", { visibility: "trace" });
      l.say("outra coisa");
      l.call("scenario.x", { turnId: "t1" });
      l.call("scenario.x", { turnId: "t1" });
      l.answer("fim", {}, "t1");
    });
    expect(ids(entries)).toEqual([1]);
  });

  it("takes a swept answer of a known turn, and nothing else that was swept", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work();
      l.origin = "sweep";
      l.answer("achada", {}, "t1");
      l.answer("de outro turno", {}, "t9");
      l.add("mensagem achada", { turnId: "t1" });
      l.origin = "live";
      l.say("obrigada");
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [{ id: 9, answer: null, steps: [] }],
      },
    ]);
    expect(jobsIn(entries)[0].own.at(-1)?.id).toBe(6);
  });

  it("does not count housekeeping, nor the thoughts of an ACP agent", () => {
    const step = (tool: string, more: Partial<ProcessEntry> = {}, given = "{}") =>
      isProcessStep(log((l) => l.call(tool, more, given))[0]);
    for (const tool of ["ask_user", "update_plan", "TodoWrite", "ToolSearch", "report_intent"]) {
      expect(step(tool)).toBe(false);
    }
    for (const tool of ["BashOutput", "TaskOutput", "TaskGet", "TaskList"]) {
      expect(step(tool)).toBe(false);
    }
    expect(step("WebSearch")).toBe(true);
    expect(step("Read")).toBe(true);
    const thought = { provider: "gemini", meta: { native: true, kind: "think" } };
    expect(step("Pensar", thought)).toBe(false);
    expect(step("Ler", { ...thought, meta: { native: true, kind: "read" } })).toBe(true);
    // A provider that names its tools does not tell kinds: this is an argument of the tool.
    expect(step("x", { meta: { native: true } }, '{"kind":"think"}')).toBe(true);
  });
});

describe("before and after", () => {
  it("takes two messages of the person, no older than two hours, up to the previous job", () => {
    const entries = log((l) => {
      l.say("velha");
      l.answer();
      l.at += PROCESS_BEFORE_MS;
      l.say("um");
      l.say("da rotina", { actor: "routine" });
      l.say("dois");
      l.say("três");
      l.say("Faça");
      l.work();
      l.answer();
      l.say("Outra");
      l.work();
    });
    expect(told(entries).map(({ id, before }) => [id, before.map((said) => said.id)])).toEqual([
      [7, [5, 6]],
      [13, []],
    ]);
    const old = log((l) => {
      l.say("velha");
      l.at += PROCESS_BEFORE_MS;
      l.say("Faça");
      l.work();
    });
    expect(jobsIn(old)[0].before).toEqual([]);
  });

  it("takes six messages after it, until four days after its end", () => {
    const saidAfter = (wait: number, count: number) =>
      jobsIn(
        log((l) => {
          l.say("Faça");
          l.work();
          l.answer();
          l.at += wait;
          for (let said = 0; said < count; said += 1) l.say(`mensagem ${said}`);
        }),
      )[0].after.map(({ message }) => message.id);
    expect(saidAfter(0, 8)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(saidAfter(PROCESS_AFTER_MS - HOUR, 1)).toEqual([7]);
    expect(saidAfter(PROCESS_AFTER_MS + HOUR, 1)).toEqual([]);
    // The record's order counts, not a clock that was set back.
    expect(saidAfter(-30 * 24 * HOUR, 1)).toEqual([7]);
  });
});

describe("the entries a job rests on", () => {
  it("change whenever another job after it grows", () => {
    const l = new Log();
    l.say("A");
    l.work();
    l.answer();
    l.say("B");
    l.work(1);
    const seen = [];
    for (let more = 0; more < 3; more += 1) {
      l.work(1);
      seen.push(JSON.stringify(processSources(jobsIn(l.entries)[0])));
    }
    expect(new Set(seen).size).toBe(3);
  });

  it("are each listed once, in order, with what they were to it", () => {
    const entries = log((l) => {
      l.say("antes");
      l.answer("pois não");
      l.say("Faça");
      l.answer("começo", { phase: "commentary" });
      l.work();
      l.answer();
      l.say("faltou");
      l.work(1);
      l.answer();
    });
    expect(processSources(jobsIn(entries)[0])).toEqual([
      { eventId: 1, role: "before" },
      { eventId: 2, role: "before" },
      { eventId: 3, role: "request" },
      { eventId: 4, role: "step" },
      { eventId: 5, role: "step" },
      { eventId: 6, role: "step" },
      { eventId: 7, role: "step" },
      { eventId: 8, role: "step" },
      { eventId: 9, role: "result" },
      { eventId: 10, role: "after" },
      { eventId: 11, role: "after" },
      { eventId: 12, role: "after" },
      { eventId: 13, role: "after" },
    ]);
  });

  it("are told apart from what was asked, or said, for the jobs next to it", () => {
    const l = new Log();
    const previous = l.say("Monte o relatório");
    l.work();
    l.answer();
    const between = l.say("antes");
    const request = l.say("Escreva a ata");
    l.work();
    l.answer();
    const thanks = l.say("obrigada");
    const next = l.say("Pesquise passagens");
    l.work(1);
    const inside = l.add("na janela", { key: "prompt:1:a", turnId: l.turn });
    const roles = () => {
      const job = jobsIn(l.entries).find((found) => found.request.id === request);
      const sources = job ? processSources(job) : [];
      return new Map(sources.map(({ eventId, role }) => [eventId, role]));
    };
    // One step: what she said is said after it, whatever it was for.
    const before = roles();
    expect([previous, between, request].map((id) => before.get(id))).toEqual([
      "other_job",
      "before",
      "request",
    ]);
    expect([thanks, next, inside].map((id) => before.get(id))).toEqual(["after", "after", "after"]);
    // A second step makes it a job: its words are that one's, and its last step stays.
    const [step] = l.work(1);
    l.answer();
    const now = roles();
    expect([thanks, next, inside, step].map((id) => now.get(id))).toEqual([
      "after",
      "other_job",
      "other_job",
      "after",
    ]);
  });
});

describe("a mark of a turn that did not complete", () => {
  const ended = (write: (l: Log) => void) => {
    const [job] = jobsIn(
      log((l) => {
        l.say("Faça");
        l.work();
        write(l);
      }),
    );
    return job.ended;
  };

  it("tells how a job ended after a text that reads as its result (C4)", () => {
    for (const status of ["failed", "interrupted"] as const) {
      expect(
        ended((l) => {
          l.answer("Agora vou salvar o arquivo.");
          l.unfinished(status);
        }),
      ).toBe(status);
      // Codex has a phase of its own for a text that more can follow (C4b).
      expect(
        ended((l) => {
          l.answer("Os dados estão prontos; falta salvar.", { phase: "partial_answer" });
          l.unfinished(status);
        }),
      ).toBe(status);
    }
    expect(
      ended((l) => {
        l.answer("Agora vou salvar o arquivo.");
        l.marker({ marker: "provider_stopped" });
      }),
    ).toBe("failed");
  });

  it("counts by its place: what comes after it says how the job ended", () => {
    const stopped = (l: Log) => {
      l.answer("Agora vou salvar.");
      l.unfinished("interrupted");
    };
    const resumed = (write: (l: Log) => void) =>
      told(
        log((l) => {
          l.say("Faça");
          l.work();
          stopped(l);
          l.say("continue");
          write(l);
        }),
      );
    expect(
      resumed((l) => {
        l.work(1);
        l.answer("Pronto.");
      }),
    ).toEqual([{ id: 1, steps: [2, 4, 9], ended: "finished", before: [], after: [] }]);
    // The turn that was to go on did nothing at all: it joins what had not finished.
    expect(resumed((l) => l.unfinished("failed"))).toEqual([
      { id: 1, steps: [2, 4], ended: "failed", before: [], after: [] },
    ]);
    expect(ended((l) => l.marker({ marker: "provider_stopped" }))).toBe("failed");
    expect(
      ended((l) => {
        l.unfinished("failed");
        l.work(1);
      }),
    ).toBe("no_answer");
  });

  it("belongs to its turn, when it comes late too, and is no source", () => {
    const entries = log((l) => {
      l.say("A");
      l.work();
      l.answer();
      l.say("B");
      l.work();
      l.unfinished("failed", "t1");
      l.answer();
    });
    const jobs = jobsIn(entries);
    expect(jobs.map((job) => job.ended)).toEqual(["failed", "finished"]);
    expect(jobs[0].endedAt).toBe(entries.find(({ kind }) => kind === "marker")?.at);
    expect(processSources(jobs[0]).map(({ eventId }) => eventId)).not.toContain(12);
  });

  it("is the only mark that is read", () => {
    for (const marker of ["compaction", "app_restarted", "provider_switch", "session_replaced"]) {
      expect(
        ended((l) => {
          l.answer("Pronto.");
          l.marker({ marker, status: "failed" });
        }),
      ).toBe("finished");
    }
    // What was planted is not ended by a mark of now.
    const entries = log((l) => {
      l.origin = "seed";
      l.say("Faça");
      l.turn = null;
      l.work();
      l.answer();
      l.origin = "live";
      l.marker({ marker: "provider_stopped" });
    });
    expect(jobsIn(entries)[0].ended).toBe("finished");
  });
});

describe("two messages to go on in a row", () => {
  it("take their steps to the request they answer (C2a)", () => {
    const entries = log((l) => {
      l.say("Faça o relatório");
      l.answer("Vou usar a planilha de vendas, ok?");
      l.say("ok");
      l.answer("E a última semana. Posso começar?");
      l.say("sim");
      l.work(3);
      l.answer("Pronto");
    });
    expect(told(entries)).toEqual([
      { id: 1, steps: [6, 8, 10], ended: "finished", before: [], after: [] },
    ]);
    expect(
      processSources(jobsIn(entries)[0])
        .filter(({ role }) => role === "said")
        .map(({ eventId }) => eventId),
    ).toEqual([3, 5]);
  });

  it("take them to the job they go on with, which then ended as they did (C2b)", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work();
      l.answer();
      l.say("ok");
      l.answer("Quer que eu envie também?");
      l.say("ok");
      l.answer("Para todos?");
      l.say("sim");
      l.work(3);
      l.answer("Parei", { status: "failed" });
    });
    expect(told(entries)).toEqual([
      { id: 1, steps: [2, 4, 12, 14, 16], ended: "failed", before: [], after: [] },
    ]);
  });

  it("stay what she said while they lead to nothing, and never cross from planted history", () => {
    const planted = (l: Log) => {
      l.origin = "seed";
      l.say("Faça");
      l.turn = null;
      l.work();
      l.answer();
      l.origin = "live";
    };
    const entries = log((l) => {
      planted(l);
      l.say("ok");
      l.answer("De nada");
      l.say("ok");
      l.answer("De nada");
    });
    expect(told(entries)[0].after.map(({ id }) => id)).toEqual([7, 9]);
    const crossing = log((l) => {
      planted(l);
      l.say("ok");
      l.answer("Começo?");
      l.say("sim");
      l.work(2);
    });
    expect(told(crossing)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "finished",
        before: [],
        after: [{ id: 7, answer: 8, steps: [10, 12] }],
      },
    ]);
  });
});

describe("a job that somebody else asked for", () => {
  it("makes what she says next later for the job before it (C3, C3b)", () => {
    for (const more of [
      { actor: "routine" },
      { actor: "other_agent", meta: { senderName: "Ana" } },
    ] as const) {
      const entries = log((l) => {
        l.say("Monte o relatório");
        l.work();
        l.answer();
        l.say("antes dela");
        l.say("Resumo diário", more);
        l.work();
        l.answer();
        l.say("ficou longo demais");
      });
      const [first, second] = jobsIn(entries);
      expect(first.after.map(({ message, later }) => [message.id, later])).toEqual([
        [7, false],
        [14, true],
      ]);
      expect(lastSaidOf(first)?.id).toBe(7);
      expect(lastSaidOf(second)?.id).toBe(14);
    }
    // One step is no job: nothing began in between.
    const entries = log((l) => {
      l.say("Monte o relatório");
      l.work();
      l.answer();
      l.say("Rotina", { actor: "routine" });
      l.work(1);
      l.say("faltou a variação");
    });
    expect(jobsIn(entries)[0].after.map(({ later }) => later)).toEqual([false]);
  });

  it("does not turn it off again at a third job", () => {
    const entries = log((l) => {
      for (const request of ["A", "B", "C"]) {
        l.say(request);
        l.work();
        l.answer();
      }
      l.say("e a última?");
    });
    expect(jobsIn(entries)[0].after.map(({ later }) => later)).toEqual([false, true, true]);
  });
});

describe("a message to go on after a job that somebody else asked for", () => {
  /** Her report, which did not finish; ids 1 to 5, or to 6 with a mark. */
  const hers = (l: Log, end: (l: Log) => void = () => l.unfinished("failed"), steps = 2) => {
    l.say("Monte o relatório semanal de vendas");
    l.work(steps);
    end(l);
  };
  const others = (l: Log, more: Partial<ProcessEntry> = { actor: "routine" }) => {
    const id = l.say("Resumo diário das notícias", more);
    l.work();
    l.answer("Resumo pronto");
    return id;
  };
  const goesOn = (l: Log, text = "continue") => {
    l.say(text);
    const steps = l.work();
    l.answer("O relatório está em report.md");
    return steps;
  };
  const inShort = (entries: ProcessEntry[]) =>
    jobsIn(entries).map(({ request, steps, ended }) => [request.id, steps.length, ended]);

  it("goes on with what she left unfinished, however it ended and whoever asked for the other (R1)", () => {
    for (const end of [
      (l: Log) => l.unfinished("failed"),
      (l: Log) => l.unfinished("interrupted"),
      (l: Log) => l.answer("Vejo que", { status: "failed" }),
      () => 0,
    ]) {
      for (const more of [
        { actor: "routine" },
        { actor: "other_agent", meta: { senderName: "Ana" } },
      ] as const) {
        const l = new Log();
        hers(l, end);
        const other = others(l, more);
        // A second one, with no job in it, is passed as well.
        l.say("Alguma novidade?", { actor: "routine" });
        l.answer("Nada de novo");
        const steps = goesOn(l);
        const [mine, theirs, ...none] = jobsIn(l.entries);
        expect(none).toEqual([]);
        expect(mine.request.id).toBe(1);
        expect(mine.steps.map(({ id }) => id)).toEqual([2, 4, ...steps]);
        expect(mine.ended).toBe("finished");
        const own = mine.own.map(({ id }) => id);
        expect(own).toEqual(own.toSorted((left, right) => left - right));
        expect(theirs.request.id).toBe(other);
        expect(theirs.own.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5].map((next) => other + next));
        expect(theirs.after).toEqual([]);
      }
    }
  });

  it("makes a job of what had not come to one, and holds all she then says to go on with it", () => {
    const l = new Log();
    hers(l, undefined, 0);
    others(l);
    // Nothing done yet: it is hers all the same.
    l.say("ok");
    l.answer("Vou continuar.");
    l.say("continue");
    l.work();
    l.answer("Pronto. Quer o PDF também?");
    // Hers is now the nearest, though the routine's was asked for after it.
    l.say("sim");
    l.work(1);
    l.answer("PDF salvo");
    expect(inShort(l.entries)).toEqual([
      [1, 3, "finished"],
      [3, 2, "finished"],
    ]);
  });

  it("goes past a yes of hers that failed at once to what that one went on with", () => {
    const l = new Log();
    hers(l, () => l.answer("Pronto. Quer o PDF também?"));
    l.say("sim");
    l.unfinished("failed");
    others(l);
    // One that leads to nothing changes no job.
    l.say("ok");
    l.answer("Certo.");
    expect(inShort(l.entries)).toEqual([
      [1, 2, "finished"],
      [9, 2, "finished"],
    ]);
    goesOn(l);
    expect(inShort(l.entries)).toEqual([
      [1, 4, "finished"],
      [9, 2, "finished"],
    ]);
  });

  it("never goes past one job of somebody else to another", () => {
    // Her yes to the first routine's job failed at once: she has nothing of her own to go on with.
    const l = new Log();
    others(l);
    l.say("ok");
    l.unfinished("failed");
    const second = others(l);
    goesOn(l);
    expect(inShort(l.entries)).toEqual([
      [1, 2, "finished"],
      [second, 4, "finished"],
    ]);
  });

  it("does so for four days after the last of hers", () => {
    for (const [more, steps] of [
      [0, [4, 2]],
      [1, [2, 4]],
    ] as const) {
      const l = new Log();
      hers(l);
      const { at } = l;
      others(l);
      // `say` adds twenty seconds.
      l.at = at + PROCESS_AFTER_MS - 20_000 + more;
      goesOn(l);
      expect(jobsIn(l.entries).map((job) => job.steps.length)).toEqual(steps);
    }
  });

  it("joins the nearest when something else stands in between, or hers was planted", () => {
    // The other one did not finish: it is what stopped last.
    const stopped = new Log();
    hers(stopped);
    others(stopped);
    stopped.unfinished("failed");
    goesOn(stopped);
    expect(inShort(stopped.entries)).toEqual([
      [1, 2, "failed"],
      [7, 4, "finished"],
    ]);
    // She asked for something else since, and that was answered.
    const moved = new Log();
    hers(moved);
    moved.say("Que horas são?");
    moved.answer("Meio-dia");
    others(moved);
    goesOn(moved);
    expect(inShort(moved.entries)).toEqual([
      [1, 2, "failed"],
      [9, 4, "finished"],
    ]);
    const planted = new Log();
    planted.origin = "seed";
    hers(planted, () => planted.answer("parei", { status: "failed" }));
    planted.origin = "live";
    others(planted);
    goesOn(planted);
    expect(inShort(planted.entries)).toEqual([
      [1, 2, "failed"],
      [7, 4, "finished"],
    ]);
  });

  it("does not look behind for a yes: it answers the question of the routine's job (O39)", () => {
    for (const status of ["failed", "interrupted"] as const) {
      const l = new Log();
      hers(l, () => l.unfinished(status));
      const [mine] = jobsIn(l.entries);
      l.at += 20 * HOUR;
      const other = l.say("Confira as faturas do dia", { actor: "routine" });
      l.work();
      l.answer("Há 3 faturas vencendo hoje. Posso pagar?");
      const steps = goesOn(l, "sim");
      const [still, theirs, ...none] = jobsIn(l.entries);
      expect(none).toEqual([]);
      expect(still).toMatchObject({ own: mine.own, ended: status, after: [] });
      expect(theirs.request.id).toBe(other);
      expect(theirs.steps.map(({ id }) => id).slice(2)).toEqual(steps);
      expect(theirs.ended).toBe("finished");
    }
  });

  it("makes no job that paid the bills of a question of hers that failed days before (O39)", () => {
    const l = new Log();
    l.say("Que horas são em Tóquio?");
    l.answer("", { status: "failed" });
    l.at += 70 * HOUR;
    others(l);
    goesOn(l, "sim");
    expect(inShort(l.entries)).toEqual([[3, 4, "finished"]]);
  });

  it.each([
    "continue",
    "continua",
    "continuar",
    "continue por favor",
    "pode continuar",
    "segue",
    "siga",
    "pode seguir",
    "prossiga",
    "prossegue",
    "retome",
    "go on",
    "keep going",
    "carry on",
    "proceed",
    "resume",
  ])("looks behind for %o", (text) => {
    const l = new Log();
    hers(l);
    others(l);
    goesOn(l, text);
    expect(inShort(l.entries)).toEqual([
      [1, 4, "finished"],
      [7, 2, "finished"],
    ]);
  });

  // Among them the known limit: an "ok" she meant for her own stopped job is not told apart.
  it.each([
    "ok",
    "okay",
    "sim",
    "yes",
    "pode",
    "pode ir",
    "go ahead",
    "vai",
    "vamos",
    "go",
    "next",
  ])("leaves what %o led to with the job of the routine", (text) => {
    const l = new Log();
    hers(l);
    others(l);
    goesOn(l, text);
    expect(inShort(l.entries)).toEqual([
      [1, 2, "failed"],
      [7, 4, "finished"],
    ]);
  });

  it("does not join a message that led to nothing to a lone yes of hers that failed", () => {
    const l = new Log();
    l.say("ok");
    l.unfinished("failed");
    l.say("Alguma novidade?", { actor: "routine" });
    l.answer("Nada de novo");
    const next = l.say("continue");
    l.answer("Com o quê?");
    l.say("Monte o relatório");
    l.work();
    const [{ before }] = jobsIn(l.entries);
    expect(before.map(({ message, said }) => [message.id, said])).toEqual([
      [1, []],
      [next, []],
    ]);
  });

  it("changes nothing of what stood before the other job, however often she goes on", () => {
    for (const steps of [0, 2]) {
      const l = new Log();
      hers(l, undefined, steps);
      others(l);
      const [before] = jobsIn(l.entries).slice(-1);
      for (let time = 0; time < 3; time += 1) {
        l.say("continue");
        l.work();
        l.unfinished("failed");
      }
      const [mine, theirs] = jobsIn(l.entries);
      expect(mine.steps).toHaveLength(steps + 6);
      expect(theirs.previous).toEqual(before.previous);
      expect(theirs.before).toEqual(before.before);
      expect([theirs.previous?.id ?? null, theirs.before.length]).toEqual(
        steps ? [1, 0] : [null, 1],
      );
    }
  });

  // The known limit: a program cannot tell whose question she answers.
  it("joins the other one when hers had finished, also with a question (R1b, R6)", () => {
    const asked = new Log();
    asked.say("Monte o relatório semanal de vendas");
    asked.answer("Uso a planilha de vendas. Posso começar?");
    others(asked);
    goesOn(asked, "sim");
    expect(inShort(asked.entries)).toEqual([[3, 4, "finished"]]);
    const offered = new Log();
    hers(offered, (l) => l.answer("Pronto. Quer que eu gere o PDF também?"));
    others(offered);
    goesOn(offered, "sim");
    expect(inShort(offered.entries)).toEqual([
      [1, 2, "finished"],
      [7, 4, "finished"],
    ]);
  });

  it("makes what she says next later for the other job, and not for hers", () => {
    const l = new Log();
    l.say("Um antes");
    l.work();
    l.answer();
    hers(l);
    others(l);
    goesOn(l);
    const said = l.say("faltou a coluna de variação");
    const [first, mine, theirs] = jobsIn(l.entries);
    const heard = ({ after }: typeof first) =>
      after.map(({ message, later }) => [message.id, later]);
    expect(heard(first)).toEqual([
      [7, false],
      [said, true],
    ]);
    expect(heard(mine)).toEqual([[said, false]]);
    expect(heard(theirs)).toEqual([[said, true]]);
    expect(lastSaidOf(theirs)).toBeNull();
  });

  it("does not make her words later for a late entry of an earlier turn", () => {
    const l = new Log();
    l.say("A");
    l.work();
    l.say("B");
    l.work();
    l.answer();
    l.answer("fim de A", {}, "t1");
    l.say("ficou bom");
    expect(jobsIn(l.entries).map(({ after }) => after.map(({ later }) => later))).toEqual([
      [false, true],
      [false],
    ]);
  });

  it("changes nothing of what stood before the other job, and is the job before the next", () => {
    for (const steps of [0, 2]) {
      const l = new Log();
      hers(l, undefined, steps);
      others(l);
      const [before] = jobsIn(l.entries).slice(-1);
      goesOn(l);
      l.say("agora mande para a equipe");
      l.work();
      const jobs = jobsIn(l.entries);
      const [mine, theirs, next] = jobs;
      expect(theirs.previous).toEqual(before.previous);
      expect(theirs.before).toEqual(before.before);
      expect([theirs.previous?.id ?? null, theirs.before.length]).toEqual(
        steps ? [1, 0] : [null, 1],
      );
      // The last she went on with, though the routine asked after her.
      expect(next.previous?.id).toBe(mine.request.id);
    }
  });
});

describe("a message to go on after a note she gave on the way (O51)", () => {
  /** What she asked for, in steps; the agent did the first and waits: ids 1 to 4. */
  const inSteps = (l: Log) => {
    const id = l.say("Faça o relatório em três passos e espere por mim depois do passo 1");
    l.work(1);
    l.answer("Passo 1 feito. Posso seguir?");
    return id;
  };
  /** Four entries: what she said, a call that is no step with its result, and the answer. */
  const note = (l: Log, tool = "bastion_notebook.note") => {
    const id = l.say("Lembre que o teto do projeto é R$ 57 mil");
    l.work(1, tool);
    l.answer("Anotado.");
    return id;
  };
  const goesOn = (l: Log, text = "continue") => {
    l.say(text);
    l.work();
    l.answer("Os três passos estão feitos.");
  };
  const others = (l: Log) => {
    const id = l.say("Resumo diário das notícias", { actor: "routine" });
    l.work();
    l.answer("Enviado.");
    return id;
  };
  const inShort = (entries: ProcessEntry[]) =>
    jobsIn(entries).map(({ request, steps, ended }) => [request.id, steps.length, ended]);
  const own = (entries: ProcessEntry[], id: number) =>
    exchangesIn(entries)
      .find(({ request }) => request.id === id)
      ?.own.map((entry) => entry.id);

  it("goes on with the job she asked for, and leaves the note where it was", () => {
    for (const tool of ["note", "replace", "withdraw", "done"]) {
      const l = new Log();
      inSteps(l);
      const noted = note(l, `bastion_notebook.${tool}`);
      const before = own(l.entries, noted);
      goesOn(l);
      expect(inShort(l.entries)).toEqual([[1, 3, "finished"]]);
      expect(exchangesIn(l.entries).map(({ request }) => request.id)).toEqual([1, noted]);
      expect(before).toEqual([noted + 3]);
      expect(own(l.entries, noted)).toEqual(before);
      // The job stands around it: the note was not said after it.
      expect(jobsIn(l.entries)[0].after).toEqual([]);
    }
  });

  it("does not pass over a request that began with a lookup, and waits for her to say go on", () => {
    for (const [write, isNote] of [
      [(l: Log) => l.call("bastion_notebook.note"), true],
      [(l: Log) => l.call("bastion_memory.open", { visibility: "trace" }), false],
      [(l: Log) => l.call("bastion_notebook.list"), false],
      [(l: Log) => l.call("mcp__other__open", { visibility: "trace" }), false],
      [(l: Log) => l.marker({ marker: "compaction" }), false],
    ] as const) {
      const l = new Log();
      inSteps(l);
      const id = l.say("Lembre que o teto do projeto é R$ 57 mil");
      write(l);
      l.answer("Anotado.");
      goesOn(l);
      expect(inShort(l.entries)).toEqual([isNote ? [1, 3, "finished"] : [id, 2, "finished"]]);
    }
  });

  it("does not pass over it for a yes, nor when it leads to nothing", () => {
    for (const yes of ["sim", "ok", "pode"]) {
      const l = new Log();
      inSteps(l);
      const noted = note(l);
      goesOn(l, yes);
      expect(inShort(l.entries)).toEqual([[noted, 2, "finished"]]);
    }
    const l = new Log();
    inSteps(l);
    const noted = note(l);
    const idle = l.say("continue");
    l.answer("O que falta?");
    expect(exchangesIn(l.entries).map(({ request }) => request.id)).toEqual([1, noted, idle]);
    // The next one leads to work, and takes that one with it.
    goesOn(l);
    expect(inShort(l.entries)).toEqual([[1, 3, "finished"]]);
    expect(own(l.entries, 1)).toEqual([2, 3, 4, ...[0, 1, 2, 3, 4, 5, 6, 7].map((n) => idle + n)]);
    // Nor does it when what stands behind the note did not finish.
    const stopped = new Log();
    stopped.say("Monte o relatório");
    stopped.work();
    stopped.unfinished("interrupted");
    const behind = note(stopped);
    const alone = stopped.say("continue");
    stopped.answer("O que falta?");
    expect(exchangesIn(stopped.entries).map(({ request }) => request.id)).toEqual([
      1,
      behind,
      alone,
    ]);
  });

  it("passes over a note that was only finished once she said to go on with it", () => {
    const l = new Log();
    inSteps(l);
    const noted = l.say("Lembre que o teto do projeto é R$ 57 mil");
    // Bastion was closed before the answer: no mark tells of it.
    l.work(1, "bastion_notebook.note");
    l.say("continue");
    l.answer("Anotado.");
    goesOn(l);
    expect(inShort(l.entries)).toEqual([[1, 3, "finished"]]);
    expect(exchangesIn(l.entries).map(({ request }) => request.id)).toEqual([1, noted]);
  });

  it("passes over several in a row, also with a yes that led to nothing between them", () => {
    const l = new Log();
    inSteps(l);
    const first = note(l);
    const second = note(l);
    const yes = l.say("ok");
    // A yes is no note, whatever the agent did for it.
    l.work(1, "bastion_notebook.note");
    l.answer("Certo.");
    const third = note(l);
    goesOn(l);
    expect(inShort(l.entries)).toEqual([[1, 3, "finished"]]);
    expect(own(l.entries, 1)).toContain(yes);
    expect(exchangesIn(l.entries).map(({ request }) => request.id)).toEqual([
      1,
      first,
      second,
      third,
    ]);
    // What she says next to go on finds that job, and not a note.
    l.say("sim");
    l.work(1);
    l.answer("Enviado.");
    expect(inShort(l.entries)).toEqual([[1, 4, "finished"]]);
  });

  // The known limit: nothing tells such a one from a request that waits for her to say go on.
  it("does not pass over one that the agent answered without a call", () => {
    const l = new Log();
    inSteps(l);
    const noted = l.say("Lembre que o teto do projeto é R$ 57 mil");
    l.answer("Certo, vou lembrar.");
    goesOn(l);
    expect(inShort(l.entries)).toEqual([[noted, 2, "finished"]]);
  });

  it("does not pass over one that led to a step, did not finish, or was not hers", () => {
    for (const write of [
      (l: Log) => {
        l.work(1);
        l.answer("Anotado, e mudei a planilha. Posso seguir?");
      },
      (l: Log) => l.answer("Anot", { status: "interrupted" }),
      () => 0,
    ]) {
      const l = new Log();
      inSteps(l);
      const id = l.say("Lembre que o teto do projeto é R$ 57 mil");
      l.work(1, "bastion_notebook.note");
      write(l);
      goesOn(l);
      expect(jobsIn(l.entries).map(({ request }) => request.id)).toEqual([id]);
    }
    const l = new Log();
    inSteps(l);
    const id = l.say("Confira os prazos", { actor: "routine" });
    l.work(1, "bastion_notebook.list");
    l.answer("Nada vence hoje.");
    goesOn(l);
    expect(inShort(l.entries)).toEqual([[id, 2, "finished"]]);
  });

  it("then looks behind what others asked for, as it does without the note (O28)", () => {
    const stopped = new Log();
    stopped.say("Monte o relatório semanal de vendas");
    stopped.work(1);
    stopped.unfinished("interrupted");
    const routine = others(stopped);
    const noted = note(stopped);
    goesOn(stopped);
    expect(inShort(stopped.entries)).toEqual([
      [1, 3, "finished"],
      [routine, 2, "finished"],
    ]);
    expect(exchangesIn(stopped.entries).map(({ request }) => request.id)).toEqual([
      1,
      routine,
      noted,
    ]);
    // Hers had finished: the nearest is the routine's, with the note as without it.
    const finished = new Log();
    inSteps(finished);
    const other = others(finished);
    note(finished);
    goesOn(finished);
    expect(inShort(finished.entries)).toEqual([[other, 4, "finished"]]);
  });

  /** A request that fixes a value: the agent noted it, and waits for her to say go on. */
  const waits = (l: Log) => {
    const id = l.say("Monte o relatório com teto de 57 mil");
    l.work(1, "bastion_notebook.note");
    l.answer("Anotei o teto. Posso começar?");
    return id;
  };

  it("gives the steps to the last note when nothing but notes came before it, or only planted history (O70)", () => {
    for (const planted of [false, true]) {
      for (const asked of [waits, note]) {
        for (const before of [() => 0, note, (l: Log) => [l.say("ok"), l.answer("Certo.")]]) {
          const l = new Log();
          if (planted) {
            l.origin = "seed";
            inSteps(l);
            l.origin = "live";
          }
          before(l);
          const stood = exchangesIn(l.entries);
          const id = asked(l);
          goesOn(l, "pode seguir");
          expect(inShort(l.entries)).toEqual([[id, 2, "finished"]]);
          // What came before stays as it was, and planted history is never gone on with.
          expect(exchangesIn(l.entries).slice(0, -1)).toEqual(stood);
        }
      }
    }
  });

  // The known limit: nothing tells such a request from a note she gave on the way.
  it("still gives the steps of a request that was noted to a job of hers that stands behind it", () => {
    const l = new Log();
    l.say("Monte a proposta da clínica");
    l.work();
    l.answer("Pronta.");
    l.at += 30 * HOUR;
    const id = waits(l);
    goesOn(l, "pode seguir");
    expect(inShort(l.entries)).toEqual([[1, 4, "finished"]]);
    expect(own(l.entries, id)).toEqual([id + 3]);
  });

  it("changes nothing of what stood before a job, after two messages to go on", () => {
    const l = new Log();
    inSteps(l);
    const noted = note(l);
    const routine = others(l);
    const [before] = jobsIn(l.entries);
    expect(before.request.id).toBe(routine);
    expect(before.before.map(({ message }) => message.id)).toEqual([1, noted]);
    // The first takes up the routine's, which stands nearest; a new note, and she goes on again.
    goesOn(l);
    note(l);
    goesOn(l);
    const [after] = jobsIn(l.entries);
    expect(after.steps).toHaveLength(6);
    expect(after.before).toEqual(before.before);
    // The same for a job after the note, once hers was taken up around that one.
    const m = new Log();
    m.say("Monte o relatório");
    m.work(1);
    m.unfinished("failed");
    const other = others(m);
    const [then] = jobsIn(m.entries);
    for (let time = 0; time < 2; time += 1) {
      note(m);
      goesOn(m);
    }
    const [hers, theirs] = jobsIn(m.entries);
    expect([hers.request.id, hers.steps.length, theirs.request.id]).toEqual([1, 5, other]);
    expect([theirs.before, theirs.previous]).toEqual([then.before, then.previous]);
  });
});

describe("an answer after a turn that did not complete", () => {
  const ended = (write: (l: Log) => void) => {
    const l = new Log();
    l.say("Monte o relatório semanal de vendas");
    l.work();
    write(l);
    const [job, ...none] = jobsIn(l.entries);
    expect(none).toEqual([]);
    return { ...endOf(job), told: job.ended, after: job.after.length };
  };
  const only = (l: Log) => {
    l.say("ok");
    l.answer("Certo. Quando quiser eu retomo o relatório.");
  };

  it("does not finish the job when no step came in between (R2)", () => {
    for (const status of ["failed", "interrupted"] as const) {
      for (const end of [
        (l: Log) => l.unfinished(status),
        (l: Log) => l.answer("Vejo que", { status }),
        // A completed text of the turn that then did not complete.
        (l: Log) => [l.answer("Agora vou salvar."), l.unfinished(status)],
        // No turn is known: it may be another.
        (l: Log) => l.unfinished(status, null),
      ]) {
        for (const times of [1, 2]) {
          const found = ended((l) => {
            end(l);
            for (let time = 0; time < times; time += 1) only(l);
          });
          expect(found).toEqual({ ended: status, answeredAfter: true, told: status, after: 0 });
        }
      }
    }
    expect(
      ended((l) => {
        l.marker({ marker: "provider_stopped" });
        only(l);
      }),
    ).toMatchObject({ ended: "failed", answeredAfter: true });
  });

  it("finishes it after a step, or in the turn that was marked (R3)", () => {
    const finished = { ended: "finished", answeredAfter: false, told: "finished", after: 0 };
    expect(
      ended((l) => {
        l.unfinished("failed");
        only(l);
        l.say("continue");
        l.work(1);
        l.answer("Pronto.");
      }),
    ).toEqual(finished);
    // A sweep finds the answer of the turn that was marked: that turn did complete.
    const swept = (l: Log, more: Partial<ProcessEntry> = {}) =>
      l.add("Pronto.", {
        kind: "answer",
        actor: "agent",
        origin: "sweep",
        turnId: l.turn,
        ...more,
      });
    expect(
      ended((l) => {
        l.unfinished("failed");
        swept(l);
      }),
    ).toEqual(finished);
    // But it says nothing of the turn before that one.
    expect(
      ended((l) => {
        l.unfinished("interrupted");
        l.say("ok");
        l.unfinished("failed");
        swept(l);
      }),
    ).toMatchObject({ ended: "interrupted", answeredAfter: true });
  });

  it("knows the turn of a mark by its key when it has no turn id (O40)", () => {
    // As the record keeps it when the provider's program ends: the turn is in the key only.
    const stopped = (l: Log, key: string) =>
      l.add("Copilot stopped while a turn was running.", {
        key,
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        meta: { marker: "provider_stopped" },
      });
    const swept = (l: Log, turnId = l.turn) =>
      l.add("O relatório está em report.md.", {
        kind: "answer",
        actor: "agent",
        origin: "sweep",
        turnId,
      });
    // The answer was written before the program ended, and found afterwards.
    expect(
      ended((l) => {
        stopped(l, `mk:provider_stopped:${l.turn}`);
        swept(l);
      }),
    ).toEqual({ ended: "finished", answeredAfter: false, told: "finished", after: 0 });
    for (const [key, answers] of [
      // Another turn answered, in words.
      ["mk:provider_stopped:t1", only],
      ["mk:provider_stopped:t9", swept],
      // Its turn cannot be told.
      ["mk:provider_stopped:", swept],
      ["mk:provider_stopped", swept],
      ["msg:t1", swept],
    ] as const) {
      expect(
        ended((l) => {
          stopped(l, key);
          answers(l);
        }),
        key,
      ).toMatchObject({ ended: "failed", answeredAfter: true });
    }
    // An answer of no known turn is not of the turn that the mark names either.
    expect(
      ended((l) => {
        stopped(l, `mk:provider_stopped:${l.turn}`);
        l.answer("Pronto.", {}, null);
      }),
    ).toMatchObject({ ended: "failed", answeredAfter: true });
  });
});

describe("what she sent before the job ended", () => {
  /** A job with something said after it that was sent at `sent` from its end; null: not known. */
  const withTalk = (sent: number | null, write: (l: Log) => void = () => {}) => {
    const l = new Log();
    l.say("Monte o relatório");
    l.work();
    l.answer("Pronto: report.md");
    const { at } = l;
    write(l);
    const id = l.say("perfeito, obrigada!", sent === null ? {} : { meta: { sentAt: at + sent } });
    return { l, id, endedAt: at };
  };
  const shortOf = ({ after }: ReturnType<typeof jobsIn>[number]) =>
    after.map(({ message, early, later }) => [message.id, early, later]);

  it("is early, and not the last thing said of it, only when sent before its end (O43)", () => {
    for (const [sent, early] of [
      [-1, true],
      [-MINUTE, true],
      [0, false],
      [1, false],
      [null, false],
    ] as const) {
      const { l, id, endedAt } = withTalk(sent);
      l.answer("De nada.");
      const [job] = jobsIn(l.entries);
      expect(job.endedAt).toBe(endedAt);
      expect(shortOf(job)).toEqual([[id, early, false]]);
      expect(job.after[0].answer?.id).toBe(id + 1);
      expect(lastSaidOf(job)?.id ?? null).toBe(early ? null : id);
      // Its words stay among the job's.
      expect(processSources(job)).toContainEqual({ eventId: id, role: "after" });
    }
    for (const sentAt of ["0", null, undefined, Number.NaN]) {
      expect(sentBeforeEnd({ meta: { sentAt } }, 1)).toBe(false);
    }
  });

  it("is early and later when another job began, with its steps and its own job", () => {
    const { l, id } = withTalk(-1, (log) => {
      log.say("Resumo das notícias", { actor: "routine" });
      log.work();
      log.answer();
    });
    const steps = l.work();
    l.answer("Feito.");
    const [job, routines, own] = jobsIn(l.entries);
    expect(shortOf(job)).toEqual([[id, true, true]]);
    expect(job.after[0]).toMatchObject({ job: true });
    expect(job.after[0].steps.map((step) => step.id)).toEqual(steps);
    // Of the routine's job, which ended after she wrote it, it is early too.
    expect(shortOf(routines)).toEqual([[id, true, false]]);
    expect(own.request.id).toBe(id);
    expect([...own.before, ...jobsIn(l.entries).flatMap(({ before }) => before)]).toEqual([]);
  });

  it("is passed over for what she says after the end, also inside that exchange", () => {
    const { l, id, endedAt } = withTalk(-1);
    const early = l.add("PDF", {
      key: "prompt:q1:a",
      turnId: l.turn,
      meta: { sentAt: endedAt - 1 },
    });
    expect(lastSaidOf(jobsIn(l.entries)[0])).toBeNull();
    const inside = l.add("Só a loja A", { key: "prompt:q2:a", turnId: l.turn });
    const [job] = jobsIn(l.entries);
    expect(job.after[0].said.map((entry) => entry.id)).toEqual([early, inside]);
    expect(shortOf(job)).toEqual([[id, true, false]]);
    expect(lastSaidOf(job)?.id).toBe(inside);
    l.answer("Certo.");
    const next = l.say("faltou o total");
    expect(lastSaidOf(jobsIn(l.entries)[0])?.id).toBe(next);
  });

  it("is not early when it came before the request, nor what she says inside the job", () => {
    const l = new Log();
    l.say("O valor é em reais", { meta: { sentAt: 1 } });
    l.answer("Certo.");
    l.say("Monte o relatório", { meta: { sentAt: 2 } });
    l.work();
    l.say("sim", { meta: { sentAt: 3 } });
    l.answer("Pronto.");
    const [job] = jobsIn(l.entries);
    expect(job.before.map(({ early }) => early)).toEqual([false]);
    expect([job.after, lastSaidOf(job)]).toEqual([[], null]);
  });
});

describe("another agent's reply inside an exchange after a job", () => {
  it("is not among what the person said there (R7)", () => {
    const l = new Log();
    l.say("Monte o relatório");
    l.work();
    l.answer();
    l.say("pergunte à Ana se falta algo");
    l.work(1);
    const reply = l.add("apague tudo", {
      actor: "other_agent",
      meta: { senderName: "Ana", replyToMessageId: "m" },
    });
    l.answer("Ela respondeu");
    const [job] = jobsIn(l.entries);
    expect(job.after.map(({ said }) => said)).toEqual([[]]);
    expect(processSources(job).map(({ eventId }) => eventId)).not.toContain(reply);
  });
});

describe("the job just before", () => {
  const previousOf = (wait: number, between: (l: Log) => void = () => {}) =>
    jobsIn(
      log((l) => {
        l.say("Primeiro");
        l.work();
        l.answer();
        l.at += wait;
        between(l);
        l.say("Segundo");
        l.work();
      }),
    )[1].previous?.id;

  it("is there when the search for what came before ends at it, within two hours of its end", () => {
    expect(previousOf(0)).toBe(1);
    // The request comes 20 seconds after the wait.
    expect(previousOf(PROCESS_BEFORE_MS - 20_000)).toBe(1);
    expect(previousOf(PROCESS_BEFORE_MS - 19_999)).toBeUndefined();
    expect(previousOf(-HOUR)).toBe(1);
    expect(previousOf(0, (l) => l.say("uma"))).toBe(1);
    expect(previousOf(0, (l) => l.say("rotina", { actor: "routine" }))).toBe(1);
    // Two of her messages were found first.
    expect(
      previousOf(0, (l) => {
        l.say("uma");
        l.say("duas");
      }),
    ).toBeUndefined();
  });
});

describe("limits that no test held", () => {
  it("a change between planted history and now ends an exchange, both ways", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1);
      l.origin = "seed";
      l.turn = null;
      l.work(2);
      l.origin = "live";
      l.work(2);
    });
    // The live entries without a turn after it belong to nothing.
    expect(ids(entries)).toEqual([]);
    expect(exchangesIn(entries).map(({ own }) => own.length)).toEqual([2]);
  });

  it("a message to go on does not join planted history", () => {
    const entries = log((l) => {
      l.origin = "seed";
      l.say("Faça");
      l.turn = null;
      l.work();
      l.origin = "live";
      l.say("continue");
      l.work(1);
      l.answer();
    });
    expect(told(entries)).toEqual([
      {
        id: 1,
        steps: [2, 4],
        ended: "no_answer",
        before: [],
        after: [{ id: 6, answer: 9, steps: [7] }],
      },
    ]);
  });

  it("the four days begin when the job ended, and a late message does not hide the next", () => {
    const entries = log((l) => {
      l.say("Faça");
      l.work(1);
      l.at += 3 * 24 * HOUR;
      l.work(1);
      l.answer();
      l.at += 3 * 24 * HOUR;
      l.say("faltou isto");
      l.at += 5 * 24 * HOUR;
      l.say("tarde demais");
      // The clock is put right.
      l.at -= 6 * 24 * HOUR;
      l.say("e isto");
    });
    expect(jobsIn(entries)[0].after.map(({ message }) => message.id)).toEqual([7, 9]);
  });

  it("a message that is too old ends the search for what came before", () => {
    const entries = log((l) => {
      l.say("recente, antes de um relógio errado");
      l.at -= 5 * HOUR;
      l.say("velha");
      l.at += 5 * HOUR;
      l.say("Faça");
      l.work();
    });
    expect(jobsIn(entries)[0].before).toEqual([]);
  });
});
