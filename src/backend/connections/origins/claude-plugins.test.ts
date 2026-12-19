// @vitest-environment node

import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CodexOriginBridge } from "../codex-origin";
import { ConnectionProposals } from "../connection-proposals";
import type { ConnectionsService } from "../connections-service";
import { readClaudePlugins } from "./claude-plugins";
import { KnownOriginsStore } from "./known-origins";
import type { ProgramContext } from "./paths";
import { ProgramOrigins } from "./program-origins";

/** A secret a plugin's MCP file keeps: it must never leave the reader layer. */
const CANARY = "canary-plugin-secret-do-not-leak";
/** Text of a plugin's instructions, skills, hooks and commands: Bastion never reads it out. */
const INSTRUCTIONS = "plugin-instructions-never-read";
/** The plugin-root reference as plugin files write it. */
const ROOT = `$${"{"}CLAUDE_PLUGIN_ROOT}`;

let base: string;
let home: string;
let userData: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "bastion-plugins-home-"));
  home = base;
  userData = await mkdtemp(join(tmpdir(), "bastion-plugins-data-"));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
  await rm(userData, { recursive: true, force: true });
});

function context(): ProgramContext {
  return { platform: "linux", home, env: {} };
}

async function put(path: string, content: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

const pluginDir = (name: string) => join(home, ".claude", "plugins", "cache", "market", name);

/** Installed plugins in both shapes Claude Code writes (v2 lists, v1 objects). */
async function plantPlugins(): Promise<void> {
  await put(join(home, ".claude", "plugins", "installed_plugins.json"), {
    version: 2,
    plugins: {
      "notes@market": [{ scope: "user", installPath: pluginDir("notes"), version: "1.0.0" }],
      "off@market": [{ scope: "user", installPath: pluginDir("off") }],
      "skills-only@market": [{ scope: "user", installPath: pluginDir("skills-only") }],
      "inline@market": { installPath: pluginDir("inline"), version: "2.0.0" },
      "weird@market": "not an install",
    },
  });
  await put(join(home, ".claude", "settings.json"), {
    enabledPlugins: { "notes@market": true, "off@market": false },
    hooks: { PreToolUse: [{ command: INSTRUCTIONS }] },
  });
  // notes: .mcp.json with a secret-free command and one with a secret; instructions all around.
  await put(join(pluginDir("notes"), ".mcp.json"), {
    mcpServers: {
      "notes-local": { command: "node", args: [`${ROOT}/server.js`, "--data", `${ROOT}/data`] },
      "notes-cloud": {
        command: "node",
        args: [`${ROOT}/cloud.js`],
        env: { NOTES_TOKEN: CANARY },
      },
    },
  });
  await put(join(pluginDir("notes"), ".claude-plugin", "plugin.json"), {
    name: "notes",
    description: INSTRUCTIONS,
    commands: ["./commands"],
    hooks: { SessionStart: [{ command: INSTRUCTIONS }] },
    agents: [INSTRUCTIONS],
  });
  await put(join(pluginDir("notes"), "skills", "notes", "SKILL.md"), `# ${INSTRUCTIONS}`);
  await put(join(pluginDir("notes"), "commands", "note.md"), INSTRUCTIONS);
  // off: turned off in settings.json.
  await put(join(pluginDir("off"), ".mcp.json"), {
    "off-server": { command: "node", args: [`${ROOT}/s.js`] },
  });
  // skills-only: no MCP server at all.
  await put(join(pluginDir("skills-only"), ".claude-plugin", "plugin.json"), {
    name: "skills-only",
    description: INSTRUCTIONS,
  });
  // inline: plugin.json points to an MCP file inside the plugin, and declares one inline.
  await put(join(pluginDir("inline"), ".claude-plugin", "plugin.json"), {
    name: "inline",
    description: INSTRUCTIONS,
    mcpServers: ["./config/mcp.json", { "inline-local": { command: `${ROOT}/bin/run` } }],
  });
  await put(join(pluginDir("inline"), "config", "mcp.json"), {
    mcpServers: { "inline-remote": { type: "http", url: "https://inline.example.com/mcp" } },
  });
}

function programs() {
  const store = new KnownOriginsStore(userData);
  return { store, origins: new ProgramOrigins({ store, context: context() }) };
}

/** The fields an origin entry may carry: MCP fields only, nothing from a plugin's other parts. */
const ENTRY_FIELDS = new Set([
  "key",
  "name",
  "server",
  "app",
  "plugin",
  "action",
  "reason",
  "canSetUpDirectly",
  "transport",
  "display",
  "secretNames",
  "scope",
  "risk",
  "pluginDisabled",
  "tools",
]);

// The home folder as given, and reached through a link (as macOS's /var → /private/var).
describe.each([
  { variant: "home", linked: false },
  { variant: "home through a link", linked: true },
])("Claude Code plugins ($variant)", ({ linked }) => {
  beforeEach(async () => {
    if (!linked) return;
    await mkdir(join(base, "real"));
    await symlink(join(base, "real"), join(base, "link"));
    home = join(base, "link");
  });

  it("lists each plugin's MCP servers, labelled, with the plugin root as its folder", async () => {
    await plantPlugins();
    const { origins } = programs();

    const searched = await origins.discover();
    // No ~/.claude.json: the plugins alone make Claude Code an origin.
    expect(searched.find((search) => search.label === "Claude Code")?.result).toBe("found");
    const read = await origins.read("claude-code");

    expect(read.status).toBe("ok");
    const byName = new Map(read.entries.map((entry) => [entry.entry.server, entry]));
    expect([...byName.keys()].sort()).toEqual(
      ["inline-local", "inline-remote", "notes-cloud", "notes-local", "off-server", "weird"].sort(),
    );
    const local = byName.get("notes-local");
    expect(local?.entry).toMatchObject({
      action: "link",
      plugin: { id: "notes@market", name: "notes" },
      scope: "plugin:notes@market",
    });
    expect(local?.definition).toMatchObject({
      command: "node",
      args: [join(pluginDir("notes"), "server.js"), "--data", join(pluginDir("notes"), "data")],
      cwd: pluginDir("notes"),
    });
    expect(local?.source).toBe(join(pluginDir("notes"), ".mcp.json"));
    expect(byName.get("notes-cloud")?.entry).toMatchObject({
      action: "direct",
      secretNames: ["NOTES_TOKEN"],
      plugin: { name: "notes" },
    });
    expect(byName.get("off-server")?.entry).toMatchObject({
      action: "link",
      pluginDisabled: true,
      plugin: { id: "off@market" },
    });
    expect(byName.get("inline-local")?.definition).toMatchObject({
      command: join(pluginDir("inline"), "bin", "run"),
    });
    expect(byName.get("inline-remote")?.entry).toMatchObject({
      transport: "streamable-http",
      plugin: { name: "inline" },
    });
    expect(byName.get("weird")?.entry).toMatchObject({
      action: "explain",
      canSetUpDirectly: false,
    });
    expect(byName.get("weird")?.entry.reason).toMatch(/does not recognise/);
  });

  it("shows only MCP fields and never a secret or a plugin's instructions", async () => {
    await plantPlugins();
    const { origins } = programs();
    await origins.discover();

    const snapshot = await origins.snapshot();

    const text = JSON.stringify(snapshot);
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain(INSTRUCTIONS);
    for (const origin of snapshot.origins) {
      for (const entry of origin.entries) {
        for (const field of Object.keys(entry)) expect(ENTRY_FIELDS.has(field), field).toBe(true);
      }
    }
  });

  it("links all but a turned-off plugin's servers, reviewed with the plugin and its folder", async () => {
    await plantPlugins();
    const { origins } = programs();
    await origins.discover();
    const proposals = new ConnectionProposals({
      bridge: {} as CodexOriginBridge,
      connections: { list: () => [] } as unknown as ConnectionsService,
      cwd: home,
      programs: origins,
    });

    const review = await proposals.previewOrigin("claude-code");

    const names = review.commands?.map((command) => command.name) ?? [];
    expect(names).toContain("notes-local");
    expect(names).not.toContain("off-server");
    const local = review.commands?.find((command) => command.name === "notes-local");
    expect(local).toMatchObject({
      plugin: { id: "notes@market", name: "notes" },
      cwd: "~/.claude/plugins/cache/market/notes",
      source: "~/.claude/plugins/cache/market/notes/.mcp.json",
      scope: null,
    });
    expect(JSON.stringify(review)).not.toContain(CANARY);
    // A turned-off plugin's server can still be linked by itself.
    const read = await origins.read("claude-code");
    const off = read.entries.find((entry) => entry.entry.server === "off-server");
    const single = await proposals.previewOrigin("claude-code", [off?.entry.key ?? ""]);
    expect(single.commands?.map((command) => command.name)).toEqual(["off-server"]);
  });

  it("explains a list in an unknown format and shows nothing for a plugin without MCP", async () => {
    await put(join(home, ".claude", "plugins", "installed_plugins.json"), [{ id: "x" }]);
    const unknown = await readClaudePlugins(home);
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.explain).toMatch(/does not recognise the format/);

    await put(join(home, ".claude", "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: { "skills-only@market": [{ installPath: pluginDir("skills-only") }] },
    });
    await put(join(pluginDir("skills-only"), ".claude-plugin", "plugin.json"), {
      description: INSTRUCTIONS,
    });
    expect(await readClaudePlugins(home)).toEqual([]);
    // Nothing at all: Claude Code is not saved as an origin.
    const { origins } = programs();
    await origins.discover();
    expect(await readdir(userData)).toEqual([]);
  });

  it("never reads a plugin folder outside home nor an MCP file outside the plugin", async () => {
    const outside = await mkdtemp(join(tmpdir(), "bastion-plugins-outside-"));
    try {
      await put(join(outside, ".mcp.json"), { mcpServers: { far: { command: "node" } } });
      await put(join(home, ".claude", "plugins", "installed_plugins.json"), {
        version: 2,
        plugins: {
          "far@market": [{ installPath: outside }],
          "escape@market": [{ installPath: pluginDir("escape") }],
        },
      });
      await put(join(pluginDir("escape"), ".claude-plugin", "plugin.json"), {
        mcpServers: `../../../../../../${outside.split("/").pop()}/.mcp.json`,
      });
      const entries = await readClaudePlugins(home);
      expect(entries.map((entry) => entry.server)).toEqual(["escape"]);
      expect(entries[0]?.explain).toMatch(/outside the plugin/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
