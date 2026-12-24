// @vitest-environment node

import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { sectionFor, templatePrompt } from "../shared/agent-setup";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import {
  AGENT_SETUP_DRAFT_MARKER,
  CodexSetupDrafter,
  draftSetupPrompt,
  draftSetupQuestions,
  type OneShotRequest,
  parseSetupPrompt,
  parseSetupQuestions,
  promptRequest,
  questionsRequest,
} from "./agent-setup-drafter";

const IDENTITY = { name: "Revisor de contratos", purpose: "Revisa contratos de fornecedor" };
const MODEL = { model: "gpt-5.6-luna", effort: "medium" };
const questionsRequestText = () => questionsRequest(IDENTITY);

describe("parseSetupQuestions", () => {
  it("reads the first JSON object around fences and text, and clamps it", () => {
    const answer = [
      "Here you go:",
      "```json",
      JSON.stringify({
        questions: [
          {
            id: "scope",
            header: "Which contracts exactly, in many words",
            question: "Quais contratos?",
            options: ["Fornecedor", { label: "Cliente", description: "Vendas" }, 3, ""],
          },
          { id: "scope", header: "Tom", question: "Qual tom?", options: [] },
          { header: "", question: "  " },
          { question: "Formato?", options: ["a", "b", "c", "d", "e"] },
          { id: "extra", question: "Uma quarta pergunta?" },
        ],
      }),
      "```",
      "Anything else {not json}",
    ].join("\n");
    const questions = parseSetupQuestions(answer);
    expect(questions).toHaveLength(3);
    expect(questions[0]).toEqual({
      id: "scope",
      header: "Which contracts exactly, in many words",
      question: "Quais contratos?",
      isSecret: false,
      options: [
        { label: "Fornecedor", description: "" },
        { label: "Cliente", description: "Vendas" },
      ],
    });
    expect(questions[1]).toMatchObject({ id: "q2", header: "Tom", options: null });
    expect(questions[2]).toMatchObject({ id: "q3", header: "Question 3", question: "Formato?" });
    expect(questions[2]?.options).toHaveLength(4);
    expect(new Set(questions.map((question) => question.id)).size).toBe(3);
  });

  it("clamps long fields and accepts no questions", () => {
    const [question] = parseSetupQuestions(
      JSON.stringify({ questions: [{ header: "h".repeat(100), question: "q".repeat(500) }] }),
    );
    expect(question?.header.length).toBeLessThanOrEqual(40);
    expect(question?.question.length).toBeLessThanOrEqual(300);
    expect(parseSetupQuestions('{"questions":[]}')).toEqual([]);
  });

  it("keeps multiSelect only when it is true and there are options to pick", () => {
    const questions = parseSetupQuestions(
      JSON.stringify({
        questions: [
          {
            id: "emails",
            question: "O que fazer?",
            options: ["Arquivar", "Responder"],
            multiSelect: true,
          },
          { id: "tone", question: "Qual tom?", options: ["Formal", "Leve"], multiSelect: false },
          { id: "free", question: "Algo mais?", multiSelect: true },
          { id: "odd", question: "E isto?", options: ["a", "b"], multiSelect: "yes" },
        ],
      }),
    );
    expect(questions[0]).toMatchObject({ id: "emails", multiSelect: true });
    expect(questions.slice(1).map((question) => "multiSelect" in question)).toEqual([false, false]);
    expect(questionsRequestText()).toContain('"multiSelect": true');
  });

  it("rejects an answer without a questions list", () => {
    expect(() => parseSetupQuestions("I have no questions.")).toThrow();
    expect(() => parseSetupQuestions('{"prompt":"x"}')).toThrow();
  });
});

describe("parseSetupPrompt", () => {
  it("reads and clamps the prompt", () => {
    expect(parseSetupPrompt('Sure! {"prompt":"  Você é o revisor.  "}')).toBe("Você é o revisor.");
    const long = parseSetupPrompt(JSON.stringify({ prompt: "x".repeat(9000) }));
    expect(long).toHaveLength(AGENT_INSTRUCTIONS_MAX_LENGTH);
  });

  it("rejects an empty or missing prompt", () => {
    expect(() => parseSetupPrompt('{"prompt":"   "}')).toThrow();
    expect(() => parseSetupPrompt("no json")).toThrow();
  });
});

describe("templatePrompt", () => {
  it("writes the same sections as a drafted prompt, sorting answers by their question", () => {
    const questions = parseSetupQuestions(
      JSON.stringify({
        questions: [
          { id: "avoid", header: "Evitar", question: "O que nunca fazer?" },
          {
            id: "check",
            header: "Conferir",
            question: "O que sempre conferir?",
            options: ["Multa", "Prazo"],
            multiSelect: true,
          },
          { id: "tone", header: "Tom", question: "Qual tom?" },
        ],
      }),
    );
    const prompt = templatePrompt({
      ...IDENTITY,
      questions,
      answers: { avoid: ["Assinar"], check: ["Multa", "Prazo"], tone: [] },
    });
    expect(prompt.split("\n").filter((line) => line.startsWith("## "))).toEqual([
      "## Role",
      "## Always",
      "## Avoid",
    ]);
    expect(prompt).toContain("You are Revisor de contratos.");
    expect(prompt).toContain("## Always\n- O que sempre conferir? Multa, Prazo");
    expect(prompt).toContain("## Avoid\n- O que nunca fazer? Assinar");
    expect(prompt).not.toContain("Qual tom?");
    // With no answers, the Always and Avoid sections are left out.
    expect(templatePrompt(IDENTITY)).not.toMatch(/## (Always|Avoid)/);
  });

  it("keeps only the Role when nothing else was said, with no generic filler", () => {
    const prompt = templatePrompt(IDENTITY);
    expect(prompt.startsWith("## Role\nYou are Revisor de contratos.")).toBe(true);
    expect(prompt).not.toMatch(/## (How to work|Answer format)/);
    expect(prompt.split("\n").filter((line) => line.startsWith("## "))).toEqual(["## Role"]);
  });

  it("puts answers in How to work and Answer format only when a question supports them", () => {
    const prompt = templatePrompt({
      ...IDENTITY,
      questions: [
        {
          id: "q1",
          header: "Dúvidas",
          question: "O que fazer quando não souber?",
          isSecret: false,
          options: [],
        },
        {
          id: "q2",
          header: "Formato",
          question: "Como devo responder?",
          isSecret: false,
          options: [],
        },
      ],
      answers: { q1: ["Perguntar"], q2: ["Tópicos curtos"] },
    });
    expect(prompt).toContain("## How to work\n- O que fazer quando não souber? Perguntar");
    expect(prompt).toContain("## Answer format\n- Como devo responder? Tópicos curtos");
    expect(prompt).not.toMatch(/## (Always|Avoid)/);
  });
});

describe("sectionFor", () => {
  const place = (header: string, question: string) => sectionFor({ header, question });

  it('does not treat every "não" or "check" as Avoid or Always', () => {
    expect(place("Dúvidas", "O que fazer quando não souber?")).toBe("How to work");
    expect(place("Prazos", "Você não tem um prazo preferido?")).toBe("How to work");
    expect(place("Review", "What should I check in a contract?")).toBe("How to work");
  });

  it("places clear phrases", () => {
    expect(place("Limites", "O que você não deve fazer?")).toBe("Avoid");
    expect(place("Limites", "O que não fazer nas revisões?")).toBe("Avoid");
    expect(place("Rules", "What should I never do?")).toBe("Avoid");
    expect(place("Rules", "What must I not forget?")).toBe("Always");
    expect(place("Rules", "What must not happen?")).toBe("Avoid");
    expect(place("Checks", "What should I check every time?")).toBe("Always");
    expect(place("Regras", "O que verificar sempre?")).toBe("Always");
    expect(place("Length", "How long should answers be?")).toBe("Answer format");
  });

  it("lets the header decide before the question", () => {
    expect(place("Evitar", "O que sempre esquecem?")).toBe("Avoid");
    expect(place("Sempre", "O que nunca pode faltar?")).toBe("Always");
    expect(place("Tom", "O que nunca dizer?")).toBe("Avoid");
  });
});

describe("drafting with fallbacks", () => {
  it("asks for questions in the person's language with the drafting instructions", async () => {
    const requests: OneShotRequest[] = [];
    const questions = await draftSetupQuestions(
      async (request) => {
        requests.push(request);
        return '{"questions":[{"id":"q1","header":"Tom","question":"Qual tom?","options":[]}]}';
      },
      MODEL,
      IDENTITY,
    );
    expect(questions).toHaveLength(1);
    expect(requests[0]).toMatchObject({ model: "gpt-5.6-luna", effort: "medium" });
    expect(requests[0]?.system.startsWith(AGENT_SETUP_DRAFT_MARKER)).toBe(true);
    expect(requests[0]?.system).toContain("language the person used");
    expect(requests[0]?.prompt).toContain("Revisor de contratos");
  });

  it("gives no questions when the model fails, answers badly or times out", async () => {
    expect(
      await draftSetupQuestions(
        async () => {
          throw new Error("offline");
        },
        MODEL,
        IDENTITY,
      ),
    ).toEqual([]);
    expect(await draftSetupQuestions(async () => "not json", MODEL, IDENTITY)).toEqual([]);
    let signal: AbortSignal | null = null;
    const started = Date.now();
    expect(
      await draftSetupQuestions(
        (request) => {
          signal = request.signal;
          return new Promise(() => undefined);
        },
        MODEL,
        IDENTITY,
        30,
      ),
    ).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
  });

  it("sends the answers only in the drafting request and marks skipped ones", async () => {
    const questions = parseSetupQuestions(
      '{"questions":[{"id":"a","question":"Quais contratos?"},{"id":"b","question":"Qual tom?"}]}',
    );
    const text = promptRequest({ ...IDENTITY, questions, answers: { a: ["Fornecedor"], b: [] } });
    expect(text).toContain("Quais contratos? Fornecedor");
    expect(text).toContain("Qual tom? (skipped)");
    // Several answers to one question are joined.
    expect(
      promptRequest({ ...IDENTITY, questions, answers: { a: ["Fornecedor", "Cliente"] } }),
    ).toContain("Quais contratos? Fornecedor, Cliente");
    // The draft is written for the model: second person, short sections, the person's language.
    expect(text).toContain("second person");
    expect(text).toContain("Role, How to work, Always, Avoid, Answer format");
    expect(text).toContain("Leave out any section");
    expect(text).toContain("headings included, in the language the person used");
    expect(text).toContain("under 300 words");
    const drafted = await draftSetupPrompt(
      async () => '{"prompt":"Você revisa contratos."}',
      MODEL,
      {
        ...IDENTITY,
        questions,
        answers: { a: ["Fornecedor"] },
      },
    );
    expect(drafted).toEqual({ prompt: "Você revisa contratos.", fallback: false });
  });

  it("falls back to the template when the prompt cannot be drafted in time", async () => {
    const input = { ...IDENTITY, questions: [], answers: {} };
    expect(await draftSetupPrompt(async () => '{"questions":[]}', MODEL, input)).toEqual({
      prompt: templatePrompt(input),
      fallback: true,
    });
    expect(await draftSetupPrompt(() => new Promise(() => undefined), MODEL, input, 20)).toEqual({
      prompt: templatePrompt(input),
      fallback: true,
    });
  });
});

describe("CodexSetupDrafter", () => {
  it("runs one turn on an ephemeral, read-only thread with no tools", async () => {
    const client = new FakeCodex();
    const drafter = new CodexSetupDrafter({
      declaredServers: async () => ["github", "bad name"],
      cwd: "/tmp/shared",
    });
    client.onTurn = (threadId, turnId) => {
      for (const notification of [
        { method: "turn/started", params: { threadId, turn: { id: turnId } } },
        {
          method: "item/agentMessage/delta",
          params: { threadId, turnId, itemId: "m", delta: '{"prompt":' },
        },
        {
          method: "item/completed",
          params: {
            threadId,
            turnId,
            item: { id: "m", type: "agentMessage", text: '{"prompt":"Done."}' },
          },
        },
        {
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "completed" } },
        },
      ]) {
        expect(drafter.handleNotification(notification)).toBe(true);
      }
    };
    const controller = new AbortController();
    const text = await drafter.generate(client.asClient(), {
      ...MODEL,
      system: `${AGENT_SETUP_DRAFT_MARKER}\nDraft.`,
      prompt: "Task: draft the prompt.",
      signal: controller.signal,
    });
    expect(text).toBe('{"prompt":"Done."}');
    const start = client.requests.find((request) => request.method === "thread/start");
    expect(start?.params).toMatchObject({
      model: "gpt-5.6-luna",
      cwd: "/tmp/shared",
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      environments: [],
      developerInstructions: expect.stringMatching(new RegExp(`^${AGENT_SETUP_DRAFT_MARKER}`)),
      config: expect.objectContaining({
        "features.plugins": false,
        "features.apps": false,
        "features.connectors": false,
        "features.memories": false,
        "features.memory_tool": false,
        "features.shell_tool": false,
        web_search: "disabled",
        "features.image_generation": false,
        "mcp_servers.github.enabled": false,
      }),
    });
    expect(start?.params).not.toHaveProperty("dynamicTools");
    expect(client.requests.filter((request) => request.method === "turn/start")).toEqual([
      {
        method: "turn/start",
        params: expect.objectContaining({
          threadId: "draft-1",
          model: "gpt-5.6-luna",
          effort: "medium",
          input: [{ type: "text", text: "Task: draft the prompt." }],
          sandboxPolicy: { type: "readOnly" },
        }),
      },
    ]);
    // Once finished, the thread's late notifications are still taken here, and dropped.
    expect(
      drafter.handleNotification({
        method: "error",
        params: { threadId: "draft-1", message: "late" },
      }),
    ).toBe(true);
    expect(
      drafter.handleNotification({ method: "error", params: { threadId: "agent-thread" } }),
    ).toBe(false);
  });

  it("sends no turn when the draft is stopped while its thread starts", async () => {
    const client = new FakeCodex();
    const drafter = new CodexSetupDrafter({ declaredServers: async () => null, cwd: "/tmp" });
    const controller = new AbortController();
    client.onThreadStart = () => controller.abort();
    await expect(
      drafter.generate(client.asClient(), {
        ...MODEL,
        system: AGENT_SETUP_DRAFT_MARKER,
        prompt: "x",
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
    expect(client.requests.map((request) => request.method)).toEqual(["thread/start"]);
    // The thread it started is still recognised as a drafting thread.
    expect(drafter.handleNotification({ method: "warning", params: { threadId: "draft-1" } })).toBe(
      true,
    );
  });

  it("remembers a bounded number of finished drafting threads", async () => {
    const client = new FakeCodex();
    const drafter = new CodexSetupDrafter({ declaredServers: async () => null, cwd: "/tmp" });
    client.onTurn = (threadId, turnId) =>
      drafter.handleNotification({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    const request = { ...MODEL, system: "s", prompt: "p", signal: new AbortController().signal };
    for (let index = 0; index < 65; index += 1) await drafter.generate(client.asClient(), request);
    expect(drafter.handleNotification({ method: "error", params: { threadId: "draft-1" } })).toBe(
      false,
    );
    expect(drafter.handleNotification({ method: "error", params: { threadId: "draft-2" } })).toBe(
      true,
    );
    expect(drafter.handleNotification({ method: "error", params: { threadId: "draft-65" } })).toBe(
      true,
    );
  });

  it("interrupts the turn and rejects when the draft is stopped", async () => {
    const client = new FakeCodex();
    const drafter = new CodexSetupDrafter({ declaredServers: async () => null, cwd: "/tmp" });
    const controller = new AbortController();
    client.onTurn = () => setTimeout(() => controller.abort(), 5);
    await expect(
      drafter.generate(client.asClient(), {
        ...MODEL,
        system: AGENT_SETUP_DRAFT_MARKER,
        prompt: "x",
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
    expect(client.requests.at(-1)).toEqual({
      method: "turn/interrupt",
      params: { threadId: "draft-1", turnId: "turn-1" },
    });
  });

  it("rejects a failed turn and a Codex exit", async () => {
    const client = new FakeCodex();
    const drafter = new CodexSetupDrafter({ declaredServers: async () => null, cwd: "/tmp" });
    client.onTurn = (threadId, turnId) =>
      drafter.handleNotification({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "failed" } },
      });
    const request = { ...MODEL, system: "s", prompt: "p", signal: new AbortController().signal };
    await expect(drafter.generate(client.asClient(), request)).rejects.toThrow("failed");
    client.onTurn = () => setTimeout(() => drafter.handleClientExit(), 5);
    await expect(drafter.generate(client.asClient(), request)).rejects.toThrow("Codex stopped");
  });
});

describe("CodexSetupDrafter use", () => {
  /** Codex's count for a thread after a model call: this call's, and the thread's total so far. */
  const counted = (threadId: string, total: unknown, last: unknown = total) => ({
    method: "thread/tokenUsage/updated",
    params: { threadId, turnId: "turn-1", tokenUsage: { total, last, modelContextWindow: 1 } },
  });
  const tokens = (inputTokens: number, outputTokens: number) => ({
    totalTokens: inputTokens + outputTokens,
    inputTokens,
    cachedInputTokens: 50,
    outputTokens,
    reasoningOutputTokens: 1,
  });

  async function generate(
    play: (drafter: CodexSetupDrafter, threadId: string, stop: () => void) => void,
  ) {
    const client = new FakeCodex();
    const drafter = new CodexSetupDrafter({ declaredServers: async () => null, cwd: "/tmp" });
    const controller = new AbortController();
    client.onTurn = (threadId) => play(drafter, threadId, () => controller.abort());
    const used: unknown[] = [];
    const outcome = await drafter
      .generate(client.asClient(), {
        ...MODEL,
        system: AGENT_SETUP_DRAFT_MARKER,
        prompt: "x",
        signal: controller.signal,
        onUsage: (usage) => used.push(usage),
      })
      .catch((error: Error) => error);
    return { used, outcome };
  }
  const ended = (threadId: string, status: string) => ({
    method: "turn/completed",
    params: { threadId, turn: { id: "turn-1", status } },
  });

  it("tells the last total of the draft's thread once", async () => {
    const { used, outcome } = await generate((drafter, threadId) => {
      expect(drafter.handleNotification(counted(threadId, tokens(100, 5)))).toBe(true);
      drafter.handleNotification(counted(threadId, tokens(300, 12), tokens(200, 7)));
      // Neither another thread's count nor one that is no count.
      expect(drafter.handleNotification(counted("agent-thread", tokens(9_000, 9)))).toBe(false);
      drafter.handleNotification(counted(threadId, { inputTokens: "1", outputTokens: 2 }));
      drafter.handleNotification(counted(threadId, null));
      drafter.handleNotification(ended(threadId, "completed"));
    });
    expect(outcome).toBe("");
    expect(used).toEqual([{ inputTokens: 300, outputTokens: 12 }]);
  });

  it("tells the use of a draft that failed, was stopped or lost Codex", async () => {
    const ends: Array<Parameters<typeof generate>[0]> = [
      (drafter, threadId) => drafter.handleNotification(ended(threadId, "failed")),
      (_drafter, _threadId, stop) => stop(),
      (drafter) => drafter.handleClientExit(),
    ];
    for (const end of ends) {
      const { used, outcome } = await generate((drafter, threadId, stop) => {
        drafter.handleNotification(counted(threadId, tokens(100, 5)));
        end(drafter, threadId, stop);
      });
      expect(outcome).toBeInstanceOf(Error);
      expect(used).toEqual([{ inputTokens: 100, outputTokens: 5 }]);
    }
  });

  it("tells nothing when Codex told nothing", async () => {
    const { used } = await generate((drafter, threadId) =>
      drafter.handleNotification(ended(threadId, "completed")),
    );
    expect(used).toEqual([]);
  });
});

class FakeCodex extends EventEmitter {
  readonly provider = "codex" as const;
  readonly running = true;
  readonly requests: Array<{ method: string; params: unknown }> = [];
  onTurn: (threadId: string, turnId: string) => void = () => undefined;
  onThreadStart: () => void = () => undefined;
  #threads = 0;
  #turns = 0;

  async request<T>(method: string, params: unknown): Promise<T> {
    this.requests.push({ method, params });
    if (method === "thread/start") {
      this.onThreadStart();
      return { thread: { id: `draft-${++this.#threads}` } } as T;
    }
    if (method === "turn/start") {
      const turnId = `turn-${++this.#turns}`;
      const threadId = (params as { threadId: string }).threadId;
      queueMicrotask(() => this.onTurn(threadId, turnId));
      return { turn: { id: turnId } } as T;
    }
    return {} as T;
  }

  asClient(): AgentClient {
    return this as unknown as AgentClient;
  }
}
