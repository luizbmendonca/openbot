// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isReleasePageUrl,
  parseAppUpdateConfig,
  readAppOrigin,
  releasePageUrl,
} from "./app-origin";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const GENERATED = `owner: luizbmendonca
repo: openbot
provider: github
updaterCacheDirName: openbot-updater
`;

describe("parseAppUpdateConfig", () => {
  it("reads the GitHub owner and repository electron-builder writes", () => {
    expect(parseAppUpdateConfig(GENERATED)).toEqual({
      owner: "luizbmendonca",
      repo: "openbot",
      channel: "stable",
    });
  });

  it("accepts quotes, comments and Windows line endings", () => {
    expect(
      parseAppUpdateConfig(
        "# generated\r\nprovider: \"github\"\r\nowner: 'luizbmendonca' # owner\r\nrepo: openbot\r\n",
      ),
    ).toEqual({ owner: "luizbmendonca", repo: "openbot", channel: "stable" });
  });

  it("returns null for other providers or missing fields", () => {
    expect(parseAppUpdateConfig("provider: generic\nurl: https://example.com\n")).toBeNull();
    expect(parseAppUpdateConfig("provider: github\nowner: luizbmendonca\n")).toBeNull();
    expect(parseAppUpdateConfig("provider: github\nowner: ../x\nrepo: openbot\n")).toBeNull();
    expect(parseAppUpdateConfig("")).toBeNull();
  });
});

describe("readAppOrigin", () => {
  it("reads app-update.yml from the resources folder of a packaged build", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-origin-"));
    roots.push(root);
    await writeFile(join(root, "app-update.yml"), GENERATED);
    await expect(readAppOrigin({ isPackaged: true, resourcesPath: root })).resolves.toEqual({
      owner: "luizbmendonca",
      repo: "openbot",
      channel: "stable",
    });
    await expect(readAppOrigin({ isPackaged: false, resourcesPath: root })).resolves.toBeNull();
  });

  it("returns null when the file is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-origin-"));
    roots.push(root);
    await expect(readAppOrigin({ isPackaged: true, resourcesPath: root })).resolves.toBeNull();
  });
});

describe("release pages", () => {
  it("links a version to its GitHub release page", () => {
    expect(releasePageUrl("0.2.0")).toBe(
      "https://github.com/luizbmendonca/openbot/releases/tag/v0.2.0",
    );
    expect(releasePageUrl("v0.2.0")).toBe(
      "https://github.com/luizbmendonca/openbot/releases/tag/v0.2.0",
    );
  });

  it.each([
    ["https://github.com/luizbmendonca/openbot/releases/tag/v0.2.0", true],
    ["https://github.com/luizbmendonca/openbot/releases", true],
    ["https://github.com/luizbmendonca/openbot/releases/latest", true],
    ["http://github.com/luizbmendonca/openbot/releases/tag/v0.2.0", false],
    ["https://github.com/NorbertBodziony/openbot/releases/tag/v0.2.0", false],
    ["https://github.com/luizbmendonca/openbot/releases-evil", false],
    ["https://github.com/luizbmendonca/openbot/releases/../../other/x", false],
    ["https://github.com.evil.example/luizbmendonca/openbot/releases/", false],
    ["https://user@github.com/luizbmendonca/openbot/releases/", false],
    ["https://github.com:8443/luizbmendonca/openbot/releases/", false],
    ["javascript:alert(1)", false],
    [null, false],
  ] as const)("allows %s: %s", (url, expected) => {
    expect(isReleasePageUrl(url)).toBe(expected);
  });
});
