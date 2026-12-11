import { cp } from "node:fs/promises";
import { createHash } from "node:crypto";
const pilotData = process.env.OPENBOT_BASELINE_DATA!;
const marker = "Teto corrigido para R$ 35 mil. IPÊ-27";

it("Pilot D01 compares complete and interrupted SQLite import, retry and attachment", async () => {
  const profile = join(pilotData, "profile");
  const userData = join(profile, "metadata");
  const expected = JSON.parse(await readFile(join(pilotData, "expected.json"), "utf8"));
  for (const interrupted of [false, true]) {
    await rm(profile, { recursive: true });
    await cp(join(pilotData, "backup"), profile, { recursive: true });
    const initial = new BotStore(userData, join(profile, "home"));
    if (interrupted) {
      initial.database.bindProviderSession = () => {
        throw Error("Pilot interruption");
      };
      await expect(initial.initialize()).rejects.toThrow("Pilot interruption");
    } else await initial.initialize();
    initial.database.close();
    for (let attempt = 0; attempt < 2; attempt++) {
      const store = new BotStore(userData, join(profile, "home"));
      await store.initialize();
      const mailbox = new MailboxStore(userData, store.sharedRoot);
      await mailbox.initialize();
      expect(store.list().map((b) => b.id)).toEqual([expected.bot.id]);
      expect(store.activeProviderSession("chief")?.externalSessionId ?? null).toBe(
        interrupted ? null : expected.bot.threadId,
      );
      const queue = mailbox.listQueue("chief");
      expect(queue.paused).toBe(true);
      expect(queue.deliveries.map((d) => [d.id, d.messageId, d.text, d.status])).toEqual(
        expected.queue.deliveries.map((d) => [d.id, d.messageId, d.text, d.status]),
      );
      const attachment = await mailbox.resolveAttachment(queue.deliveries[0].attachments[0].id);
      expect(
        createHash("sha256")
          .update(await readFile(attachment!.path))
          .digest("hex"),
      ).toBe(expected.hash);
      store.database.close();
    }
  }
  console.log(
    "snapshot: clean session=pilot-session; interrupted+retry session=null; queue and attachment hash preserved",
    expected.hash,
  );
});

it.each(["short", "long"])("Pilot D02 SQLite %s handoff after restart", async (length) => {
  process.env.OPENBOT_CLAUDE_PATH = await createFakeClaude(root);
  // Use valid message lengths and put the correction inside an older message.
  const older = "x".repeat(1200) + marker + "y".repeat(1200);
  const prior = length === "short" ? marker : older;
  const clients = new Map<AgentProvider, FakeAgentClient>();
  const start = async () => {
    const { store, mailbox } = stores();
    const current = new AgentService(
      store,
      mailbox,
      fakeBrowser(),
      null,
      30_000,
      "codex",
      (provider) => {
        const output = provider.toUpperCase() + "_DONE";
        const client = new FakeAgentClient(provider, output);
        clients.set(provider, client);
        return client;
      },
    );
    await current.initialize();
    return { current, store };
  };
  const first = await start();
  service = first.current;
  await service.sendMessage({ botId: "chief", text: prior });
  await waitFor(() => service!.listQueue("chief").deliveries[0]?.status === "completed");
  if (length === "long")
    for (let n = 0; n < 3; n++) {
      await service.sendMessage({ botId: "chief", text: n + "x".repeat(82000) });
      await waitFor(() => service!.listQueue("chief").deliveries.at(-1)?.status === "completed");
    }
  await service.stop();
  first.store.database.close();
  const reopened = await start();
  service = reopened.current;
  await service.updateBot({ botId: "chief", model: "claude-sonnet-5" });
  const history = await service.readConversation("chief");
  expect(history.messages.some((m) => m.text.includes(marker))).toBe(true);
  await service.sendMessage({ botId: "chief", text: "Qual foi a decisão?" });
  await waitFor(() => service!.listQueue("chief").deliveries.at(-1)?.status === "completed");
  const request = clients.get("claude")!.requests.find((r) => r.method === "turn/start");
  const input = firstInputText(request?.params)!;
  expect(input.includes(marker)).toBe(length === "short");
  expect(input.includes("saved summary of older history")).toBe(length === "long");
  expect(
    (await service.readConversation("chief")).messages.some((m) => m.text === "CLAUDE_DONE"),
  ).toBe(true);
  console.log(
    "snapshot",
    length,
    "history marker=true",
    "request marker=" + input.includes(marker),
    "simulated reply=CLAUDE_DONE",
  );
});
