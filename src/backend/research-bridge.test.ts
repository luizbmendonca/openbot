// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotSummary } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import { ResearchBridge } from "./research-bridge";
import { ResearchService } from "./research-service";
import { ResearchStore } from "./research-store";

const PAGE = "https://supplier-a.example/prices";

/** A Codex-like client that records requests; turn/start can be made to fail. */
function fakeClient(options: { failTurnStart?: boolean } = {}) {
  const requests: { method: string; params: unknown }[] = [];
  let threads = 0;
  const client = {
    provider: "codex",
    running: true,
    request: async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === "thread/start") return { thread: { id: `child-${++threads}` } };
      if (method === "turn/start") {
        if (options.failTurnStart) throw new Error("turn refused");
        return { turn: { id: `turn-${threads}` } };
      }
      return {};
    },
    respond: () => undefined,
    respondError: () => undefined,
  } as unknown as AgentClient;
  return { client, requests };
}

let root: string;
let service: ResearchService;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-research-bridge-"));
});

afterEach(async () => {
  await service?.stop();
  await rm(root, { recursive: true, force: true });
});

async function setup(client: AgentClient) {
  const store = new ResearchStore(root);
  await store.load();
  let bridge: ResearchBridge | null = null;
  service = new ResearchService(store, {
    userTexts: () => [`See ${PAGE}`],
    startChild: (run) => (bridge as ResearchBridge).startChild(run),
    interruptChild: (run) => (bridge as ResearchBridge).interruptChild(run),
    readPage: async () => ({ text: "Supplier A. Unit price: $12.00 per box." }),
    capturePage: async () => ({ path: join(root, "x.png") }),
    deliver: async () => ({ messageId: "message-1" }),
  });
  bridge = new ResearchBridge({
    service,
    clientFor: async () => client,
    bots: () => [
      { id: "chief", model: "gpt-test", reasoningEffort: "medium" } as unknown as BotSummary,
    ],
    cwd: root,
    declaredServers: async () => [],
    enabledServersOnThread: async () => [],
  });
  return bridge;
}

function request(botId = "chief") {
  return service.request({
    botId,
    question: "Price?",
    urls: [PAGE],
    route: "ephemeral",
    reason: "test",
    provider: "codex",
    model: "gpt-test",
  });
}

describe("ResearchBridge child registry", () => {
  it("retires a child once its run is final but keeps swallowing its late events", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    const { runId } = await request();
    expect(bridge.liveChildCount).toBe(1);
    expect(bridge.isChildThread("child-1")).toBe(true);

    await service.cancel(runId);
    expect(bridge.liveChildCount).toBe(0);
    expect(bridge.isChildThread("child-1")).toBe(true);
    // A late event of the retired child is still taken by the bridge and changes nothing.
    bridge.handleNotification({
      method: "turn/completed",
      params: { threadId: "child-1", turn: { id: "turn-1", status: "interrupted" } },
    });
    await bridge.settle();
    expect(service.get(runId)?.status).toBe("cancelled");
  });

  it("retires a child whose turn/start failed and reports the run partial", async () => {
    const { client } = fakeClient({ failTurnStart: true });
    const bridge = await setup(client);
    const receipt = await request();
    expect(receipt.status).toBe("partial");
    expect(bridge.liveChildCount).toBe(0);
    expect(bridge.isChildThread("child-1")).toBe(true);
    expect(service.get(receipt.runId)?.pending).toContain(
      "The child session could not start: turn refused",
    );
  });

  it("bounds the retired children it remembers", async () => {
    const { client } = fakeClient();
    const bridge = await setup(client);
    for (let index = 0; index < 70; index += 1) {
      const { runId } = await request(`bot-${index}`);
      await service.cancel(runId);
    }
    expect(bridge.liveChildCount).toBe(0);
    expect(bridge.isChildThread("child-70")).toBe(true);
    expect(bridge.isChildThread("child-1")).toBe(false);
  });

  it("reports a pending child start so early events can be held back", async () => {
    let release: (value: unknown) => void = () => undefined;
    const { client } = fakeClient();
    const original = client.request.bind(client);
    (client as { request: unknown }).request = async (method: string, params: unknown) => {
      if (method === "thread/start") await new Promise((resolve) => (release = resolve));
      return original(method, params);
    };
    const bridge = await setup(client);
    const pending = request();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(bridge.startingChild).toBe(true);
    release(undefined);
    await pending;
    expect(bridge.startingChild).toBe(false);
  });
});
