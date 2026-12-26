// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectionTool, McpConnection } from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import { AppServerError } from "../app-server-client";
import {
  CodexOriginBridge,
  checkArguments,
  classifyCallError,
  classifyCallResult,
  type McpCallResult,
  OriginCallNotSentError,
  type OriginServer,
  requiresInput,
  toolApp,
} from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import {
  ConnectionsClosedError,
  ConnectionsService,
  DESCRIBE_BUDGET_CHARS,
  describeText,
  LIST_BUDGET_CHARS,
} from "./connections-service";
import { UNCERTAIN_RESULT } from "./direct-errors";
import { hasWriteName, isAutoTestTool, pickTestCandidates } from "./test-candidates";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-connections-service-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("ConnectionsService agent tools", () => {
  it("rejects unknown connections and tools without calling the origin", async () => {
    const calls: string[] = [];
    const service = await createService(calls);
    const saved = await service.save({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    calls.length = 0;

    const unknownConnection = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: "conn_missing",
        tool: "read_document",
      }),
    );
    const unknownTool = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: saved.id,
        tool: "delete_document",
      }),
    );

    expect(unknownConnection).toMatchObject({ success: false });
    expect(JSON.stringify(unknownConnection)).toContain("Unknown connection");
    expect(unknownTool).toMatchObject({ success: false });
    expect(JSON.stringify(unknownTool)).toContain("no tool named delete_document");
    expect(calls).toEqual([]);
  });

  it("lists connections for any agent and returns the requested document", async () => {
    const calls: string[] = [];
    const service = await createService(calls);
    const saved = await service.save({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    expect(saved.state).toBe("available");

    const listed = await service.handleTool(toolCall("list_connections", {}));
    expect(JSON.parse((listed.contentItems[0] as { text: string }).text)).toEqual({
      connections: [
        expect.objectContaining({
          connectionId: saved.id,
          name: "Docs",
          origin: "codex",
          state: "available",
        }),
      ],
      note: expect.stringContaining("describe_connection_tool"),
    });
    const read = await service.handleTool(
      toolCall("call_connection_tool", {
        connectionId: saved.id,
        tool: "read_document",
        arguments: { id: "DOC-SYNTH-42" },
      }),
    );
    expect(read).toEqual({
      success: true,
      contentItems: [{ type: "inputText", text: "DOC-SYNTH-42 body" }],
    });
  });
});

describe("ConnectionsService list size", () => {
  function bigTool(server: number, index: number) {
    return {
      name: `tool_${server}_${index}`,
      description: `Synthetic tool ${index} of server ${server}. ${"Explains a lot. ".repeat(60)}`,
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(
          Array.from({ length: 12 }, (_, key) => [
            `field_${key}`,
            { type: "string", description: `Field ${key}. ${"Long text. ".repeat(12)}` },
          ]),
        ),
        required: ["field_0", "field_1"],
      },
    };
  }

  it("keeps list_connections compact and bounded, and describes one tool in full", async () => {
    const calls: string[] = [];
    const servers: OriginServer[] = Array.from({ length: 25 }, (_, server) => ({
      name: `server_${server}`,
      title: `Server ${server}`,
      tools: [],
      unsafeTools: [],
      needsSignIn: false,
      toolsError: null,
    })) as unknown as OriginServer[];
    const service = await createService(calls, undefined, { servers });
    const ids: string[] = [];
    for (let server = 0; server < 25; server += 1) {
      const saved = await service.save({
        name: `Server ${server}`,
        server: `server_${server}`,
        tools: Array.from({ length: 60 }, (_, index) => bigTool(server, index)),
        testRead: { tool: `tool_${server}_0`, arguments: {} },
      });
      ids.push(saved.id);
    }
    // The full records are far larger than what an agent may receive in one tool result.
    expect(JSON.stringify(service.list()).length).toBeGreaterThan(1_000_000);

    const listed = await service.handleTool(toolCall("list_connections", {}));
    const raw = (listed.contentItems[0] as { text: string }).text;
    expect(listed.success).toBe(true);
    expect(raw.length).toBeLessThanOrEqual(LIST_BUDGET_CHARS);
    expect(raw).not.toContain("inputSchema");
    expect(raw).not.toContain("field_5");
    const parsed = JSON.parse(raw);
    // Every connection is there, each with some of its tools and a count of the rest.
    expect(parsed.connections.map((item: { connectionId: string }) => item.connectionId)).toEqual(
      ids,
    );
    for (const item of parsed.connections) {
      expect(item.tools.length).toBeGreaterThan(0);
      expect(item.tools.length + (item.toolsOmitted ?? 0)).toBe(60);
      expect(item.tools[0]).toMatchObject({ required: ["field_0", "field_1"] });
      expect(item.tools[0].description.length).toBeLessThanOrEqual(160);
    }
    expect(parsed.note).toContain("list_connections with a connectionId");
    expect(parsed.note).toContain("describe_connection_tool");

    // One connection: its own list, still bounded, with more of its tools.
    const one = await service.handleTool(
      toolCall("list_connections", { connectionId: ids[3] as string }),
    );
    const oneRaw = (one.contentItems[0] as { text: string }).text;
    expect(oneRaw.length).toBeLessThanOrEqual(LIST_BUDGET_CHARS);
    const oneParsed = JSON.parse(oneRaw);
    expect(oneParsed.connections).toHaveLength(1);
    expect(oneParsed.connections[0].tools).toHaveLength(60);

    // The full schema of one tool, so the agent calls it with the right inputs.
    const described = await service.handleTool(
      toolCall("describe_connection_tool", { connectionId: ids[3] as string, tool: "tool_3_42" }),
    );
    expect(described.success).toBe(true);
    const tool = JSON.parse((described.contentItems[0] as { text: string }).text);
    expect(tool).toMatchObject({
      connectionId: ids[3],
      tool: {
        name: "tool_3_42",
        inputSchema: { type: "object", required: ["field_0", "field_1"] },
      },
    });
    expect(Object.keys(tool.tool.inputSchema.properties)).toHaveLength(12);
    expect(tool.tool.description).toContain("Synthetic tool 42 of server 3.");

    const missing = await service.handleTool(
      toolCall("describe_connection_tool", { connectionId: ids[3] as string, tool: "nope" }),
    );
    expect(missing).toMatchObject({ success: false });
    expect(JSON.stringify(missing)).toContain("no tool named nope");
    const unknown = await service.handleTool(
      toolCall("list_connections", { connectionId: "conn_missing" }),
    );
    expect(unknown).toMatchObject({ success: false });
  });

  it("caps describe_connection_tool's answer and says it was cut", () => {
    const properties: Record<string, unknown> = {};
    for (let index = 0; index < 3_000; index += 1) {
      properties[`field_${index}`] = { type: "string", description: `"quoted" ${"x".repeat(40)}` };
    }
    const connection = {
      id: "conn_big",
      name: "Big",
      state: "available",
    } as unknown as McpConnection;
    const text = describeText(connection, {
      name: "huge",
      description: "d".repeat(50_000),
      inputSchema: { type: "object", properties },
    } as ConnectionTool);
    expect(text.length).toBeLessThanOrEqual(DESCRIBE_BUDGET_CHARS);
    const parsed = JSON.parse(text);
    expect(parsed.note).toMatch(/^Truncated/);
    expect(parsed.tool.name).toBe("huge");
    expect(parsed.tool.inputSchemaText.length).toBeGreaterThan(20_000);
    expect(parsed.tool.inputSchema).toBeUndefined();
    // A small tool comes whole, with no note.
    const small = JSON.parse(
      describeText(connection, {
        name: "s",
        description: "ok",
        inputSchema: { type: "object" },
      } as ConnectionTool),
    );
    expect(small.note).toBeUndefined();
    expect(small.tool.inputSchema).toEqual({ type: "object" });
  });

  it("points a rejected call at describe_connection_tool", async () => {
    const calls: string[] = [];
    const service = await createService(calls, undefined, {
      result: {
        isError: true,
        content: [{ type: "text", text: "Invalid arguments: missing required field id" }],
      },
    });
    const saved = await service.save({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    const result = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toContain("describe_connection_tool");
  });
});

describe("ConnectionsService origin call failures", () => {
  /** A real origin bridge over a fake Codex: thread/start and mcpServer/tool/call as given. */
  function originBridge(handlers: {
    start: () => Promise<unknown>;
    call?: () => Promise<unknown>;
  }): CodexOriginBridge {
    const client = {
      request: async (method: string) => {
        if (method === "thread/start") return handlers.start();
        if (method === "mcpServer/tool/call") return (handlers.call ?? (async () => ({})))();
        return {};
      },
    } as unknown as AgentClient;
    return new CodexOriginBridge(async () => client, root);
  }

  async function callWith(bridge: CodexOriginBridge) {
    const service = await createService([]);
    const saved = await service.save(DOCS);
    service.bridge.callTool = bridge.callTool.bind(bridge);
    return service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
  }

  it("reports a call that failed before it was sent as not sent, not uncertain", async () => {
    const bridge = originBridge({
      start: async () => {
        throw new Error("Codex request timed out: thread/start");
      },
    });
    await expect(bridge.callTool("docs", "read_document", {})).rejects.toBeInstanceOf(
      OriginCallNotSentError,
    );
    const result = await callWith(bridge);
    expect(result.success).toBe(false);
    const text = JSON.stringify(result);
    expect(text).not.toContain(UNCERTAIN_RESULT);
    expect(text).toContain("thread/start");
  });

  it("reports a call that timed out or lost its connection as uncertain", async () => {
    for (const message of [
      "Codex request timed out: mcpServer/tool/call",
      "connection reset by peer",
    ]) {
      const bridge = originBridge({
        start: async () => ({ thread: { id: "bridge-1" } }),
        call: async () => {
          throw new Error(message);
        },
      });
      const result = await callWith(bridge);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result)).toContain(UNCERTAIN_RESULT);
    }
  });
});

describe("ConnectionsService structured results", () => {
  it("returns only the structured JSON when the text is only a generic ack", async () => {
    const service = await createService([], undefined, {
      result: {
        content: [{ type: "text", text: "Action completed." }],
        structuredContent: { files: [{ id: "SYNTH-1", name: "Synthetic.txt" }] },
      },
    });
    const saved = await service.save(DOCS);
    expect(saved.state).toBe("available");

    const read = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
    expect(read).toEqual({
      success: true,
      contentItems: [
        { type: "inputText", text: '{"files":[{"id":"SYNTH-1","name":"Synthetic.txt"}]}' },
      ],
    });
    // The single item parses as JSON on its own.
    expect(JSON.parse((read.contentItems[0] as { text: string }).text)).toEqual({
      files: [{ id: "SYNTH-1", name: "Synthetic.txt" }],
    });
  });

  it.each([
    "Action completed",
    "  action COMPLETED.  ",
    "Success",
    "success.",
    "OK",
    "ok.",
    "",
    "   ",
  ])("treats %j as a generic ack next to structured JSON", async (text) => {
    const service = await createService([], undefined, {
      result: {
        content: [
          { type: "text", text },
          { type: "text", text: "Done." },
        ],
        structuredContent: { items: ["SYNTH-2"] },
      },
    });
    const saved = await service.save(DOCS);
    const read = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
    expect(read.contentItems).toEqual([{ type: "inputText", text: '{"items":["SYNTH-2"]}' }]);
  });

  it("puts the structured JSON first, then meaningful text", async () => {
    const service = await createService([], undefined, {
      result: {
        content: [
          { type: "text", text: "Found 1 synthetic file." },
          { type: "text", text: "Action completed." },
        ],
        structuredContent: { files: [{ id: "SYNTH-1" }] },
      },
    });
    const saved = await service.save(DOCS);
    const read = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
    expect(read.contentItems).toEqual([
      { type: "inputText", text: '{"files":[{"id":"SYNTH-1"}]}' },
      { type: "inputText", text: "Found 1 synthetic file." },
      { type: "inputText", text: "Action completed." },
    ]);
  });

  it("keeps text-only results unchanged when there is no structured content", async () => {
    const service = await createService([], undefined, {
      result: { content: [{ type: "text", text: "Action completed." }] },
    });
    const saved = await service.save(DOCS);
    const read = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
    expect(read.contentItems).toEqual([{ type: "inputText", text: "Action completed." }]);
  });

  it("counts a structured-only test read as success", () => {
    expect(
      classifyCallResult({ content: [], structuredContent: { items: [] } }, "docs"),
    ).toMatchObject({ state: "available" });
  });
});

describe("ConnectionsService app scopes", () => {
  it("tells a tool's app from Codex Apps connector metadata or a dotted name", () => {
    expect(
      toolApp("google_drive_search", {
        connector_id: "connector_drive",
        connector_name: "google_drive",
        connector_display_name: "Google Drive",
      }),
    ).toEqual({ id: "connector_drive", name: "Google Drive" });
    expect(toolApp("google_drive.search", null, true)).toEqual({
      id: "google_drive",
      name: "google_drive",
    });
    // An ordinary server's dotted names are not apps.
    expect(toolApp("repo.list", null)).toBeNull();
    expect(toolApp("search", {}, true)).toBeNull();
  });

  it("never widens an unscoped connection beyond the tools saved at confirm time", async () => {
    const docs = (names: string[]): OriginServer => ({
      name: "docs",
      title: "Docs",
      pluginId: null,
      tools: names.map((name) => ({ name, description: name })),
      apps: [],
      unsafeTools: [],
      needsSignIn: false,
      toolsError: null,
    });
    const servers = [docs(["read_document", "delete_everything"])];
    const service = await createService([], undefined, { servers });
    const saved = await service.save({
      ...DOCS,
      tools: [
        { name: "read_document", description: "Read a document" },
        { name: "gone_tool", description: "No longer offered" },
      ],
    });
    expect(saved.state).toBe("available");
    expect(saved.tools.map((tool) => tool.name)).toEqual(["read_document"]);

    servers[0] = docs(["read_document", "delete_everything", "new_tool"]);
    const retested = await service.test(saved.id);
    expect(retested.tools.map((tool) => tool.name)).toEqual(["read_document"]);
  });

  it("keeps a scoped connection to its app's tools and rejects calls outside it", async () => {
    const calls: string[] = [];
    const service = await createService(calls, undefined, { servers: [appsOrigin()] });
    const saved = await service.save({
      name: "Google Drive",
      server: "codex_apps",
      app: { id: "connector_drive", name: "Google Drive" },
      tools: [{ name: "google_drive_search", description: "Search Drive" }],
      testRead: { tool: "google_drive_search", arguments: { query: "synthetic" } },
    });
    expect(saved.state).toBe("available");
    // The retest refreshes tools from the aggregated server, but only the scoped app's.
    expect(saved.tools.map((tool) => tool.name)).toEqual([
      "google_drive_search",
      "google_drive_fetch",
    ]);

    const listed = await service.handleTool(toolCall("list_connections", {}));
    const connection = JSON.parse((listed.contentItems[0] as { text: string }).text).connections[0];
    expect(connection.app).toBe("Google Drive");
    expect(connection.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "google_drive_search",
      "google_drive_fetch",
    ]);

    calls.length = 0;
    const outside = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "synthetic_pay_send" }),
    );
    expect(outside.success).toBe(false);
    expect(JSON.stringify(outside)).toContain("limited to Google Drive");
    expect(calls).toEqual([]);
  });

  it("keeps one stable id per origin, server and app scope", async () => {
    const service = await createService([], undefined, { servers: [appsOrigin()] });
    const input = (id: string, name: string, tool: string) => ({
      name,
      server: "codex_apps",
      app: { id, name },
      tools: [{ name: tool, description: tool }],
      testRead: { tool, arguments: {} },
    });
    const drive = await service.add(
      input("connector_drive", "Google Drive", "google_drive_search"),
    );
    const gmail = await service.add(input("connector_gmail", "Gmail", "gmail_search"));
    const driveAgain = await service.add(
      input("connector_drive", "Google Drive", "google_drive_fetch"),
    );
    expect(gmail.id).not.toBe(drive.id);
    expect(driveAgain.id).toBe(drive.id);
    expect(service.list()).toHaveLength(2);
  });
});

describe("ConnectionsService test reads", () => {
  it("joins a test already in flight instead of starting a second read", async () => {
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = await createService(calls, gate);
    const saved = await service.add({
      name: "Docs",
      server: "docs",
      tools: [{ name: "read_document", description: "Read a document" }],
      testRead: { tool: "read_document", arguments: {} },
    });

    const first = service.test(saved.id);
    const second = service.test(saved.id);
    expect(second).toBe(first);
    release();
    await expect(first).resolves.toMatchObject({ state: "available" });
    expect(calls).toEqual(["docs.read_document"]);
    await expect(service.test(saved.id)).resolves.toMatchObject({ state: "available" });
    expect(calls).toHaveLength(2);
  });
});

describe("ConnectionsService stop", () => {
  it("returns within its deadline and keeps the state a cut-off test read replaced", async () => {
    const calls: string[] = [];
    let gate: Promise<void> = Promise.resolve();
    const service = await createService(calls, () => gate);
    const saved = await service.save(DOCS);
    expect(saved).toMatchObject({ state: "available" });
    const before = service.list()[0];

    // The next read hangs until the Codex client it runs on is stopped, which fails it.
    let cutOff: (error: Error) => void = () => undefined;
    gate = new Promise<void>((_resolve, reject) => {
      cutOff = reject;
    });
    const running = service.test(saved.id);
    await waitFor(() => calls.length === 2);
    expect(service.list()[0]?.state).toBe("testing");

    const started = Date.now();
    await service.stop(100);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(service.list()[0]).toEqual(before);

    cutOff(new Error("Codex app-server closed"));
    await expect(running).resolves.toEqual(before);
    expect(service.list()[0]).toEqual(before);
    const reopened = new ConnectionStore(root);
    await reopened.initialize();
    expect(reopened.list()[0]).toEqual(before);
  });

  it("starts no test read or save once stopped", async () => {
    const calls: string[] = [];
    const service = await createService(calls);
    const saved = await service.save(DOCS);
    await service.stop(100);
    calls.length = 0;

    await expect(service.test(saved.id)).rejects.toBeInstanceOf(ConnectionsClosedError);
    await expect(service.save({ ...DOCS, name: "Other" })).rejects.toBeInstanceOf(
      ConnectionsClosedError,
    );
    expect(calls).toEqual([]);
    expect(service.list()).toEqual([expect.objectContaining({ id: saved.id, state: "available" })]);
  });

  it("drops a test read still queued behind a stopped one", async () => {
    const calls: string[] = [];
    const gate = new Promise<void>(() => undefined);
    const service = await createService(calls, gate, { servers: [appsOrigin()] });
    const drive = await service.add({
      name: "Google Drive",
      server: "codex_apps",
      app: { id: "connector_drive", name: "Google Drive" },
      tools: [{ name: "google_drive_search", description: "Search Drive" }],
      testRead: { tool: "google_drive_search", arguments: { query: "synthetic" } },
    });
    const gmail = await service.add({
      name: "Gmail",
      server: "codex_apps",
      app: { id: "connector_gmail", name: "Gmail" },
      tools: [{ name: "gmail_search", description: "Search mail" }],
      testRead: { tool: "gmail_search", arguments: { query: "synthetic" } },
    });
    void service.test(drive.id).catch(() => undefined);
    const queued = service.test(gmail.id);
    await waitFor(() => calls.length === 1);

    await service.stop(50);
    await expect(queued).resolves.toMatchObject({ id: gmail.id, state: "testing" });
    expect(calls).toEqual(["codex_apps.google_drive_search"]);
  });
});

describe("ConnectionsService connections without a test read", () => {
  it("lands as unavailable without calling the origin and never becomes available", async () => {
    const calls: string[] = [];
    const service = await createService(calls);
    const saved = await service.save({ ...DOCS, testRead: null });
    expect(saved).toMatchObject({
      state: "unavailable",
      failure: "no-test-read",
      reason: "No read-only tool without required inputs; ask the assistant to pick one.",
      testRead: null,
    });
    await expect(service.test(saved.id)).resolves.toMatchObject({ state: "unavailable" });
    expect(calls).toEqual([]);
  });

  it("reports sign-in first when the origin needs it", async () => {
    const service = await createService([], undefined, {
      servers: [
        {
          name: "docs",
          title: "Docs",
          pluginId: null,
          tools: [],
          apps: [],
          unsafeTools: [],
          needsSignIn: true,
          toolsError: null,
        },
      ],
    });
    await expect(service.save({ ...DOCS, testRead: null })).resolves.toMatchObject({
      state: "needs-origin-auth",
    });
  });
});

describe("ConnectionsService test reads per server", () => {
  it("runs one test read per server at a time so elicitations land on the right app", async () => {
    const elicitations = new Set<string>();
    const running = new Map<string, number>();
    const peaks = new Map<string, number>();
    const docs = {
      name: "docs",
      title: "Docs",
      pluginId: null,
      tools: [{ name: "read_document", description: "Read a document" }],
      apps: [],
      unsafeTools: [],
      needsSignIn: false,
      toolsError: null,
    };
    const bridge = {
      reset: () => undefined,
      listServers: async () => [appsOrigin(), docs],
      takeElicitation: (server: string) => elicitations.delete(server),
      callTool: async (server: string, tool: string): Promise<McpCallResult> => {
        const now = (running.get(server) ?? 0) + 1;
        running.set(server, now);
        peaks.set(server, Math.max(peaks.get(server) ?? 0, now));
        // Gmail asks for interaction (declined); Drive answers after Gmail's request lands.
        if (tool === "gmail_search") elicitations.add(server);
        await new Promise((resolve) => setTimeout(resolve, tool === "gmail_search" ? 1 : 10));
        running.set(server, (running.get(server) ?? 1) - 1);
        return tool === "gmail_search"
          ? { content: [{ type: "text", text: "Elicitation declined." }], isError: true }
          : { content: [{ type: "text", text: "ok" }] };
      },
    } as unknown as CodexOriginBridge;
    const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined);
    await service.initialize();
    const scoped = (id: string, name: string, tool: string) => ({
      name,
      server: "codex_apps",
      app: { id, name },
      tools: [{ name: tool, description: tool }],
      testRead: { tool, arguments: {} },
    });
    const drive = await service.add(
      scoped("connector_drive", "Google Drive", "google_drive_search"),
    );
    const gmail = await service.add(scoped("connector_gmail", "Gmail", "gmail_search"));
    const doc = await service.add(DOCS);

    const [driveTested, gmailTested, docTested] = await Promise.all([
      service.test(drive.id),
      service.test(gmail.id),
      service.test(doc.id),
    ]);

    expect(driveTested.state).toBe("available");
    expect(gmailTested).toMatchObject({
      state: "needs-origin-auth",
      reason: expect.stringContaining("asked for interaction"),
    });
    expect(docTested.state).toBe("available");
    expect(peaks.get("codex_apps")).toBe(1);
    // A different server is not held back by the codex_apps queue.
    expect(peaks.get("docs")).toBe(1);
  });

  it("keeps a server's queue running after a failed test read", async () => {
    let fail = true;
    const service = await createService([]);
    const saved = await service.add(DOCS);
    const bridgeCall = service.bridge.callTool.bind(service.bridge);
    service.bridge.callTool = (async (...args: Parameters<typeof bridgeCall>) => {
      if (fail) {
        fail = false;
        throw new Error("Codex stopped.");
      }
      return bridgeCall(...args);
    }) as typeof bridgeCall;

    await expect(service.test(saved.id)).resolves.toMatchObject({ state: "unavailable" });
    await expect(service.test(saved.id)).resolves.toMatchObject({ state: "available" });
  });
});

describe("checkArguments", () => {
  const schema = {
    type: "object",
    properties: { fileId: { type: "string" } },
    required: ["fileId"],
  };

  it("follows JSON Schema: undeclared keys are allowed unless additionalProperties is false", () => {
    expect(checkArguments(schema, { fileId: "x", extra: 1 })).toMatchObject({
      missing: [],
      unknown: [],
    });
    expect(
      checkArguments({ ...schema, additionalProperties: {} }, { fileId: "x", extra: 1 }).unknown,
    ).toEqual([]);
    expect(
      checkArguments({ ...schema, additionalProperties: false }, { fileId: "x", extra: 1 }).unknown,
    ).toEqual(["extra"]);
  });

  it("counts null as present for a required key and undefined as missing", () => {
    expect(checkArguments(schema, { fileId: null }).missing).toEqual([]);
    expect(checkArguments(schema, {}).missing).toEqual(["fileId"]);
  });

  it("requires one branch of anyOf or oneOf and every allOf branch", () => {
    const either = {
      type: "object",
      properties: { message_id: {}, thread_id: {} },
      anyOf: [{ required: ["message_id"] }, { required: ["thread_id"] }],
    };
    expect(checkArguments(either, {}).alternatives).toEqual([["message_id", "thread_id"]]);
    expect(checkArguments(either, { thread_id: "T-1" }).alternatives).toEqual([]);
    expect(requiresInput(either)).toBe(true);
    expect(requiresInput({ oneOf: [{ required: ["a"] }, { properties: {} }] })).toBe(false);
    expect(checkArguments({ allOf: [{ required: ["doc"] }] }, {}).missing).toEqual(["doc"]);
    expect(requiresInput(undefined)).toBe(false);
  });
});

describe("pickTestCandidates", () => {
  it("ranks read-only tools without inputs and never picks one that writes", () => {
    const picked = pickTestCandidates([
      { name: "create_issue", description: "" },
      { name: "get_issue", description: "", inputSchema: { required: ["id"] } },
      { name: "search", description: "", inputSchema: { properties: { q: {} } } },
      { name: "list_repos", description: "" },
      { name: "export_report", description: "", writes: true },
      { name: "whoami", description: "", readOnly: true },
      { name: "sendMessage", description: "" },
      { name: "status", description: "" },
    ]);
    expect(picked.map((item) => item.tool)).toEqual(["whoami", "list_repos", "search"]);
    expect(picked.every((item) => Object.keys(item.arguments).length === 0)).toBe(true);
  });

  it("picks only tools that say they read or start with a read verb", () => {
    const picked = pickTestCandidates(
      [
        { name: "pets.logout", description: "" },
        { name: "space.sync_now", description: "" },
        { name: "pets.list_pets", description: "" },
        { name: "pets.get_current_user", description: "" },
        { name: "space.list_spaces", description: "" },
        { name: "pets.get_and_delete", description: "" },
        { name: "pets.get_and_delete_hinted", description: "", readOnly: true },
        { name: "space.request_access", description: "" },
        { name: "space.follow_space", description: "" },
        { name: "space.check_in", description: "" },
      ],
      10,
    );
    expect(picked.map((item) => item.tool)).toEqual([
      "pets.get_current_user",
      "pets.list_pets",
      "space.list_spaces",
    ]);
  });

  it("allows a tool marked readOnlyHint with an unusual name, but never a write word", () => {
    const picked = pickTestCandidates([
      { name: "space.pulse", description: "", readOnly: true },
      { name: "space.sync_pulse", description: "", readOnly: true },
      { name: "space.pulse_check", description: "" },
      { name: "space.check_status", description: "" },
      { name: "github_list_repos", description: "", app: { id: "github", name: "GitHub" } },
    ]);
    expect(picked.map((item) => item.tool)).toEqual([
      "space.pulse",
      "github_list_repos",
      "space.check_status",
    ]);
  });

  it("vetoes write words in model-chosen names without vetoing nouns", () => {
    expect(hasWriteName("pets.logout")).toBe(true);
    expect(hasWriteName("space.sync_now")).toBe(true);
    expect(hasWriteName("get_and_delete")).toBe(true);
    expect(hasWriteName("star_repo")).toBe(true);
    expect(hasWriteName("generateReport")).toBe(true);
    expect(hasWriteName("get_pull_request")).toBe(false);
    expect(hasWriteName("list_starred_repos")).toBe(false);
    expect(hasWriteName("get_lock_status")).toBe(false);
  });

  it("does not pick unannotated chained, credential or session actions on its own", () => {
    const auto = (name: string) => isAutoTestTool({ name, description: "" });
    for (const name of [
      "fetch_new_token",
      "get_or_init",
      "get_and_reserve",
      "list_then_wipe",
      "search_and_replace",
      "current_session_end",
      "get_otp",
    ]) {
      expect(auto(name), name).toBe(false);
    }
    expect(auto("sites.list_sites")).toBe(true);
    expect(auto("github.get_profile")).toBe(true);
    expect(auto("google_drive.recent_documents")).toBe(true);
  });
});

describe("ConnectionsService test read candidates", () => {
  const twoReads = {
    ...DOCS,
    tools: [
      { name: "read_document", description: "Read a document" },
      { name: "list_documents", description: "List documents" },
    ],
    testCandidates: [
      { tool: "read_document", arguments: {} },
      { tool: "list_documents", arguments: {} },
    ],
  };
  const docsServer = (tools: string[]): OriginServer => ({
    name: "docs",
    title: "Docs",
    pluginId: null,
    tools: tools.map((name) => ({ name, description: name })),
    apps: [],
    unsafeTools: [],
    needsSignIn: false,
    toolsError: null,
  });

  it("tries the next read when the server no longer offers the first", async () => {
    const calls: string[] = [];
    const service = await createService(calls, undefined, {
      servers: [docsServer(["list_documents"])],
    });

    const saved = await service.save(twoReads);

    expect(saved).toMatchObject({
      state: "available",
      testRead: { tool: "list_documents" },
      testCandidates: [{ tool: "list_documents" }, { tool: "read_document" }],
    });
    expect(calls).toEqual(["docs.list_documents"]);
  });

  it("stops at a transport failure instead of trying the next read", async () => {
    const calls: string[] = [];
    const service = await createService(calls, undefined, {
      servers: [docsServer(["read_document", "list_documents"])],
    });
    service.bridge.callTool = (async (server: string, tool: string) => {
      calls.push(`${server}.${tool}`);
      throw new Error("connection reset by peer");
    }) as typeof service.bridge.callTool;

    const saved = await service.save(twoReads);

    expect(saved).toMatchObject({ state: "unavailable", failure: "transport" });
    expect(saved.reason).not.toContain("Tried:");
    expect(calls).toEqual(["docs.read_document"]);
  });

  it("stops when Codex no longer lists the server instead of trying the next read", async () => {
    const calls: string[] = [];
    const service = await createService(calls, undefined, {
      servers: [docsServer(["read_document", "list_documents"])],
    });
    service.bridge.callTool = (async (server: string, tool: string) => {
      calls.push(`${server}.${tool}`);
      throw new Error("unknown MCP server docs");
    }) as typeof service.bridge.callTool;

    const saved = await service.save(twoReads);

    expect(saved).toMatchObject({ state: "unavailable", failure: "not-found" });
    expect(saved.reason).not.toContain("Tried:");
    expect(calls).toEqual(["docs.read_document"]);
  });

  it("still retests a record saved before Bastion kept candidates", async () => {
    await writeFile(
      join(root, "connections.json"),
      JSON.stringify({
        version: 1,
        connections: [
          {
            id: "conn_old",
            name: "Docs",
            origin: "codex",
            reference: { kind: "origin-app-server", server: "docs" },
            tools: [{ name: "read_document", description: "Read a document" }],
            testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
            state: "available",
            failure: null,
            reason: null,
            createdAt: "2026-12-01T00:00:00.000Z",
            testedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      }),
    );
    const calls: string[] = [];
    const service = await createService(calls);

    await expect(service.test("conn_old")).resolves.toMatchObject({
      state: "available",
      testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
    });
    expect(calls).toEqual(["docs.read_document"]);
  });
});

describe("connection outcome classification", () => {
  it("treats rejected test arguments as Bastion's problem, not the origin's", () => {
    // Codex 0.171 relays the server's -32602; 0.144.1 wraps it as -32603 "Mcp error: -32602".
    for (const error of [
      new AppServerError("Invalid params: missing required argument fileId", -32602),
      new AppServerError(
        "tool call failed for `drive/get_file`: Mcp error: -32602: Invalid params: missing required argument fileId",
        -32603,
      ),
    ]) {
      const outcome = classifyCallError(error, "drive");
      expect(outcome).toMatchObject({ state: "unavailable", failure: "invalid-arguments" });
      expect(outcome.reason).toMatch(
        /^The test read's arguments were rejected: .*fileId.*\. Ask the assistant for a new test\.$/,
      );
    }
    expect(
      classifyCallResult(
        {
          content: [{ type: "text", text: "Invalid argument: fileId is required (token=TEST-x)" }],
          isError: true,
        },
        "drive",
      ),
    ).toMatchObject({
      failure: "invalid-arguments",
      reason: expect.not.stringContaining("TEST-x"),
    });
  });

  it("keeps the JSON-RPC code of a failure wrapped before the call was sent", () => {
    // thread/start answers -32601 in words that match none of the usual patterns.
    const cause = new AppServerError("thread/start: no handler registered", -32601);
    const wrapped = new OriginCallNotSentError(cause);
    expect(wrapped.cause).toBe(cause);
    expect(wrapped.code).toBe(-32601);
    expect(classifyCallError(wrapped, "drive")).toMatchObject({
      state: "unavailable",
      failure: "incompatible",
    });
    expect(
      classifyCallError(
        new OriginCallNotSentError(new AppServerError("bad request shape", -32602)),
        "drive",
      ),
    ).toMatchObject({ failure: "invalid-arguments" });
    expect(
      classifyCallError(new OriginCallNotSentError(new Error("socket closed")), "drive"),
    ).toMatchObject({ failure: "transport" });
  });

  it("tells an agent that the tool rejected its arguments", async () => {
    const service = await createService([], undefined, {
      result: {
        content: [{ type: "text", text: "Missing required parameter fileId" }],
        isError: true,
      },
    });
    const saved = await service.add(DOCS);
    const call = await service.handleTool(
      toolCall("call_connection_tool", { connectionId: saved.id, tool: "read_document" }),
    );
    expect(call.success).toBe(false);
    expect(JSON.stringify(call)).toContain("The tool rejected its arguments: Missing required");
  });

  it("does not mistake ordinary words for sign-in problems", () => {
    expect(
      classifyCallResult(
        { content: [{ type: "text", text: "No catalog in this workspace." }], isError: true },
        "docs",
      ),
    ).toMatchObject({ state: "unavailable", failure: "tool-error" });
    expect(
      classifyCallError(new Error("Failed to log in: OAuth token expired"), "docs"),
    ).toMatchObject({ state: "needs-origin-auth", failure: "authorization" });
    expect(classifyCallError(new Error("HTTP 403 Forbidden"), "docs")).toMatchObject({
      state: "needs-origin-auth",
    });
  });
});

const DOCS = {
  name: "Docs",
  server: "docs",
  tools: [{ name: "read_document", description: "Read a document" }],
  testRead: { tool: "read_document", arguments: {} },
};

function appsOrigin(): OriginServer {
  const tool = (name: string, id: string, label: string) => ({
    name,
    description: name,
    app: { id, name: label },
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  });
  const tools = [
    tool("google_drive_search", "connector_drive", "Google Drive"),
    tool("google_drive_fetch", "connector_drive", "Google Drive"),
    tool("gmail_search", "connector_gmail", "Gmail"),
    { ...tool("synthetic_pay_send", "connector_pix", "Synthetic Pay"), writes: true },
  ];
  return {
    name: "codex_apps",
    title: null,
    pluginId: null,
    tools,
    apps: [],
    unsafeTools: ["synthetic_pay_send"],
    needsSignIn: false,
    toolsError: null,
  };
}

async function createService(
  calls: string[],
  gate?: Promise<void> | (() => Promise<void>),
  options: { result?: McpCallResult; servers?: OriginServer[] } = {},
): Promise<ConnectionsService> {
  const bridge = {
    reset: () => undefined,
    listServers: async () =>
      options.servers ?? [
        {
          name: "docs",
          title: "Docs",
          tools: [{ name: "read_document", description: "Read a document" }],
          unsafeTools: [],
          needsSignIn: false,
          toolsError: null,
        },
      ],
    takeElicitation: () => false,
    callTool: async (server: string, tool: string): Promise<McpCallResult> => {
      calls.push(`${server}.${tool}`);
      await (typeof gate === "function" ? gate() : gate);
      return options.result ?? { content: [{ type: "text", text: "DOC-SYNTH-42 body" }] };
    },
  } as unknown as CodexOriginBridge;
  const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined);
  await service.initialize();
  return service;
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !check(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(check()).toBe(true);
}

function toolCall(tool: string, args: Record<string, unknown>) {
  return {
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_connections",
    tool,
    arguments: args,
  };
}
