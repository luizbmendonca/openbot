import { execFileSync } from "node:child_process";
import { cp, mkdir, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { vi } from "vitest";
import { ClaudeAgentClient } from "../claude-client";

const pilotData = process.env.OPENBOT_BASELINE_DATA!;
const marker = "Teto corrigido para R$ 35 mil. IPÊ-27";
const answer = "Resposta simulada do segundo provedor.";

function fixtureStores() {
  const userData = join(pilotData, "profile", "metadata");
  const store = new BotStore(userData, join(pilotData, "profile", "home"));
  return { store, mailbox: new MailboxStore(userData, store.sharedRoot) };
}

it("Pilot D01 seed writes a restorable tag profile", async () => {
  const { store, mailbox } = fixtureStores();
  await store.initialize();
  await mailbox.initialize();
  await store.getOrCreate("chief");
  await store.setThreadId("chief", "pilot-session");
  await mkdir(join(pilotData, "docs"), { recursive: true });
  const path = join(pilotData, "docs", "marcador.txt");
  await writeFile(path, "IPÊ-27\n");
  const [draft] = await mailbox.prepareAttachments([path]);
  await mailbox.setPaused("chief", true);
  await mailbox.enqueue({
    sender: { kind: "user" },
    recipientBotIds: ["chief"],
    text: marker,
    draftIds: [draft.id],
  });
  await mailbox.enqueue({
    sender: { kind: "user" },
    recipientBotIds: ["chief"],
    text: "Parecer pendente",
  });
  const fixture = {
    bot: store.list()[0],
    queue: mailbox.listQueue("chief"),
    hash: createHash("sha256")
      .update(await readFile(path))
      .digest("hex"),
  };
  await writeFile(join(pilotData, "expected.json"), JSON.stringify(fixture));
  const tool=process.env.OPENBOT_BASELINE_TOOL!;
  const legacy=join(pilotData,"profile");
  const archive=join(pilotData,"verified-backup");
  execFileSync("bun",[tool,"backup",join(legacy,"metadata"),join(legacy,"home","OpenBot"),archive]);
  execFileSync("bun",[tool,"restore",archive,join(pilotData,"restored-by-tool")]);
  await cp(join(pilotData, "profile"), join(pilotData, "backup"), { recursive: true });
});

it("Pilot D01 restore reopens the independent backup in the tag", async () => {
  const profile=join(pilotData,"restored-by-tool");
  const data=join(profile,"metadata");
  const receipt = JSON.parse(await readFile(join(pilotData, "expected.json"), "utf8"));
  const store=new BotStore(data,profile);
  const mailbox=new MailboxStore(data,store.sharedRoot);
  await store.initialize();
  await mailbox.initialize();
  expect(store.list()).toEqual([{...receipt.bot,workspacePath:join(await realpath(profile),"OpenBot","Bots","chief")}]);
  expect(mailbox.listQueue("chief")).toEqual(receipt.queue);
  const attachment = await mailbox.resolveAttachment(receipt.queue.deliveries[0].attachments[0].id);
  expect(
    createHash("sha256")
      .update(await readFile(attachment!.path))
      .digest("hex"),
  ).toBe(receipt.hash);
});

it("Pilot B03 reopens the interrupted message with both successors in order", async () => {
  const open = async () => {
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    return service;
  };
  let current = await open();
  await current.sendMessage({ botId: "chief", text: "Em andamento" });
  await waitFor(() => current.listQueue("chief").deliveries[0]?.status === "running");
  await current.sendMessage({ botId: "chief", text: "Primeiro" });
  await current.sendMessage({ botId: "chief", text: "Segundo" });
  const first = current.listQueue("chief").deliveries[0];
  await current.interrupt("chief", first.turnId!);
  await waitFor(() => current.listQueue("chief").deliveries[0]?.status === "interrupted");
  const before = current.listQueue("chief");
  await current.stop();
  process.env.OPENBOT_FAKE_AUTO_COMPLETE = "SUCESSOR_SIMULADO";
  const binary = process.env.OPENBOT_CODEX_PATH!;
  await writeFile(
    binary,
    (await readFile(binary, "utf8")).replace("let turnCounter = 0;", "let turnCounter = 100;"),
  );
  current = await open();
  const restored = current.listQueue("chief");
  expect(restored).toEqual(before);
  expect(restored.paused).toBe(true);
  expect(restored.deliveries.map((d) => d.status)).toEqual(["interrupted", "queued", "queued"]);
  await current.setQueuePaused("chief", false);
  await waitFor(() => current.listQueue("chief").deliveries.at(-1)?.status === "completed");
  const turns = (await protocolMessages()).filter((m) => m.method === "turn/start");
  expect(turns.map((m) => m.params.input[0].text)).toEqual(["Em andamento", "Primeiro", "Segundo"]);
  const conversation = await current.readConversation("chief");
  expect(conversation.messages.some((m) => m.text === "SUCESSOR_SIMULADO")).toBe(true);
});

it.each([1, 2])(
  "Pilot B04 dispatches the marker file to %i recipients and delivers each reply once",
  async (count) => {
    const executable = process.env.OPENBOT_CODEX_PATH!;
    const text = await readFile(executable, "utf8");
    const recipients = ["sales-outbound", "inbox-manager"].slice(0, count);
    const path = join(root, "marcador.txt");
    await writeFile(path, "IPÊ-27");
    // Specialize only the fixture model's choices and response; transport, file management and routing run unchanged.
    const specialized = text
      .replace('["sales-outbound", "inbox-manager"]', JSON.stringify(recipients))
      .replace(
        "const text = process.env.OPENBOT_FAKE_AUTO_COMPLETE;",
        'const attachment = message.params.input.find(part=>part.type==="mention"); const text = attachment ? fs.readFileSync(attachment.path,"utf8") : "Recebido";',
      )
      .replace("}, 20);", "}, 90);");
    await writeFile(executable, specialized);
    process.env.OPENBOT_FAKE_AGENT_TOOL = "1";
    process.env.OPENBOT_FAKE_AGENT_TOOL_PATHS = JSON.stringify([path]);
    process.env.OPENBOT_FAKE_AUTO_COMPLETE = "1";
    const { store, mailbox } = stores();
    service = new AgentService(store, mailbox, fakeBrowser());
    await service.initialize();
    for (const recipient of recipients) await store.getOrCreate(recipient);
    await service.sendMessage({ botId: "chief", text: "Peça a leitura do marcador." });
    await waitFor(
      () =>
        service!
          .listQueue("chief")
          .deliveries.filter((d) => d.sender.kind === "bot" && d.status === "completed").length ===
        count,
    );
    const replies = service.listQueue("chief").deliveries.filter((d) => d.sender.kind === "bot");
    expect(replies).toHaveLength(count);
    for (const id of recipients) {
      const delivered = service.listQueue(id).deliveries;
      expect(delivered).toHaveLength(1);
      expect(replies.find((r) => r.sender.botId === id)).toMatchObject({
        text: "IPÊ-27",
        replyToMessageId: delivered[0].messageId,
      });
    }
    expect((await protocolMessages()).filter((m) => m.method === "turn/start")).toHaveLength(
      1 + 2 * count,
    );
  },
);

it.each(["short", "long"])("Pilot D02/B05 tag %s handoff after restart", async (length) => {
  const prior = length === "long" ? "x".repeat(1200) + marker + "y".repeat(1200) : marker;
  process.env.OPENBOT_FAKE_AUTO_COMPLETE = "Primeira resposta simulada";
  process.env.OPENBOT_CLAUDE_PATH = await createFakeClaude(root);
  const { store, mailbox } = stores();
  service = new AgentService(store, mailbox, fakeBrowser());
  await service.initialize();
  const source = join(root, "fonte.txt");
  await writeFile(source, "IPÊ-27");
  const [draft] = await service.prepareAttachments([source]);
  await service.sendMessage({ botId: "chief", text: prior, attachmentDraftIds: [draft.id] });
  await waitFor(() => service!.listQueue("chief").deliveries[0]?.status === "completed");
  if (length === "long")
    for (let n = 0; n < 3; n++) {
      await service.sendMessage({ botId: "chief", text: n + "x".repeat(82000) });
      await waitFor(() => service!.listQueue("chief").deliveries.at(-1)?.status === "completed");
    }
  const attachment = service.listQueue("chief").deliveries[0].attachments[0];
  expect(await readFile((await mailbox.resolveAttachment(attachment.id))!.path, "utf8")).toBe(
    "IPÊ-27",
  );
  await service.stop();
  const reopened = stores();
  service = new AgentService(reopened.store, reopened.mailbox, fakeBrowser());
  await service.initialize();
  await service.updateBot({ botId: "chief", model: "claude-sonnet-5" });
  const history = await service.readConversation("chief");
  expect(history.messages.some((m) => m.text.includes(marker))).toBe(true);
  const requests: unknown[] = [];
  const original = ClaudeAgentClient.prototype.request;
  const spy = vi
    .spyOn(ClaudeAgentClient.prototype, "request")
    .mockImplementation(async function (method, params) {
      if (method === "thread/start") return { thread: { id: "pilot-claude-thread", turns: [] } };
      if (method === "turn/start") {
        requests.push(params);
        const id = "pilot-claude-turn";
        const threadId = "pilot-claude-thread";
        setTimeout(() => {
          this.emit("notification", { method: "turn/started", params: { threadId, turn: { id } } });
          this.emit("notification", {
            method: "item/completed",
            params: {
              threadId,
              turnId: id,
              item: { id: "answer", type: "agentMessage", text: answer },
            },
          });
          this.emit("notification", {
            method: "turn/completed",
            params: { threadId, turn: { id, status: "completed" } },
          });
        }, 5);
        return { turn: { id, status: "inProgress", items: [] } };
      }
      return original.call(this, method, params);
    });
  try {
    const events: AgentEvent[] = [];
    service.on("event", (e) => events.push(e));
    await service.sendMessage({ botId: "chief", text: "Qual foi a decisão?" });
    await waitFor(() => service!.listQueue("chief").deliveries.at(-1)?.status === "completed");
    expect(
      events.some(
        (e) => e.type === "conversation" && e.snapshot.messages.some((m) => m.text === answer),
      ),
    ).toBe(true);
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).toContain("Qual foi a decisão?");
    expect(JSON.stringify(requests)).not.toContain(marker);
    console.log(
      "tag",
      length,
      "history marker=true",
      "request marker=false",
      "simulated reply=" + answer,
    );
  } finally {
    spy.mockRestore();
  }
});
