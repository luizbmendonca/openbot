import { expect, it } from "vitest";
import { TrafficWatch } from "./traffic";

const tokens = (inputTokens: number, totalTokens = inputTokens) => ({
  inputTokens,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 0,
  totalTokens,
});

/** The order a real Codex (0.180.0) tells things in when it compacts by itself inside a turn. */
it("a compaction inside a turn: its request and the answer's are told apart", () => {
  const watch = new TrafficWatch();
  let turnId = "turn-1";
  const tell = (method: string, params: object) =>
    watch.observe({
      provider: "codex",
      kind: "notification",
      method,
      params: { threadId: "thread", turnId, ...params },
    });
  const used = (total: number, last: ReturnType<typeof tokens>) =>
    tell("thread/tokenUsage/updated", { tokenUsage: { total: tokens(total), last } });
  const item = { type: "contextCompaction", id: "c" };

  watch.begin();
  used(100, tokens(0, 40));
  watch.end("thread");

  turnId = "turn-2";
  watch.begin();
  tell("item/started", { item });
  used(100, tokens(0, 40));
  used(150, tokens(50));
  used(150, tokens(0, 30));
  tell("item/completed", { item });
  used(230, tokens(80));
  const { usage, compactions } = watch.end("thread");

  expect(usage?.updates.map(({ kind, compaction }) => [kind, compaction])).toEqual([
    ["repeat", true],
    ["request", true],
    ["context", true],
    ["request", false],
  ]);
  expect(compactions).toEqual([{ by: "provider", before: 40, after: 30 }]);
  expect(usage?.last.inputTokens).toBe(80);
  expect(usage?.delta.inputTokens).toBe(130);
});

it("a copy that is told its source's numbers used none of them", () => {
  const watch = new TrafficWatch();
  const used = (threadId: string, turnId: string, total: number, last: number) =>
    watch.observe({
      provider: "codex",
      kind: "notification",
      method: "thread/tokenUsage/updated",
      params: { threadId, turnId, tokenUsage: { total: tokens(total), last: tokens(last) } },
    });
  watch.begin();
  used("source", "turn-1", 100, 100);
  watch.end("source");

  watch.begin();
  watch.observe({
    provider: "codex",
    kind: "answered",
    method: "thread/fork",
    params: { threadId: "source" },
    result: { thread: { id: "copy" } },
  });
  used("copy", "turn-2", 100, 100);
  expect(watch.end("copy").usage).toBeNull();
});

it("a block counts when its message was sent, and once when that had to be sent again", () => {
  const watch = new TrafficWatch();
  const params = { threadId: "thread" };
  const sent = { provider: "codex", kind: "sent", method: "turn/start", params } as const;
  const refused = (message: string) =>
    ({ ...sent, kind: "refused", error: new Error(message) }) as const;
  const compose = (notice: string | null) =>
    watch.head({
      kind: "head",
      botId: "a",
      deliveryId: "d",
      midTurn: false,
      notice,
      notebook: null,
      commitments: null,
      job: null,
    });

  watch.begin();
  compose("[Bastion resume notice] é");
  watch.observe(sent);
  watch.observe(refused("session is archived"));
  watch.observe(sent);
  expect(watch.end().exposed).toEqual([
    {
      midTurn: false,
      notice: 26,
      notebook: null,
      notebookBlock: null,
      jobs: null,
      jobsListed: [],
      jobsEstimatedTokens: 0,
      commitments: null,
      job: null,
      jobsPointed: [],
      jobEstimatedTokens: 0,
      bytes: 26,
      estimatedTokens: 9,
    },
  ]);

  watch.begin();
  compose("[Bastion resume notice] a");
  expect(watch.end().exposed).toEqual([]);

  // It may have arrived: Bastion waits for the turn as well.
  watch.begin();
  compose("[Bastion resume notice] a");
  watch.observe(sent);
  watch.observe(refused("Codex request timed out: turn/start"));
  expect(watch.end().exposed).toHaveLength(1);

  watch.begin();
  compose(null);
  watch.observe(sent);
  expect(watch.end().exposed).toEqual([]);
});
