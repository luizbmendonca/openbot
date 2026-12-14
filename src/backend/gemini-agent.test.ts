// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  geminiMcpToolName,
  geminiMemoryRefusal,
  geminiNoAccessMessage,
  readGeminiAccount,
  readGeminiMcpServerNames,
} from "./gemini-agent";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bastion-gemini-home-"));
  await mkdir(join(home, ".gemini"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("readGeminiAccount", () => {
  it("names the Google account Gemini CLI signed in with, never reading its credentials", async () => {
    await writeFile(
      join(home, ".gemini", "settings.json"),
      '{\n  // chosen by `gemini`\n  "security": { "auth": { "selectedType": "oauth-personal" } },\n}\n',
    );
    await writeFile(
      join(home, ".gemini", "google_accounts.json"),
      '{"active":"person@example.com","old":[]}',
    );
    await writeFile(join(home, ".gemini", "oauth_creds.json"), "not json: must not be read");
    await expect(readGeminiAccount({ GEMINI_CLI_HOME: home })).resolves.toEqual({
      email: "person@example.com",
      label: "Google account",
    });
  });

  it("reports a CLI with no sign-in as signed out, and an API key as signed in", async () => {
    await expect(readGeminiAccount({ GEMINI_CLI_HOME: home })).resolves.toBeNull();
    await expect(
      readGeminiAccount({ GEMINI_CLI_HOME: home, GEMINI_API_KEY: "set" }),
    ).resolves.toEqual({ email: null, label: "Gemini API key" });
    await writeFile(
      join(home, ".gemini", "settings.json"),
      '{"security":{"auth":{"selectedType":"vertex-ai"}}}',
    );
    await expect(readGeminiAccount({ GEMINI_CLI_HOME: home })).resolves.toEqual({
      email: null,
      label: "Vertex AI",
    });
  });

  it("leaves an unreadable settings file to the first session to decide", async () => {
    await writeFile(join(home, ".gemini", "settings.json"), "{ not json");
    await expect(readGeminiAccount({ GEMINI_CLI_HOME: home })).resolves.toBeUndefined();
  });
});

describe("geminiNoAccessMessage", () => {
  it("explains a refused account and ignores other errors", () => {
    expect(
      geminiNoAccessMessage("PERMISSION_DENIED: The caller does not have permission.", {
        email: "person@example.com",
        label: null,
      }),
    ).toContain("Your Google account (person@example.com) does not have access to Gemini CLI");
    expect(geminiNoAccessMessage("fetch failed: ECONNRESET", null)).toBeNull();
    expect(geminiNoAccessMessage("403 Forbidden from proxy", null)).toBeNull();
  });
});

describe("readGeminiMcpServerNames", () => {
  it("lists the MCP servers of the user, workspace and system settings", async () => {
    const workspace = join(home, "agent");
    await mkdir(join(workspace, ".gemini"), { recursive: true });
    await writeFile(
      join(home, ".gemini", "settings.json"),
      '{ "mcpServers": { "bastion": { "command": "mine" } }, // theirs\n }',
    );
    await writeFile(
      join(workspace, ".gemini", "settings.json"),
      '{ "mcpServers": { "docs": { "httpUrl": "http://localhost" } } }',
    );
    await writeFile(join(home, "system.json"), '{ "mcpServers": { "corp": {} } }');
    await expect(
      readGeminiMcpServerNames(workspace, {
        GEMINI_CLI_HOME: home,
        GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(home, "system.json"),
      }),
    ).resolves.toEqual(["corp", "bastion", "docs"]);
  });
});

describe("geminiMcpToolName", () => {
  it("names a tool as Gemini CLI shows it to its model", () => {
    expect(geminiMcpToolName("bastion", "openbot__send_message")).toBe(
      "mcp_bastion_openbot__send_message",
    );
    expect(geminiMcpToolName("bastion-app", "a b")).toBe("mcp_bastion-app_a_b");
  });
});

describe("geminiMemoryRefusal", () => {
  it("refuses save_memory and writes to Gemini's memory files, nothing else", () => {
    const environment = { GEMINI_CLI_HOME: home };
    expect(
      geminiMemoryRefusal({ toolCallId: "save_memory-1-1", title: "Save memory" }, environment),
    ).toContain("refused");
    expect(
      geminiMemoryRefusal(
        {
          toolCallId: "replace-1-2",
          kind: "edit",
          locations: [{ path: join(home, ".gemini", "GEMINI.md") }],
        },
        environment,
      ),
    ).toContain("refused");
    expect(
      geminiMemoryRefusal(
        {
          toolCallId: "read_file-1-3",
          kind: "read",
          locations: [{ path: join(home, ".gemini", "GEMINI.md") }],
        },
        environment,
      ),
    ).toBeNull();
    expect(
      geminiMemoryRefusal(
        { toolCallId: "write_file-1-4", kind: "edit", locations: [{ path: join(home, "a.md") }] },
        environment,
      ),
    ).toBeNull();
  });
});
