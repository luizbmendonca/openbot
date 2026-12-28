// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AgentClient } from "../agent-client";
import { CodexOriginBridge } from "./codex-origin";

type Asked = { method: string; params: Record<string, unknown>; timeoutMs?: number };

function bridge(answer: (params: Record<string, unknown>) => unknown) {
  const asked: Asked[] = [];
  const client = {
    provider: "codex",
    running: true,
    request: async (method: string, params: Record<string, unknown>, timeoutMs?: number) => {
      asked.push({ method, params, timeoutMs });
      return answer(params);
    },
  } as unknown as AgentClient;
  return { asked, origin: new CodexOriginBridge(async () => client, "/unused") };
}

describe("serversOnThread", () => {
  it("reads every page, servers that are off or without tools included", async () => {
    const pages: Record<string, unknown> = {
      first: {
        data: [
          { name: "corp.tools", runtimeStatus: "disabled", tools: {} },
          { name: "dead", runtimeStatus: "failed", tools: {} },
        ],
        nextCursor: "2",
      },
      "2": {
        data: [
          { name: "app", runtimeStatus: "authenticationRequired", tools: { a: {} } },
          { name: "old", tools: {} },
          "nonsense",
        ],
        nextCursor: null,
      },
    };
    const { asked, origin } = bridge(({ cursor = "first" }) => pages[String(cursor)]);
    expect(await origin.serversOnThread("thread-1", 5_000)).toEqual([
      { name: "corp.tools", runtimeStatus: "disabled" },
      { name: "dead", runtimeStatus: "failed" },
      { name: "app", runtimeStatus: "authenticationrequired" },
      { name: "old", runtimeStatus: null },
      { name: "", runtimeStatus: null },
    ]);
    expect(asked.map(({ method, params }) => [method, params.threadId, params.cursor])).toEqual([
      ["mcpServerStatus/list", "thread-1", undefined],
      ["mcpServerStatus/list", "thread-1", "2"],
    ]);
    for (const { timeoutMs } of asked) expect(timeoutMs).toBeLessThanOrEqual(5_000);
  });

  it("gives an empty list only when Codex gave one", async () => {
    const listing = (response: unknown) =>
      bridge(() => response).origin.serversOnThread("thread-1", 5_000);
    expect(await listing({ data: [], nextCursor: null })).toEqual([]);
    for (const response of [undefined, null, {}, { data: null }, { data: {} }]) {
      await expect(listing(response)).rejects.toThrow("did not list all");
    }
  });

  it("rejects a list that never ends, one that fails and one that does not come in time", async () => {
    const endless = bridge(() => ({ data: [], nextCursor: "again" }));
    await expect(endless.origin.serversOnThread("t", 5_000)).rejects.toThrow("did not list all");
    const failing = bridge(() => Promise.reject(new Error("unknown thread")));
    await expect(failing.origin.serversOnThread("t", 5_000)).rejects.toThrow("unknown thread");
    const hung = bridge(() => new Promise(() => undefined));
    await expect(hung.origin.serversOnThread("t", 10)).rejects.toThrow("in time");
  });
});
