// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConnectorService } from "../shared/operator-tools";
import { ConnectorStore } from "./operator-connectors";
import { OperatorSkills } from "./operator-skills";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-operator-tools-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const cases: Array<[ConnectorService, string, object, object, string]> = [
  [
    "slack",
    "C123",
    { ok: true, team_id: "TEAM", user_id: "BOT" },
    { ok: true, ts: "1.123" },
    "slack.com",
  ],
  [
    "telegram",
    "-9876",
    { ok: true, result: { id: 123 } },
    { ok: true, result: { message_id: 7 } },
    "api.telegram.org",
  ],
  ["discord", "123456", { id: "account-bot" }, { id: "8" }, "discord.com"],
  [
    "whatsapp",
    "5511999999999",
    { id: "123" },
    { messages: [{ id: "wamid.synthetic" }] },
    "graph.facebook.com",
  ],
  [
    "gmail",
    "pilot@example.test",
    { emailAddress: "operator@example.test" },
    { id: "mail-one" },
    "gmail.googleapis.com",
  ],
];
it.each(cases)(
  "I04 · %s binds one verified account, one target and one receipt",
  async (service, target, identity, result, host) => {
    const published: Record<string, string>[] = [];
    const transport = vi.fn(async (url: URL, opts: RequestInit) => {
      expect(url.hostname).toBe(host);
      expect(opts.redirect).toBe("error");
      const send = opts.method === "POST" && !url.pathname.endsWith("auth.test");
      if (send) published.push(JSON.parse(String(opts.body)));
      return Response.json(send ? result : identity);
    });
    const store = new ConnectorStore(root, transport);
    try {
      const conn = await store.connect({
        service,
        target,
        token: service === "telegram" ? "123:synthetic" : "synthetic",
        phoneId: "123",
      });
      expect(conn.connected).toBe(true);
      expect(JSON.stringify(store.list())).not.toContain("synthetic");
      expect(conn.target).toBe(target);
      const content = "Pilot message";
      const p = {
        id: "one",
        destination: conn.id,
        content,
        sha256: createHash("sha256").update(content).digest("hex"),
      };
      const receipt = await store.publish(p);
      expect(await store.publish(p)).toEqual(receipt);
      expect(published).toHaveLength(1);
      if (service === "gmail")
        expect(Buffer.from(published[0].raw, "base64url").toString()).toContain("To: " + target);
      if (service === "slack") expect(published[0].channel).toBe(target);
      if (service === "telegram") expect(published[0].chat_id).toBe(target);
      if (service === "whatsapp") expect(published[0].to).toBe(target);
      if (service === "discord")
        expect(transport.mock.calls.at(-1)?.[0].pathname).toContain(target);
      store.disconnect(conn.id);
      await expect(store.publish({ ...p, id: "two" })).rejects.toThrow("Reconnect");
      expect(published).toHaveLength(1);
      await expect(store.publish({ ...p, content: "edited" })).rejects.toThrow(
        "Approved content changed",
      );
    } finally {
      store.close();
    }
  },
);
it("I02/R03 lost Gmail reply reconciles one send by RFC Message-ID after restart", async () => {
  let sent = 0;
  const transport = vi.fn(async (url: URL) => {
    if (url.pathname.endsWith("/profile"))
      return Response.json({ emailAddress: "pilot@example.test" });
    if (url.pathname.endsWith("/send")) {
      sent++;
      throw Error("lost response");
    }
    expect(url.searchParams.get("q")).toContain("in:sent rfc822msgid:");
    return Response.json({ messages: [{ id: "accept-once" }] });
  });
  let store = new ConnectorStore(root, transport);
  try {
    const config = { service: "gmail", target: "target@example.test", token: "synthetic" };
    const c = await store.connect(config);
    const p = {
      id: "event-A",
      destination: c.id,
      content: "paper",
      sha256: createHash("sha256").update("paper").digest("hex"),
    };
    await expect(store.publish(p)).rejects.toThrow("interrupted");
    store.close();
    store = new ConnectorStore(root, transport);
    expect(store.list()[0].connected).toBe(false);
    expect((await store.connect(config)).id).toBe(c.id);
    expect(await store.publish(p)).toEqual({ receipt: "accept-once" });
    expect(sent).toBe(1);
  } finally {
    store.close();
  }
});
it("I03 pins immutable skill instructions per delivery and rolls back future turns", () => {
  const skills = new OperatorSkills(root);
  try {
    skills.install("a", "review", "Summarize the offer");
    const v1 = skills.forTurn("a", "turn1");
    skills.install("a", "review", "List deadlines");
    const v2 = skills.forTurn("a", "turn2");
    expect(v2?.version).toBe(2);
    expect(skills.forTurn("a", "turn1")).toEqual(v1);
    skills.activate("a", v1?.id ?? null);
    expect(skills.forTurn("a", "turn3")).toEqual(v1);
    expect(() => skills.activate("b", v2?.id ?? null)).toThrow();
    skills.activate("a", null);
    expect(skills.forTurn("a", "turn4")).toBeNull();
  } finally {
    skills.close();
  }
});
