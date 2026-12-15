// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectAddSnapshot } from "../../../shared/ipc";
import type { AgentClient } from "../../agent-client";
import { CodexOriginBridge } from "../codex-origin";
import { ConnectionProposals } from "../connection-proposals";
import type { ConnectionsService } from "../connections-service";
import { ConnectionSetupSession } from "../setup-session";
import { classify } from "./classify";
import { KnownOriginsStore, ORIGINS_FILE } from "./known-origins";
import { guessedPaths, type ProgramContext, programAlias, programConfigPath } from "./paths";
import { MAX_ORIGIN_FILE_BYTES, ProgramOrigins } from "./program-origins";
import { parseJsonc } from "./readers";

/** Planted in every fixture where a secret goes; it must never leave the reader layer. */
const CANARY = "canary-value-do-not-leak";
/** A ${NAME} reference as other programs write it. */
const ref = (name: string) => `$${"{"}${name}}`;

let home: string;
let userData: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bastion-origins-home-"));
  userData = await mkdtemp(join(tmpdir(), "bastion-origins-data-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(userData, { recursive: true, force: true });
});

function context(): ProgramContext {
  return { platform: "darwin", home, env: {} };
}

async function put(path: string, content: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

const CLAUDE_DESKTOP = {
  mcpServers: {
    files: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem@1.0.0", "/Users/me/Documents"],
    },
    "secret-env": {
      command: "npx",
      args: ["-y", "@acme/mcp@2.0.0"],
      env: { API_KEY: CANARY, LOG_LEVEL: "debug" },
    },
    inline: { command: "npx", args: ["-y", "@acme/other@1.0.0", "--token", CANARY] },
    reserved: { command: "node", args: ["server.js"], env: { PATH: "/opt/bin" } },
    logger: { command: "uvx", args: ["mcp-logger==1.0.0"], env: { LOG_LEVEL: "info" } },
  },
};

const CLAUDE_CODE = {
  numStartups: 3,
  mcpServers: {
    remote: {
      type: "http",
      url: "https://mcp.example.com/mcp",
      headers: { Authorization: `Bearer ${CANARY}`, "X-Team": CANARY },
    },
  },
  projects: {
    "/work/app": {
      mcpServers: {
        db: { command: "npx", args: ["-y", "@acme/db@1.0.0"], env: { DB_PASSWORD: CANARY } },
      },
    },
    "/work/empty": { allowedTools: [] },
  },
};

const CURSOR = { mcpServers: { docs: { url: "https://docs.example.com/mcp" } } };

const VSCODE = `{
  // GitHub through Docker, token asked by VS Code
  "inputs": [{ "type": "promptString", "id": "github_token", "password": true }],
  "servers": {
    "github": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "GITHUB_TOKEN", "ghcr.io/github/github-mcp-server@sha256:${"a".repeat(64)}"],
      "env": { "GITHUB_TOKEN": "\${input:github_token}" },
    },
  },
}`;

async function plantAll(): Promise<void> {
  const ctx = context();
  await put(programConfigPath("claude-desktop", ctx), CLAUDE_DESKTOP);
  await put(programConfigPath("claude-code", ctx), CLAUDE_CODE);
  await put(programConfigPath("cursor", ctx), CURSOR);
  await put(programConfigPath("vscode", ctx), VSCODE);
}

function programs(probeOpen?: (url: string) => Promise<boolean>) {
  const store = new KnownOriginsStore(userData);
  return {
    store,
    origins: new ProgramOrigins({ store, context: context(), ...(probeOpen ? { probeOpen } : {}) }),
  };
}

describe("program paths", () => {
  it("finds each program's file on macOS, Windows and Linux", () => {
    expect(
      programConfigPath("claude-desktop", { platform: "darwin", home: "/Users/me", env: {} }),
    ).toBe("/Users/me/Library/Application Support/Claude/claude_desktop_config.json");
    expect(
      programConfigPath("claude-desktop", {
        platform: "win32",
        home: "C:\\Users\\me",
        env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
      }),
    ).toBe("C:\\Users\\me\\AppData\\Roaming\\Claude\\claude_desktop_config.json");
    expect(
      programConfigPath("claude-desktop", { platform: "linux", home: "/home/me", env: {} }),
    ).toBe("/home/me/.config/Claude/claude_desktop_config.json");
    expect(programConfigPath("claude-code", { platform: "linux", home: "/home/me", env: {} })).toBe(
      "/home/me/.claude.json",
    );
    expect(programConfigPath("cursor", { platform: "darwin", home: "/Users/me", env: {} })).toBe(
      "/Users/me/.cursor/mcp.json",
    );
    expect(programConfigPath("vscode", { platform: "linux", home: "/home/me", env: {} })).toBe(
      "/home/me/.config/Code/User/mcp.json",
    );
  });

  it("knows the usual names of each program and guesses only inside the settings folders", () => {
    expect(programAlias("Claude Desktop")).toBe("claude-desktop");
    expect(programAlias("claude code")).toBe("claude-code");
    expect(programAlias("Visual Studio Code")).toBe("vscode");
    expect(programAlias("Acme Tool")).toBeNull();
    const guesses = guessedPaths("../../etc/Acme Tool", { platform: "linux", home, env: {} });
    expect(guesses.every((path) => path.startsWith(home))).toBe(true);
    expect(guesses.join(" ")).not.toContain("..");
  });

  it("reads JSON with comments and trailing commas", () => {
    expect(parseJsonc('{ // note\n "a": "x // y", /* b */ "b": [1,], }')).toEqual({
      a: "x // y",
      b: [1],
    });
  });
});

describe("classify", () => {
  const label = { programLabel: "Claude Desktop" };

  it("offers a command without secrets to link, with its masked command", () => {
    const { entry, direct } = classify(
      { server: "files", scope: null, command: "npx", args: ["-y", "pkg@1.0.0", "/data"] },
      label,
    );
    expect(entry).toMatchObject({
      action: "link",
      transport: "stdio",
      display: "npx -y pkg@1.0.0 /data",
      secretNames: [],
      canSetUpDirectly: true,
    });
    expect(direct).toEqual({ target: "npx -y pkg@1.0.0 /data", headerNames: [] });
  });

  it("sends env secrets, inline secrets, placeholders and headers to the direct flow by name", () => {
    const env = classify(
      { server: "a", scope: null, command: "npx", args: ["x@1"], env: { API_KEY: CANARY } },
      label,
    );
    expect(env.entry).toMatchObject({ action: "direct", secretNames: ["API_KEY"] });
    expect(env.direct?.target).toBe("API_KEY= npx x@1");

    const inline = classify(
      { server: "b", scope: null, command: "npx", args: ["x@1", "--api-key", CANARY] },
      label,
    );
    expect(inline.entry).toMatchObject({ action: "direct", secretNames: ["API_KEY"] });
    expect(inline.direct?.target).toBe(`API_KEY= npx x@1 --api-key '${ref("API_KEY")}'`);

    const input = classify(
      {
        server: "c",
        scope: null,
        command: "npx",
        args: ["x@1", "--header", `Authorization: Bearer ${ref("input:my-token")}`],
      },
      label,
    );
    expect(input.entry).toMatchObject({ action: "direct", secretNames: ["MY_TOKEN"] });

    const headers = classify(
      {
        server: "d",
        scope: null,
        type: "http",
        url: "https://x.example.com/mcp",
        headers: { "X-Api-Key": CANARY },
      },
      label,
    );
    expect(headers.entry).toMatchObject({ action: "direct", secretNames: ["X-Api-Key"] });
    expect(headers.direct).toEqual({
      target: "https://x.example.com/mcp",
      headerNames: ["X-Api-Key"],
    });
    for (const result of [env, inline, input, headers]) {
      expect(JSON.stringify(result)).not.toContain(CANARY);
    }
  });

  it("explains reserved variables, program variables and addresses that carry a key", () => {
    expect(
      classify(
        { server: "r", scope: null, command: "node", args: ["s.js"], env: { NODE_OPTIONS: "x" } },
        label,
      ).entry,
    ).toMatchObject({ action: "explain", canSetUpDirectly: false });
    expect(
      classify(
        { server: "w", scope: null, command: "node", args: [`${ref("workspaceFolder")}/s.js`] },
        label,
      ).entry.reason,
    ).toContain("only Claude Desktop fills in");
    const keyed = classify(
      { server: "k", scope: null, url: `https://x.example.com/mcp?token=${CANARY}` },
      label,
    );
    expect(keyed.entry.action).toBe("explain");
    expect(JSON.stringify(keyed)).not.toContain(CANARY);
  });

  it("keeps an address without headers as a link candidate only for the probe", () => {
    const result = classify(
      { server: "o", scope: null, url: "https://open.example.com/mcp" },
      label,
    );
    expect(result.entry.action).toBe("direct");
    expect(result.openCandidate).toBe("https://open.example.com/mcp");
  });
});

describe("ProgramOrigins discovery", () => {
  it("reads every program and saves only the ones that declare MCP servers", async () => {
    await plantAll();
    await put(join(home, ".cursor", "mcp.json"), { mcpServers: {} });
    const { origins, store } = programs();

    expect(await origins.summaries()).toEqual([]);
    const searched = await origins.discover();

    expect(searched.map((search) => [search.label, search.result, search.servers])).toEqual([
      ["Claude Desktop", "found", 5],
      ["Claude Code", "found", 2],
      ["Cursor", "empty", 0],
      ["VS Code", "found", 1],
    ]);
    expect((await store.list()).map((origin) => origin.id)).toEqual([
      "claude-desktop",
      "claude-code",
      "vscode",
    ]);
    const file = await readFile(join(userData, ORIGINS_FILE), "utf8");
    expect(JSON.parse(file)).toMatchObject({ version: 1 });
    expect(file).not.toContain(CANARY);
  });

  it("saves nothing when no program has MCP servers", async () => {
    const { origins } = programs();
    const searched = await origins.discover();
    expect(searched.every((search) => search.result === "missing")).toBe(true);
    expect(await readdir(userData)).toEqual([]);
  });

  it("lists each program's entries masked, with project scopes and VS Code inputs", async () => {
    await plantAll();
    const { origins } = programs();
    await origins.discover();

    const snapshot = await origins.snapshot();

    expect(JSON.stringify(snapshot)).not.toContain(CANARY);
    const desktop = snapshot.origins.find((origin) => origin.originId === "claude-desktop");
    expect(desktop?.status).toBe("ok");
    expect(
      Object.fromEntries((desktop?.entries ?? []).map((entry) => [entry.server, entry.action])),
    ).toEqual({
      files: "link",
      "secret-env": "direct",
      inline: "direct",
      reserved: "explain",
      logger: "link",
    });
    const code = snapshot.origins.find((origin) => origin.originId === "claude-code");
    expect(code?.entries.map((entry) => [entry.server, entry.scope, entry.secretNames])).toEqual([
      ["remote", null, ["Authorization", "X-Team"]],
      ["db", "/work/app", ["DB_PASSWORD"]],
    ]);
    const vscode = snapshot.origins.find((origin) => origin.originId === "vscode");
    expect(vscode?.entries[0]).toMatchObject({
      server: "github",
      action: "direct",
      secretNames: ["GITHUB_TOKEN"],
    });
  });

  it("links an address only when the probe finds its server open", async () => {
    await put(join(home, ".cursor", "mcp.json"), CURSOR);
    const probe = vi.fn(async () => true);
    const { origins } = programs(probe);
    await origins.discover();

    const cursor = (await origins.snapshot()).origins[0];

    expect(cursor?.entries[0]).toMatchObject({ server: "docs", action: "link" });
    expect(probe).toHaveBeenCalledWith("https://docs.example.com/mcp");
  });

  it("reports a missing or unreadable origin without breaking the others", async () => {
    await plantAll();
    const { origins } = programs();
    await origins.discover();
    await writeFile(programConfigPath("claude-desktop", context()), `{ "mcpServers": { ${CANARY}`);
    await rm(programConfigPath("vscode", context()));

    const snapshot = await origins.snapshot();
    const status = Object.fromEntries(
      snapshot.origins.map((origin) => [origin.originId, origin.status]),
    );

    expect(status).toEqual({
      "claude-desktop": "unreadable",
      "claude-code": "ok",
      cursor: "ok",
      vscode: "missing",
    });
    expect(JSON.stringify(snapshot)).not.toContain(CANARY);
    expect(snapshot.origins[0]?.reason).toContain("is not valid JSON");
  });

  it("refuses a file larger than the limit", async () => {
    await put(programConfigPath("cursor", context()), {
      mcpServers: { big: { url: "https://x.example.com/mcp" } },
      pad: "x".repeat(MAX_ORIGIN_FILE_BYTES),
    });
    const { origins } = programs();
    const [, , cursor] = await origins.discover();
    expect(cursor?.result).toBe("unreadable");
  });
});

describe("ProgramOrigins.find", () => {
  it("says where it searched for an unknown program and saves nothing", async () => {
    const { origins } = programs();

    const result = await origins.find("Acme Tool");

    expect(result.found).toBe(false);
    expect(result.searched.map((search) => search.path)).toEqual([
      join(home, ".acme-tool", "mcp.json"),
      join(home, "Library", "Application Support", "acme-tool", "mcp.json"),
      join(home, "Library", "Application Support", "Acme Tool", "mcp.json"),
    ]);
    expect(await readdir(userData)).toEqual([]);
  });

  it("reads a corporate tool's file under home and saves it as an origin", async () => {
    const path = join(home, "acme", "servers.json");
    await put(path, {
      servers: {
        gateway: {
          type: "http",
          url: "https://mcp.acme.example/mcp",
          headers: { "X-Key": CANARY },
        },
      },
    });
    const { origins, store } = programs();

    const result = await origins.find("Acme Tool", "~/acme/servers.json");

    expect(result.found).toBe(true);
    if (!result.found) return;
    expect(result.origin).toMatchObject({ program: "file", label: "Acme Tool" });
    expect(result.read.entries[0]?.entry).toMatchObject({
      server: "gateway",
      action: "direct",
      secretNames: ["X-Key"],
    });
    expect(await store.list()).toHaveLength(1);
    expect(JSON.stringify(result.read.entries.map((entry) => entry.entry))).not.toContain(CANARY);
  });

  it("refuses a path outside home, a non-JSON file and a file without MCP servers", async () => {
    const outside = await mkdtemp(join(tmpdir(), "bastion-outside-"));
    try {
      await put(join(outside, "mcp.json"), { mcpServers: { x: { command: "npx" } } });
      const { origins } = programs();
      const away = await origins.find("Acme", join(outside, "mcp.json"));
      expect(away).toMatchObject({ found: false });
      expect(away.found ? "" : away.message).toContain("inside the home folder");
      await put(join(home, "acme.yaml"), "servers: {}");
      expect(await origins.find("Acme", join(home, "acme.yaml"))).toMatchObject({ found: false });
      await put(join(home, "other.json"), { theme: "dark" });
      const other = await origins.find("Acme", join(home, "other.json"));
      expect(other.found ? "" : other.message).toContain(
        "could not be read as an MCP configuration",
      );
      expect(await readdir(userData)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("direct fallback from a program origin", () => {
  function fakeConnections() {
    const start = vi.fn(
      async (_target: string, _reconnect: string | null, _options?: unknown) =>
        ({
          flowId: "flow_1",
          stage: "confirm-command",
          error: null,
        }) as unknown as DirectAddSnapshot,
    );
    const connections = {
      list: () => [],
      direct: { start, snapshot: () => null },
    } as unknown as ConnectionsService;
    return { connections, start };
  }

  it("opens the add dialog with names only, never a value", async () => {
    await plantAll();
    const { origins } = programs();
    await origins.discover();
    const { connections, start } = fakeConnections();
    const bridge = new CodexOriginBridge(async () => {
      throw new Error("no codex");
    }, home);
    const proposals = new ConnectionProposals({
      bridge,
      connections,
      cwd: home,
      programs: origins,
    });
    const snapshot = await proposals.listOrigins();
    expect(snapshot.origins[0]?.originId).toBe("codex");
    expect(snapshot.origins[0]?.status).toBe("unavailable");

    for (const origin of snapshot.origins.slice(1)) {
      for (const entry of origin.entries.filter((candidate) => candidate.canSetUpDirectly)) {
        await proposals.directFromOrigin(origin.originId, entry.key);
      }
    }

    const targets = start.mock.calls.map((call) => [call[0], call[2]]);
    expect(JSON.stringify(targets)).not.toContain(CANARY);
    expect(targets).toContainEqual([
      "API_KEY= LOG_LEVEL= npx -y @acme/mcp@2.0.0",
      { confirmLocal: true, headerNames: [] },
    ]);
    expect(targets).toContainEqual([
      "https://mcp.example.com/mcp",
      { confirmLocal: true, headerNames: ["Authorization", "X-Team"] },
    ]);
    // Linking opens command review first: nothing runs before the person confirms it.
    const review = await proposals.previewOrigin("claude-desktop");
    expect(review.phase).toBe("review-commands");
    expect(review.items).toEqual([]);
    expect(review.commands?.map((command) => command.name)).toEqual(["files", "logger"]);
    expect(JSON.stringify(review)).not.toContain(CANARY);
    const reserved = snapshot.origins[1]?.entries.find((entry) => entry.server === "reserved");
    await expect(proposals.directFromOrigin("claude-desktop", reserved?.key ?? "")).rejects.toThrow(
      /Bastion sets itself/,
    );
  });
});

describe("assistant tools for program origins", () => {
  async function session() {
    await plantAll();
    const { origins } = programs();
    const start = vi.fn(
      async (_target: string, _reconnect: string | null, _options?: unknown) =>
        ({
          flowId: "flow_1",
          stage: "confirm-command",
          error: null,
        }) as unknown as DirectAddSnapshot,
    );
    const connections = {
      list: () => [],
      direct: { start, snapshot: () => null },
    } as unknown as ConnectionsService;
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
    const proposals = new ConnectionProposals({
      bridge,
      connections,
      cwd: home,
      programs: origins,
    });
    const setup = new ConnectionSetupSession({
      resolveClient: async () => client,
      bridge,
      connections,
      cwd: home,
      model: () => "gpt-synthetic",
      onChanged: () => undefined,
      proposals,
    });
    await setup.start();
    const call = (tool: string, args: Record<string, unknown>) =>
      setup.handleTool({
        threadId: "setup-1",
        turnId: "turn-1",
        callId: "call-1",
        namespace: "bastion_setup",
        tool,
        arguments: args,
      });
    return { call, start };
  }

  function text(result: { contentItems: Array<{ type: string; text?: string }> }): string {
    return result.contentItems.map((item) => item.text ?? "").join("\n");
  }

  it("finds a program, lists its servers masked and opens the direct flow by name", async () => {
    const { call, start } = await session();

    const listed = await call("list_origins", {});
    expect(text(listed)).toContain("Claude Desktop");
    expect(await readdir(userData)).toEqual([]);

    const found = await call("find_origin", { program: "Claude Desktop" });
    expect(text(found)).toContain("originId: claude-desktop");
    expect(text(found)).toContain('server "secret-env"');
    const servers = await call("list_origin_servers", { originId: "claude-code" });
    expect(servers.success).toBe(false);
    await call("find_origin", { program: "claude code" });
    const code = await call("list_origin_servers", { originId: "claude-code" });
    expect(text(code)).toContain("secrets asked again: Authorization, X-Team");

    const opened = await call("propose_direct_from_origin", {
      originId: "claude-desktop",
      server: "inline",
    });
    expect(opened.success).toBe(true);
    expect(text(opened)).toContain("TOKEN");
    expect(start.mock.calls[0]?.[0]).toBe(
      `TOKEN= npx -y @acme/other@1.0.0 --token '${ref("TOKEN")}'`,
    );

    for (const result of [listed, found, code, opened]) {
      expect(JSON.stringify(result)).not.toContain(CANARY);
    }
  });

  it("tells what it searched for an unknown program and saves nothing", async () => {
    const { call } = await session();

    const result = await call("find_origin", { program: "Acme Tool" });

    expect(result.success).toBe(true);
    expect(text(result)).toContain("Nothing was saved");
    expect(text(result)).toContain(join(home, ".acme-tool", "mcp.json"));
    expect(await readdir(userData)).toEqual([]);
  });
});
