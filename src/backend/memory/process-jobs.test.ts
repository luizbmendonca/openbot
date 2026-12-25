// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  exchangesIn,
  isProcessStep,
  jobsIn,
  lastSaidOf,
  PROCESS_AFTER_MS,
  PROCESS_BEFORE_MS,
  type ProcessEntry,
  type ProcessTalk,
  processSources,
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
