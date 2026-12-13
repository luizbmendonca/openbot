import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChatProvider, chatModelId, DEFAULT_ENDPOINTS } from "../shared/providers";
import { ChatAgentClient } from "./chat-agent-client";
import { type AppServerNotification, getRecord, getString } from "./protocol";
import { localModelWindow, probeProvider, runIsolatedChat, runProviderChat } from "./provider-chat";
import { ProviderFiles } from "./provider-files";
import { ProviderSettingsStore, validateConnection } from "./provider-settings";

const config = (provider: ChatProvider) => ({
  provider,
  model: "demo",
  endpoint: DEFAULT_ENDPOINTS[provider],
  allowFileTool: true,
  apiKey: undefined,
});
const none = () => ({
  available: () => false,
  read: async () => {
    throw new Error("Unauthorized read");
  },
});
const completion = (text: string) =>
  Response.json({
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  });
const requestedFile = () =>
  Response.json({
    choices: [
      {
        message: {
          content: null,
          tool_calls: [
            {
              id: "a",
              type: "function",
              function: { name: "read_selected_file", arguments: "{}" },
            },
          ],
        },
      },
    ],
  });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("operator model transports", () => {
  it("retains permitted final text on strategy switch and interrupts withdrawn evidence or a new tool", async () => {
    for (const kind of ["text", "withdrawn", "tool"]) {
      let active = true;
      const memory = {
        description: "fixture",
        schema: {},
        current: () => active,
        outputCurrent: () => kind !== "withdrawn",
        operate: vi.fn(),
      };
      const fetch = vi.fn(async () => {
        active = false;
        return kind === "tool" ? requestedFile() : completion("A resposta do turno original.");
      });
      vi.stubGlobal("fetch", fetch);
      const reply = runProviderChat(
        config("ollama"),
        "Traduza a frase.",
        new AbortController().signal,
        1024,
        undefined,
        undefined,
        undefined,
        memory,
      );
      if (kind === "text") expect((await reply).text).toBe("A resposta do turno original.");
      else
        await expect(reply).rejects.toThrow(
          kind === "tool" ? "before the requested tool" : "withdrawn",
        );
      expect(memory.operate).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("stops a native file continuation if its original source expired during the first request", async () => {
    let permitted = true;
    const transport = vi.fn(async () => {
      permitted = false;
      return requestedFile();
    });
    const file = { available: () => true, read: vi.fn() };
    vi.stubGlobal("fetch", transport);
    await expect(
      runProviderChat(
        config("ollama"),
        "Inspect the permitted source.",
        new AbortController().signal,
        1024,
        file,
        undefined,
        undefined,
        undefined,
        undefined,
        () => permitted,
      ),
    ).rejects.toThrow(/withdrawn/);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(file.read).not.toHaveBeenCalled();
  });

  it("revalidates a previously disclosed file before a memory tool continuation", async () => {
    let shared = true;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(requestedFile())
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "memory",
                    function: {
                      name: "memory_operate",
                      arguments: JSON.stringify({ command: "recall", args: { query: "arquivo" } }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const file = {
      available: () => shared,
      current: () => shared,
      read: async () => "FILE-MARKER-66",
    };
    const memory = {
      description: "active book",
      schema: { type: "object" },
      current: () => true,
      operate: async () => {
        shared = false;
        return "Arquivo fora de escopo.";
      },
    };
    await expect(
      runProviderChat(
        config("ollama"),
        "Consultar",
        new AbortController().signal,
        64,
        file,
        undefined,
        undefined,
        memory,
      ),
    ).rejects.toThrow("revoked");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].body).toContain("FILE-MARKER-66");
  });

  it.each(["ollama", "lmstudio"] as const)(
    "executes only the active memory tool and counts both calls on %s",
    async (provider) => {
      const requested = () =>
        Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "m-1",
                    type: "function",
                    function: {
                      name: "memory_operate",
                      arguments: JSON.stringify({ command: "recall", args: { query: "decisão" } }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 3 },
        });
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(requested())
        .mockResolvedValueOnce(completion("Recebido."));
      vi.stubGlobal("fetch", fetch);
      let allowed = true;
      const memory = {
        description: "Active book",
        schema: { type: "object" },
        current: () => allowed,
        operate: vi.fn(async () => "[#source-30] Piqui"),
      };
      const ask = () =>
        runProviderChat(
          config(provider),
          "Consultar",
          new AbortController().signal,
          64,
          undefined,
          undefined,
          undefined,
          memory,
        );
      expect(await ask()).toEqual({ text: "Recebido.", inputTokens: 10, outputTokens: 5 });
      expect(memory.operate.mock.calls).toHaveLength(1);
      expect(JSON.parse(fetch.mock.calls[1][1].body).messages.at(-1)).toMatchObject({
        role: "tool",
        content: "[#source-30] Piqui",
        tool_call_id: "m-1",
      });
      fetch.mockClear().mockResolvedValueOnce(requested());
      memory.operate.mockImplementationOnce(async () => {
        allowed = false;
        return "dado revogado";
      });
      await expect(ask()).rejects.toThrow("changed");
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["ollama", "lmstudio"] as const)(
    "P02 %s distinguishes stopped server and missing model; plain text works without tools",
    async (provider) => {
      const c = config(provider);
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("refused"))
        .mockResolvedValueOnce(Response.json({ data: [] }))
        .mockResolvedValueOnce(Response.json({ data: [{ id: "demo" }] }))
        .mockResolvedValueOnce(
          Response.json(
            provider === "ollama"
              ? { capabilities: ["completion"] }
              : { models: [{ key: "demo", capabilities: { trained_for_tool_use: false } }] },
          ),
        )
        .mockResolvedValueOnce(Response.json({ models: [] }))
        .mockResolvedValueOnce(completion("IPÊ-27"));
      vi.stubGlobal("fetch", fetch);
      await expect(probeProvider(c)).rejects.toThrow("server unavailable");
      await expect(probeProvider(c)).rejects.toThrow("Model demo is unavailable");
      expect(await probeProvider(c)).toBe(false);
      expect((await runIsolatedChat(c, "IPÊ-27", new AbortController().signal, 60)).text).toBe(
        "IPÊ-27",
      );
      expect(fetch.mock.calls.every(([url]) => new URL(url).hostname === "127.0.0.1")).toBe(true);
      expect(JSON.parse(fetch.mock.calls.at(-1)?.[1].body)).not.toHaveProperty("tools");
    },
  );
  it("rejects remote forwarding and cloud model aliases in local mode", async () => {
    expect(() =>
      validateConnection({ ...config("ollama"), endpoint: "http://example.org:11434" }),
    ).toThrow("loopback");
    expect(() => validateConnection({ ...config("ollama"), model: "qwen:cloud" })).toThrow(
      "locally installed",
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ data: [{ id: "demo" }] }))
        .mockResolvedValueOnce(Response.json({ remote_host: "example.org" })),
    );
    await expect(probeProvider(config("ollama"))).rejects.toThrow("locally installed");
  });
  it("keeps verified Ollama purchase records available when the output budget expires", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", (url: string, opts: RequestInit) =>
      url.endsWith("/api/ps") ? Promise.resolve(Response.json({ models: [] })) : fetch(url, opts),
    );
    const c = config("ollama");
    const report = { name: "purchase_report", schema: { type: "object" } };
    const signal = new AbortController().signal;
    const limited = { role: "assistant", content: "" };
    const respond = (finish_reason: string, message: object) =>
      fetch.mockResolvedValueOnce(
        Response.json({
          choices: [{ finish_reason, message }],
          usage: { prompt_tokens: 409, completion_tokens: 1024 },
        }),
      );
    respond("length", limited);
    expect(await runIsolatedChat(c, "Informe", signal, 1024, report)).toEqual({
      text: "",
      inputTokens: 409,
      outputTokens: 1024,
    });
    expect(JSON.parse(fetch.mock.calls[0][1].body).reasoning_effort).toBe("none");
    for (const [reason, message] of [
      ["content_filter", limited],
      ["length", { ...limited, refusal: "declined" }],
      ["length", {}],
      ["stop", limited],
    ] as const) {
      respond(reason, message);
      await expect(runIsolatedChat(c, "Informe", signal, 1024, report)).rejects.toThrow("no text");
    }
    respond("length", limited);
    await expect(runIsolatedChat(c, "Converse", signal, 1024)).rejects.toThrow("no text");
    expect(JSON.parse(fetch.mock.calls.at(-1)?.[1].body)).not.toHaveProperty("reasoning_effort");
  });
  it("bounds local requests by the loaded model and keeps configured estimates for older servers", async () => {
    const signal = new AbortController().signal;
    const ollama = { ...config("ollama"), model: "demo", contextWindow: 8192 };
    const studio = { ...config("lmstudio"), model: "studio-one", contextWindow: 8192 };
    const send = vi.fn(async () => completion("ok"));
    let limit = 4096,
      hasMetadata = true;
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith("/api/ps"))
        return hasMetadata
          ? Promise.resolve(
              Response.json({
                models: [
                  { name: "other", context_length: 64000 },
                  { model: "demo:latest", context_length: limit },
                ],
              }),
            )
          : Promise.resolve(new Response(null, { status: 404 }));
      if (url.endsWith("/api/v1/models"))
        return Promise.resolve(
          Response.json({
            models: [
              {
                key: "demo",
                max_context_length: 65536,
                loaded_instances: [
                  { id: "other", config: { context_length: 1024 } },
                  { id: "studio-one", config: { context_length: 2048 } },
                ],
              },
            ],
          }),
        );
      return send();
    });
    expect(await localModelWindow(studio, signal)).toEqual({ source: "loaded", tokens: 2048 });
    expect(await localModelWindow({ ...studio, model: "demo" }, signal)).toEqual({
      source: "loaded",
      tokens: 1024,
    });
    expect(await localModelWindow(ollama, signal)).toEqual({ source: "loaded", tokens: 4096 });
    expect(await localModelWindow({ ...ollama, contextWindow: 1024 }, signal)).toEqual({
      source: "loaded",
      tokens: 1024,
    });
    await expect(runIsolatedChat(ollama, "x".repeat(6000), signal, 100)).rejects.toThrow("4096");
    expect(send).not.toHaveBeenCalled();
    limit = 8192;
    await expect(runIsolatedChat(ollama, "x".repeat(6000), signal, 100)).resolves.toMatchObject({
      text: "ok",
    });
    hasMetadata = false;
    expect(await localModelWindow(ollama, signal)).toEqual({ source: "configured", tokens: 8192 });
    await expect(runIsolatedChat(ollama, "x".repeat(6000), signal, 100)).resolves.toMatchObject({
      text: "ok",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("rechecks a loaded model after a tool runs, before disclosing the next prompt", async () => {
    const c = { ...config("ollama"), contextWindow: 8192 },
      signal = new AbortController().signal;
    const send = vi.fn(async () => requestedFile());
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("/api/ps")
        ? Promise.resolve(Response.json({ models: [{ name: "demo", context_length: 1500 }] }))
        : send(),
    );
    const file = { available: () => true, read: async () => "a".repeat(2400) };
    await expect(
      runProviderChat(c, "Use a seleção.", signal, 128, file, undefined, undefined, undefined, {
        tokens: 4096,
        source: "loaded",
      }),
    ).rejects.toThrow("1500");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("P01 budgets the serialized first call and rechecks the complete tool continuation", async () => {
    const send = vi.fn().mockImplementation(async () => completion("ok"));
    vi.stubGlobal("fetch", send);
    const controller = new AbortController();
    const base = { ...config("ollama"), contextWindow: 4096 };
    const prompt = "palavra ".repeat(90);
    await runProviderChat(base, prompt, controller.signal, 96);
    const onWire = send.mock.calls[0][1].body;
    const exact = Buffer.byteLength(onWire) + 128 + 96;
    await runProviderChat({ ...base, contextWindow: exact }, prompt, controller.signal, 96);
    await expect(
      runProviderChat({ ...base, contextWindow: exact - 1 }, prompt, controller.signal, 96),
    ).rejects.toThrow("Context window");
    expect(send).toHaveBeenCalledTimes(2);
    send.mockReset().mockResolvedValueOnce(requestedFile()).mockResolvedValueOnce(completion("ok"));
    const file = { available: () => true, read: async () => "é".repeat(600) };
    await runProviderChat(base, "Read the entire file", controller.signal, 96, file);
    const second = send.mock.calls[1][1].body;
    const boundary = Buffer.byteLength(second) + 128 + 96;
    for (const [window, expectedCalls] of [
      [boundary, 2],
      [boundary - 1, 1],
    ] as const) {
      send
        .mockReset()
        .mockResolvedValueOnce(requestedFile())
        .mockResolvedValueOnce(completion("ok"));
      const reply = runProviderChat(
        { ...base, contextWindow: window },
        "Read the entire file",
        controller.signal,
        96,
        file,
      );
      if (expectedCalls === 2) expect((await reply).text).toBe("ok");
      else await expect(reply).rejects.toThrow("reserved for the reply");
      expect(send).toHaveBeenCalledTimes(expectedCalls);
      expect(JSON.parse(send.mock.calls[0][1].body).tools).toHaveLength(1);
    }
  });
  it("P03 reads a single authorized handle, blocks revocation and cancellation just before the tool call", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-read-")),
      files = new ProviderFiles();
    try {
      const path = join(dir, "synthetic.txt");
      await writeFile(path, "MARCADOR-A");
      const c = config("ollama");
      await files.grant("bot-a", path);
      const access = {
        available: () => files.available("bot-a"),
        read: vi.fn((signal: AbortSignal) => files.read("bot-a", signal)),
      };
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(requestedFile())
        .mockResolvedValueOnce(completion("MARCADOR-A"));
      vi.stubGlobal("fetch", fetch);
      expect(
        (await runProviderChat(c, "Read", new AbortController().signal, 50, access)).text,
      ).toBe("MARCADOR-A");
      expect(fetch.mock.calls[1][1].body).toContain("MARCADOR-A");
      expect(access.read).toHaveBeenCalledTimes(1);
      fetch.mockImplementationOnce(async () => {
        await files.revoke("bot-a");
        return requestedFile();
      });
      await expect(
        runProviderChat(c, "Read", new AbortController().signal, 50, access),
      ).rejects.toThrow("authorized file");
      expect(access.read).toHaveBeenCalledTimes(1);
      await files.grant("bot-a", path);
      const cancelled = new AbortController();
      fetch.mockImplementationOnce(async () => {
        cancelled.abort();
        return requestedFile();
      });
      await expect(runProviderChat(c, "Read", cancelled.signal, 50, access)).rejects.toThrow();
      await expect(files.read("bot-b", new AbortController().signal)).rejects.toThrow("revoked");
      expect(fetch).toHaveBeenCalledTimes(4);
    } finally {
      await files.clear();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it.each(["gemini", "grok"] as const)(
    "I01 %s targets the official endpoint with distinct credential, entitlement and quota errors",
    async (provider) => {
      const c = { ...config(provider), apiKey: "synthetic" };
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      for (const [code, message] of [
        [401, "Credential rejected"],
        [403, "lacks access"],
        [429, "Quota"],
      ] as const) {
        fetch.mockResolvedValueOnce(new Response("sensitive upstream detail", { status: code }));
        await expect(runProviderChat(c, "test", new AbortController().signal, 12)).rejects.toThrow(
          message,
        );
      }
      fetch.mockResolvedValueOnce(completion("OK"));
      expect(await runProviderChat(c, "test", new AbortController().signal, 12)).toEqual({
        text: "OK",
        inputTokens: 3,
        outputTokens: 2,
      });
      const [url, init] = fetch.mock.calls[0];
      expect(url).toBe(`${DEFAULT_ENDPOINTS[provider]}/chat/completions`);
      expect(init.headers.Authorization).toBe("Bearer synthetic");
      expect(init.redirect).toBe("error");
    },
  );
  it("I02 quota chooses one authorized fallback for a text-only turn and never repeats a file action", async () => {
    const primary = config("gemini"),
      secondary = config("grok");
    const fallback = vi.fn(() => secondary);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(completion("backup"));
    vi.stubGlobal("fetch", fetch);
    const client = new ChatAgentClient(primary, none, fallback);
    client.start();
    const finished = await runTurn(client);
    expect(finished).toContain("backup");
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${primary.endpoint}/chat/completions`,
      `${secondary.endpoint}/chat/completions`,
    ]);
    await client.stop();
    fetch
      .mockReset()
      .mockResolvedValueOnce(requestedFile())
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const granted = { available: () => true, read: vi.fn(async () => "synthetic file") };
    const local = new ChatAgentClient(config("ollama"), () => granted, fallback);
    local.start();
    expect(await runTurn(local)).toContain("failed");
    expect(granted.read).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await local.stop();
  });
  it("saves protected credentials, reopens by model identity and disconnects", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-provider-"));
    try {
      const path = join(dir, "providers.json");
      const codec = {
        encrypt: (key: string) => Buffer.from([...key].reverse().join("")),
        decrypt: (cipher: Buffer) => [...cipher.toString()].reverse().join(""),
      };
      const store = new ProviderSettingsStore(path, codec);
      await store.save({ ...config("gemini"), apiKey: "SYNTHETIC" });
      await store.save({ ...config("lmstudio") });
      expect(await readFile(path, "utf8")).not.toContain("SYNTHETIC");
      const restored = new ProviderSettingsStore(path, codec);
      await restored.load();
      expect(restored.list().find((p) => p.provider === "gemini")).toMatchObject({
        hasKey: true,
        model: "demo",
      });
      expect(restored.connection("gemini")?.apiKey).toBe("SYNTHETIC");
      await restored.remove("gemini");
      expect(restored.connection("gemini")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
async function runTurn(
  client: ChatAgentClient,
  sources?: unknown[],
  allowExplanation = false,
  research?: { run: string; urls: string[] },
) {
  const events: string[] = [];
  let complete!: () => void;
  const finished = new Promise<void>((resolve) => {
    complete = resolve;
  });
  client.on("notification", (ev: AppServerNotification) => {
    if (ev.method === "item/completed")
      events.push(getString(getRecord(ev.params, "item"), "text") ?? "");
    if (ev.method === "turn/completed") {
      events.push(getString(getRecord(ev.params, "turn"), "status") ?? "");
      complete();
    }
  });
  await client.request("turn/start", {
    threadId: "isolated-task",
    model: chatModelId(client.connection),
    input: [{ type: "text", text: "synthetic task" }],
    memorySources: sources,
    memoryExplanation: allowExplanation,
    memoryResearchRun: research?.run,
    memoryVerifiedUrls: research?.urls,
  });
  await finished;
  return events;
}

it("M01 renders each selected record with its own source and rejects a contradictory provider response before it enters history", async () => {
  const client = new ChatAgentClient(config("ollama"), none);
  client.start();
  const sources = [
    {
      key: "mem:1",
      id: "source-correction",
      text: "Decisão de usar chá.",
      label: "Correção do operador",
    },
    { key: "mem:2", id: "source-other", text: "Proposta pendente.", label: "Relato do operador" },
  ];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      completion(
        JSON.stringify({ explanation: "", unresolved: [], sources: ["mem:2", "mem:1", "mem:2"] }),
      ),
    )
    .mockResolvedValueOnce(
      completion(JSON.stringify({ explanation: "", unresolved: [], sources: ["mem:1", "mem:34"] })),
    )
    .mockResolvedValueOnce(
      completion(
        "A origem é 88959141-cffe-46e7-8849-215835be8027. Justificativa: source-correction",
      ),
    )
    .mockResolvedValueOnce(
      completion(
        JSON.stringify({
          explanation: "",
          unresolved: [],
          sources: ["mem:1"],
          answer: "A origem é falsa",
        }),
      ),
    );
  fetch.mockResolvedValueOnce(
    completion(
      JSON.stringify({
        sources: ["mem:1"],
        explanation: "A origem é 88959141-cffe-46e7-8849-215835be8027.",
        unresolved: [],
      }),
    ),
  );
  fetch.mockResolvedValueOnce(
    completion(
      JSON.stringify({
        sources: ["mem:1"],
        explanation: "A mensagem é 7aaad5a7-72c7-4e-968e-d3498ea1f37d.",
        unresolved: [],
      }),
    ),
  );
  const arithmetic = "Prazo 2026-12-11. Cálculo para AB-27: 35.000 - 32.000 = 3.000.";
  fetch.mockResolvedValueOnce(
    completion(
      JSON.stringify({
        sources: ["mem:1"],
        explanation: arithmetic,
        unresolved: [{ field: "other", record: "", detail: "Dia da entrega." }],
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  try {
    expect((await runTurn(client, sources))[0]).toBe(
      "Relato do operador: Proposta pendente. [source-other]\nCorreção do operador: Decisão de usar chá. [source-correction]",
    );
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.response_format.json_schema.schema.properties.sources.items.enum).toEqual([
      "mem:1",
      "mem:2",
    ]);
    for (let i = 0; i < 5; i++) expect(await runTurn(client, sources)).toEqual(["failed"]);
    expect((await runTurn(client, sources, true))[0]).toContain(arithmetic);
    const history = JSON.stringify(
      await client.request("thread/read", { threadId: "isolated-task" }),
    );
    expect(history).not.toMatch(/88959141|7aaad5a7|origem é falsa|mem:34/);
  } finally {
    await client.stop();
  }
});

it("retains an independent calculation with no available source and rechecks a research URL after inference", async () => {
  const url = "https://source.invalid/price";
  let authorized: string[] = [url];
  const client = new ChatAgentClient(
    config("ollama"),
    none,
    () => null,
    () => authorized,
  );
  client.start();
  const fetch = vi
    .fn()
    .mockImplementationOnce(async () =>
      completion(
        JSON.stringify({
          explanation: "3 + 4 = 7.",
          sources: [],
          unresolved: [{ field: "message_id", record: "", detail: "Origem da correção." }],
        }),
      ),
    )
    .mockImplementationOnce(async () => {
      authorized = [];
      return completion(
        JSON.stringify({ explanation: `Consulte ${url}.`, sources: ["mem:1"], unresolved: [] }),
      );
    });
  vi.stubGlobal("fetch", fetch);
  try {
    const [answer] = await runTurn(client, [], true);
    expect(answer).toContain("3 + 4 = 7.");
    expect(answer).toContain("Sem confirmação: Origem da correção.");
    const schema = JSON.parse(fetch.mock.calls[0][1].body).response_format.json_schema.schema;
    expect(schema.properties.sources.maxItems).toBe(0);
    expect(
      await runTurn(
        client,
        [{ key: "mem:1", id: "a", label: "Registro do operador", text: "Valor confirmado." }],
        true,
        { run: "r", urls: [url] },
      ),
    ).toEqual(["failed"]);
  } finally {
    await client.stop();
  }
});

it("preserves distinct reply times and reported usage when two provider turns begin in the same second", async () => {
  const client = new ChatAgentClient(config("ollama"), none);
  client.start();
  const clock = vi.spyOn(Date, "now");
  try {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => completion("IPÊ-27")),
    );
    clock.mockReturnValue(1700000000011);
    await runTurn(client);
    clock.mockReturnValue(1700000000457);
    await runTurn(client);
    const { thread } = await client.request<import("./protocol").ThreadResponse>("thread/read", {
      threadId: "isolated-task",
    });
    const { snapshotFromThread } = await import("./conversation-snapshots");
    const messages = snapshotFromThread("bot", thread, () => null).messages;
    expect(messages.map((message) => new Date(message.createdAt).getUTCMilliseconds())).toEqual([
      11, 457,
    ]);
    expect(messages[1]?.usage).toMatchObject({ model: "demo", inputTokens: 3, outputTokens: 2 });
  } finally {
    await client.stop();
  }
});

it.each([
  [
    "gemini",
    { error: { code: 400, message: "Please pass a valid API key", status: "INVALID_ARGUMENT" } },
  ],
  ["grok", { code: "invalid-argument", error: "Incorrect API key provided." }],
] as const)(
  "recognizes the real %s invalid-key response without leaking provider text",
  async (provider, payload) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload, { status: 400 })));
    await expect(probeProvider(config(provider))).rejects.toThrow("Credential rejected (HTTP 400)");
  },
);
