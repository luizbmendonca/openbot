// @vitest-environment node

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexAppServerClient } from "./app-server-client";

const temporaryRoots: string[] = [];
const clients: CodexAppServerClient[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(clients.splice(0).map((client) => client.stop()));
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })));
});

describe("CodexAppServerClient", () => {
  it("matches responses and receives notifications over stdio", async () => {
    const executable = await createFakeCodex();
    const client = createClient(executable, 5_000);
    const notifications: string[] = [];
    client.on("notification", (notification) => notifications.push(notification.method));
    client.start();

    const result = await client.request<{ echoed: string }>("test/echo", { text: "hello" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result).toEqual({ echoed: "hello" });
    expect(notifications).toContain("test/notification");
  });

  it("starts Codex with loopback addresses kept from the person's proxy", async () => {
    vi.stubEnv("HTTP_PROXY", "http://proxy.example:3128");
    vi.stubEnv("NO_PROXY", "corp.example");
    vi.stubEnv("no_proxy", undefined);
    const client = createClient(await createFakeCodex(), 5_000);
    client.start();
    const list = "corp.example,127.0.0.1,localhost";
    await expect(
      client.request("test/env", { names: ["HTTP_PROXY", "NO_PROXY", "no_proxy"] }),
    ).resolves.toEqual({ values: ["http://proxy.example:3128", list, list] });
    expect([process.env.NO_PROXY, process.env.no_proxy]).toEqual(["corp.example", undefined]);
  });

  it("rejects timed out requests", async () => {
    const executable = await createFakeCodex();
    const client = createClient(executable, 30);
    client.start();

    await expect(client.request("test/timeout", {})).rejects.toThrow("timed out");
  });

  it("surfaces RPC errors with their code", async () => {
    const client = createClient(await createFakeCodex(), 5_000);
    client.start();

    await expect(client.request("test/error", {})).rejects.toMatchObject({
      name: "AppServerError",
      code: 412,
      message: "Fake RPC failure",
    });
  });

  it("resets fragmented JSON state when restarted after a process crash", async () => {
    const client = createClient(await createFakeCodex(), 5_000);
    client.start();
    await expect(client.request("test/partial-exit", {})).rejects.toThrow("exited");

    client.start();
    await expect(client.request("test/echo", { text: "after restart" })).resolves.toEqual({
      echoed: "after restart",
    });
  });

  it("fails cleanly instead of throwing EPIPE when the provider pipe closes", async () => {
    const client = createClient(await createFakeCodex(), 5_000);
    const exits: Error[] = [];
    client.on("exit", (error) => exits.push(error));
    client.start();
    await expect(client.request("test/close-stdin", {})).resolves.toEqual({ closed: true });

    for (let attempt = 0; attempt < 50 && exits.length === 0; attempt += 1) {
      if (client.running) client.respond(attempt, { ok: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(exits).toHaveLength(1);
    expect(exits[0]?.message).toMatch(/EPIPE|stdin/i);
    expect(client.running).toBe(false);
    expect(() => client.respond(99, {})).toThrow("not running");
    await expect(client.request("test/echo", { text: "x" })).rejects.toThrow("not running");
  });
});

function createClient(executable: string, timeout: number): CodexAppServerClient {
  const client = new CodexAppServerClient(executable, timeout);
  clients.push(client);
  return client;
}

async function createFakeCodex(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "openbot-fake-codex-"));
  temporaryRoots.push(root);
  const executable = join(root, "codex");
  await writeFile(
    executable,
    `#!/usr/bin/env node
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method === "test/echo") {
        const response = JSON.stringify({ id: message.id, result: { echoed: message.params.text } }) + "\\n";
        const middle = Math.floor(response.length / 2);
        process.stdout.write(response.slice(0, middle));
        process.stdout.write(response.slice(middle));
        process.stdout.write(JSON.stringify({ method: "test/notification", params: {} }) + "\\n");
      } else if (message.method === "test/env") {
        const values = message.params.names.map((name) => process.env[name]);
        process.stdout.write(JSON.stringify({ id: message.id, result: { values } }) + "\\n");
      } else if (message.method === "test/error") {
        process.stdout.write(JSON.stringify({ id: message.id, error: { code: 412, message: "Fake RPC failure" } }) + "\\n");
      } else if (message.method === "test/close-stdin") {
        process.stdin.destroy();
        try { require("node:fs").closeSync(0); } catch {}
        setInterval(() => {}, 1_000);
        process.stdout.write(JSON.stringify({ id: message.id, result: { closed: true } }) + "\\n");
      } else if (message.method === "test/partial-exit") {
        process.stdout.write('{"id":');
        process.exit(9);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`,
    { mode: 0o700 },
  );
  await chmod(executable, 0o700);
  return executable;
}
