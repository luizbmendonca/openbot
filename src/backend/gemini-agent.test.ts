// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  geminiMcpToolName,
  geminiMemoryRefusal,
  geminiNoAccessMessage,
  type LoginStatusResult,
  readAntigravityAccount,
  readAntigravityMcpServerNames,
} from "./gemini-agent";

const CLI = { executable: "/Users/person/.local/bin/agy", version: "1.5.28", args: ["acp"] };
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bastion-agy-home-"));
  await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function status(result: LoginStatusResult | null) {
  const calls: string[] = [];
  return {
    calls,
    run: async (cli: { executable: string }) => {
      calls.push(cli.executable);
      return result;
    },
  };
}

describe("readAntigravityAccount", () => {
  it("asks `agy login --status` whether a Google account is signed in", async () => {
    const signedIn = status({ exitCode: 0, output: "Signed in as person@example.com\n" });
    await expect(
      readAntigravityAccount(CLI, { environment: {}, home, runLoginStatus: signedIn.run }),
    ).resolves.toEqual({ email: "person@example.com", label: "Google account" });
    expect(signedIn.calls).toEqual([CLI.executable]);

    const noEmail = status({ exitCode: 0, output: "" });
    await expect(
      readAntigravityAccount(CLI, { environment: {}, home, runLoginStatus: noEmail.run }),
    ).resolves.toEqual({ email: null, label: "Google account" });

    const signedOut = status({ exitCode: 1, output: "Not signed in.\n" });
    await expect(
      readAntigravityAccount(CLI, { environment: {}, home, runLoginStatus: signedOut.run }),
    ).resolves.toBeNull();
  });

  it("leaves an unknown answer to the first session", async () => {
    for (const result of [
      null,
      { exitCode: 1, output: "Error: unknown flag: --status\nUsage: agy login" },
      { exitCode: 2, output: "" },
    ]) {
      await expect(
        readAntigravityAccount(CLI, { environment: {}, home, runLoginStatus: status(result).run }),
      ).resolves.toBeUndefined();
    }
  });

  it("names an API key or Google Cloud sign-in without asking the CLI", async () => {
    const never = status(null);
    await writeFile(
      join(home, ".gemini", "antigravity-cli", "settings.json"),
      '{ "modelProvider": "gemini", }',
    );
    await expect(
      readAntigravityAccount(CLI, {
        environment: { GEMINI_API_KEY: "set" },
        home,
        runLoginStatus: never.run,
      }),
    ).resolves.toEqual({ email: null, label: "Gemini API key" });
    await expect(
      readAntigravityAccount(CLI, {
        environment: { AGY_ADC_AUTH: "true" },
        home,
        runLoginStatus: never.run,
      }),
    ).resolves.toEqual({ email: null, label: "Google Cloud credentials" });
    expect(never.calls).toEqual([]);
  });
});

describe("geminiNoAccessMessage", () => {
  it("shows the provider's own refusal and ignores other errors", () => {
    const retired =
      "This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.";
    const message = geminiNoAccessMessage(retired, { email: "person@example.com", label: null });
    expect(message).toContain("Gemini refused your Google account (person@example.com)");
    expect(message).toContain(retired);
    expect(message).toContain("Run `agy`");
    expect(
      geminiNoAccessMessage("PERMISSION_DENIED: The caller does not have permission.", null),
    ).toContain("PERMISSION_DENIED");
    expect(geminiNoAccessMessage("fetch failed: ECONNRESET", null)).toBeNull();
    expect(geminiNoAccessMessage("403 Forbidden from proxy", null)).toBeNull();
  });

  it("does not read a retired model or a disabled API of a tool as a refused account", () => {
    expect(
      geminiNoAccessMessage("Model gemini-2.5-pro is no longer supported. Choose another.", null),
    ).toBeNull();
    expect(
      geminiNoAccessMessage("MCP server docs: the Drive service has been disabled.", null),
    ).toBeNull();
    expect(geminiNoAccessMessage("Gemini API has been disabled in this project.", null)).toContain(
      "Gemini refused",
    );
    expect(
      geminiNoAccessMessage("The service has been disabled for this account.", null),
    ).toContain("Gemini refused");
  });
});

describe("readAntigravityMcpServerNames", () => {
  it("lists the MCP servers of the global and workspace configuration", async () => {
    const workspace = join(home, "agent");
    await mkdir(join(workspace, ".agents"), { recursive: true });
    await mkdir(join(home, ".gemini", "config"), { recursive: true });
    await writeFile(
      join(home, ".gemini", "config", "mcp_config.json"),
      '{ "mcpServers": { "bastion": { "command": "mine" } }, // theirs\n }',
    );
    await writeFile(
      join(workspace, ".agents", "mcp_config.json"),
      '{ "mcpServers": { "docs": { "serverUrl": "http://localhost" } } }',
    );
    await expect(readAntigravityMcpServerNames(workspace, home)).resolves.toEqual([
      "bastion",
      "docs",
    ]);
    await expect(
      readAntigravityMcpServerNames(join(home, "none"), join(home, "none")),
    ).resolves.toEqual([]);
  });
});

describe("geminiMcpToolName", () => {
  it("names a tool as Antigravity shows it to its model", () => {
    expect(geminiMcpToolName("bastion", "openbot__send_message")).toBe(
      "mcp_bastion_openbot__send_message",
    );
    expect(geminiMcpToolName("bastion-app", "a b.c")).toBe("mcp_bastion-app_a_b_c");
  });
});

describe("geminiMemoryRefusal", () => {
  it("refuses writes to Antigravity's global files, nothing else", () => {
    expect(
      geminiMemoryRefusal({ toolCallId: "save_memory-1-1", title: "Save memory" }, home),
    ).toContain("refused");
    for (const path of [
      join(home, ".gemini", "GEMINI.md"),
      join(home, ".gemini", "config", "mcp_config.json"),
      join(home, ".gemini", "antigravity", "knowledge", "note.md"),
    ]) {
      expect(
        geminiMemoryRefusal({ toolCallId: "edit-1", kind: "edit", locations: [{ path }] }, home),
      ).toContain("refused");
    }
    // Reading, the session's own brain folder and the agent's own files are untouched.
    expect(
      geminiMemoryRefusal(
        {
          toolCallId: "read-1",
          kind: "read",
          locations: [{ path: join(home, ".gemini", "GEMINI.md") }],
        },
        home,
      ),
    ).toBeNull();
    expect(
      geminiMemoryRefusal(
        {
          toolCallId: "edit-2",
          kind: "edit",
          locations: [{ path: join(home, ".gemini", "antigravity-cli", "brain", "1", "plan.md") }],
        },
        home,
      ),
    ).toBeNull();
    expect(
      geminiMemoryRefusal(
        { toolCallId: "edit-3", kind: "edit", locations: [{ path: join(home, "a.md") }] },
        home,
      ),
    ).toBeNull();
  });

  it("lets Bastion's own memory and notebook tools pass", () => {
    for (const title of [
      "bastion_notebook.note",
      "bastion_notebook.replace",
      "mcp__bastion_notebook__replace",
      "mcp_bastion_bastion_notebook__note",
      "bastion_notebook__withdraw",
      "bastion_memory.search",
    ]) {
      expect(geminiMemoryRefusal({ toolCallId: `${title}-1`, title, kind: "other" }, home)).toBe(
        null,
      );
    }
    // Its own memory tool is still refused, by id or by title.
    for (const call of [
      { toolCallId: "save_memory-1-1", title: "Save" },
      { toolCallId: "call-1", title: "save_memory: topic" },
    ]) {
      expect(geminiMemoryRefusal(call, home)).toContain("refused");
    }
  });
});
