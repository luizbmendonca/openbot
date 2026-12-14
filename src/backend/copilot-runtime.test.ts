// @vitest-environment node

import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexCliError, type CopilotCliInfo, resolveCopilotCli } from "./cli";
import { CopilotAgentClient } from "./copilot-client";
import {
  COPILOT_RUNTIME_CLI_VERSION,
  COPILOT_RUNTIME_PACKAGES,
  COPILOT_RUNTIME_RETRY_COOLDOWN_MS,
  COPILOT_RUNTIME_VERSION,
  CopilotRuntimeInstaller,
  CopilotRuntimeResolver,
  copilotRuntimePlatform,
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
    const lock = await readFile("bun.lock", "utf8");
    expect(COPILOT_RUNTIME_VERSION).toBe(sdk.version);
    expect(COPILOT_RUNTIME_CLI_VERSION).toBe(sdk.copilotCliVersion);
    for (const [platform, pinned] of Object.entries(COPILOT_RUNTIME_PACKAGES)) {
      expect(pinned.url).toBe(
        `https://registry.npmjs.org/@github/copilot-sdk-${platform}/-/copilot-sdk-${platform}-${sdk.version}.tgz`,
      );
      expect(pinned.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/u);
      // The same hashes bun.lock records for the SDK's platform packages.
      expect(lock).toMatch(
        new RegExp(
          `"@github/copilot-sdk-${platform}@${sdk.version}"[^\\n]*"${escapeRegExp(pinned.integrity)}"`,
          "u",
        ),
      );
    }
    expect(Object.keys(COPILOT_RUNTIME_PACKAGES)).toHaveLength(8);
  });

  it("maps musl Linux to its own runtime and detects the C library only when used", () => {
    expect(copilotRuntimePlatform("linux", "x64", true)).toBe("linuxmusl-x64");
    expect(copilotRuntimePlatform("linux", "arm64", false)).toBe("linux-arm64");
    expect(copilotRuntimePlatform("win32", "ia32", false)).toBeNull();
    expect(copilotRuntimePlatform("freebsd", "x64", false)).toBeNull();
    const getReport = vi.spyOn(process.report, "getReport");
    const installer = new CopilotRuntimeInstaller({ rootDirectory: join(root, "runtime") });
    expect(getReport).not.toHaveBeenCalled();
    void installer.supported;
    getReport.mockRestore();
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
    ["the injected fetch", false],
    ["the default fetch", true],
  ])("follows an HTTPS redirect itself with %s", async (_label, useDefault) => {
    const archive = runtimeArchive();
    const mirror = "https://mirror.example.com/runtime.tgz";
    const seen: Array<{ url: string; redirect: string }> = [];
    const fetch = vi.fn<FetchLike>(async (url, init) => {
      seen.push({ url, redirect: init.redirect });
      if (url !== mirror) {
        return new Response(null, { status: 302, headers: { location: mirror } });
      }
      return new Response(new Uint8Array(archive));
    });
    if (useDefault) vi.stubGlobal("fetch", fetch);
    try {
      const installer = installerFor(archive, useDefault ? undefined : fetch);
      await expect(installer.ensure()).resolves.toMatchObject({ source: "managed" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen).toEqual([
      { url: COPILOT_RUNTIME_PACKAGES["linux-x64"].url, redirect: "manual" },
      { url: mirror, redirect: "manual" },
    ]);
  });

  it.each([
    ["the injected fetch", false],
    ["the default fetch", true],
  ])("refuses a redirect to plain HTTP with %s", async (_label, useDefault) => {
    const archive = runtimeArchive();
    const fetch = vi.fn<FetchLike>(
      async () =>
        new Response(null, {
          status: 301,
          headers: { location: "http://mirror.example.com/runtime.tgz" },
        }),
    );
    if (useDefault) vi.stubGlobal("fetch", fetch);
    try {
      const installer = installerFor(archive, useDefault ? undefined : fetch);
      await expect(installer.ensure()).rejects.toMatchObject({
        message: expect.stringContaining("left HTTPS"),
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1].redirect).toBe("manual");
    await expect(readdir(join(root, "runtime"))).resolves.toEqual([]);
  });

  it("refuses an opaque redirect and endless redirects", async () => {
    const archive = runtimeArchive();
    const opaque = installerFor(
      archive,
      vi.fn<FetchLike>(async () => Response.error()),
    );
    await expect(opaque.ensure()).rejects.toMatchObject({
      message: expect.stringContaining("without a location"),
    });
    const loop = vi.fn<FetchLike>(
      async (url) => new Response(null, { status: 302, headers: { location: `${url}x` } }),
    );
    await expect(installerFor(archive, loop).ensure()).rejects.toMatchObject({
      message: expect.stringContaining("too often"),
    });
    expect(loop).toHaveBeenCalledTimes(6);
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

  it("reports an offline download, keeps reporting it without downloading again, and retries when asked or later", async () => {
    const archive = runtimeArchive();
    const online = fakeFetch(archive);
    let offline = true;
    let attempts = 0;
    let now = 1_000_000;
    const installer = installerFor(
      archive,
      async (url, init) => {
        attempts += 1;
        if (offline) throw new TypeError("fetch failed");
        return online.fetch(url, init);
      },
      () => now,
    );

    const message =
      "Could not download the Copilot runtime (fetch failed). Check your internet connection";
    await expect(installer.ensure()).rejects.toThrow(message);
    // Ordinary use within the cooldown reports the same failure without another 85 MB download.
    await expect(installer.ensure()).rejects.toThrow(message);
    expect(attempts).toBe(1);
    now += COPILOT_RUNTIME_RETRY_COOLDOWN_MS;
    await expect(installer.ensure()).rejects.toThrow(message);
    expect(attempts).toBe(2);

    // Choosing Copilot again retries at once.
    offline = false;
    installer.allowRetry();
    await expect(installer.ensure()).resolves.toMatchObject({ source: "managed" });
    expect(attempts).toBe(3);
  });

  it("releases the response body of a refused download", async () => {
    const archive = runtimeArchive();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const installer = installerFor(archive, async () => new Response(body, { status: 503 }));
    await expect(installer.ensure()).rejects.toThrow("(HTTP 503)");
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects a duplicate archive entry as a corrupt archive", async () => {
    const archive = runtimeArchive({}, [{ name: "package/builtin/a.txt", content: "again" }]);
    const installer = installerFor(archive, fakeFetch(archive).fetch);
    await expect(installer.ensure()).rejects.toThrow(
      "The Copilot runtime archive was rejected: duplicate entry package/builtin/a.txt.",
    );
  });

  it("treats an install whose files changed size as not installed", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const installer = installerFor(archive, fetch);
    await installer.ensure();
    await appendFile(join(root, "runtime", "1.0.34-linux-x64", "builtin", "a.txt"), "!");
    await expect(installer.installed()).resolves.toBeNull();
    // Ordinary use soon after the install does not download it again by itself.
    await expect(installer.ensure()).rejects.toThrow("missing or damaged. Use Retry");
    expect(calls()).toBe(1);
    installer.allowRetry();
    await expect(installer.ensure()).resolves.toMatchObject({ source: "managed" });
    expect(calls()).toBe(2);
  });

  it("reinstalls a vanished runtime implicitly at most once per cooldown, and at once when asked", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    let now = 5_000_000;
    const installer = installerFor(archive, fetch, () => now);
    await installer.ensure();
    const installed = join(root, "runtime", "1.0.34-linux-x64");
    await rename(installed, `${installed}.moved`);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(installer.ensure()).rejects.toThrow("missing or damaged");
    }
    expect(calls()).toBe(1);
    now += COPILOT_RUNTIME_RETRY_COOLDOWN_MS;
    await expect(installer.ensure()).resolves.toMatchObject({ source: "managed" });
    expect(calls()).toBe(2);
    await rm(installed, { recursive: true, force: true });
    await expect(installer.ensure()).rejects.toThrow("missing or damaged");
    installer.allowRetry();
    await expect(installer.ensure()).resolves.toMatchObject({ source: "managed" });
    expect(calls()).toBe(3);
  });

  it("starts no download after cancel() until resume()", async () => {
    const archive = runtimeArchive();
    const { fetch, calls } = fakeFetch(archive);
    const installer = installerFor(archive, fetch);
    installer.cancel();
    await expect(installer.ensure()).rejects.toThrow("cancelled");
    expect(calls()).toBe(0);
    installer.resume();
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
    // The incompatible CLI is skipped from then on, also after a relaunch.
    await expect(resolver.resolve()).resolves.toMatchObject({ source: "managed" });
    await client.stop();
    const relaunched = resolverFor(installerFor(archive, fetch), async () => ({
      executable: "/usr/local/bin/copilot",
      version: "1.0.125",
    }));
    await expect(relaunched.resolve()).resolves.toMatchObject({ source: "managed" });
    // An updated CLI is tried again.
    const updated = resolverFor(installerFor(archive, fetch), async () => ({
      executable: "/usr/local/bin/copilot",
      version: "1.0.126",
    }));
    await expect(updated.resolve()).resolves.toMatchObject({ source: "installed" });
    // After Bastion updates its SDK, the same CLI is tried again.
    const upgraded = new CopilotRuntimeResolver({
      installer: installerFor(archive, fetch),
      resolveInstalled: async () => ({ executable: "/usr/local/bin/copilot", version: "1.0.125" }),
      explicitPath: () => undefined,
      sdkVersion: "9.9.9",
    });
    await expect(upgraded.resolve()).resolves.toMatchObject({ source: "installed" });
    expect(
      JSON.parse(await readFile(join(root, "runtime", "incompatible-cli.json"), "utf8")),
    ).toEqual({
      clis: [{ path: "/usr/local/bin/copilot", version: "1.0.125", sdk: COPILOT_RUNTIME_VERSION }],
    });
    expect(calls()).toBe(1);
  });

  it.skipIf(process.platform === "win32")(
    "never starts a known-incompatible installed CLI again after a relaunch",
    async () => {
      const archive = runtimeArchive();
      const { fetch } = fakeFetch(archive);
      const runs = join(root, "runs.log");
      const installed = join(root, "copilot");
      await writeFile(
        installed,
        `#!/bin/sh\necho run >> '${runs}'\necho 'GitHub Copilot CLI 1.0.125.'\n`,
      );
      await chmod(installed, 0o755);
      const previousPath = process.env.OPENBOT_COPILOT_PATH;
      // Only to limit the lookup to this file; the resolver treats it as found on the PATH.
      process.env.OPENBOT_COPILOT_PATH = installed;
      const versionRuns = async () =>
        (await readFile(runs, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
      const launch = () =>
        new CopilotRuntimeResolver({
          installer: installerFor(archive, fetch),
          resolveInstalled: (lookup) => resolveCopilotCli(lookup),
          explicitPath: () => undefined,
        });
      const spawned: string[] = [];
      const factory = (runtime: CopilotCliInfo) => {
        spawned.push(runtime.executable);
        const sdk = new FakeCopilotSdk();
        if (runtime.source === "installed") {
          sdk.startError = new Error(
            "SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4.",
          );
        }
        return sdk;
      };
      try {
        const first = launch();
        const cli = await first.resolve();
        expect(cli).toMatchObject({ executable: installed, source: "installed" });
        const client = new CopilotAgentClient(cli, factory, {
          healthCheckIntervalMs: 0,
          replaceIncompatibleCli: (candidate) => first.replaceIncompatible(candidate),
        });
        client.start();
        await client.request("initialize", {});
        await client.stop();
        expect(spawned).toEqual([installed, client.cli.executable]);
        expect(await versionRuns()).toBe(1);

        // Relaunch: neither the startup probe nor the start runs the incompatible CLI.
        spawned.length = 0;
        const second = launch();
        await expect(second.probe()).resolves.toEqual({
          version: COPILOT_RUNTIME_CLI_VERSION,
          message: null,
        });
        const relaunched = await second.resolve();
        expect(relaunched.source).toBe("managed");
        const next = new CopilotAgentClient(relaunched, factory, { healthCheckIntervalMs: 0 });
        next.start();
        await next.request("initialize", {});
        await next.stop();
        expect(spawned).toEqual([relaunched.executable]);
        expect(spawned).not.toContain(installed);
        expect(await versionRuns()).toBe(1);

        // A changed (updated) CLI is read again.
        const later = new Date(Date.now() + 60_000);
        await utimes(installed, later, later);
        await expect(launch().resolve()).resolves.toMatchObject({ source: "managed" });
        expect(await versionRuns()).toBe(2);
        await expect(launch().resolve()).resolves.toMatchObject({ source: "managed" });
        expect(await versionRuns()).toBe(2);
      } finally {
        if (previousPath === undefined) delete process.env.OPENBOT_COPILOT_PATH;
        else process.env.OPENBOT_COPILOT_PATH = previousPath;
      }
    },
  );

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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function installerFor(
  expectedArchive: Buffer,
  fetch: FetchLike | undefined,
  now?: () => number,
): CopilotRuntimeInstaller {
  const integrity = `sha512-${createHash("sha512").update(expectedArchive).digest("base64")}`;
  return new CopilotRuntimeInstaller({
    rootDirectory: join(root, "runtime"),
    fetch,
    now,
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
