// @vitest-environment node
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { expect, it } from "vitest";
import { ClaudeAgentClient } from "./claude-client";

const executable = process.env.OPENBOT_TEST_CLAUDE_MEMORY_CLI;

it.skipIf(!executable)(
  "isolates an installed global Siesta WAKE in the real Claude CLI request to a loopback provider",
  async () => {
    if (!executable) throw Error("Set OPENBOT_TEST_CLAUDE_MEMORY_CLI to the Claude executable");
    const root = await mkdtemp(join(tmpdir(), "openbot-claude-isolation-"));
    const config = join(root, ".claude");
    const workspace = join(root, "workspace");
    const book = join(root, ".siesta");
    const marker = "GLOBAL-WAKE-OUTSIDE-THIS-BOOK";
    const hook = "GLOBAL-HOOK-OUTSIDE-THIS-CHAT";
    const sent: string[] = [];

    const server = createServer(async (req, res) => {
      const data: Buffer[] = [];
      for await (const chunk of req) data.push(chunk);
      if (!req.url?.startsWith("/v1/messages")) {
        res.writeHead(404).end();
        return;
      }
      const body = Buffer.concat(data).toString();
      sent.push(body);
      const message = {
        type: "message",
        id: "msg_test",
        role: "assistant",
        content: [],
        model: "claude-sonnet-4-5",
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 4, output_tokens: 1 },
      };
      if (!JSON.parse(body).stream) {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            ...message,
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
          }),
        );
        return;
      }
      res.setHeader("Content-Type", "text/event-stream");
      for (const event of [
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No local fixture port");
    const env = {
      HOME: root,
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
      ANTHROPIC_API_KEY: "sk-ant-local-test",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      HTTP_PROXY: "http://127.0.0.1:1",
      HTTPS_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "127.0.0.1,localhost",
    };
    const client = new ClaudeAgentClient({ executable, version: "test" }, (params) =>
      query({ ...params, options: { ...params.options, env } }),
    );

    try {
      await Promise.all([mkdir(config), mkdir(workspace), mkdir(book)]);
      await writeFile(join(book, "WAKE.md"), marker);
      await writeFile(join(config, "CLAUDE.md"), `@${join(book, "WAKE.md")}`);
      await writeFile(
        join(config, "settings.json"),
        JSON.stringify({
          hooks: { SessionStart: [{ hooks: [{ type: "command", command: `echo ${hook}` }] }] },
        }),
      );
      const control = query({
        prompt: "CONTROL-CHAT",
        options: {
          pathToClaudeCodeExecutable: executable,
          env,
          cwd: workspace,
          model: "claude-sonnet-4-5",
          settingSources: ["user", "project", "local"],
          systemPrompt: { type: "preset", preset: "claude_code" },
          tools: [],
          maxTurns: 1,
        },
      });
      try {
        for await (const event of control) if (event.type === "result") break;
      } finally {
        control.close();
      }
      const controlWire = sent.filter((body) => body.includes("CONTROL-CHAT")).join("");
      expect(controlWire).toContain(marker);
      expect(controlWire).toContain(hook);
      sent.length = 0;
      client.start();
      const thread = await client.request<{ thread: { id: string } }>("thread/start", {
        model: "claude-sonnet-4-5",
        cwd: workspace,
        developerInstructions: "OPENBOT-HOST-INSTRUCTIONS",
        dynamicTools: [],
      });
      const completed = new Promise<void>((resolve, reject) => {
        client.on("notification", (event) => {
          if (event.method === "turn/completed") resolve();
        });
        client.on("exit", reject);
      });
      await client.request("turn/start", {
        threadId: thread.thread.id,
        input: [{ type: "text", text: "ONLY-THIS-CHAT" }],
      });
      await completed;
      const wire = sent.filter((body) => body.includes("ONLY-THIS-CHAT")).join("");
      expect(wire).toContain("OPENBOT-HOST-INSTRUCTIONS");
      expect(wire).not.toContain(marker);
      expect(wire).not.toContain(hook);
    } finally {
      await client.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
