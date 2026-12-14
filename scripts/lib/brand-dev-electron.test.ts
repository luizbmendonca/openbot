// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "./bastion-brand";
import {
  type BrandDevElectronOptions,
  brandDevElectron,
  type CommandRunner,
  MARKER_FILE,
} from "./brand-dev-electron";

const BASTION_ICNS = "bastion icns";
const ORIGINAL_PLIST = "<plist>Electron</plist>";
const ORIGINAL_ICON = "electron icns";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bastion-dev-electron-"));
  roots.push(root);
  const distDir = join(root, "dist");
  const app = join(distDir, "Electron.app");
  await mkdir(join(app, "Contents", "Resources"), { recursive: true });
  const plist = join(app, "Contents", "Info.plist");
  const icon = join(app, "Contents", "Resources", "electron.icns");
  await writeFile(plist, ORIGINAL_PLIST);
  await writeFile(icon, ORIGINAL_ICON);
  const icnsPath = join(root, "icon.icns");
  await writeFile(icnsPath, BASTION_ICNS);
  return { distDir, app, plist, icon, icnsPath };
}

/** Stands in for plutil, so the marker sees the files a real run would leave. */
function fakeRunner(fail?: string): ReturnType<typeof vi.fn<CommandRunner>> {
  return vi.fn<CommandRunner>(async (command, args) => {
    if (command === "/usr/bin/plutil") {
      const plist = args.at(-1) ?? "";
      await writeFile(plist, `${await readFile(plist, "utf8")}${args[1]}=${args[3]};`);
    }
    if (command === fail) throw new Error(`${command} exited with 1`);
  });
}

const quiet = () => undefined;

/** The fixture art stands in for the published icns, so its hash is the pinned one here. */
function darwin(
  options: Pick<BrandDevElectronOptions, "distDir" | "icnsPath"> & Partial<BrandDevElectronOptions>,
) {
  return brandDevElectron({
    platform: "darwin",
    expectedIcnsSha256: sha256(Buffer.from(BASTION_ICNS)),
    env: {},
    log: quiet,
    info: quiet,
    ...options,
  });
}

describe("brandDevElectron", () => {
  it("is a no-op outside macOS", async () => {
    const { distDir, icnsPath } = await fixture();
    const run = fakeRunner();
    await expect(
      brandDevElectron({ distDir, icnsPath, platform: "linux", run, log: quiet }),
    ).resolves.toBe("skipped");
    expect(run).not.toHaveBeenCalled();
  });

  it("skips when the verified icns is not available", async () => {
    const { distDir } = await fixture();
    const run = fakeRunner();
    await expect(darwin({ distDir, icnsPath: join(distDir, "missing.icns"), run })).resolves.toBe(
      "skipped",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("renames, replaces the icon, re-signs ad hoc and touches the bundle", async () => {
    const { distDir, app, plist, icon, icnsPath } = await fixture();
    const run = fakeRunner();
    await expect(darwin({ distDir, icnsPath, run })).resolves.toBe("branded");
    expect(run.mock.calls).toEqual([
      ["/usr/bin/plutil", ["-replace", "CFBundleName", "-string", "Bastion", plist]],
      ["/usr/bin/plutil", ["-replace", "CFBundleDisplayName", "-string", "Bastion", plist]],
      ["/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app]],
      ["/usr/bin/touch", [app]],
    ]);
    await expect(readFile(icon, "utf8")).resolves.toBe(BASTION_ICNS);
    await expect(readFile(join(distDir, MARKER_FILE), "utf8")).resolves.toContain('"Bastion"');
    expect(await readdir(distDir)).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/\.bak$/)]),
    );
  });

  it("does nothing when the marker matches the bundle", async () => {
    const { distDir, icnsPath } = await fixture();
    await darwin({ distDir, icnsPath, run: fakeRunner() });
    const run = fakeRunner();
    await expect(darwin({ distDir, icnsPath, run })).resolves.toBe("cached");
    expect(run).not.toHaveBeenCalled();
  });

  it("brands again when Electron was reinstalled under an old marker", async () => {
    const { distDir, app, icnsPath } = await fixture();
    await darwin({ distDir, icnsPath, run: fakeRunner() });
    await writeFile(join(app, "Contents", "Info.plist"), ORIGINAL_PLIST);
    await writeFile(join(app, "Contents", "Resources", "electron.icns"), ORIGINAL_ICON);
    const run = fakeRunner();
    await expect(darwin({ distDir, icnsPath, run })).resolves.toBe("branded");
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("skips with a warning when the icns does not match the pinned checksum", async () => {
    const { distDir, icnsPath } = await fixture();
    const run = fakeRunner();
    const log = vi.fn();
    await expect(
      darwin({ distDir, icnsPath, run, log, expectedIcnsSha256: "0".repeat(64) }),
    ).resolves.toBe("skipped");
    expect(run).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("pinned checksum"));
    await expect(readFile(join(distDir, MARKER_FILE))).rejects.toThrow();
  });

  it("checks the real pinned checksum by default", async () => {
    const { distDir, icnsPath } = await fixture();
    const run = fakeRunner();
    await expect(
      brandDevElectron({ distDir, icnsPath, platform: "darwin", env: {}, run, log: quiet }),
    ).resolves.toBe("skipped");
    expect(run).not.toHaveBeenCalled();
  });

  it("ignores BASTION_BRAND_CHECKSUMS overrides", async () => {
    const { distDir, icnsPath } = await fixture();
    const run = fakeRunner();
    const env = {
      BASTION_BRAND_CHECKSUMS: JSON.stringify({ "icon.icns": sha256(Buffer.from(BASTION_ICNS)) }),
    };
    await expect(
      brandDevElectron({ distDir, icnsPath, platform: "darwin", env, run, log: quiet }),
    ).resolves.toBe("skipped");
    expect(run).not.toHaveBeenCalled();
  });

  it("skips with an info log when BASTION_SKIP_DEV_ELECTRON_BRAND=1", async () => {
    const { distDir, icnsPath } = await fixture();
    const run = fakeRunner();
    const info = vi.fn();
    await expect(
      darwin({ distDir, icnsPath, run, info, env: { BASTION_SKIP_DEV_ELECTRON_BRAND: "1" } }),
    ).resolves.toBe("skipped");
    expect(run).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining("BASTION_SKIP_DEV_ELECTRON_BRAND"));
    await expect(readFile(join(distDir, MARKER_FILE))).rejects.toThrow();
  });

  it.each(["/usr/bin/plutil", "/usr/bin/codesign"])(
    "restores the original files when %s fails, leaving no marker",
    async (failing) => {
      const { distDir, plist, icon, icnsPath } = await fixture();
      const log = vi.fn();
      await expect(darwin({ distDir, icnsPath, run: fakeRunner(failing), log })).resolves.toBe(
        "failed",
      );
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`${failing} exited with 1`));
      await expect(readFile(plist, "utf8")).resolves.toBe(ORIGINAL_PLIST);
      await expect(readFile(icon, "utf8")).resolves.toBe(ORIGINAL_ICON);
      await expect(readFile(join(distDir, MARKER_FILE))).rejects.toThrow();
      expect(await readdir(distDir)).toEqual(["Electron.app"]);
    },
  );
});
