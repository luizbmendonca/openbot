// @vitest-environment node

import { EventEmitter } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sectionFor, templatePrompt } from "../shared/agent-setup";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import {
  AGENT_SETUP_DRAFT_MARKER,
  CODEX_SEAL_TIMEOUT_MS,
  CodexSetupDrafter,
  draftSetupPrompt,
  draftSetupQuestions,
  type OneShotRequest,
  parseSetupPrompt,
  parseSetupQuestions,
  promptRequest,
  questionsRequest,
  type SealOptions,
} from "./agent-setup-drafter";
import { type PreparedRequest, UPKEEP_REQUESTS_FOLDER, UpkeepFolders } from "./sealed-request";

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
        // One name that cannot be part of a dotted key puts them all in one object.
        mcp_servers: { github: { enabled: false }, "bad name": { enabled: false } },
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

describe("guided creation on Codex", () => {
  const request = { ...MODEL, system: "s", prompt: "p", signal: new AbortController().signal };
  /** What Codex was started with for a draft, by its version and by what it says of its servers. */
  async function started(version: string | null, declared: () => Promise<string[] | null>) {
    const client = new FakeCodex();
    const folders: string[] = [];
    const drafter = new CodexSetupDrafter({
      declaredServers: (cwd) => {
        folders.push(cwd);
        return declared();
      },
      cwd: "/shared",
      version: () => version,
      seal: {
        folders: new UpkeepFolders("/never-used"),
        serversOnThread: () => Promise.reject(new Error("A draft does not ask this.")),
      },
    });
    client.onTurn = (threadId, turnId) =>
      drafter.handleNotification({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    await drafter.generate(client.asClient(), request);
    expect(folders).toEqual(["/shared"]);
    expect(client.requests.map(({ method }) => method)).toEqual(["thread/start", "turn/start"]);
    return client.requests[0]?.params as { cwd: string; config: Record<string, unknown> };
  }

  it("starts in its own folder, on 0.144.1 without the setting that one refuses", async () => {
    const old = await started("0.144.1", async () => []);
    expect(old.cwd).toBe("/shared");
    expect(old.config).not.toHaveProperty(["agents.enabled"]);
    const newer = await started("0.145.0", async () => []);
    expect(newer.cwd).toBe("/shared");
    expect(newer.config["agents.enabled"]).toBe(false);
    // This one is upkeep's only.
    expect(newer.config).not.toHaveProperty(["features.goals"]);
  });

  it("starts without asking which servers are on, and when the list is not known", async () => {
    await started("0.180.0", async () => ["corp.tools"]);
    await started("0.180.0", async () => null);
    await started("0.180.0", () => Promise.reject(new Error("unknown method")));
  });
});

describe("prepareSealed", () => {
  const MODEL_OF_UPKEEP = { model: "gpt-5.6-luna", system: "BASTION_MEMORY_WORK\nAnswer." };
  const never = () => new Promise<never>(() => undefined);
  const off = (...names: string[]) => names.map((name) => ({ name, runtimeStatus: "disabled" }));

  let userData: string;
  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), "bastion-prepare-sealed-"));
  });
  afterEach(async () => {
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  /** The folders of requests there are now. */
  const folders = () => readdir(join(userData, UPKEEP_REQUESTS_FOLDER)).catch(() => []);

  function sealing({
    declared = async () => ["plain"],
    version = "0.180.0",
    ...seal
  }: Partial<SealOptions> & {
    declared?: (cwd: string) => Promise<string[] | null>;
    version?: string | null;
  } = {}) {
    const client = new FakeCodex();
    const controller = new AbortController();
    const listed = vi.fn(seal.serversOnThread ?? (async () => off("plain")));
    const drafter = new CodexSetupDrafter({
      declaredServers: declared,
      cwd: "/shared",
      version: () => version,
      seal: { folders: new UpkeepFolders(userData), ...seal, serversOnThread: listed },
    });
    const end = (status: string) => (threadId: string, turnId: string) => {
      drafter.handleNotification({
        method: "item/completed",
        params: { threadId, turnId, item: { type: "agentMessage", id: "m", text: "Noted." } },
      });
      drafter.handleNotification({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status } },
      });
    };
    client.onTurn = end("completed");
    return {
      client,
      controller,
      drafter,
      end,
      listed,
      /** What was asked of Codex to make and send the request; `left` has what ends it. */
      methods: () =>
        client.requests.flatMap(({ method }) => (method === "thread/unsubscribe" ? [] : [method])),
      left: () =>
        client.requests.flatMap(({ method, params }) =>
          method === "thread/unsubscribe" ? [(params as { threadId: string }).threadId] : [],
        ),
      prepare: () =>
        drafter.prepareSealed(client.asClient(), {
          ...MODEL_OF_UPKEEP,
          signal: controller.signal,
        }),
      asked: (signal = new AbortController().signal): OneShotRequest => ({
        ...MODEL_OF_UPKEEP,
        effort: "low",
        prompt: "Now: today",
        signal,
      }),
    };
  }
  async function ready(sealed: ReturnType<typeof sealing>): Promise<PreparedRequest> {
    const prepared = await sealed.prepare();
    if (typeof prepared === "string") throw new Error(`Refused: ${prepared}`);
    return prepared;
  }

  it("starts in a new empty folder and sends on the thread that was checked", async () => {
    const read: string[] = [];
    const sealed = sealing({
      declared: async (cwd) => {
        read.push(cwd);
        return ["plain", "corp.tools"];
      },
      serversOnThread: async () => off("plain", "corp.tools"),
    });
    const { client } = sealed;
    let inFolder: Promise<string[]> | undefined;
    client.onThreadStart = (cwd) => {
      inFolder = readdir(cwd);
    };
    const prepared = await ready(sealed);
    const params = client.requests[0]?.params ?? {};
    const { cwd, config, ...start } = params as { cwd: string; config: Record<string, unknown> };
    expect(await folders()).toEqual([basename(cwd)]);
    expect(cwd).toBe(join(userData, UPKEEP_REQUESTS_FOLDER, basename(cwd)));
    expect(read).toEqual([cwd]);
    expect(await inFolder).toEqual([]);
    expect(config).toMatchObject({
      "agents.enabled": false,
      "features.goals": false,
      "features.shell_tool": false,
      mcp_servers: { plain: { enabled: false }, "corp.tools": { enabled: false } },
    });
    expect(start).toEqual({
      model: "gpt-5.6-luna",
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      serviceName: "openbot",
      developerInstructions: MODEL_OF_UPKEEP.system,
      environments: [],
    });
    expect(sealed.listed.mock.calls).toEqual([["draft-1", expect.any(Number)]]);
    expect(sealed.listed.mock.calls[0]?.[1]).toBeLessThanOrEqual(15_000);
    expect(prepared.seal).toEqual({ servers: 2, ms: expect.any(Number) });
    // Nothing went to the model yet.
    expect(sealed.methods()).toEqual(["thread/start"]);

    expect(await prepared.generate(sealed.asked())).toBe("Noted.");
    expect(sealed.methods()).toEqual(["thread/start", "turn/start"]);
    expect(client.requests[1]?.params).toMatchObject({ threadId: "draft-1", effort: "low" });
    expect(await folders()).toEqual([]);
    // Used up.
    await expect(prepared.generate(sealed.asked())).rejects.toThrow("already used");
    expect(sealed.methods()).toHaveLength(2);
    // What Codex still says of the thread is not an agent's.
    const late = { method: "error", params: { threadId: "draft-1" } };
    expect(sealed.drafter.handleNotification(late)).toBe(true);
  });

  it("passes a Codex that has no server", async () => {
    const sealed = sealing({ declared: async () => [], serversOnThread: async () => [] });
    expect((await ready(sealed)).seal.servers).toBe(0);
  });

  it("removes the folder after a turn that failed, one that was stopped and one given up", async () => {
    const failed = sealing();
    failed.client.onTurn = failed.end("failed");
    await expect((await ready(failed)).generate(failed.asked())).rejects.toThrow("failed");
    expect(await folders()).toEqual([]);

    const halted = sealing();
    const stop = new AbortController();
    halted.client.onTurn = () => stop.abort();
    await expect((await ready(halted)).generate(halted.asked(stop.signal))).rejects.toThrow(
      "stopped",
    );
    expect(await folders()).toEqual([]);

    const late = sealing();
    await expect((await ready(late)).generate(late.asked(AbortSignal.abort()))).rejects.toThrow(
      "stopped",
    );
    expect(late.methods()).toEqual(["thread/start"]);
    expect(await folders()).toEqual([]);

    const unused = sealing();
    const prepared = await ready(unused);
    expect(await folders()).toHaveLength(1);
    await Promise.all([prepared.release(), prepared.release()]);
    await prepared.release();
    expect(await folders()).toEqual([]);
    await expect(prepared.generate(unused.asked())).rejects.toThrow("already used");
    expect(unused.methods()).toEqual(["thread/start"]);
  });

  it.each<[string, Parameters<typeof sealing>[0], string]>([
    [
      "a server is on",
      { serversOnThread: async () => [...off("a"), { name: "b", runtimeStatus: "connected" }] },
      "codex_servers",
    ],
    [
      "a server failed",
      { serversOnThread: async () => [{ name: "b", runtimeStatus: "failed" }] },
      "codex_servers",
    ],
    [
      "Codex does not say of one",
      { serversOnThread: async () => [...off("a"), { name: "b", runtimeStatus: null }] },
      "codex_unanswered",
    ],
    [
      "one is on and one is not said",
      {
        serversOnThread: async () => [
          { name: "a", runtimeStatus: null },
          { name: "b", runtimeStatus: "connected" },
        ],
      },
      "codex_servers",
    ],
    [
      "the list fails",
      { serversOnThread: () => Promise.reject(new Error("no")) },
      "codex_unanswered",
    ],
    ["the configuration is not known", { declared: async () => null }, "codex_unanswered"],
    [
      "reading the configuration fails",
      { declared: () => Promise.reject(new Error("no")) },
      "codex_unanswered",
    ],
    ["Codex is too old", { version: "0.149.9" }, "codex_unanswered"],
    ["the version is not known", { version: null }, "codex_unanswered"],
  ])("refuses when %s, and leaves no folder", async (_name, options, refusal) => {
    const sealed = sealing(options);
    expect(await sealed.prepare()).toBe(refusal);
    expect(sealed.methods()).not.toContain("turn/start");
    expect(await folders()).toEqual([]);
  });

  it("refuses when Codex refuses the thread, or the folder cannot be made", async () => {
    const refused = sealing();
    refused.client.onThreadStart = () => {
      throw new Error("invalid transport in `mcp_servers.secret-name`");
    };
    expect(await refused.prepare()).toBe("codex_unanswered");
    expect(await folders()).toEqual([]);

    await rm(join(userData, UPKEEP_REQUESTS_FOLDER), { recursive: true });
    await writeFile(join(userData, UPKEEP_REQUESTS_FOLDER), "");
    const homeless = sealing();
    expect(await homeless.prepare()).toBe("codex_folder");
    expect(homeless.methods()).toEqual([]);
  });

  /** A Codex, or a disk, that stops answering at one step; `reached` settles once it is there. */
  function stuckAt(step: "folder" | "config" | "thread" | "servers") {
    let arrive = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const hang = () => {
      arrive();
      return never();
    };
    const real = new UpkeepFolders(userData);
    let makeFolder = (): void => undefined;
    const made = new Promise<void>((resolve) => {
      makeFolder = resolve;
    });
    const sealed = sealing({
      ...(step === "config" ? { declared: hang } : {}),
      ...(step === "servers" ? { serversOnThread: hang } : {}),
      ...(step === "folder"
        ? {
            folders: Object.assign(Object.create(real) as UpkeepFolders, {
              create: async () => {
                arrive();
                await made;
                return real.create();
              },
              remove: (path: string) => real.remove(path),
            }),
          }
        : {}),
    });
    let startThread = (): void => undefined;
    if (step === "thread") {
      sealed.client.threadGate = new Promise((resolve) => {
        startThread = resolve;
      });
      sealed.client.onThreadStart = arrive;
    }
    /** Prepares until the step that hangs, and only then lets the time run out. */
    const outOfTime = async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const preparing = sealed.prepare();
        await reached;
        vi.advanceTimersByTime(CODEX_SEAL_TIMEOUT_MS);
        return await preparing;
      } finally {
        vi.useRealTimers();
      }
    };
    return {
      ...sealed,
      reached,
      outOfTime,
      makeFolder: () => makeFolder(),
      startThread: () => startThread(),
    };
  }

  it.each(["folder", "config", "thread", "servers"] as const)(
    "gives up on a hang at the %s, and rejects an abort there",
    async (step) => {
      const hung = stuckAt(step);
      expect(await hung.outOfTime()).toBe(step === "folder" ? "codex_folder" : "codex_unanswered");
      expect(await folders()).toEqual([]);

      const halted = stuckAt(step);
      const preparing = halted.prepare();
      const outcome = expect(preparing).rejects.toThrow("stopped");
      await halted.reached;
      halted.controller.abort();
      await outcome;
      expect(await folders()).toEqual([]);
      expect(halted.methods()).not.toContain("turn/start");
    },
  );

  it("removes a folder that is made after all was given up", async () => {
    const removed = vi.spyOn(UpkeepFolders.prototype, "remove");
    try {
      const late = stuckAt("folder");
      expect(await late.outOfTime()).toBe("codex_folder");
      late.makeFolder();
      await vi.waitFor(() => expect(removed).toHaveBeenCalledTimes(1));
      await removed.mock.results[0]?.value;
      expect(await readdir(join(userData, UPKEEP_REQUESTS_FOLDER))).toEqual([]);
    } finally {
      removed.mockRestore();
    }
  });

  it("knows a thread that started after all was given up", async () => {
    const late = stuckAt("thread");
    expect(await late.outOfTime()).toBe("codex_unanswered");
    late.startThread();
    await vi.waitFor(() =>
      expect(
        late.drafter.handleNotification({ method: "error", params: { threadId: "draft-1" } }),
      ).toBe(true),
    );
  });

  // Codex keeps a thread somebody follows, and each server it started for it, until it ends itself.
  it("leaves its thread once it is over: sent, not sent, refused, or started too late", async () => {
    const sent = sealing();
    const prepared = await ready(sent);
    expect(sent.left()).toEqual([]);
    await prepared.generate(sent.asked());
    await prepared.release();
    await vi.waitFor(() => expect(sent.left()).toEqual(["draft-1"]));

    const unused = sealing();
    await (await ready(unused)).release();
    await vi.waitFor(() => expect(unused.left()).toEqual(["draft-1"]));

    const refused = sealing({
      serversOnThread: async () => [{ name: "plain", runtimeStatus: "connected" }],
    });
    expect(await refused.prepare()).toBe("codex_servers");
    await vi.waitFor(() => expect(refused.left()).toEqual(["draft-1"]));

    const late = stuckAt("thread");
    expect(await late.outOfTime()).toBe("codex_unanswered");
    expect(late.left()).toEqual([]);
    late.startThread();
    await vi.waitFor(() => expect(late.left()).toEqual(["draft-1"]));
  });

  it("does nothing for a request that was stopped before", async () => {
    const sealed = sealing();
    sealed.controller.abort();
    await expect(sealed.prepare()).rejects.toThrow("stopped");
    expect(sealed.methods()).toEqual([]);
    expect(await folders()).toEqual([]);
  });
});

class FakeCodex extends EventEmitter {
  readonly provider = "codex" as const;
  readonly running = true;
  readonly requests: Array<{ method: string; params: unknown }> = [];
  onTurn: (threadId: string, turnId: string) => void = () => undefined;
  onThreadStart: (cwd: string) => void = () => undefined;
  /** When set, thread/start answers only once it settles. */
  threadGate: Promise<void> | null = null;
  #threads = 0;
  #turns = 0;

  async request<T>(method: string, params: unknown): Promise<T> {
    this.requests.push({ method, params });
    if (method === "thread/start") {
      this.onThreadStart((params as { cwd: string }).cwd);
      if (this.threadGate) await this.threadGate;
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
