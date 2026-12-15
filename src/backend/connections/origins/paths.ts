import { posix, win32 } from "node:path";
import type { OriginProgram } from "../../../shared/ipc";

/** Where the person's programs keep their files: injectable so tests use a temporary home. */
export interface ProgramContext {
  platform: NodeJS.Platform;
  home: string;
  env: { APPDATA?: string; XDG_CONFIG_HOME?: string };
}

export type KnownProgram = Exclude<OriginProgram, "file">;

export const PROGRAM_LABELS: Record<OriginProgram, string> = {
  "claude-desktop": "Claude Desktop",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  vscode: "VS Code",
  file: "File",
};

export const KNOWN_PROGRAMS: readonly KnownProgram[] = [
  "claude-desktop",
  "claude-code",
  "cursor",
  "vscode",
];

function joiner(context: ProgramContext): (...parts: string[]) => string {
  return context.platform === "win32" ? win32.join : posix.join;
}

/** The folder where desktop apps keep their settings on this platform. */
function appSupport(context: ProgramContext): string {
  const join = joiner(context);
  if (context.platform === "darwin") return join(context.home, "Library", "Application Support");
  if (context.platform === "win32") {
    return context.env.APPDATA?.trim() || join(context.home, "AppData", "Roaming");
  }
  return context.env.XDG_CONFIG_HOME?.trim() || join(context.home, ".config");
}

/** The configuration file where each known program declares its MCP servers. */
export function programConfigPath(program: KnownProgram, context: ProgramContext): string {
  const join = joiner(context);
  switch (program) {
    case "claude-desktop":
      return join(appSupport(context), "Claude", "claude_desktop_config.json");
    case "claude-code":
      return join(context.home, ".claude.json");
    case "cursor":
      return join(context.home, ".cursor", "mcp.json");
    case "vscode":
      return join(appSupport(context), "Code", "User", "mcp.json");
  }
}

/** The program a name the person (or the assistant) uses refers to, or null when unknown. */
export function programAlias(name: string): KnownProgram | null {
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!key) return null;
  if (/^(claude( desktop| app| for (mac|windows))?|claude desktop app)$/.test(key)) {
    return "claude-desktop";
  }
  if (/^(claude code( cli)?|claude cli|claude-code)$/.test(key)) return "claude-code";
  if (/^cursor( ide| editor)?$/.test(key)) return "cursor";
  if (/^(vs ?code|visual studio code|code|vscode insiders?)$/.test(key)) return "vscode";
  return null;
}

/**
 * Where an unknown program might keep an MCP file, guessed from its name: ~/.<name>/mcp.json and
 * the platform's settings folder. The name is reduced to letters, digits and dashes, so it can
 * never leave those folders.
 */
export function guessedPaths(name: string, context: ProgramContext): string[] {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!slug) return [];
  const join = joiner(context);
  const title = name.replace(/[^A-Za-z0-9 ]+/g, "").trim();
  const paths = [
    join(context.home, `.${slug}`, "mcp.json"),
    join(appSupport(context), slug, "mcp.json"),
  ];
  if (title && title !== slug) paths.push(join(appSupport(context), title, "mcp.json"));
  return [...new Set(paths)];
}
