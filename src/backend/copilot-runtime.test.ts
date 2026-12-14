// @vitest-environment node

import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexCliError, type CopilotCliInfo } from "./cli";
import { CopilotAgentClient } from "./copilot-client";
import {
  COPILOT_RUNTIME_CLI_VERSION,
  COPILOT_RUNTIME_PACKAGES,
  COPILOT_RUNTIME_VERSION,
  CopilotRuntimeInstaller,
  CopilotRuntimeResolver,
  type FetchLike,
} from "./copilot-runtime";
import { FakeCopilotSdk } from "./testing/copilot-sdk-fake";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-copilot-runtime-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("pinned Copilot runtime table", () => {
  it("matches the installed @github/copilot-sdk, so an SDK bump fails loudly", async () => {
    const sdk = JSON.parse(
      await readFile(join("node_modules", "@github", "copilot-sdk", "package.json"), "utf8"),
    ) as { version: string; copilotCliVersion: string };
    expect(COPILOT_RUNTIME_VERSION).toBe(sdk.version);
    expect(COPILOT_RUNTIME_CLI_VERSION).toBe(sdk.copilotCliVersion);
    for (const [platform, pinned] of Object.entries(COPILOT_RUNTIME_PACKAGES)) {
      expect(pinned.url).toBe(
        `https://registry.npmjs.org/@github/copilot-sdk-${platform}/-/copilot-sdk-${platform}-${sdk.version}.tgz`,
      );
      expect(pinned.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/u);
    }
  });
});

describe("CopilotRuntimeInstaller", () => {
  it("downloads, verifies and installs the runtime once, then reuses it", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const installer = installerFor(archive, fetch);
    const messages: string[] = [];

    const [first, concurrent] = await Promise.all([
      installer.ensure((message) => messages.push(message)),
      installer.ensure(),
    ]);
    expect(first).toEqual(concurrent);
    expect(calls()).toBe(1);
    expect(messages[0]).toBe("Downloading the Copilot runtime (85 MB)…");
    expect(first).toEqual({
      executable: join(
        root,
        "runtime",
        "1.0.34-linux-x64",
        "prebuilds",
        "linux-x64",
        "copilot-runtime",
      ),
      version: COPILOT_RUNTIME_CLI_VERSION,
      source: "managed",
    });
    expect((await stat(first.executable)).mode & 0o111).not.toBe(0);
    expect(
      await readFile(join(root, "runtime", "1.0.34-linux-x64", "builtin", "a.txt"), "utf8"),
    ).toBe("asset");

    // A later launch reuses the verified install.
    const relaunched = installerFor(archive, fetch);
    await expect(relaunched.installed()).resolves.toEqual(first);
    await expect(relaunched.ensure()).resolves.toEqual(first);
    expect(calls()).toBe(1);
    expect(await readdir(join(root, "runtime"))).toEqual(["1.0.34-linux-x64"]);
  });

  it("rejects an archive whose checksum does not match and installs nothing", async () => {
    const archive = runtimeArchive();
    const tampered = runtimeArchive({ "package/builtin/a.txt": "tampered" });
    const installer = installerFor(archive, fakeFetch(tampered).fetch);

    await expect(installer.ensure()).rejects.toMatchObject({
      name: "CodexCliError",
      message: expect.stringContaining("integrity check"),
    });
    expect(await readdir(join(root, "runtime"))).toEqual([]);
    await expect(installer.installed()).resolves.toBeNull();
  });

  it.each([
    ["a parent path", "package/../escaped.txt", "0"],
    ["an absolute path", "/tmp/escaped.txt", "0"],
    ["a symlink", "package/prebuilds/linux-x64/link", "2"],
  ])("rejects %s in the archive", async (_label, name, type) => {
    const archive = runtimeArchive({}, [{ name, content: "x", type, linkname: "/etc/passwd" }]);
    const installer = installerFor(archive, fakeFetch(archive).fetch);

    await expect(installer.ensure()).rejects.toMatchObject({
      message: expect.stringContaining("archive was rejected"),
    });
    expect(await readdir(join(root, "runtime"))).toEqual([]);
    expect(await readdir(root)).toEqual(["runtime"]);
  });

  it("reports an offline download clearly and retries on the next ensure", async () => {
    const archive = runtimeArchive();
    const online = fakeFetch(archive);
    let offline = true;
    const installer = installerFor(archive, async (url, init) => {
      if (offline) throw new TypeError("fetch failed");
      return online.fetch(url, init);
    });

    await expect(installer.ensure()).rejects.toThrow(
      "Could not download the Copilot runtime (fetch failed). Check your internet connection",
    );
    offline = false;
    await expect(installer.ensure()).resolves.toMatchObject({ source: "managed" });
  });

  it("reports an unsupported computer as missing without downloading", async () => {
    const { fetch, calls } = fakeFetch(runtimeArchive());
    const installer = new CopilotRuntimeInstaller({
      rootDirectory: join(root, "runtime"),
      fetch,
      platform: null,
    });
    await expect(installer.ensure()).rejects.toMatchObject({ code: "missing" });
    expect(calls()).toBe(0);
  });
});

describe("CopilotRuntimeResolver", () => {
  const installedCli = { executable: "/usr/local/bin/copilot", version: "1.0.112" };

  it("uses a compatible installed CLI without downloading", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const resolver = resolverFor(installerFor(archive, fetch), async () => installedCli);

    await expect(resolver.resolve()).resolves.toEqual({ ...installedCli, source: "installed" });
    await expect(resolver.probe()).resolves.toEqual({ version: "1.0.112", message: null });
    expect(calls()).toBe(0);
  });

  it.each([
    ["too old", new CodexCliError("Copilot CLI 1.0.90 is too old.", "outdated")],
    ["missing", new CodexCliError("GitHub Copilot CLI was not found.", "missing")],
  ])("downloads the managed runtime when the installed CLI is %s", async (_label, failure) => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const resolver = resolverFor(installerFor(archive, fetch), async () => {
      throw failure;
    });

    await expect(resolver.probe()).resolves.toEqual({
      version: null,
      message: "Bastion downloads the Copilot runtime (85 MB) the first time you use Copilot.",
    });
    expect(calls()).toBe(0);
    await expect(resolver.resolve()).resolves.toMatchObject({ source: "managed" });
    expect(calls()).toBe(1);
    await expect(resolver.probe()).resolves.toEqual({ version: "1.0.112", message: null });
  });

  it("replaces an installed CLI that fails the protocol handshake with the managed runtime", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const resolver = resolverFor(installerFor(archive, fetch), async () => ({
      executable: "/usr/local/bin/copilot",
      version: "1.0.125",
    }));
    const started: string[] = [];
    const cli = await resolver.resolve();
    const client = new CopilotAgentClient(
      cli,
      (runtime: CopilotCliInfo) => {
        started.push(runtime.executable);
        const sdk = new FakeCopilotSdk();
        if (runtime.source === "installed") {
          sdk.startError = new Error(
            "SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4. Please update your SDK or server to ensure compatibility.",
          );
        }
        return sdk;
      },
      {
        healthCheckIntervalMs: 0,
        replaceIncompatibleCli: (installed) => resolver.replaceIncompatible(installed),
      },
    );
    client.start();
    await client.request("initialize", {});
    expect(client.cli).toMatchObject({ source: "managed", version: "1.0.112" });
    expect(started).toEqual(["/usr/local/bin/copilot", client.cli.executable]);
    expect(calls()).toBe(1);
    // The incompatible CLI is skipped from then on.
    await expect(resolver.resolve()).resolves.toMatchObject({ source: "managed" });
    await client.stop();
  });

  it("never downloads in place of an explicit OPENBOT_COPILOT_PATH", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const resolver = new CopilotRuntimeResolver({
      installer: installerFor(archive, fetch),
      resolveInstalled: async () => {
        throw new CodexCliError("GitHub Copilot CLI was not found.", "missing");
      },
      explicitPath: () => "/custom/copilot",
    });
    await expect(resolver.resolve()).rejects.toMatchObject({ code: "missing" });
    await expect(resolver.probe()).rejects.toMatchObject({ code: "missing" });
    expect(calls()).toBe(0);
  });
});

interface TarEntry {
  name: string;
  content: string;
  type?: string;
  mode?: number;
  linkname?: string;
}

function runtimeArchive(overrides: Record<string, string> = {}, extra: TarEntry[] = []): Buffer {
  const files: TarEntry[] = [
    { name: "package/package.json", content: '{"name":"@github/copilot-sdk-linux-x64"}' },
    { name: "package/prebuilds/linux-x64/copilot-runtime", content: "#!/bin/sh\n", mode: 0o755 },
    { name: "package/prebuilds/linux-x64/runtime.node", content: "native", mode: 0o755 },
    { name: "package/builtin/a.txt", content: "asset" },
    ...extra,
  ].map((entry) => ({ ...entry, content: overrides[entry.name] ?? entry.content }));
  return gzipSync(Buffer.concat([...files.map(tarEntry), Buffer.alloc(1024)]));
}

function tarEntry(entry: TarEntry): Buffer {
  const data = Buffer.from(entry.type === "2" ? "" : entry.content);
  const header = Buffer.alloc(512);
  header.write(entry.name, 0, 100, "utf8");
  header.write(`${(entry.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.fill(0x20, 148, 156);
  header.write(entry.type ?? "0", 156, "ascii");
  if (entry.type === "2") header.write(entry.linkname ?? "", 157, "utf8");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, padding]);
}

function fakeFetch(archive: Buffer): { fetch: FetchLike; calls: () => number } {
  const fetch = vi.fn<FetchLike>(
    async () =>
      new Response(new Uint8Array(archive), {
        headers: { "content-length": String(archive.length) },
      }),
  );
  return { fetch, calls: () => fetch.mock.calls.length };
}

function installerFor(expectedArchive: Buffer, fetch: FetchLike): CopilotRuntimeInstaller {
  const integrity = `sha512-${createHash("sha512").update(expectedArchive).digest("base64")}`;
  return new CopilotRuntimeInstaller({
    rootDirectory: join(root, "runtime"),
    fetch,
    platform: "linux-x64",
    packages: {
      ...COPILOT_RUNTIME_PACKAGES,
      "linux-x64": { url: COPILOT_RUNTIME_PACKAGES["linux-x64"].url, integrity },
    },
  });
}

function resolverFor(
  installer: CopilotRuntimeInstaller,
  resolveInstalled: () => Promise<CopilotCliInfo>,
): CopilotRuntimeResolver {
  return new CopilotRuntimeResolver({ installer, resolveInstalled, explicitPath: () => undefined });
}
