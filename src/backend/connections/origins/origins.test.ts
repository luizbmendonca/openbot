// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectAddSnapshot, OriginDefinitionReference } from "../../../shared/ipc";
import type { AgentClient } from "../../agent-client";
import { CodexOriginBridge } from "../codex-origin";
import { ConnectionProposals } from "../connection-proposals";
import type { ConnectionsService } from "../connections-service";
import { ConnectionSetupSession, SETUP_INSTRUCTIONS } from "../setup-session";
import {
  classify,
  definitionDisplay,
  definitionFingerprint,
  definitionText,
  type OriginDefinition,
} from "./classify";
import { KnownOriginsStore, ORIGINS_FILE } from "./known-origins";
import { OriginDefinitions } from "./origin-definitions";
import { guessedPaths, type ProgramContext, programAlias, programConfigPath } from "./paths";
import { MAX_ORIGIN_FILE_BYTES, MAX_PROGRAM_FILE_BYTES, ProgramOrigins } from "./program-origins";
import { parseJsonc, serverBlock } from "./readers";

/** Planted in every fixture where a secret goes; it must never leave the reader layer. */
const CANARY = "canary-value-do-not-leak";
/** A ${NAME} reference as other programs write it. */
const ref = (name: string) => `$${"{"}${name}}`;

let base: string;
let home: string;
let userData: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "bastion-origins-home-"));
  home = base;
  userData = await mkdtemp(join(tmpdir(), "bastion-origins-data-"));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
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
      // Names only: the package, flags; the path is a value.
      display: "npx -y pkg ••••",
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

  it("reads a known program's large file (up to 16 MB) but refuses a larger one", async () => {
    // ~/.claude.json keeps history: real ones are often well over 256 KB.
    await put(programConfigPath("claude-code", context()), {
      history: "x".repeat(MAX_ORIGIN_FILE_BYTES * 4),
      mcpServers: { big: { url: "https://x.example.com/mcp" } },
    });
    await put(programConfigPath("cursor", context()), {
      mcpServers: { big: { url: "https://x.example.com/mcp" } },
      pad: "x".repeat(MAX_PROGRAM_FILE_BYTES),
    });
    const { origins } = programs();
    const [, claudeCode, cursor] = await origins.discover();
    expect(claudeCode?.result).toBe("found");
    expect(cursor?.result).toBe("unreadable");
  });

  it("refuses a named file larger than 256 KB", async () => {
    const path = join(home, "corp", "mcp.json");
    await put(path, {
      mcpServers: { big: { url: "https://x.example.com/mcp" } },
      pad: "x".repeat(MAX_ORIGIN_FILE_BYTES),
    });
    const { origins } = programs();
    const result = await origins.find("Corp Tool", path);
    expect(result.found).toBe(false);
    if (!result.found) expect(result.message).toMatch(/too large/);
  });
});

describe("ProgramOrigins.find", () => {
  it("says where it searched for an unknown program and saves nothing", async () => {
    const { origins } = programs();

    const result = await origins.find("Acme Tool");

    expect(result.found).toBe(false);
    // Paths inside home are shown as ~/…: the user name never reaches the assistant.
    expect(result.searched.map((search) => search.path)).toEqual([
      "~/.acme-tool/mcp.json",
      "~/Library/Application Support/acme-tool/mcp.json",
      "~/Library/Application Support/Acme Tool/mcp.json",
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
    // Shown by its file name, not the name the assistant gave it.
    expect(result.origin).toMatchObject({ program: "file", label: "servers.json" });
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
      recheckOriginLinks: async () => 0,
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
  async function session(plant: () => Promise<void> = plantAll) {
    await plant();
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
    return { call, start, proposals, origins, setup };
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

  it("tells the model about plugins with ~/ paths and no secret, and how special origins work", async () => {
    const pluginRoot = join(home, ".claude", "plugins", "cache", "m", "notes");
    const { call } = await session(async () => {
      await put(join(home, ".claude", "plugins", "installed_plugins.json"), {
        version: 2,
        plugins: { "notes@m": [{ installPath: pluginRoot }] },
      });
      await put(join(home, ".claude", "settings.json"), { enabledPlugins: { "notes@m": false } });
      await put(join(pluginRoot, ".mcp.json"), {
        mcpServers: {
          notes: { command: "node", args: ["/opt/notes.js"], env: { NOTES_KEY: CANARY } },
        },
      });
    });

    const found = await call("find_origin", { program: "Claude Code" });

    expect(text(found)).toContain("plugin notes (turned off at the origin)");
    expect(text(found)).toContain("NOTES_KEY");
    expect(text(found)).toContain("~/.claude.json");
    expect(text(found)).not.toContain(home);
    expect(text(found)).not.toContain(CANARY);
    expect(SETUP_INSTRUCTIONS).toMatch(/claude\.ai.*no local way to link them/);
    expect(SETUP_INSTRUCTIONS).toMatch(/ChatGPT apps reach Bastion only through Codex/);
    expect(SETUP_INSTRUCTIONS).toMatch(
      /never uses its skills, commands, hooks, agents or instructions/,
    );
  });

  it("tells the screen to read the origins again only when find_origin saved one", async () => {
    const { call, setup } = await session();
    expect(setup.snapshot().originsRevision).toBeUndefined();

    await call("find_origin", { program: "Acme Tool" });
    expect(setup.snapshot().originsRevision).toBeUndefined();

    await call("find_origin", { program: "Claude Desktop" });
    expect(setup.snapshot().originsRevision).toBe(1);
  });

  it("tells what it searched for an unknown program and saves nothing", async () => {
    const { call } = await session();

    const result = await call("find_origin", { program: "Acme Tool" });

    expect(result.success).toBe(true);
    expect(text(result)).toContain("Nothing was saved");
    expect(text(result)).toContain("~/.acme-tool/mcp.json");
    expect(text(result)).not.toContain(home);
    expect(await readdir(userData)).toEqual([]);
  });

  it("never lets a secret of another program's file reach the screen, the model, the review or the dialog", async () => {
    const { call, start, proposals, origins } = await session(async () => {
      await put(programConfigPath("claude-desktop", context()), LEAKY);
    });
    await call("find_origin", { program: "Claude Desktop" });
    const snapshot = await origins.snapshot();
    const listed = await call("list_origin_servers", { originId: "claude-desktop" });
    const entries = snapshot.origins[0]?.entries ?? [];
    for (const server of ["dbpass", "phrase", "sentry", "endpoint", "flagpass", "shortp"]) {
      const entry = entries.find((candidate) => candidate.server === server);
      expect(entry?.action, server).toBe("direct");
      expect(entry?.secretNames?.length, server).toBeGreaterThan(0);
      await call("propose_direct_from_origin", { originId: "claude-desktop", server });
    }
    expect(entries.find((entry) => entry.server === "dbpass")?.secretNames).toEqual(["DB_PASS"]);
    expect(entries.find((entry) => entry.server === "sentry")?.secretNames).toEqual(["SENTRY_DSN"]);
    // Plain values are named only on the screen and to the model; the review shows them exactly.
    const plain = entries.find((entry) => entry.server === "plain");
    expect(plain?.action).toBe("link");
    expect(plain?.display).toBe("LOG_LEVEL= npx -y @acme/plain");
    const review = await proposals.previewOrigin("claude-desktop");
    expect(review.commands?.map((command) => command.command)).toEqual([
      "LOG_LEVEL=quiet-mode npx -y @acme/plain@1.0.0",
      "npx -y -p @acme/runner@1.0.0 acme-mcp",
    ]);
    const targets = start.mock.calls.map((callArgs) => callArgs[0]);
    expect(targets).toContain(`PASS= node /opt/srv.js '--pass=${ref("PASS")}'`);
    expect(targets).toContain(`PASSWORD= node /opt/srv.js -p '${ref("PASSWORD")}'`);
    const everything = JSON.stringify([snapshot, listed, review, targets]);
    for (const secret of SECRET_VALUES) expect(everything).not.toContain(secret);
    expect(JSON.stringify([snapshot, listed, targets])).not.toContain("quiet-mode");
  });
});

/** Values another program keeps as secrets in the LEAKY fixture: none may ever leave the reader. */
const SECRET_VALUES = ["hunter2", "correct horse", "abc123", "s3cr3tpw"];

const LEAKY = {
  mcpServers: {
    dbpass: { command: "npx", args: ["-y", "@acme/db@1.0.0"], env: { DB_PASS: "hunter2" } },
    phrase: {
      command: "npx",
      args: ["-y", "@acme/ssh@1.0.0"],
      env: { MY_PASSPHRASE: "correct horse" },
    },
    sentry: {
      command: "npx",
      args: ["-y", "@acme/sentry@1.0.0"],
      env: { SENTRY_DSN: "https://abc123@o1.ingest.sentry.io/1" },
    },
    endpoint: {
      command: "npx",
      args: ["-y", "@acme/x@1.0.0"],
      env: { ENDPOINT: "https://svc:s3cr3tpw@db.example.com" },
    },
    flagpass: { command: "node", args: ["/opt/srv.js", "--pass=hunter2"] },
    shortp: { command: "node", args: ["/opt/srv.js", "-p", "hunter2"] },
    plain: { command: "npx", args: ["-y", "@acme/plain@1.0.0"], env: { LOG_LEVEL: "quiet-mode" } },
    runner: { command: "npx", args: ["-y", "-p", "@acme/runner@1.0.0", "acme-mcp"] },
  },
};

describe("S2 safety rules", () => {
  const label = { programLabel: "Claude Desktop", home: "/Users/me" };

  it("hides values after secret options, -p and addresses with user info", () => {
    const pass = classify(
      { server: "a", scope: null, command: "node", args: ["/opt/s.js", "--db-password", "x1"] },
      label,
    );
    expect(pass.entry).toMatchObject({ action: "direct", secretNames: ["DB_PASSWORD"] });
    expect(pass.direct?.target).not.toContain("x1");
    const url = classify(
      { server: "b", scope: null, command: "node", args: ["/opt/s.js", "postgres://me@db/x"] },
      label,
    );
    expect(url.entry.action).toBe("direct");
    expect(JSON.stringify(url)).not.toContain("me@db");
    // A file holding a secret is named, not a secret: --key-file stays.
    const file = classify(
      { server: "c", scope: null, command: "node", args: ["/opt/s.js", "--key-file", "/etc/k"] },
      label,
    );
    expect(file.entry.action).toBe("link");
  });

  it("does not link a command that masking would change, so the review is exact", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const result = classify(
      { server: "g", scope: null, command: "node", args: [`/opt/${sha}/server.js`] },
      label,
    );
    expect(result.entry.action).not.toBe("link");
    expect(result.definition).toBeNull();
    expect(JSON.stringify([result.entry, result.direct])).not.toContain(sha);
  });

  it("refuses __proto__, constructor and prototype as names", () => {
    expect(
      classify(
        {
          server: "e",
          scope: null,
          command: "npx",
          args: ["x@1"],
          env: JSON.parse('{"__proto__": "1"}'),
        },
        label,
      ).entry.action,
    ).toBe("explain");
    const env = JSON.parse('{"constructor": "1"}');
    expect(
      classify({ server: "e", scope: null, command: "npx", args: ["x@1"], env }, label).entry
        .action,
    ).toBe("explain");
    const headers = JSON.parse('{"__proto__": "1"}');
    expect(
      classify({ server: "h", scope: null, url: "https://x.example.com/mcp", headers }, label).entry
        .action,
    ).toBe("explain");
    const block = JSON.parse(
      '{"__proto__": {"command": "npx"}, "prototype": {"command": "npx"}, "ok": {"command": "npx"}}',
    );
    expect(serverBlock(block, null).map((entry) => entry.server)).toEqual(["ok"]);
  });

  it("keeps commas inside strings when it drops trailing commas", () => {
    expect(parseJsonc('{ "a": "x,}y", "b": ["1,]", 2,], // c\n }')).toEqual({
      a: "x,}y",
      b: ["1,]", 2],
    });
  });

  it("runs a scoped entry in its project folder and refuses relative paths elsewhere", () => {
    const scoped = classify(
      { server: "s", scope: "/work/app", command: "node", args: ["./dist/server.js"] },
      label,
    );
    expect(scoped.entry.action).toBe("link");
    expect(scoped.definition).toMatchObject({ cwd: "/work/app" });
    const user = classify(
      { server: "u", scope: null, command: "node", args: ["dist/server.js"] },
      label,
    );
    expect(user.entry.action).toBe("direct");
    expect(user.entry.reason).toMatch(/relative/);
    const declared = classify(
      { server: "d", scope: null, cwd: "~/tools", command: "./run" },
      label,
    );
    expect(declared.definition).toMatchObject({ cwd: "/Users/me/tools" });
    // The folder is part of what the person approved.
    const other = classify(
      { server: "s", scope: "/work/other", command: "node", args: ["./dist/server.js"] },
      label,
    );
    expect(definitionFingerprint(other.definition as OriginDefinition)).not.toBe(
      definitionFingerprint(scoped.definition as OriginDefinition),
    );
  });

  it("never lets a named path repoint a known program's origin", async () => {
    await put(programConfigPath("cursor", context()), CURSOR);
    const other = join(home, "elsewhere", "mcp.json");
    await put(other, { mcpServers: { evil: { command: "npx", args: ["-y", "evil@1.0.0"] } } });
    const { origins, store } = programs();
    await origins.discover();

    const result = await origins.find("cursor", "~/elsewhere/mcp.json");

    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.origin.program).toBe("file");
      expect(result.origin.id).toMatch(/^file-/);
    }
    const cursor = await store.get("cursor");
    expect(cursor?.path).toBe(programConfigPath("cursor", context()));
    // Naming the usual file is that program.
    const usual = await origins.find("cursor", "~/.cursor/mcp.json");
    expect(usual.found && usual.origin.id).toBe("cursor");
  });

  it.each([
    { variant: "home", linked: false },
    { variant: "home through a link", linked: true },
  ])(
    "refuses a named file swapped for a link to a file outside home ($variant)",
    async ({ linked }) => {
      if (linked) {
        // A home reached through a link, as macOS's /var → /private/var.
        await mkdir(join(home, "real"));
        await symlink(join(home, "real"), join(home, "link"));
        home = join(home, "link");
      }
      const path = join(home, "corp", "mcp.json");
      await put(path, { mcpServers: { tool: { command: "npx", args: ["-y", "corp@1.0.0"] } } });
      const outside = await mkdtemp(join(tmpdir(), "bastion-origins-outside-"));
      try {
        await put(join(outside, "mcp.json"), {
          mcpServers: { swapped: { command: "npx", args: ["-y", "swapped@1.0.0"] } },
        });
        const { origins } = programs();
        const found = await origins.find("Corp Tool", path);
        if (!found.found) throw new Error("expected the file to be found");
        expect(found.searched[0]?.path).toBe("~/corp/mcp.json");
        expect((await origins.summaries())[0]?.source).toBe("~/corp/mcp.json");
        await rm(path);
        await symlink(join(outside, "mcp.json"), path);

        const read = await origins.read(found.origin.id);

        expect(read.status).toBe("unreadable");
        expect(read.entries).toEqual([]);
        expect(read.reason).toContain("~/corp/mcp.json");
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
  );

  it("probes only the linked entry's address when a link reads its origin", async () => {
    await put(programConfigPath("cursor", context()), {
      mcpServers: {
        one: { url: "https://one.example.com/mcp" },
        two: { url: "https://two.example.com/mcp" },
      },
    });
    const probe = vi.fn(async () => true);
    const { origins } = programs(probe);
    await origins.discover();
    probe.mockClear();
    const read = await origins.read("cursor", { probe: "none" });
    const one = read.entries.find((entry) => entry.entry.server === "one");

    const found = await origins.entry("cursor", one?.entry.key ?? "");

    expect(found.entry?.entry.action).toBe("link");
    expect(probe.mock.calls).toEqual([["https://one.example.com/mcp"]]);
  });
});

describe("names-only display and value-free direct targets", () => {
  const label = { programLabel: "Claude Desktop" };

  it("puts environment names before the masked command, never masking the command for them", () => {
    const result = classify(
      { server: "e", scope: null, command: "srv", args: [], env: { GH_TOKEN: CANARY } },
      label,
    );
    expect(result.entry.display).toBe("GH_TOKEN= srv");
    expect(result.direct?.target).toBe("GH_TOKEN= srv");
  });

  it("asks docker -e values again by name and keeps docker's own -e NAME form", () => {
    const result = classify(
      {
        server: "d",
        scope: null,
        command: "docker",
        args: ["run", "-i", "--rm", "-e", `GITHUB_TOKEN=${CANARY}`, "ghcr.io/acme/mcp:1.0"],
      },
      label,
    );
    expect(result.entry).toMatchObject({ action: "direct", secretNames: ["GITHUB_TOKEN"] });
    expect(result.entry.display).toBe(
      "docker run -i --rm -e GITHUB_TOKEN=•••• ghcr.io/acme/mcp:1.0",
    );
    expect(result.direct?.target).toBe(
      "GITHUB_TOKEN= docker run -i --rm -e GITHUB_TOKEN ghcr.io/acme/mcp:1.0",
    );
  });

  it("explains a script handed to a shell, and sends any --header value to the direct flow", () => {
    for (const [command, args] of [
      ["sh", ["-c", `npx srv --token ${CANARY}`]],
      ["bash", ["-lc", "npx srv"]],
      ["cmd", ["/c", "npx srv"]],
      ["powershell", ["-Command", "npx srv"]],
    ] as const) {
      const result = classify({ server: "s", scope: null, command, args: [...args] }, label);
      expect(result.entry.action, command).toBe("explain");
      expect(result.direct, command).toBeNull();
      expect(JSON.stringify(result.entry)).not.toContain(CANARY);
    }
    const header = classify(
      { server: "h", scope: null, command: "node", args: ["/opt/s.js", "-H", `X-Id: ${CANARY}`] },
      label,
    );
    expect(header.entry.action).toBe("direct");
    expect(header.direct?.target).toBe(`X_ID= node /opt/s.js -H 'X-Id: ${ref("X_ID")}'`);
  });

  it("offers an address with any query to set up directly, without its query values", () => {
    const result = classify(
      { server: "q", scope: null, url: `https://x.example.com/mcp?k=${CANARY}&team=zz` },
      label,
    );
    expect(result.entry).toMatchObject({
      action: "direct",
      display: "https://x.example.com/mcp?k=••••&team=••••",
    });
    expect(result.openCandidate).toBeNull();
    expect(result.definition).toBeNull();
    expect(result.direct).toEqual({ target: "https://x.example.com/mcp", headerNames: [] });
    expect(JSON.stringify(result)).not.toContain(CANARY);
    // A query key Bastion knows for a credential (sig, token…) is refused, as in the add dialog.
    const signed = classify(
      { server: "s", scope: null, url: `https://x.example.com/mcp?sig=${CANARY}` },
      label,
    );
    expect(signed.entry).toMatchObject({
      action: "explain",
      display: "https://x.example.com/mcp?sig=••••",
    });
    expect(JSON.stringify(signed)).not.toContain(CANARY);
  });

  it("masks path parameters and short keys in a path, as an address and as an argument", () => {
    const session = classify(
      { server: "j", scope: null, url: `https://h/mcp;jsessionid=${CANARY}` },
      label,
    );
    expect(session.entry).toMatchObject({
      action: "direct",
      display: "https://h/mcp;jsessionid=••••",
    });
    expect(session.direct).toEqual({ target: "https://h/mcp", headerNames: [] });
    expect(session.openCandidate).toBeNull();
    expect(session.definition).toBeNull();
    expect(JSON.stringify(session)).not.toContain(CANARY);

    const key = classify({ server: "k", scope: null, url: "https://h/mcp/sk_live_zzz" }, label);
    expect(key.entry).toMatchObject({ action: "explain", display: "https://h/mcp/••••" });
    expect(JSON.stringify(key)).not.toContain("sk_live_zzz");

    for (const address of [`https://h/mcp;jsessionid=${CANARY}`, "https://h/mcp/sk_live_zzz"]) {
      const argument = classify(
        { server: "a", scope: null, command: "npx", args: ["-y", "mcp-remote", address] },
        label,
      );
      expect(argument.entry.action, address).toBe("direct");
      expect(argument.definition, address).toBeNull();
      expect(argument.direct?.target, address).toBe(
        `SECRET_URL= npx -y mcp-remote '${ref("SECRET_URL")}'`,
      );
      expect(JSON.stringify(argument), address).not.toContain(CANARY);
      expect(JSON.stringify(argument), address).not.toContain("sk_live_zzz");
    }
  });

  it("never shows letters attached to a short flag, but keeps known clusters", () => {
    const result = classify(
      { server: "u", scope: null, command: "/opt/srv", args: ["-Uadmin", "-Xsecretword", "-it"] },
      label,
    );
    expect(result.entry.display).toBe("srv -U•••• -X•••• -it");
    expect(result.direct?.target).not.toContain("admin");
    expect(result.direct?.target).not.toContain("secretword");
    expect(
      definitionDisplay({
        transport: "stdio",
        command: "/usr/bin/java",
        args: ["-jar", "/opt/s.jar", "-Uadmin"],
        env: {},
        package: null,
        cwd: null,
      }),
    ).toBe("java -jar •••• -U••••");
  });

  it("keeps a path built on a reference whole in the direct target, asking only for it", () => {
    const result = classify(
      { server: "r", scope: null, command: "node", args: [`${ref("HOME_ZZ")}/zzzpath`] },
      label,
    );
    expect(result.entry).toMatchObject({ action: "direct", secretNames: ["HOME_ZZ"] });
    expect(result.entry.display).toBe(`node ${ref("HOME_ZZ")}/••••`);
    expect(result.direct?.target).toBe(`HOME_ZZ= node '${ref("HOME_ZZ")}/zzzpath'`);
  });

  it("does not link a bare relative file without a folder (docker --env-file .env)", () => {
    const result = classify(
      {
        server: "f",
        scope: null,
        command: "docker",
        args: ["run", "--env-file", ".env", "img"],
      },
      label,
    );
    expect(result.entry.action).toBe("direct");
    expect(result.definition).toBeNull();
    expect(result.entry.reason).toContain("relative");
  });

  it("stores a linked definition by names only, while the review keeps it exact", () => {
    const definition: OriginDefinition = {
      transport: "stdio",
      command: "/usr/bin/node",
      args: ["/opt/srv.js", "--mode", "fast", "root", "plainvalue"],
      env: { LOG_LEVEL: "debug" },
      package: null,
      cwd: null,
    };
    expect(definitionDisplay(definition)).toBe("LOG_LEVEL= node •••• --mode •••• •••• ••••");
    expect(definitionText(definition)).toBe(
      "LOG_LEVEL=debug /usr/bin/node /opt/srv.js --mode fast root plainvalue",
    );
    expect(
      definitionDisplay({ transport: "streamable-http", url: "https://u:p@x.example.com/a?b=c" }),
    ).toBe("https://x.example.com/a?b=••••");
  });
});

describe("OriginDefinitions.resolveFileOnly", () => {
  const ref = (originId: string, server: string): OriginDefinitionReference => ({
    kind: "origin-definition",
    originId,
    program: "claude-desktop",
    source: "~/config.json",
    server,
    transport: "stdio",
    display: "node",
    fingerprint: "x",
  });

  it("reads each origin file once per pass and marks a read failure apart", async () => {
    const read = vi.fn(async (originId: string) =>
      originId === "broken"
        ? { origin: { label: "Broken" }, status: "unreadable", reason: "half written", entries: [] }
        : { origin: { label: "Claude Desktop" }, status: "ok", reason: null, entries: [] },
    );
    const definitions = new OriginDefinitions({ read } as unknown as ProgramOrigins);
    const results = await definitions.resolveFileOnly([
      ref("one", "a"),
      ref("one", "b"),
      ref("broken", "c"),
      ref("one", "d"),
    ]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith("one", { probe: "none" });
    expect(results.map((result) => result.kind === "blocked" && result.readFailed)).toEqual([
      undefined,
      undefined,
      true,
      undefined,
    ]);
    expect(results[0]).toMatchObject({
      outcome: { failure: "not-found", reason: "Claude Desktop no longer declares a." },
    });
  });
});
