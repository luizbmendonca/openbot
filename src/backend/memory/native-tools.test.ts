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
  claudeNonExecutionKinds,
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

  it("reads an MCP result as its blocks and its structured content", () => {
    expect(
      nativeToolOutputText({
        content: [{ type: "text", text: "found 3" }],
        structuredContent: { count: 3 },
        isError: false,
      }),
    ).toBe('found 3\n{"count":3}');
    expect(nativeToolOutputText({ content: [], structuredContent: { count: 3 } })).toBe(
      '{"count":3}',
    );
    expect(nativeToolOutputText({ content: [] })).toBe("");
  });

  it("keeps the structured content of an MCP result beside its text, and only once", () => {
    // The text may say less than the structure: a model that is given the structure saw the rows.
    expect(
      nativeToolOutputText({
        content: [{ type: "text", text: "3 rows" }],
        structuredContent: { rows: [{ protocol: "2026/001.234-5", note: "first\nsecond" }] },
      }),
    ).toBe('3 rows\n{"rows":[{"protocol":"2026/001.234-5","note":"first\nsecond"}]}');
    // MCP asks a tool that returns a structure to repeat it as JSON text: it is recorded once.
    const structured = { rows: [{ id: 1, note: "first\nsecond" }], total: 1 };
    for (const text of [JSON.stringify(structured), JSON.stringify(structured, null, 2)]) {
      expect(
        nativeToolOutputText({
          content: [{ type: "text", text }],
          structuredContent: structured,
        }),
      ).toBe(text);
    }
    // Some servers wrap a plain text the same way.
    expect(
      nativeToolOutputText({
        content: [{ type: "text", text: "3 rows" }],
        structuredContent: { result: "3 rows" },
      }),
    ).toBe("3 rows");
    // Text that only looks like JSON, or is another value, does not stand for the structure.
    expect(
      nativeToolOutputText({
        content: [{ type: "text", text: "{not json" }],
        structuredContent: { count: 3 },
      }),
    ).toBe('{not json\n{"count":3}');
    expect(
      nativeToolOutputText({
        content: [{ type: "text", text: '{"count":2}' }],
        structured_content: { count: 3 },
      }),
    ).toBe('{"count":2}\n{"count":3}');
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

  it("keeps a record that only looks like a block, with every field it has", () => {
    // A field the block type does not define: the short form would drop it.
    expect(
      nativeToolOutputText({
        type: "session",
        sessionId: "s-1",
        summary: "protocol 2026/001.234-5",
      }),
    ).toBe('{"type":"session","sessionId":"s-1","summary":"protocol 2026/001.234-5"}');
    expect(
      nativeToolOutputText({ type: "content", content: "ok", title: "protocol 2026/001.234-5" }),
    ).toBe('{"type":"content","content":"ok","title":"protocol 2026/001.234-5"}');
    expect(
      nativeToolOutputText({
        type: "image",
        url: "https://x.test/y.png",
        alt: "protocol 2026/001.234-5",
      }),
    ).toBe('{"type":"image","url":"https://x.test/y.png","alt":"protocol 2026/001.234-5"}');
    expect(nativeToolOutputText([{ type: "text", text: "3 hits", hits: ["2026/001.234-5"] }])).toBe(
      '{"type":"text","text":"3 hits","hits":["2026/001.234-5"]}',
    );
    expect(
      nativeToolOutputText({
        type: "resource_link",
        uri: "file:///e.pdf",
        name: "e.pdf",
        description: "Notice 2026/001.234-5",
      }),
    ).toBe(
      '{"type":"resource_link","uri":"file:///e.pdf","name":"e.pdf","description":"Notice 2026/001.234-5"}',
    );
    expect(
      nativeToolOutputText({
        type: "resource",
        resource: { uri: "db://rows/7", text: "row 7", owner: "protocol 2026/001.234-5" },
      }),
    ).toBe(
      '{"type":"resource","resource":{"uri":"db://rows/7","text":"row 7","owner":"protocol 2026/001.234-5"}}',
    );
    // Text where the payload should be: there is no payload to stand a placeholder for.
    expect(
      nativeToolOutputText({ type: "image", data: "figure-3.png", mimeType: "image/png" }),
    ).toBe('{"type":"image","data":"figure-3.png","mimeType":"image/png"}');
    expect(
      nativeToolOutputText({
        type: "resource",
        resource: { uri: "db://rows/7", blob: "2026/001.234-5/notice.pdf" },
      }),
    ).toBe(
      '{"type":"resource","resource":{"uri":"db://rows/7","blob":"2026/001.234-5/notice.pdf"}}',
    );
  });

  it("reads a block that carries only what its type defines, whatever notes come with it", () => {
    // Annotations and `_meta` are for the client, not the tool's text: the block is still read.
    expect(
      nativeToolOutputText([
        { type: "text", text: "plain", annotations: { audience: ["user"] }, _meta: { a: 1 } },
      ]),
    ).toBe("plain");
    // The public Gemini CLI marks its diffs this way.
    expect(
      nativeToolOutputText([
        { type: "diff", path: "/a.ts", oldText: "old", newText: "new", _meta: { kind: "modify" } },
      ]),
    ).toBe("[diff /a.ts]\n--- before\nold\n+++ after\nnew");
    expect(
      nativeToolOutputText({
        type: "image",
        data: BASE64,
        mimeType: "image/png",
        uri: "https://x.test/y.png",
        annotations: null,
      }),
    ).toBe("[image image/png https://x.test/y.png]");
    // A link's name is kept when its address does not already say it.
    expect(
      nativeToolOutputText({
        type: "resource_link",
        uri: "file:///tmp/x1.pdf",
        name: "Notice 2026",
      }),
    ).toBe("[resource link file:///tmp/x1.pdf Notice 2026]");
    // An empty field is as good as absent.
    expect(nativeToolOutputText({ type: "text", text: "alone", citations: null })).toBe("alone");
  });

  it("never puts the data of an embedded image in its placeholder, nor drops text beside it", () => {
    const url = `data:image/png;base64,${BASE64}`;
    expect(nativeToolOutputText({ type: "image", url })).toBe("[image image/png]");
    expect(nativeToolOutputText({ out: `${url} shows protocol 2026/001.234-5` })).toContain(
      "shows protocol 2026/001.234-5",
    );
  });

  it("reads megabytes of escapes without holding the app", () => {
    const text = '\\"'.repeat(2_500_000);
    const started = performance.now();
    const output = nativeToolOutputText({ out: text });
    // It took more than a second when each escape was a callback; the margin is for a busy machine.
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(output).toHaveLength(text.length * 2 + '{"out":""}'.length);
  });

  it("puts a placeholder only where a real payload is inside a structure", () => {
    // A text field that is merely named like a payload.
    expect(
      nativeToolOutputText({
        container: "contracts",
        blob: "2026/001.234-5/notice.pdf",
        size: 120_331,
        note: "protocol 2026/001.234-5",
      }),
    ).toBe(
      '{"container":"contracts","blob":"2026/001.234-5/notice.pdf","size":120331,"note":"protocol 2026/001.234-5"}',
    );
    expect(
      nativeToolOutputText({ files: [{ uri: "s3://bucket/contracts", blob: "notice" }] }),
    ).toBe('{"files":[{"uri":"s3://bucket/contracts","blob":"notice"}]}');
    expect(
      nativeToolOutputText({
        results: [
          { type: "image", data: "figure-3.png", caption: "Figure 3: protocol 2026/001.234-5" },
        ],
      }),
    ).toBe(
      '{"results":[{"type":"image","data":"figure-3.png","caption":"Figure 3: protocol 2026/001.234-5"}]}',
    );
    // A real payload beside other fields: only the payload is replaced.
    expect(
      nativeToolOutputText({
        results: [{ type: "image", data: BASE64, mimeType: "image/png", caption: "Figure 3" }],
      }),
    ).toBe(
      '{"results":[{"type":"image","data":"[image image/png]","mimeType":"image/png","caption":"Figure 3"}]}',
    );
    expect(nativeToolOutputText({ container: "contracts", blob: BASE64, size: 3_000 })).toBe(
      '{"container":"contracts","blob":"[binary data 4000 characters]","size":3000}',
    );
    expect(
      nativeToolOutputText({
        source: { type: "base64", media_type: "image/png", data: BASE64, label: "scan" },
      }),
    ).toBe(
      '{"source":{"type":"base64","media_type":"image/png","data":"[binary data image/png]","label":"scan"}}',
    );
  });

  it("keeps long text made of words, however unbroken it is", () => {
    const words = [
      "data",
      "notices",
      "Bidding",
      "Auction",
      "2026",
      "Annex",
      "Terms",
      "Reference",
      "Board",
      "Xerox",
      "Legal",
      "Validity",
      "Homologation",
      "KPI",
      "Zone",
      "Quarter",
    ];
    // Mixed case, digits and more than 24 different characters, as encoded data has.
    const slug = Array.from({ length: 400 }, (_, index) => words[index % words.length]).join("-");
    expect(slug.length).toBeGreaterThan(2_048);
    expect(nativeToolOutputText({ slug })).toBe(`{"slug":"${slug}"}`);
    let path = "";
    for (let index = 0; path.length < 2_100; index += 1) {
      path += `/${words[index % words.length]}_${index}`;
    }
    expect(nativeToolOutputText({ path })).toBe(`{"path":"${path}"}`);
  });

  it("never throws on content nested thousands of levels deep, and keeps what it holds", () => {
    // As it would arrive: parsed from JSON, which accepts any depth.
    const nested = (open: string, depth: number, leaf: string, close = "}"): unknown =>
      JSON.parse(`${open.repeat(depth)}${leaf}${close.repeat(depth)}`);
    const wrapper = '{"type":"content","content":';
    const leaf = '{"type":"text","text":"the leaf"}';
    expect(nativeToolOutputText(nested(wrapper, 3, leaf))).toBe("the leaf");
    for (const depth of [100, 3_000, 20_000]) {
      expect(nativeToolOutputText(nested(wrapper, depth, leaf))).toContain("the leaf");
      expect(nativeToolOutputText([nested(wrapper, depth, leaf)])).toContain("the leaf");
      expect(nativeToolOutputText(nested('{"a":', depth, '"the leaf"'))).toContain('"the leaf"');
      expect(nativeToolInputText(nested('{"a":', depth, '"the leaf"'))).toContain('"the leaf"');
    }
    // Written without recursion, a deep value is the same JSON.
    const deep = nativeToolOutputText(
      nested('{"a":[1,', 20_000, '{"b":"x\\ny","c":null,"d":[]}', "]}"),
    );
    expect(deep.startsWith('{"a":[1,{"a":[1,')).toBe(true);
    expect(deep).toContain('[1,{"b":"x\ny","c":null,"d":[]}]}]}');
    expect(deep.endsWith("]}]}")).toBe(true);
    expect(deep).toHaveLength(20_000 * '{"a":[1,]}'.length + '{"b":"x\ny","c":null,"d":[]}'.length);
    // Through each provider's mapping too.
    const content = nested(wrapper, 20_000, leaf);
    expect(
      acpNativeToolResult({ toolCallId: "c", status: "completed", content: [content] })?.output,
    ).toContain("the leaf");
    expect(
      copilotNativeToolResult(
        { toolCallId: "c", success: true, result: { content: "", contents: [content] } },
        "tool",
      )?.output,
    ).toContain("the leaf");
    const codex = codexNativeToolItems(
      { type: "mcpToolCall", id: "m", result: { content: [content] } },
      true,
    );
    expect(codex[1]).toMatchObject({ output: expect.stringContaining("the leaf") });
  });

  it("never throws on a value JSON cannot write", () => {
    const loop: Record<string, unknown> = { name: "loop" };
    loop.self = loop;
    expect(nativeToolOutputText(loop)).toBe('{"name":"loop","self":"[repeated]"}');
    // Also where a placeholder makes a copy of the record that holds the cycle.
    const image: Record<string, unknown> = { type: "image", data: BASE64, mimeType: "image/png" };
    image.self = image;
    expect(nativeToolOutputText(image)).toBe(
      '{"type":"image","data":"[image image/png]","mimeType":"image/png","self":"[repeated]"}',
    );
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

  it("does not hold the app on a long text that only starts like a data URL", () => {
    // An event stream: no comma or semicolon for megabytes, then many of them.
    const line = "data: an event without either of them\n";
    const texts = [
      line.repeat(130_000),
      `${line.repeat(130_000)},`,
      `data:${";base64".repeat(700_000)}`,
      `data:${";base64".repeat(700_000)},!`,
      `data:${";".repeat(5_000_000)},`,
    ];
    for (const text of texts) {
      const started = performance.now();
      const kept = nativeToolInputText({ text });
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(kept.length).toBeGreaterThan(4_000_000);
    }
    // What is a data URL still is one, whatever its case and parameters.
    for (const [url, shown] of [
      [`data:image/png;base64,${BASE64}`, "[image image/png]"],
      [`DATA:image/svg+xml;charset=utf-8;BASE64,${BASE64}`, "[image image/svg+xml]"],
      [`data:;base64,${BASE64}`, "[binary data]"],
      ["data:text/plain,hello;base64,", "data:text/plain,hello;base64,"],
      ["data:base64,aGk=", "data:base64,aGk="],
    ]) {
      expect(nativeToolInputText({ url })).toBe(JSON.stringify({ url: shown }));
    }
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

describe("Bastion's memory and notebook servers on Codex", () => {
  const item = (server: string) => ({
    type: "mcpToolCall",
    id: "m",
    server,
    tool: "search",
    arguments: { query: "bastion_memory" },
    status: "completed",
    result: { content: [{ type: "text", text: "found" }] },
  });

  it("is told by the exact name of the server, never by what a call was given", () => {
    for (const completed of [false, true]) {
      expect(codexNativeToolItems(item("bastion_memory"), completed)).toEqual([]);
      expect(codexNativeToolItems(item("bastion_notebook"), completed)).toEqual([]);
    }
    expect(codexNativeToolItems(item("my_bastion_notebook"), true)).toHaveLength(2);
    expect(codexNativeToolItems(item("bastion_memory_notes"), true)).toHaveLength(2);
    expect(codexNativeToolItems(item("docs"), true)).toHaveLength(2);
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

  /** A user message that answers one call, with the tool's structured result beside it. */
  const answered = (content: unknown, toolUseResult: unknown) => ({
    type: "user",
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content }] },
    tool_use_result: toolUseResult,
  });
  const recorded = (content: unknown, toolUseResult: unknown) =>
    claudeNativeToolResults(answered(content, toolUseResult))[0].output;
  const SAVED = "/home/person/.claude/projects/w/tool-results/bjlm541mk.txt";
  const preview = (path = SAVED) =>
    `<persisted-output>\nOutput too large (321.2KB). Full output saved to: ${path}\n\nPreview (first 2KB):\nline 1\n...\n</persisted-output>`;

  it("records the longer text of a large output, with where Claude Code saved all of it", () => {
    // As Claude Code 2.1.228 sends it: a 2 KB preview, and the first 30,000 characters.
    const stdout = "a line of the big output\n".repeat(1_200);
    const shell = { stdout, stderr: "", interrupted: false, isImage: false };
    const file = { persistedOutputPath: SAVED, persistedOutputSize: 328_894 };
    expect(recorded(preview(), { ...shell, ...file })).toBe(
      `${stdout.trimEnd()}\n[full output ${SAVED} (328894 bytes)]`,
    );
    // The error output is part of it.
    expect(recorded(preview(), { ...shell, stderr: "a warning", ...file })).toBe(
      `${stdout.trimEnd()}\na warning\n[full output ${SAVED} (328894 bytes)]`,
    );
    // The preview is kept when it is the longer one, and it already names the file.
    expect(recorded(preview(), { ...shell, stdout: "line 1", ...file })).toBe(preview());
    expect(recorded("line 1", { ...shell, stdout: "line 1", ...file })).toBe(
      `line 1\n[full output ${SAVED} (328894 bytes)]`,
    );
    expect(recorded("", { stdout: "", stderr: "", persistedOutputPath: SAVED })).toBe(
      `[full output ${SAVED}]`,
    );
    // Any other tool's file is named only in the preview.
    const matches = "src/a.ts:1:match\n".repeat(2_000);
    for (const result of [
      { mode: "content", content: matches, filenames: [] },
      { url: "https://example.com", result: matches },
      { content: [{ type: "text", text: matches }] },
      [{ type: "text", text: matches }],
      `Error: ${matches}`,
    ]) {
      expect(recorded(preview(), result)).toBe(
        `${matches.trimEnd()}\n[full output ${SAVED} (321.2KB)]`,
      );
    }
  });

  it("does not take for the output what the structured result holds beside it", () => {
    const long = "text the tool was given ".repeat(500);
    const written = { type: "create", filePath: "/w/a.md", content: long, structuredPatch: [] };
    expect(recorded("File created at: /w/a.md", written)).toBe("File created at: /w/a.md");
    // An image a command printed.
    const image = [
      { type: "image", source: { type: "base64", media_type: "image/png", data: BASE64 } },
    ];
    expect(recorded(image, { stdout: BASE64, stderr: "", isImage: true })).toBe(
      "[image image/png]",
    );
    // The same text, before Claude Code trimmed it or took the word before an error away.
    expect(recorded("file-a", { stdout: "\nfile-a\n\n", stderr: "" })).toBe("file-a");
    expect(recorded("Exit code 1", "Error: Exit code 1")).toBe("Exit code 1");
    for (const other of [null, 7, [long], { content: [long] }, { result: { long } }, { long }]) {
      expect(recorded("ok", other)).toBe("ok");
    }
    // Two answers in one message: nothing says whose the structured result is.
    const two = { ...user, tool_use_result: { stdout: long, stderr: "" } };
    expect(claudeNativeToolResults(two)).toEqual(claudeNativeToolResults(user));
  });

  it("reads why a tool did not run from what Claude Code says of its results", () => {
    const meta = [
      { id: "toolu_1", non_execution_kind: "user-rejected" },
      { id: "toolu_2" },
      { non_execution_kind: "interrupted" },
      null,
    ];
    expect([...claudeNonExecutionKinds({ ...user, tool_result_meta: meta })]).toEqual([
      ["toolu_1", "user-rejected"],
    ]);
    for (const value of [null, "text", user, { tool_result_meta: "text" }]) {
      expect(claudeNonExecutionKinds(value).size).toBe(0);
    }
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

  it("maps tool.execution_complete to a result with the tool's text, the longer one of two", () => {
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
      output: "file-a\nfile-b\n(2 entries)",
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

  const copilotOutput = (result: unknown) =>
    copilotNativeToolResult({ toolCallId: "c", success: true, result }, "tool")?.output;

  it("records the complete text when Copilot also gives a shortened one for the model", () => {
    const whole = `${"a line of the document\n".repeat(2_000)}protocol 2026/001.234-5\n`;
    const shortened = `${whole.slice(0, 500)}\n[Output truncated. Use view_range to continue reading.]`;
    expect(copilotOutput({ content: shortened, detailedContent: whole })).toBe(whole);
    // The longer text is the complete one, whichever field holds it.
    expect(copilotOutput({ content: whole, detailedContent: "Read 2,001 lines" })).toBe(whole);
    expect(copilotOutput({ content: "the same", detailedContent: "the same" })).toBe("the same");
    expect(copilotOutput({ content: "only this", detailedContent: 7 })).toBe("only this");
    // A longer text for the model still comes with what the tool returned as a structure.
    expect(
      copilotOutput({ content: "2 rows", detailedContent: "2 rows found", structuredContent: [1] }),
    ).toBe("2 rows found\n[1]");
  });

  it("says where the whole output is when Copilot cut it short or moved it to a file", () => {
    const shell = (fields: Record<string, unknown>) => ({
      type: "shell_exit",
      shellId: "0",
      exitCode: 0,
      ...fields,
    });
    // The text the model got is a preview: the record says so, with the path Copilot gave.
    expect(
      copilotOutput({
        content: "first lines of the log",
        contents: [
          shell({
            outputPreview: "first lines of the log",
            outputTruncated: true,
            outputFilePath: "/tmp/copilot-tool-output-1765.txt",
          }),
        ],
      }),
    ).toBe(
      "first lines of the log\n[output cut short; full output /tmp/copilot-tool-output-1765.txt]",
    );
    expect(
      copilotOutput({
        content: "first lines of the log",
        contents: [shell({ outputPreview: "first lines", outputTruncated: true })],
      }),
    ).toBe("first lines of the log\n[output cut short]");
    expect(
      copilotOutput({
        content: "the last lines",
        detailedContent: "the last lines of the log",
        contents: [shell({ outputFilePath: "/tmp/out.txt" })],
      }),
    ).toBe("the last lines of the log\n[full output /tmp/out.txt]");
    // Copilot's own words already name the file: it is not said twice.
    expect(
      copilotOutput({
        content: "first lines\n[Output truncated. Full output saved to /tmp/out.txt]",
        contents: [shell({ outputTruncated: true, outputFilePath: "/tmp/out.txt" })],
      }),
    ).toBe("first lines\n[Output truncated. Full output saved to /tmp/out.txt]");
    // Nothing was cut: nothing is added.
    expect(
      copilotOutput({
        content: "all of it",
        contents: [shell({ outputPreview: "all of it", outputTruncated: false })],
      }),
    ).toBe("all of it");
    // Without a text of its own, the blocks are the result, and say the same.
    expect(
      copilotOutput({
        content: "",
        contents: [
          shell({
            exitCode: 1,
            outputPreview: "partial",
            outputTruncated: true,
            outputFilePath: "/tmp/out.txt",
          }),
        ],
      }),
    ).toBe("partial\n[exit code 1]\n[output cut short; full output /tmp/out.txt]");
    expect(nativeToolOutputText([shell({ outputPreview: "partial", outputTruncated: true })])).toBe(
      "partial\n[output cut short]",
    );
  });

  it("keeps what Copilot says of a binary result it gives the model", () => {
    expect(
      copilotOutput({
        content: "Chart drawn.",
        binaryResultsForLlm: [
          { type: "image", mimeType: "image/png", data: BASE64, description: "Sales by month" },
          { type: "resource", mimeType: "application/pdf", byteLength: 9, omittedReason: "size" },
        ],
      }),
    ).toBe("Chart drawn.\n[image image/png Sales by month]\n[resource application/pdf]");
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
      nameIsTitle: true,
      input: { command: "ls -la" },
      // The name is only a title: what the call does is kept beside it.
      kind: "execute",
    });
    expect(acpNativeToolCall({ ...state, name: "run_shell_command" }).name).toBe(
      "run_shell_command",
    );
    // What the call does is told also of a tool with a name of its own.
    expect(acpNativeToolCall({ ...state, name: "run_shell_command" }).kind).toBe("execute");
    // Also when the title says the same.
    for (const title of ["ls -la", "run_shell_command"]) {
      expect(acpNativeToolCall({ ...state, name: "run_shell_command", title })).not.toHaveProperty(
        "nameIsTitle",
      );
    }
    expect(acpNativeToolCall({ toolCallId: "c", kind: "fetch" }).name).toBe("fetch");
    expect(acpNativeToolCall({ toolCallId: "c" })).toStrictEqual({
      type: "toolCall",
      id: "c",
      name: "tool",
      input: {},
      inputIsDescription: true,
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
      nameIsTitle: true,
      input: { title: "Edit notes.md", kind: "edit", locations: [{ path: "/repo/notes.md" }] },
      inputIsDescription: true,
    });
  });

  it("marks an input it wrote itself, never one the agent gave", () => {
    const call = { toolCallId: "c", title: "Create an issue", kind: "edit" };
    for (const name of [undefined, "create_issue"]) {
      for (const rawInput of [undefined, null, ""]) {
        expect(acpNativeToolCall({ ...call, name, rawInput })).toMatchObject({
          input: { title: "Create an issue", kind: "edit" },
          inputIsDescription: true,
        });
      }
      // The same fields, and none at all, when the agent gave them.
      for (const rawInput of [{ title: "The gate does not open" }, { title: "a", kind: "b" }, {}]) {
        const given = acpNativeToolCall({ ...call, name, rawInput });
        expect(given.input).toBe(rawInput);
        expect(given).not.toHaveProperty("inputIsDescription");
      }
    }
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
    expect(isOwn({ name: "mcp_bastion_ask_user", title: "Ask" })).toBe(true);
    expect(isOwn({ name: "openbot__send_message", title: "Send", kind: "execute" })).toBe(true);
    expect(isOwn({ toolCallId: "openbot_browser__open" })).toBe(true);
    expect(isOwn({ toolCallId: "bastion__openbot_browser__open-1765700000000" })).toBe(true);
    expect(isOwn({ title: 'openbot__send_message(text: "hi")', kind: "other" })).toBe(true);
    expect(isOwn({ title: "ask_user", kind: "other" })).toBe(true);
    expect(isOwn({ name: "ask_user", title: "Which one?" })).toBe(true);
  });

  it("takes only the exact forms of a call to Bastion's server for one, never a mention", () => {
    // A tool named after other words: the service tells such a call by the answer it gave.
    expect(isOwn({ title: "Calling openbot__send_message" })).toBe(false);
    expect(isOwn({ title: "Calling openbot__send_message", kind: "other" })).toBe(false);
    // A tool Bastion does not serve is answered by nobody else: the call is worth keeping.
    expect(isOwn({ title: "bastion__some_later_tool" })).toBe(false);
    // Titles as the public Gemini CLI writes them: a search's pattern, a file's name, a command.
    for (const call of [
      { toolCallId: "grep_search-1765-1", title: "'ask_user' within src", kind: "search" },
      { toolCallId: "glob-1765-2", title: "'**/openbot__send_message*'", kind: "search" },
      { toolCallId: "read_file-1765-3", title: "openbot_browser__open.md", kind: "read" },
      { toolCallId: "read_file-1765-4", title: "openbot_browser__open", kind: "read" },
      { title: "./ask_user.sh --dry-run", kind: "execute" },
      { title: "ask_user --help", kind: "execute" },
      { title: "ask_user --help" },
      { title: "grep -rn ask_user src" },
      { title: "grep '(bastion MCP Server)' notes.md" },
      { title: 'Search for "openbot__send_message"', kind: "other" },
    ]) {
      expect(isOwn(call), call.title).toBe(false);
    }
    // Another server's tools, whatever they are called.
    expect(isOwn({ toolCallId: "mcp_helpdesk_ask_user-1765-1", kind: "other" })).toBe(false);
    expect(isOwn({ name: "mcp_helpdesk_ask_user", title: "Ask the helpdesk" })).toBe(false);
    expect(isOwn({ name: "mcp_bastion_tools_lookup", title: "Lookup" })).toBe(false);
    expect(isOwn({ title: "ask_user (helpdesk MCP Server)", kind: "other" })).toBe(false);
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
