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
      expect(
        (
          await store.connect({
            service,
            target,
            token: service === "telegram" ? "123:synthetic" : "synthetic",
            phoneId: "123",
          })
        ).id,
      ).toBe(conn.id);
      const resumed = { ...p, id: "two" };
      expect(await store.publish(resumed)).toEqual(receipt);
      expect(await store.publish(resumed)).toEqual(receipt);
      expect(published).toHaveLength(2);
      await expect(store.publish({ ...p, content: "edited" })).rejects.toThrow(
        "Approved content changed",
      );
    } finally {
      store.close();
    }
  },
);
const gmailTarget = "target@example.test";
const gmailContent = "Plano aprovado.\nPrazo de amanhã.";
const publicationId = "event-A";
const publicationDigest = createHash("sha256").update(publicationId).digest("hex");
const gmailRfcId = `<${publicationDigest}@openbot.invalid>`;
const gmailSubject = `OpenBot delivery ${publicationDigest.slice(0, 24)}`;

function gmailMessage() {
  return {
    id: "accept-once",
    labelIds: ["SENT"],
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "To", value: gmailTarget },
        { name: "Subject", value: gmailSubject },
        { name: "Message-ID", value: gmailRfcId },
      ],
      body: { data: Buffer.from(gmailContent).toString("base64url") },
    },
  };
}

it.each([
  "original",
  "provider-assigned Message-ID",
  "legacy subject",
  "conflicting OpenBot ID",
  "empty RFC ID",
  "malformed RFC ID",
  "disconnect after search",
  "wrong target",
  "additional recipient",
  "different content",
  "wrong publication",
  "duplicate candidates",
  "incomplete result set",
  "not sent",
])("I04/R03 checks the exact Gmail publication after a lost reply · %s", async (variant) => {
  const mail = gmailMessage();
  const rewritten = variant === "provider-assigned Message-ID" || variant === "wrong publication";
  if (rewritten) mail.payload.headers[2].value = "<assigned@example.test>";
  if (variant === "legacy subject" || variant === "wrong publication")
    mail.payload.headers[1].value = "OpenBot delivery";
  if (variant === "conflicting OpenBot ID")
    mail.payload.headers[2].value = "<other@openbot.invalid>";
  if (variant === "empty RFC ID") mail.payload.headers[2].value = "";
  if (variant === "malformed RFC ID") mail.payload.headers[2].value = "invalid";
  if (variant === "wrong target") mail.payload.headers[0].value = "different@example.test";
  if (variant === "additional recipient")
    mail.payload.headers.push({ name: "Cc", value: "extra@example.test" });
  if (variant === "different content")
    mail.payload.body.data = Buffer.from(gmailContent + "!").toString("base64url");
  if (variant === "not sent") mail.labelIds = ["INBOX"];
  const candidates = [{ id: mail.id }];
  if (variant === "duplicate candidates") candidates.push({ id: "another" });
  let posts = 0;
  let reads = 0;
  const transport = vi.fn(async (url: URL, opts: RequestInit) => {
    if (url.pathname.endsWith("/profile"))
      return Response.json({ emailAddress: "pilot@example.test" });
    if (url.pathname.endsWith("/send")) {
      posts++;
      const mime = Buffer.from(JSON.parse(String(opts.body)).raw, "base64url").toString();
      expect(mime).toContain(`Message-ID: ${gmailRfcId}\r\n`);
      expect(mime).toContain(`Subject: ${gmailSubject}\r\n`);
      throw Error("lost response");
    }
    if (url.pathname.endsWith("/messages")) {
      if (variant === "disconnect after search") store.disconnect(store.list()[0].id);
      expect(url.searchParams.get("includeSpamTrash")).toBe("true");
      expect(url.searchParams.get("q")).toContain(`rfc822msgid:${gmailRfcId.slice(1, -1)}`);
      expect(url.searchParams.get("q")).toContain(`subject:"${gmailSubject}"`);
      return Response.json({
        messages: candidates,
        nextPageToken: variant === "incomplete result set" ? "another-page" : undefined,
      });
    }
    expect(url.pathname.endsWith("/messages/" + mail.id)).toBe(true);
    expect(url.searchParams.get("format")).toBe("full");
    reads++;
    return Response.json(mail);
  });
  let store = new ConnectorStore(root, transport);
  try {
    const config = { service: "gmail", target: gmailTarget, token: "synthetic" };
    const connection = await store.connect(config);
    const publication = {
      id: publicationId,
      destination: connection.id,
      content: gmailContent,
      sha256: createHash("sha256").update(gmailContent).digest("hex"),
    };
    await expect(store.publish(publication)).rejects.toThrow("interrupted");
    store.close();
    store = new ConnectorStore(root, transport);
    expect(store.list()[0].connected).toBe(false);
    expect((await store.connect(config)).id).toBe(connection.id);
    await expect(store.reconcile({ ...publication, content: "other bytes" })).rejects.toThrow(
      "Approved content changed",
    );
    const found = ["original", "provider-assigned Message-ID", "legacy subject"].includes(variant);
    const expected = found ? { receipt: mail.id } : null;
    expect(await store.reconcile(publication)).toEqual(expected);
    if (found) expect(await store.publish(publication)).toEqual(expected);
    expect(posts).toBe(1);
    expect(reads).toBe(
      ["incomplete result set", "duplicate candidates", "disconnect after search"].includes(variant)
        ? 0
        : 1,
    );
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
