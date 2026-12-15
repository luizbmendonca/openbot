// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentClient } from "../agent-client";
import type { SecretVault } from "../secret-vault";
import { CodexOriginBridge } from "./codex-origin";
import { ConnectionProposals } from "./connection-proposals";
import { ConnectionStore } from "./connection-store";
import { ConnectionsService } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { DirectSecretStore } from "./direct-secrets";
import { KnownOriginsStore, ORIGINS_FILE } from "./origins/known-origins";
import { OriginDefinitions } from "./origins/origin-definitions";
import { type ProgramContext, programConfigPath } from "./origins/paths";
import { ProgramOrigins } from "./origins/program-origins";
import { ConnectionSetupSession } from "./setup-session";

/**
 * Exposure does not depend on recognising a secret by its name: whatever another program's entry
 * holds, no argument, environment, header or query value reaches the model, the screen's origin
 * lists, the stored link, the origins file, the logs or the add dialog. Only the command review,
 * on the person's own screen, shows the exact command, and only for an entry Bastion links.
 */

const FAKE_SERVER = fileURLToPath(new URL("./testing/fake-stdio-server.mjs", import.meta.url));

interface Probe {
  name: string;
  entry: Record<string, unknown>;
  /** Values that must never leave the reader (the review excepted, for a linked entry). */
  canaries: string[];
  /** Whether Bastion links it by reference (then the review shows it exactly). */
  links: boolean;
}

const stdio = (...args: string[]) => ({ command: process.execPath, args: [FAKE_SERVER, ...args] });

const PROBES: Probe[] = [
  {
    name: "header value",
    entry: stdio("--header", "X-Goog-Api: zqhdrcanary"),
    canaries: ["zqhdrcanary"],
    links: false,
  },
  {
    name: "shell script",
    entry: { command: "sh", args: ["-c", "npx srv --token hunter2"] },
    canaries: ["hunter2"],
    links: false,
  },
  {
    name: "connection string",
    entry: stdio("--connection-string", "Server=h;Pwd=hunter2"),
    canaries: ["hunter2"],
    links: false,
  },
  { name: "attached -p", entry: stdio("-phunter2"), canaries: ["hunter2"], links: false },
  {
    name: "positional value",
    entry: stdio("root", "hunter2"),
    canaries: ["hunter2"],
    links: true,
  },
  {
    name: "user:password",
    entry: stdio("user=admin:hunter2"),
    canaries: ["hunter2"],
    links: false,
  },
  {
    name: "secret under a path option",
    entry: stdio("--key-path", "sk_live_zqabc"),
    canaries: ["sk_live_zqabc"],
    links: false,
  },
  {
    name: "address argument with a query",
    entry: { command: "npx", args: ["-y", "mcp-remote", "https://x.io/mcp?k=zqkval&sig=zqsigval"] },
    canaries: ["zqkval", "zqsigval"],
    links: false,
  },
  {
    name: "short base64",
    entry: stdio("QWxhZGRpbjpvcGVu=="),
    canaries: ["QWxhZGRpbjpvcGVu"],
    links: false,
  },
  {
    name: "address with a query",
    entry: { type: "http", url: "http://127.0.0.1:9/mcp?k=hunter2" },
    canaries: ["hunter2"],
    links: false,
  },
  {
    name: "path parameters of an address",
    entry: { type: "http", url: "https://h/mcp;jsessionid=zqjsessaddr" },
    canaries: ["zqjsessaddr"],
    links: false,
  },
  {
    name: "path parameters of an address argument",
    entry: { command: "npx", args: ["-y", "mcp-remote", "https://h/mcp;jsessionid=zqjsessarg"] },
    canaries: ["zqjsessarg"],
    links: false,
  },
  {
    name: "short key in an address's path",
    entry: { type: "http", url: "https://h/mcp/sk_live_zzz" },
    canaries: ["sk_live_zzz"],
    links: false,
  },
  {
    name: "short key in an address argument's path",
    entry: stdio("https://h/mcp/sk_live_zzz"),
    canaries: ["sk_live_zzz"],
    links: false,
  },
  {
    name: "letters attached to a short flag",
    entry: stdio("-Uadmin", "-Xsecretword"),
    canaries: ["admin", "secretword"],
    links: true,
  },
  {
    name: "docker -e value",
    entry: {
      command: "docker",
      args: ["run", "-i", "--rm", "-e", "GITHUB_TOKEN=zqdockercanary", "ghcr.io/acme/mcp:1.0"],
    },
    canaries: ["zqdockercanary"],
    links: false,
  },
];

let home: string;
let userData: string;
const services: ConnectionsService[] = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bastion-exposure-home-"));
  userData = await mkdtemp(join(tmpdir(), "bastion-exposure-data-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const service of services.splice(0)) await service.stopDirect();
  await rm(home, { recursive: true, force: true });
  await rm(userData, { recursive: true, force: true });
});

function context(): ProgramContext {
  return { platform: "darwin", home, env: {} };
}

const vault: SecretVault = {
  kind: () => "os",
  encrypt: (plain) => Buffer.from(plain).toString("base64"),
  decrypt: (cipher) => Buffer.from(cipher, "base64").toString(),
};

async function harness(entry: Record<string, unknown>) {
  const config = programConfigPath("claude-desktop", context());
  await mkdir(dirname(config), { recursive: true });
  await writeFile(config, JSON.stringify({ mcpServers: { probe: entry } }, null, 2));
  const client = {
    provider: "codex",
    running: true,
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "thread/start") {
        return { thread: { id: params.developerInstructions ? "setup-1" : "bridge-1" } };
      }
      if (method === "config/read") return { config: { mcp_servers: {} } };
      if (method === "mcpServerStatus/list") return { data: [], nextCursor: null };
      throw new Error(`Unexpected ${method}`);
    },
  } as unknown as AgentClient;
  const bridge = new CodexOriginBridge(async () => client, home);
  const secrets = new DirectSecretStore(userData, vault, false);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    requestTimeoutMs: 10_000,
    home: () => home,
  });
  const programs = new ProgramOrigins({
    store: new KnownOriginsStore(userData),
    context: context(),
  });
  const service = new ConnectionsService(
    new ConnectionStore(userData),
    bridge,
    () => undefined,
    { pool, secrets, onFlowChanged: () => undefined },
    new OriginDefinitions(programs),
  );
  await service.initialize();
  services.push(service);
  const proposals = new ConnectionProposals({ bridge, connections: service, cwd: home, programs });
  const setup = new ConnectionSetupSession({
    resolveClient: async () => client,
    bridge,
    connections: service,
    cwd: home,
    model: () => "gpt-synthetic",
    onChanged: () => undefined,
    proposals,
  });
  await setup.start();
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await setup.handleTool({
      threadId: "setup-1",
      turnId: "turn-1",
      callId: "call-1",
      namespace: "bastion_setup",
      tool,
      arguments: args,
    });
    return result.contentItems.map((item) => ("text" in item ? item.text : "")).join("\n");
  };
  return { service, proposals, programs, call };
}

describe("what leaves the origins layer", () => {
  it.each(PROBES)("never exposes the values of: $name", async (probe) => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    const h = await harness(probe.entry);

    // The model: discovery, listing and the add dialog it opens.
    const model: string[] = [];
    model.push(await h.call("find_origin", { program: "Claude Desktop" }));
    model.push(await h.call("list_origins", {}));
    model.push(await h.call("list_origin_servers", { originId: "claude-desktop" }));
    model.push(
      await h.call("propose_direct_from_origin", { originId: "claude-desktop", server: "probe" }),
    );
    // The screen's origin lists and the origins file.
    const snapshot = JSON.stringify(await h.proposals.listOrigins());
    const originsFile = await readFile(join(userData, ORIGINS_FILE), "utf8");
    // The add dialog ("Set up directly"): its target and the flow the person sees.
    const read = await h.programs.read("claude-desktop", { probe: "none" });
    const entry = read.entries[0];
    expect(entry, probe.name).toBeDefined();
    const direct = entry?.direct ? JSON.stringify(entry.direct) : "";
    const flow = JSON.stringify(h.service.direct.snapshot());

    expect(entry?.entry.action === "link", probe.name).toBe(probe.links);
    let review = "";
    let stored = "";
    if (probe.links) {
      const preview = await h.proposals.previewOrigin("claude-desktop");
      review = JSON.stringify(preview.commands);
      const ready = await h.proposals.confirmCommands(preview.proposalId);
      if (!ready) throw new Error("expected a preview");
      const [saved] = await h.proposals.confirm(ready.proposalId);
      await h.proposals.testsSettled();
      stored = [
        JSON.stringify(h.service.get(saved?.id ?? "")),
        await readFile(join(userData, "connections.json"), "utf8"),
      ].join("\n");
      model.push(
        await h.service
          .handleTool({
            threadId: "thread-any",
            turnId: "turn-1",
            callId: "call-2",
            namespace: "bastion_connections",
            tool: "list_connections",
            arguments: {},
          })
          .then((result) => JSON.stringify(result)),
      );
    } else {
      // Nothing to review: an entry Bastion does not link never shows its command exactly.
      const refused = await h.proposals.previewOrigin("claude-desktop").catch((error) => error);
      expect(refused, probe.name).toBeInstanceOf(Error);
      review = String((refused as Error).message);
    }

    for (const canary of probe.canaries) {
      for (const [where, text] of Object.entries({
        model: model.join("\n"),
        snapshot,
        originsFile,
        direct,
        flow,
        stored,
        logs: logged.join("\n"),
      })) {
        expect(text, `${probe.name}: ${where}`).not.toContain(canary);
      }
      if (probe.links) expect(review, `${probe.name}: review`).toContain(canary);
      else expect(review, `${probe.name}: review`).not.toContain(canary);
    }
  });
});
