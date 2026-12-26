// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultAcpTransportFactory } from "./acp-rpc";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-acp-rpc-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("starts the agent with loopback addresses kept from the person's proxy", async () => {
  vi.stubEnv("HTTP_PROXY", "http://proxy.example:3128");
  vi.stubEnv("NO_PROXY", "corp.example");
  vi.stubEnv("no_proxy", undefined);
  const executable = join(root, "agent");
  const names = JSON.stringify(["HTTP_PROXY", "NO_PROXY", "no_proxy", "AGENT_OWN"]);
  await writeFile(
    executable,
    `#!/usr/bin/env node\nconsole.log(JSON.stringify(${names}.map((name) => process.env[name])));\n`,
    { mode: 0o700 },
  );
  const transport = defaultAcpTransportFactory(
    { executable, version: "1.0.0", args: [] },
    { AGENT_OWN: "yes" },
  );
  const printed = await new Response(transport.readable).text();
  await transport.close();
  const list = "corp.example,127.0.0.1,localhost";
  expect(JSON.parse(printed)).toEqual(["http://proxy.example:3128", list, list, "yes"]);
  expect([process.env.NO_PROXY, process.env.no_proxy]).toEqual(["corp.example", undefined]);
});
