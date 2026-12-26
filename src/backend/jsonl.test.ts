// @vitest-environment node

import { describe, expect, it } from "vitest";
import { JsonLineDecoder } from "./jsonl";

describe("JsonLineDecoder", () => {
  it("decodes fragmented and coalesced JSONL messages", () => {
    const decoder = new JsonLineDecoder();

    expect(decoder.push('{"id":1,"res')).toEqual([]);
    expect(
      decoder.push('ult":{"ok":true}}\n{"method":"turn/started","params":{"id":"t1"}}\n'),
    ).toEqual([
      { id: 1, result: { ok: true } },
      { method: "turn/started", params: { id: "t1" } },
    ]);
  });

  it("preserves a split multibyte character", () => {
    const decoder = new JsonLineDecoder();
    const payload = Buffer.from('{"method":"message","params":{"text":"cześć"}}\n');
    const splitAt = payload.indexOf(Buffer.from("ś")) + 1;

    expect(decoder.push(payload.subarray(0, splitAt))).toEqual([]);
    expect(decoder.push(payload.subarray(splitAt))).toEqual([
      { method: "message", params: { text: "cześć" } },
    ]);
  });

  it("rejects malformed lines", () => {
    const decoder = new JsonLineDecoder();
    expect(() => decoder.push("not-json\n")).toThrow("Invalid JSONL");
  });

  it("rejects valid JSON that is not an RPC message", () => {
    const decoder = new JsonLineDecoder();
    expect(() => decoder.push("[1]\n")).toThrow("Invalid JSON-RPC message");
  });

  it("keeps the lines after a malformed one for the next call", () => {
    const decoder = new JsonLineDecoder();
    expect(() => decoder.push('not-json\n{"id":1,"result":1}\n{"id":2,')).toThrow("Invalid JSONL");
    expect(decoder.push('"result":2}\n')).toEqual([
      { id: 1, result: 1 },
      { id: 2, result: 2 },
    ]);
  });

  it("skips blank lines and accepts CRLF, also when split between chunks", () => {
    const decoder = new JsonLineDecoder();
    expect(decoder.push('\n  \r\n{"id":1,"result":1}\r')).toEqual([]);
    expect(decoder.push('\n\r\n{"id":2,"result":2}\r\n')).toEqual([
      { id: 1, result: 1 },
      { id: 2, result: 2 },
    ]);
    expect(decoder.end()).toEqual([]);
  });

  it("parses a trailing line without a newline at the end", () => {
    const decoder = new JsonLineDecoder();
    decoder.push('{"id":1,');
    expect(decoder.end(Buffer.from('"result":1}\n{"id":2,"result":2}'))).toEqual([
      { id: 1, result: 1 },
      { id: 2, result: 2 },
    ]);
    expect(decoder.end()).toEqual([]);
  });

  it("reads a large line in small chunks in linear time", () => {
    const text = "x".repeat(8 * 1024 * 1024);
    const payload = Buffer.from(
      `${JSON.stringify({ id: 1, result: text })}\n${JSON.stringify({ id: 2, result: "next" })}\n`,
    );
    const decoder = new JsonLineDecoder();
    const messages: unknown[] = [];

    const startedAt = performance.now();
    for (let offset = 0; offset < payload.length; offset += 256) {
      messages.push(...decoder.push(payload.subarray(offset, offset + 256)));
    }
    const elapsedMs = performance.now() - startedAt;

    expect(messages).toHaveLength(2);
    expect((messages[0] as { result: string }).result === text).toBe(true);
    expect(messages[1]).toEqual({ id: 2, result: "next" });
    // Takes well under a second; searching the whole unfinished line on every chunk takes far longer.
    expect(elapsedMs).toBeLessThan(5_000);
  });
});
