// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { toolItemText } from "../conversation-snapshots";
import {
  type AcpOwnTools,
  type AcpToolCallState,
  acpNativeToolCall,
  acpNativeToolResult,
  claudeMcpToolName,
  claudeNativeToolCalls,
  claudeNativeToolResults,
  codexNativeToolItems,
  copilotNativeToolCall,
  copilotNativeToolResult,
  holdsToolName,
  isAcpToolCallFinished,
  isAcpToolCallRunning,
  isClaudeMcpToolOf,
  isNativeToolCallItem,
  isNativeToolResultItem,
  isOwnAcpToolCall,
  mergeAcpToolCall,
  nativeToolCall,
  nativeToolInputText,
  nativeToolItems,
  nativeToolOutputText,
  nativeToolResult,
  nativeToolResultId,
} from "./native-tools";

// The adapters import this module: loading it must never load the database.
vi.mock("node:sqlite", () => {
  throw new Error("native-tools must not load node:sqlite.");
});

/** More than 300,000 characters of ordinary output. */
const LONG_OUTPUT = `${"line of output with words\n".repeat(12_000)}the end`;
/** What an encoded image looks like: 4,000 characters over the whole base64 alphabet. */
const BASE64 = Buffer.from(
  Array.from({ length: 3_000 }, (_, index) => (index * 7_919 + 13) % 256),
).toString("base64");

describe("native tool items", () => {
  it("builds the call and its result as one linked pair", () => {
    const call = nativeToolCall("call_1", "shell", { command: "ls" });
    const result = nativeToolResult("call_1", "shell", "file-a", false);
    expect(call).toStrictEqual({
      type: "toolCall",
      id: "call_1",
      name: "shell",
      input: { command: "ls" },
    });
    expect(result).toStrictEqual({
      type: "toolResult",
      id: "call_1:result",
      callId: "call_1",
      name: "shell",
      output: "file-a",
      isError: false,
    });
    expect(result.callId).toBe(call.id);
    expect(nativeToolResultId("call_1")).toBe("call_1:result");
    expect(isNativeToolCallItem(call)).toBe(true);
    expect(isNativeToolCallItem(result)).toBe(false);
    expect(isNativeToolResultItem(result)).toBe(true);
    expect(isNativeToolResultItem(call)).toBe(false);
    expect(isNativeToolResultItem({ type: "toolResult", id: "x:result" })).toBe(false);
    expect(isNativeToolCallItem(null)).toBe(false);
  });

  it("names a tool in one line and leaves the name out of a result that has none", () => {
    expect(nativeToolCall("c", undefined, undefined)).toStrictEqual({
      type: "toolCall",
      id: "c",
      name: "tool",
      input: null,
    });
    expect(nativeToolCall("c", "Run\n  the   tests ", {}).name).toBe("Run the tests");
    const long = nativeToolCall("c", `git log ${"--oneline ".repeat(20)}`, {}).name;
    expect([...long]).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
    expect(nativeToolResult("c", undefined, "out", true)).toStrictEqual({
      type: "toolResult",
      id: "c:result",
      callId: "c",
      output: "out",
      isError: true,
    });
  });

  it("is not a tool step on screen: a result item has no label", () => {
    const result = nativeToolResult("call_1", "shell", "file-a", false);
    expect(toolItemText({ ...result })).toBeNull();
  });
});

describe("native tool text", () => {
  it("keeps text exactly as it is, whatever its length", () => {
    expect(LONG_OUTPUT.length).toBeGreaterThan(300_000);
    expect(nativeToolOutputText(LONG_OUTPUT)).toBe(LONG_OUTPUT);
    expect(nativeToolOutputText("  two\n\nlines  ")).toBe("  two\n\nlines  ");
    expect(nativeToolOutputText("")).toBe("");
    expect(nativeToolOutputText(null)).toBe("");
    expect(nativeToolOutputText(undefined)).toBe("");
    expect(nativeToolOutputText(42)).toBe("42");
    expect(nativeToolOutputText(false)).toBe("false");
  });

  it("reads content blocks as their text, one block per line", () => {
    expect(
      nativeToolOutputText([
        { type: "text", text: "first" },
        { type: "text", text: "second" },
      ]),
    ).toBe("first\nsecond");
    expect(nativeToolOutputText({ type: "text", text: "alone" })).toBe("alone");
    expect(nativeToolOutputText([{ type: "text", text: LONG_OUTPUT }])).toBe(LONG_OUTPUT);
    expect(nativeToolOutputText([])).toBe("");
  });

  it("reads an MCP result as its blocks, or as its structured content when no block has text", () => {
    expect(
      nativeToolOutputText({
        content: [{ type: "text", text: "found 3" }],
        structuredContent: { count: 3 },
        isError: false,
      }),
    ).toBe("found 3");
    expect(nativeToolOutputText({ content: [], structuredContent: { count: 3 } })).toBe(
      '{"count":3}',
    );
    expect(nativeToolOutputText({ content: [] })).toBe("");
  });

  it("puts a short placeholder where an image, audio or binary resource is, never its base64", () => {
    expect(nativeToolOutputText({ type: "image", data: BASE64, mimeType: "image/png" })).toBe(
      "[image image/png]",
    );
    // Claude gives the data in a source.
    expect(
      nativeToolOutputText({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: BASE64 },
      }),
    ).toBe("[image image/jpeg]");
    expect(
      nativeToolOutputText({ type: "image", source: { type: "url", url: "https://a.test/b.png" } }),
    ).toBe("[image https://a.test/b.png]");
    expect(nativeToolOutputText({ type: "audio", data: BASE64, mimeType: "audio/wav" })).toBe(
      "[audio audio/wav]",
    );
    expect(
      nativeToolOutputText({
        type: "resource",
        resource: { uri: "file:///report.pdf", blob: BASE64, mimeType: "application/pdf" },
      }),
    ).toBe("[resource file:///report.pdf application/pdf]");
    expect(
      nativeToolOutputText({
        type: "resource",
        resource: { uri: "file:///notes.txt", text: "the notes" },
      }),
    ).toBe("[resource file:///notes.txt]\nthe notes");
    expect(
      nativeToolOutputText({ type: "resource_link", uri: "file:///b.txt", name: "b.txt" }),
    ).toBe("[resource link file:///b.txt]");

    const mixed = nativeToolOutputText([
      { type: "text", text: "Screenshot taken." },
      { type: "image", data: BASE64, mimeType: "image/png" },
    ]);
    expect(mixed).toBe("Screenshot taken.\n[image image/png]");
    expect(mixed).not.toContain(BASE64.slice(0, 40));
  });

  it("puts a placeholder where binary data sits inside a structure", () => {
    expect(nativeToolOutputText({ screenshot: `data:image/png;base64,${BASE64}` })).toBe(
      '{"screenshot":"[image image/png]"}',
    );
    expect(nativeToolOutputText({ file: `data:application/pdf;base64,${BASE64}` })).toBe(
      '{"file":"[binary data application/pdf]"}',
    );
    expect(nativeToolOutputText({ status: "completed", result: BASE64 })).toBe(
      '{"status":"completed","result":"[binary data 4000 characters]"}',
    );
    expect(
      nativeToolOutputText({
        picture: { type: "image", data: BASE64, mimeType: "image/png" },
        source: { type: "base64", media_type: "image/png", data: BASE64 },
        file: { uri: "file:///x.bin", blob: BASE64, mimeType: "application/octet-stream" },
      }),
    ).toBe(
      '{"picture":"[image image/png]","source":"[binary data image/png]","file":"[resource file:///x.bin application/octet-stream]"}',
    );
  });

  it("never takes long text for binary data", () => {
    // Unbroken, but not encoded data: a run of one letter, a long number, hex.
    const run = "x".repeat(300_000);
    expect(nativeToolOutputText({ out: run })).toBe(`{"out":"${run}"}`);
    const digits = "1234567890".repeat(400);
    expect(nativeToolOutputText({ out: digits })).toBe(`{"out":"${digits}"}`);
    const hex = "00ff7a".repeat(600);
    expect(nativeToolOutputText({ out: hex })).toBe(`{"out":"${hex}"}`);
    // Text with spaces is never one, and a text block or a string output is kept as given.
    expect(nativeToolOutputText({ out: LONG_OUTPUT })).toContain("line of output with words\n");
    expect(nativeToolOutputText(BASE64)).toBe(BASE64);
    expect(nativeToolOutputText([{ type: "text", text: BASE64 }])).toBe(BASE64);
  });

  it("keeps anything else as JSON, with real line breaks so every word can be found", () => {
    expect(nativeToolOutputText({ stdout: "a\nfoo bar\tbaz\r", code: 0 })).toBe(
      '{"stdout":"a\nfoo bar\tbaz\r","code":0}',
    );
    // Other escapes stay as JSON wrote them: a backslash before "n" is not a line break.
    expect(nativeToolOutputText({ path: "C:\\new\\table", quote: 'say "hi"' })).toBe(
      '{"path":"C:\\\\new\\\\table","quote":"say \\"hi\\""}',
    );
    expect(nativeToolOutputText([1, "two", { three: 3 }])).toBe('[1,"two",{"three":3}]');
    expect(nativeToolOutputText({ type: "custom", value: 1 })).toBe('{"type":"custom","value":1}');
    expect(nativeToolOutputText([{ type: "tool_reference", tool_name: "x" }])).toBe(
      '{"type":"tool_reference","tool_name":"x"}',
    );
  });

  it("keeps a structure whose type only looks like a content block", () => {
    expect(nativeToolOutputText({ type: "session", user: "ana" })).toBe(
      '{"type":"session","user":"ana"}',
    );
    expect(nativeToolOutputText({ type: "text", file: { path: "/a", content: "body" } })).toBe(
      '{"type":"text","file":{"path":"/a","content":"body"}}',
    );
    expect(nativeToolOutputText({ type: "terminal", rows: 24 })).toBe(
      '{"type":"terminal","rows":24}',
    );
    expect(nativeToolOutputText({ type: "diff", files: 2 })).toBe('{"type":"diff","files":2}');
    expect(nativeToolOutputText({ type: "resource", id: 7 })).toBe('{"type":"resource","id":7}');
    // An image that is described, not given.
    expect(nativeToolOutputText({ type: "image", path: "/tmp/a.png", width: 640 })).toBe(
      '{"type":"image","path":"/tmp/a.png","width":640}',
    );
  });

  it("never throws on a value JSON cannot write", () => {
    const loop: Record<string, unknown> = { name: "loop" };
    loop.self = loop;
    expect(nativeToolOutputText(loop)).toBe('{"name":"loop","self":"[repeated]"}');
    expect(nativeToolOutputText({ big: 10n })).toBe('{"big":"10"}');
    expect(
      nativeToolOutputText({
        toJSON() {
          throw new Error("no");
        },
      }),
    ).toBe("");
  });

  it("reads what ACP and Copilot wrap around a tool's content", () => {
    expect(
      nativeToolOutputText([{ type: "content", content: { type: "text", text: "done" } }]),
    ).toBe("done");
    expect(
      nativeToolOutputText([{ type: "diff", path: "/a.ts", oldText: "old", newText: "new" }]),
    ).toBe("[diff /a.ts]\n--- before\nold\n+++ after\nnew");
    // A new file has no earlier text.
    expect(
      nativeToolOutputText([{ type: "diff", path: "/new.ts", oldText: null, newText: "created" }]),
    ).toBe("[diff /new.ts]\n+++ after\ncreated");
    expect(nativeToolOutputText([{ type: "terminal", terminalId: "term-1" }])).toBe(
      "[terminal term-1]",
    );
    expect(nativeToolOutputText([{ type: "session", sessionId: "s1" }])).toBe("[session s1]");
    expect(nativeToolOutputText([{ type: "terminal", text: "boom", exitCode: 2 }])).toBe(
      "boom\n[exit code 2]",
    );
    expect(nativeToolOutputText([{ type: "terminal", text: "fine", exitCode: 0 }])).toBe("fine");
    expect(
      nativeToolOutputText([
        {
          type: "shell_exit",
          shellId: "1",
          exitCode: 1,
          outputPreview: "partial",
          outputFilePath: "/tmp/out.txt",
        },
      ]),
    ).toBe("partial\n[exit code 1]\n[full output /tmp/out.txt]");
  });

  it("writes arguments as text: a string as it is, a structure as searchable JSON", () => {
    expect(nativeToolInputText(undefined)).toBe("");
    expect(nativeToolInputText(null)).toBe("");
    expect(nativeToolInputText("plain text")).toBe("plain text");
    expect(nativeToolInputText({ command: "echo a\nfoo", timeout: 5 })).toBe(
      '{"command":"echo a\nfoo","timeout":5}',
    );
    expect(nativeToolInputText({ image: `data:image/png;base64,${BASE64}` })).toBe(
      '{"image":"[image image/png]"}',
    );
  });
});

describe("Codex items", () => {
  const command = {
    type: "commandExecution",
    id: "cmd_1",
    command: "npm test",
    cwd: "/repo",
    status: "inProgress",
  };
  const commandCall = {
    type: "toolCall",
    id: "cmd_1",
    name: "shell",
    input: { command: "npm test", cwd: "/repo" },
  };

  it("gives the call when the item starts, and the call with its result when it completes", () => {
    expect(codexNativeToolItems(command, false)).toStrictEqual([commandCall]);
    const completed = {
      ...command,
      status: "completed",
      aggregatedOutput: "12 passed\n",
      exitCode: 0,
      durationMs: 1_200,
    };
    expect(codexNativeToolItems(completed, true)).toStrictEqual([
      commandCall,
      {
        type: "toolResult",
        id: "cmd_1:result",
        callId: "cmd_1",
        name: "shell",
        output: "12 passed\n",
        isError: false,
      },
    ]);
  });

  it("passes a 300,000-character output through in full", () => {
    const items = codexNativeToolItems(
      { ...command, status: "completed", aggregatedOutput: LONG_OUTPUT, exitCode: 0 },
      true,
    );
    expect(items[1]).toMatchObject({ type: "toolResult", output: LONG_OUTPUT, isError: false });
  });

  it("marks a failed or declined command as an error result", () => {
    const failed = codexNativeToolItems(
      { ...command, status: "failed", aggregatedOutput: "boom", exitCode: 2 },
      true,
    );
    expect(failed[1]).toMatchObject({ output: "boom\n[exit code 2]", isError: true });
    // A non-zero exit is a failure whatever the status says.
    const exited = codexNativeToolItems(
      { ...command, status: "completed", aggregatedOutput: "", exitCode: 127 },
      true,
    );
    expect(exited[1]).toMatchObject({ output: "[exit code 127]", isError: true });
    // Nothing ran: what is left of the item is kept as JSON.
    const declined = codexNativeToolItems({ ...command, status: "declined" }, true);
    expect(declined[1]).toMatchObject({ output: '{"status":"declined"}', isError: true });
  });

  it("maps an MCP tool call with its arguments, result and error", () => {
    const item = {
      type: "mcpToolCall",
      id: "mcp_1",
      server: "github",
      tool: "list_issues",
      arguments: { repo: "acme/app", state: "open" },
      status: "inProgress",
    };
    const call = {
      type: "toolCall",
      id: "mcp_1",
      name: "github.list_issues",
      input: { repo: "acme/app", state: "open" },
    };
    expect(codexNativeToolItems(item, false)).toStrictEqual([call]);
    expect(
      codexNativeToolItems(
        {
          ...item,
          status: "completed",
          result: { content: [{ type: "text", text: "3 open issues" }], structuredContent: null },
          error: null,
        },
        true,
      ),
    ).toStrictEqual([
      call,
      {
        type: "toolResult",
        id: "mcp_1:result",
        callId: "mcp_1",
        name: "github.list_issues",
        output: "3 open issues",
        isError: false,
      },
    ]);
    const failed = codexNativeToolItems(
      { ...item, status: "failed", result: null, error: { message: "server unreachable" } },
      true,
    );
    expect(failed[1]).toMatchObject({ output: "server unreachable", isError: true });
    // The tool answered, and its answer says it failed.
    const toolError = codexNativeToolItems(
      {
        ...item,
        status: "completed",
        result: { content: [{ type: "text", text: "bad input" }], isError: true },
      },
      true,
    );
    expect(toolError[1]).toMatchObject({ output: "bad input", isError: true });
    const image = codexNativeToolItems(
      {
        ...item,
        status: "completed",
        result: { content: [{ type: "image", data: BASE64, mimeType: "image/png" }] },
      },
      true,
    );
    expect(image[1]).toMatchObject({ output: "[image image/png]", isError: false });
  });

  it("gives a web search once its query is known, and no result: Codex reports none", () => {
    expect(codexNativeToolItems({ type: "webSearch", id: "ws_1", query: "" }, false)).toEqual([]);
    const search = {
      type: "webSearch",
      id: "ws_1",
      query: "bastion memory",
      action: { type: "search", query: "bastion memory" },
    };
    const call = {
      type: "toolCall",
      id: "ws_1",
      name: "web_search",
      input: { query: "bastion memory", action: { type: "search", query: "bastion memory" } },
    };
    expect(codexNativeToolItems(search, false)).toStrictEqual([call]);
    expect(codexNativeToolItems(search, true)).toStrictEqual([call]);
  });

  it("maps a file change, with how it ended as its result", () => {
    const change = {
      type: "fileChange",
      id: "fc_1",
      changes: [{ path: "/repo/a.ts", kind: "update", diff: "@@ -1 +1 @@\n-old\n+new" }],
      status: "inProgress",
    };
    const call = {
      type: "toolCall",
      id: "fc_1",
      name: "file_change",
      input: { changes: change.changes },
    };
    expect(codexNativeToolItems(change, false)).toStrictEqual([call]);
    expect(codexNativeToolItems({ ...change, status: "completed" }, true)).toStrictEqual([
      call,
      {
        type: "toolResult",
        id: "fc_1:result",
        callId: "fc_1",
        name: "file_change",
        output: "completed",
        isError: false,
      },
    ]);
    const declined = codexNativeToolItems({ ...change, status: "declined" }, true);
    expect(declined[1]).toMatchObject({ output: "declined", isError: true });
  });

  it("skips Bastion's own tools and the items that are not tools", () => {
    const own = {
      type: "dynamicToolCall",
      id: "dyn_1",
      namespace: "openbot",
      tool: "send_message",
      arguments: { text: "hi" },
    };
    expect(codexNativeToolItems(own, false)).toEqual([]);
    expect(codexNativeToolItems({ ...own, status: "completed" }, true)).toEqual([]);
    for (const type of ["agentMessage", "userMessage", "reasoning", "contextCompaction", "plan"]) {
      expect(codexNativeToolItems({ type, id: "item_1", text: "words" }, false)).toEqual([]);
      expect(codexNativeToolItems({ type, id: "item_1", text: "words" }, true)).toEqual([]);
    }
  });

  it("keeps an item of an unknown type as JSON", () => {
    const view = { type: "imageView", id: "iv_1", path: "/tmp/a.png" };
    const call = { type: "toolCall", id: "iv_1", name: "imageView", input: { path: "/tmp/a.png" } };
    expect(codexNativeToolItems(view, false)).toStrictEqual([call]);
    expect(codexNativeToolItems(view, true)).toStrictEqual([
      call,
      {
        type: "toolResult",
        id: "iv_1:result",
        callId: "iv_1",
        name: "imageView",
        output: '{"path":"/tmp/a.png"}',
        isError: false,
      },
    ]);
    const failed = codexNativeToolItems(
      { type: "collabToolCall", id: "co_1", tool: "spawn", status: "failed", error: "no slots" },
      true,
    );
    expect(failed[1]).toMatchObject({
      name: "collabToolCall",
      output: '{"tool":"spawn","status":"failed","error":"no slots"}',
      isError: true,
    });
    // An image a tool generated comes as base64: it is not kept.
    const generated = codexNativeToolItems(
      { type: "imageGeneration", id: "ig_1", status: "completed", result: BASE64 },
      true,
    );
    expect(generated[1]).toMatchObject({
      output: '{"status":"completed","result":"[binary data 4000 characters]"}',
      isError: false,
    });
  });

  it("never throws on a payload that is not an item", () => {
    const malformed = [
      null,
      undefined,
      "text",
      42,
      [],
      {},
      { type: "commandExecution" },
      { id: "x" },
      { id: "", type: "commandExecution" },
      { id: 7, type: "commandExecution" },
      { id: "x", type: "" },
    ];
    for (const item of malformed) {
      expect(codexNativeToolItems(item, false)).toEqual([]);
      expect(codexNativeToolItems(item, true)).toEqual([]);
    }
    // Known type, unexpected fields: what is there is kept.
    expect(
      codexNativeToolItems(
        { type: "commandExecution", id: "c", command: ["ls", "-la"], aggregatedOutput: { odd: 1 } },
        true,
      ),
    ).toStrictEqual([
      { type: "toolCall", id: "c", name: "shell", input: { command: ["ls", "-la"] } },
      {
        type: "toolResult",
        id: "c:result",
        callId: "c",
        name: "shell",
        output: '{"aggregatedOutput":{"odd":1}}',
        isError: false,
      },
    ]);
    expect(
      codexNativeToolItems({ type: "mcpToolCall", id: "m", status: "completed" }, true),
    ).toStrictEqual([
      { type: "toolCall", id: "m", name: "mcp.tool", input: null },
      {
        type: "toolResult",
        id: "m:result",
        callId: "m",
        name: "mcp.tool",
        output: '{"status":"completed"}',
        isError: false,
      },
    ]);
  });
});

describe("items of any provider", () => {
  it("takes a call or result an adapter built as it is, and maps a Codex item", () => {
    const call = nativeToolCall("call_1", "bash", { command: "ls" });
    const result = nativeToolResult("call_1", "bash", "file-a", false);
    expect(nativeToolItems(call, true)).toEqual([call]);
    expect(nativeToolItems(result, true)).toEqual([result]);
    // The call item the Claude adapter emits for a tool_use block.
    const claude = { id: "toolu_1", type: "toolCall", name: "Bash", input: { command: "ls" } };
    expect(nativeToolItems(claude, true)).toEqual([claude]);

    const command = { type: "commandExecution", id: "cmd_1", command: "ls", status: "inProgress" };
    expect(nativeToolItems(command, false)).toEqual([
      { type: "toolCall", id: "cmd_1", name: "shell", input: { command: "ls" } },
    ]);
    const completed = { ...command, status: "completed", aggregatedOutput: "file-a", exitCode: 0 };
    expect(nativeToolItems(completed, true)).toEqual(codexNativeToolItems(completed, true));
    expect(nativeToolItems(completed, true)).toHaveLength(2);
  });

  it("gives nothing for an item that is not a tool, or not what it should be", () => {
    expect(nativeToolItems({ type: "agentMessage", id: "m1", text: "hi" }, true)).toEqual([]);
    expect(nativeToolItems({ type: "dynamicToolCall", id: "d1", tool: "x" }, true)).toEqual([]);
    expect(nativeToolItems({ type: "toolCall" }, true)).toEqual([]);
    expect(nativeToolItems({ type: "toolCall", id: "c", name: 7 }, true)).toEqual([]);
    expect(nativeToolItems({ type: "toolResult", id: "c:result" }, true)).toEqual([]);
    for (const item of [null, undefined, "text", 3, []]) {
      expect(nativeToolItems(item, true)).toEqual([]);
    }
  });
});

describe("Claude messages", () => {
  const assistant = {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "Let me look." },
        { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
        {
          type: "tool_use",
          id: "toolu_2",
          name: "mcp__openbot__send_message",
          input: { text: "hi" },
        },
      ],
    },
  };
  const user = {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: "file-a\nfile-b" },
        {
          type: "tool_result",
          tool_use_id: "toolu_3",
          is_error: true,
          content: [
            { type: "text", text: "Could not read all of it." },
            { type: "image", source: { type: "base64", media_type: "image/png", data: BASE64 } },
          ],
        },
      ],
    },
  };
  const names = new Map([["toolu_1", "Bash"]]);

  it("maps the tool_use blocks of a top-level assistant message to calls", () => {
    expect(claudeNativeToolCalls(assistant)).toStrictEqual([
      { type: "toolCall", id: "toolu_1", name: "Bash", input: { command: "ls" } },
      {
        type: "toolCall",
        id: "toolu_2",
        name: "mcp__openbot__send_message",
        input: { text: "hi" },
      },
    ]);
  });

  it("maps the tool_result blocks of a top-level user message to results", () => {
    expect(claudeNativeToolResults(user, (callId) => names.get(callId))).toStrictEqual([
      {
        type: "toolResult",
        id: "toolu_1:result",
        callId: "toolu_1",
        name: "Bash",
        output: "file-a\nfile-b",
        isError: false,
      },
      {
        type: "toolResult",
        id: "toolu_3:result",
        callId: "toolu_3",
        output: "Could not read all of it.\n[image image/png]",
        isError: true,
      },
    ]);
    // Without a way to name the calls, the results carry no name.
    expect(claudeNativeToolResults(user).map((result) => "name" in result)).toEqual([false, false]);
  });

  it("passes a 300,000-character result through in full", () => {
    const message = {
      ...user,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: LONG_OUTPUT }],
      },
    };
    expect(claudeNativeToolResults(message)[0].output).toBe(LONG_OUTPUT);
  });

  it("leaves out a sub-agent's messages and a replayed message", () => {
    expect(claudeNativeToolCalls({ ...assistant, parent_tool_use_id: "toolu_0" })).toEqual([]);
    expect(claudeNativeToolResults({ ...user, parent_tool_use_id: "toolu_0" })).toEqual([]);
    expect(claudeNativeToolResults({ ...user, isReplay: true })).toEqual([]);
    // The parent must be null, as the SDK sends it: an absent one is not a top-level message.
    const { parent_tool_use_id: _parent, ...withoutParent } = assistant;
    expect(claudeNativeToolCalls(withoutParent)).toEqual([]);
  });

  it("records what the model was given: the block's content, not the SDK's own copy", () => {
    const message = {
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_4" }] },
      tool_use_result: { stdout: "", stderr: "", interrupted: false },
    };
    // A tool that returned nothing has an empty output.
    expect(claudeNativeToolResults(message)).toStrictEqual([
      { type: "toolResult", id: "toolu_4:result", callId: "toolu_4", output: "", isError: false },
    ]);
  });

  it("gives nothing for a message without tool blocks, or one that is not a message", () => {
    const text = {
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: "hello" },
    };
    expect(claudeNativeToolResults(text)).toEqual([]);
    expect(claudeNativeToolCalls(user)).toEqual([]);
    expect(claudeNativeToolResults(assistant)).toEqual([]);
    for (const value of [null, undefined, "text", 3, [], {}, { type: "assistant" }]) {
      expect(claudeNativeToolCalls(value)).toEqual([]);
      expect(claudeNativeToolResults(value)).toEqual([]);
    }
    const broken = {
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [null, "x", { type: "tool_use" }, { type: "tool_use", id: "" }] },
    };
    expect(claudeNativeToolCalls(broken)).toEqual([]);
  });

  it("recognises the tools of an MCP server by name, so Bastion's own can be left out", () => {
    expect(claudeMcpToolName("mcp__openbot__send_message")).toEqual({
      server: "openbot",
      tool: "send_message",
    });
    expect(claudeMcpToolName("mcp__openbot_browser__open")).toEqual({
      server: "openbot_browser",
      tool: "open",
    });
    expect(claudeMcpToolName("Bash")).toBeNull();
    expect(claudeMcpToolName(undefined)).toBeNull();
    const bastion = ["openbot", "openbot_browser", "bastion_connections"];
    expect(isClaudeMcpToolOf("mcp__openbot__send_message", bastion)).toBe(true);
    expect(isClaudeMcpToolOf("mcp__openbot_browser__open", bastion)).toBe(true);
    expect(isClaudeMcpToolOf("mcp__github__list_issues", bastion)).toBe(false);
    expect(isClaudeMcpToolOf("mcp__openbot_extra__open", bastion)).toBe(false);
    expect(isClaudeMcpToolOf("mcp__openbot__", bastion)).toBe(false);
    expect(isClaudeMcpToolOf("Bash", bastion)).toBe(false);
    expect(isClaudeMcpToolOf(undefined, bastion)).toBe(false);
    const calls = claudeNativeToolCalls(assistant).filter(
      (call) => !isClaudeMcpToolOf(call.name, bastion),
    );
    expect(calls.map((call) => call.name)).toEqual(["Bash"]);
  });
});

describe("Copilot events", () => {
  it("maps tool.execution_start to a call", () => {
    expect(
      copilotNativeToolCall({
        toolCallId: "call_1",
        toolName: "bash",
        arguments: { command: "ls -la" },
        turnId: "0",
      }),
    ).toStrictEqual({ type: "toolCall", id: "call_1", name: "bash", input: { command: "ls -la" } });
    expect(copilotNativeToolCall({ toolCallId: "call_2", toolName: "view" })).toStrictEqual({
      type: "toolCall",
      id: "call_2",
      name: "view",
      input: null,
    });
    for (const data of [null, undefined, "x", {}, { toolName: "bash" }, { toolCallId: "" }]) {
      expect(copilotNativeToolCall(data)).toBeNull();
    }
  });

  it("maps tool.execution_complete to a result with the text the model was given", () => {
    expect(
      copilotNativeToolResult(
        {
          toolCallId: "call_1",
          success: true,
          result: { content: "file-a\nfile-b", detailedContent: "file-a\nfile-b\n(2 entries)" },
        },
        "bash",
      ),
    ).toStrictEqual({
      type: "toolResult",
      id: "call_1:result",
      callId: "call_1",
      name: "bash",
      output: "file-a\nfile-b",
      isError: false,
    });
    const long = copilotNativeToolResult(
      { toolCallId: "call_1", success: true, result: { content: LONG_OUTPUT } },
      "bash",
    );
    expect(long?.output).toBe(LONG_OUTPUT);
    // The start event was not seen: no name.
    const unnamed = copilotNativeToolResult({ toolCallId: "call_1", success: true });
    expect(unnamed).toStrictEqual({
      type: "toolResult",
      id: "call_1:result",
      callId: "call_1",
      output: "",
      isError: false,
    });
  });

  it("falls back to the detailed text, the content blocks, then the structured content", () => {
    const output = (result: unknown) =>
      copilotNativeToolResult({ toolCallId: "c", success: true, result }, "tool")?.output;
    expect(output({ content: "", detailedContent: "diff --git a/x b/x" })).toBe(
      "diff --git a/x b/x",
    );
    expect(
      output({ content: "", contents: [{ type: "terminal", text: "out", exitCode: 0 }] }),
    ).toBe("out");
    expect(output({ content: "", structuredContent: { rows: 2 } })).toBe('{"rows":2}');
    expect(
      output({
        content: "Screenshot taken.",
        binaryResultsForLlm: [{ type: "image", mimeType: "image/png", data: BASE64 }],
      }),
    ).toBe("Screenshot taken.\n[image image/png]");
  });

  it("marks a failed tool as an error result with its error text", () => {
    expect(
      copilotNativeToolResult(
        {
          toolCallId: "call_1",
          success: false,
          error: { message: "Command timed out after 30 seconds", code: "timeout" },
        },
        "bash",
      ),
    ).toStrictEqual({
      type: "toolResult",
      id: "call_1:result",
      callId: "call_1",
      name: "bash",
      output: "Command timed out after 30 seconds",
      isError: true,
    });
    // What the tool wrote before it failed comes first; the error is not repeated.
    const partial = copilotNativeToolResult({
      toolCallId: "c",
      success: false,
      result: { content: "partial output" },
      error: { message: "killed" },
    });
    expect(partial).toMatchObject({ output: "partial output\nkilled", isError: true });
    const repeated = copilotNativeToolResult({
      toolCallId: "c",
      success: false,
      result: { content: "Error: killed" },
      error: { message: "killed" },
    });
    expect(repeated).toMatchObject({ output: "Error: killed", isError: true });
    expect(copilotNativeToolResult({ toolCallId: "c", success: false })).toMatchObject({
      output: "",
      isError: true,
    });
    for (const data of [null, "x", {}, { success: true }]) {
      expect(copilotNativeToolResult(data, "bash")).toBeNull();
    }
  });
});

describe("ACP tool calls", () => {
  const announced = {
    sessionUpdate: "tool_call",
    toolCallId: "run_shell_command-1765700000000-1",
    title: "ls -la",
    kind: "execute",
    status: "in_progress",
    rawInput: { command: "ls -la" },
    content: [],
    locations: [],
  };
  const state = mergeAcpToolCall(undefined, announced) as AcpToolCallState;

  it("merges the updates of one call, keeping what an update does not send", () => {
    expect(state).toStrictEqual({
      toolCallId: "run_shell_command-1765700000000-1",
      title: "ls -la",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "ls -la" },
      content: [],
      locations: [],
    });
    const finished = mergeAcpToolCall(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: state.toolCallId,
      status: "completed",
      title: null,
      rawInput: null,
      content: [{ type: "content", content: { type: "text", text: "total 0" } }],
    });
    expect(finished).toStrictEqual({
      ...state,
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "total 0" } }],
    });
    // The earlier state is not changed.
    expect(state.status).toBe("in_progress");
    expect(mergeAcpToolCall(state, { toolCallId: "another", status: "completed" })).toBeNull();
    for (const update of [null, "x", {}, { status: "completed" }, { toolCallId: "" }]) {
      expect(mergeAcpToolCall(undefined, update)).toBeNull();
    }
  });

  it("tells a running call from a finished one", () => {
    const at = (status?: string) => ({ toolCallId: "c", ...(status ? { status } : {}) });
    expect(isAcpToolCallRunning(at("in_progress"))).toBe(true);
    expect(isAcpToolCallRunning(at("pending"))).toBe(false);
    expect(isAcpToolCallRunning(at())).toBe(false);
    expect(isAcpToolCallFinished(at("completed"))).toBe(true);
    expect(isAcpToolCallFinished(at("failed"))).toBe(true);
    expect(isAcpToolCallFinished(at("in_progress"))).toBe(false);
    expect(isAcpToolCallFinished(at())).toBe(false);
  });

  it("names the call by its programmatic name, else its title, else its kind", () => {
    expect(acpNativeToolCall(state)).toStrictEqual({
      type: "toolCall",
      id: "run_shell_command-1765700000000-1",
      name: "ls -la",
      input: { command: "ls -la" },
    });
    expect(acpNativeToolCall({ ...state, name: "run_shell_command" }).name).toBe(
      "run_shell_command",
    );
    expect(acpNativeToolCall({ toolCallId: "c", kind: "fetch" }).name).toBe("fetch");
    expect(acpNativeToolCall({ toolCallId: "c" })).toStrictEqual({
      type: "toolCall",
      id: "c",
      name: "tool",
      input: {},
    });
  });

  it("records an agent that sends no raw input by what it does say", () => {
    expect(
      acpNativeToolCall({
        toolCallId: "edit-1",
        title: "Edit notes.md",
        kind: "edit",
        status: "in_progress",
        locations: [{ path: "/repo/notes.md" }],
      }),
    ).toStrictEqual({
      type: "toolCall",
      id: "edit-1",
      name: "Edit notes.md",
      input: { title: "Edit notes.md", kind: "edit", locations: [{ path: "/repo/notes.md" }] },
    });
  });

  it("gives the result of a finished call: its content as text, else its raw output", () => {
    expect(acpNativeToolResult(state)).toBeNull();
    expect(acpNativeToolResult({ ...state, status: "pending" })).toBeNull();
    const text = (value: string) => [{ type: "content", content: { type: "text", text: value } }];
    expect(
      acpNativeToolResult({ ...state, status: "completed", content: text("total 0") }),
    ).toStrictEqual({
      type: "toolResult",
      id: "run_shell_command-1765700000000-1:result",
      callId: "run_shell_command-1765700000000-1",
      name: "ls -la",
      output: "total 0",
      isError: false,
    });
    expect(
      acpNativeToolResult({ ...state, status: "completed", content: text(LONG_OUTPUT) })?.output,
    ).toBe(LONG_OUTPUT);
    // No content: the raw output, text or structure.
    expect(
      acpNativeToolResult({ ...state, status: "completed", rawOutput: "raw text" })?.output,
    ).toBe("raw text");
    expect(
      acpNativeToolResult({ ...state, status: "completed", rawOutput: { stdout: "a\nb", code: 0 } })
        ?.output,
    ).toBe('{"stdout":"a\nb","code":0}');
    // The content wins over the raw output: it is what the agent shows of the result.
    expect(
      acpNativeToolResult({
        ...state,
        status: "completed",
        content: text("shown"),
        rawOutput: { hidden: true },
      })?.output,
    ).toBe("shown");
    expect(acpNativeToolResult({ ...state, status: "completed" })?.output).toBe("");
  });

  it("marks a failed call as an error result, and keeps a diff and an image readable", () => {
    expect(
      acpNativeToolResult({
        ...state,
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: "ls: not found" } }],
      }),
    ).toMatchObject({ output: "ls: not found", isError: true });
    expect(
      acpNativeToolResult({
        toolCallId: "edit-1",
        title: "Edit a.ts",
        status: "completed",
        content: [
          { type: "diff", path: "/repo/a.ts", oldText: "old", newText: "new" },
          { type: "content", content: { type: "image", data: BASE64, mimeType: "image/png" } },
        ],
      }),
    ).toMatchObject({
      name: "Edit a.ts",
      output: "[diff /repo/a.ts]\n--- before\nold\n+++ after\nnew\n[image image/png]",
      isError: false,
    });
  });

  const own: AcpOwnTools = {
    names: ["openbot__send_message", "openbot_browser__open", "ask_user"],
    server: "bastion",
    prefixes: ["mcp_bastion_", "bastion__", "mcp__bastion__"],
  };
  const isOwn = (call: Partial<AcpToolCallState>) =>
    isOwnAcpToolCall({ toolCallId: "call_1", ...call }, own);

  it("recognises Bastion's own tools by the call's name, id or title", () => {
    // Gemini: the id starts with the name the model called; the title may be the arguments.
    expect(
      isOwn({
        toolCallId: "mcp_bastion_openbot__send_message-1765700000000-1",
        title: '{"text":"hi"}',
      }),
    ).toBe(true);
    expect(isOwn({ toolCallId: "ask_user-1-1", title: "What next?" })).toBe(true);
    expect(isOwn({ title: "send_message (bastion MCP Server)" })).toBe(true);
    // Grok: the name may come only in the title.
    expect(isOwn({ title: "openbot__send_message" })).toBe(true);
    expect(isOwn({ title: "bastion__openbot_browser__open: https://example.com" })).toBe(true);
    expect(isOwn({ title: "bastion__some_later_tool" })).toBe(true);
    expect(isOwn({ name: "mcp_bastion_ask_user", title: "Ask" })).toBe(true);
    expect(isOwn({ name: "openbot__send_message", title: "Send", kind: "execute" })).toBe(true);
    // A title that names the tool after other words, on a call of no particular kind.
    expect(isOwn({ title: "Calling openbot__send_message" })).toBe(true);
    expect(isOwn({ title: "Calling openbot__send_message", kind: "other" })).toBe(true);
  });

  it("keeps a native call whose text only mentions one of Bastion's tools", () => {
    expect(
      isOwn({
        toolCallId: "run_shell_command-1-1",
        title: "grep -rn ask_user src",
        kind: "execute",
      }),
    ).toBe(false);
    expect(
      isOwn({
        toolCallId: "read_file-1-2",
        title: "Read docs/openbot__send_message.md",
        kind: "read",
      }),
    ).toBe(false);
    // The programmatic name says which tool it is.
    expect(isOwn({ name: "bash", title: "grep openbot__send_message" })).toBe(false);
    // Whole names only.
    expect(isOwn({ title: "openbot__send_message_all" })).toBe(false);
    expect(isOwn({ title: "task_user list" })).toBe(false);
    expect(isOwn({ title: "mcp_github_list_issues" })).toBe(false);
    expect(isOwn({ title: "ls -la", kind: "execute" })).toBe(false);
    expect(isOwn({})).toBe(false);
    expect(
      isOwnAcpToolCall({ toolCallId: "c", title: "x" }, { names: [], server: "", prefixes: [""] }),
    ).toBe(false);
  });

  it("finds a tool name only as a whole name", () => {
    expect(holdsToolName("mcp_bastion_openbot__open-1765", ["openbot__open"])).toBe(true);
    expect(holdsToolName("openbot__open", ["openbot__open"])).toBe(true);
    expect(holdsToolName("bastion.openbot__open(1)", ["openbot__open"])).toBe(true);
    expect(holdsToolName("openbot__open_all", ["openbot__open"])).toBe(false);
    expect(holdsToolName("myopenbot__open", ["openbot__open"])).toBe(false);
    // A later whole occurrence counts after a partial one.
    expect(holdsToolName("openbot__open_all openbot__open", ["openbot__open"])).toBe(true);
    expect(holdsToolName("anything", [""])).toBe(false);
    expect(holdsToolName(undefined, ["openbot__open"])).toBe(false);
    expect(holdsToolName("", ["openbot__open"])).toBe(false);
  });
});
