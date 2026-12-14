// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BrandAsset,
  prepareBastionAssets,
  prepareBastionAvatarPack,
  sha256,
} from "./bastion-brand";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bastion-brand-"));
  roots.push(root);
  return root;
}

const FIXTURE_FILES: Record<string, string> = {
  "icon.icns": "fixture icns",
  "icon.ico": "fixture ico",
  "icon.png": "fixture png",
};

async function iconFixture(): Promise<{
  sourceDir: string;
  outputDir: string;
  assets: BrandAsset[];
}> {
  const root = await temporaryRoot();
  const sourceDir = join(root, "source");
  await mkdir(sourceDir);
  const assets: BrandAsset[] = [];
  for (const [name, contents] of Object.entries(FIXTURE_FILES)) {
    await writeFile(join(sourceDir, name), contents);
    assets.push({
      name,
      output: name === "icon.png" ? "renderer/icon.png" : name,
      sha256: sha256(Buffer.from(contents)),
    });
  }
  return { sourceDir, outputDir: join(root, "build", "bastion"), assets };
}

const quiet = () => undefined;

describe("prepareBastionAssets", () => {
  it("downloads verified icons from the default catalog in optional mode", async () => {
    const { outputDir, assets } = await iconFixture();
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const name = String(input).split("/").at(-1) ?? "";
      return new Response(FIXTURE_FILES[name] ?? "", { status: FIXTURE_FILES[name] ? 200 : 404 });
    });
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: true,
        env: {},
        fetch: fetchSpy,
        log: quiet,
      }),
    ).resolves.toBe("prepared");
    expect(String(fetchSpy.mock.calls[0]?.[0])).toMatch(
      /^https:\/\/bastion-assets\.bmn-luiz\.chatgpt\.site\/v2\/icon\./,
    );
    await expect(readFile(join(outputDir, "renderer", "icon.png"), "utf8")).resolves.toBe(
      "fixture png",
    );
  });

  it.each([
    ["a network failure", async () => Promise.reject(new TypeError("fetch failed"))],
    ["HTTP 403", async () => new Response("denied", { status: 403 })],
    ["a checksum mismatch", async () => new Response("tampered", { status: 200 })],
  ])("falls back with one warning on %s in optional mode", async (_label, respond) => {
    const { outputDir, assets } = await iconFixture();
    await mkdir(join(outputDir, "renderer"), { recursive: true });
    await writeFile(join(outputDir, "renderer", "icon.png"), "stale");
    const log = vi.fn();
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: true,
        env: {},
        fetch: vi.fn<typeof fetch>(respond),
        log,
      }),
    ).resolves.toBe("skipped");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("built-in fallback mark"));
    await expect(readFile(join(outputDir, "renderer", "icon.png"))).rejects.toThrow();
    await expect(readFile(join(outputDir, "icon.icns"))).rejects.toThrow();
  });

  it("copies verified icons from BASTION_BRAND_DIR and then reuses the cache", async () => {
    const { sourceDir, outputDir, assets } = await iconFixture();
    const env = { BASTION_BRAND_DIR: sourceDir };
    await expect(
      prepareBastionAssets({ outputDir, assets, optional: false, env, log: quiet }),
    ).resolves.toBe("prepared");
    await expect(readFile(join(outputDir, "renderer", "icon.png"), "utf8")).resolves.toBe(
      "fixture png",
    );
    await expect(readFile(join(outputDir, "icon.icns"), "utf8")).resolves.toBe("fixture icns");
    await expect(
      prepareBastionAssets({ outputDir, assets, optional: true, env: {}, log: quiet }),
    ).resolves.toBe("cached");
  });

  it("rejects a file whose checksum does not match and writes nothing", async () => {
    const { sourceDir, outputDir, assets } = await iconFixture();
    await writeFile(join(sourceDir, "icon.ico"), "tampered");
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: true,
        env: { BASTION_BRAND_DIR: sourceDir },
        log: quiet,
      }),
    ).rejects.toThrow("Bastion asset checksum mismatch: icon.ico");
    await expect(readFile(join(outputDir, "renderer", "icon.png"))).rejects.toThrow();
  });

  it("rejects the real fixture against the pinned production checksums", async () => {
    const { sourceDir, outputDir } = await iconFixture();
    await expect(
      prepareBastionAssets({
        outputDir,
        optional: false,
        env: { BASTION_BRAND_DIR: sourceDir },
        log: quiet,
      }),
    ).rejects.toThrow(/checksum mismatch/);
  });

  it("accepts explicitly overridden checksums from BASTION_BRAND_CHECKSUMS", async () => {
    const { sourceDir, outputDir, assets } = await iconFixture();
    const checksums = join(sourceDir, "checksums.json");
    await writeFile(
      checksums,
      JSON.stringify(Object.fromEntries(assets.map((asset) => [asset.name, asset.sha256]))),
    );
    const log = vi.fn();
    await expect(
      prepareBastionAssets({
        outputDir,
        optional: true,
        env: { BASTION_BRAND_DIR: sourceDir, BASTION_BRAND_CHECKSUMS: checksums },
        log,
      }),
    ).resolves.toBe("prepared");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("overrides the pinned"));
  });

  it("refuses BASTION_BRAND_CHECKSUMS in strict mode and writes nothing", async () => {
    const { sourceDir, outputDir, assets } = await iconFixture();
    const checksums = join(sourceDir, "checksums.json");
    await writeFile(
      checksums,
      JSON.stringify(Object.fromEntries(assets.map((asset) => [asset.name, asset.sha256]))),
    );
    await expect(
      prepareBastionAssets({
        outputDir,
        optional: false,
        env: { BASTION_BRAND_DIR: sourceDir, BASTION_BRAND_CHECKSUMS: checksums },
        log: quiet,
      }),
    ).rejects.toThrow("BASTION_BRAND_CHECKSUMS is not allowed in strict mode");
    await expect(readFile(join(outputDir, "renderer", "icon.png"))).rejects.toThrow();
  });

  it("downloads from a plain HTTPS mirror and refuses other URLs", async () => {
    const { outputDir, assets } = await iconFixture();
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const name = String(input).split("/").at(-1) ?? "";
      return new Response(FIXTURE_FILES[name] ?? "", { status: FIXTURE_FILES[name] ? 200 : 404 });
    });
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: false,
        env: { BASTION_BRAND_URL: "https://mirror.example/v1" },
        fetch: fetchSpy,
        log: quiet,
      }),
    ).resolves.toBe("prepared");
    expect(String(fetchSpy.mock.calls[0]?.[0])).toMatch(/^https:\/\/mirror\.example\/v1\/icon\./);
    await expect(
      prepareBastionAssets({
        outputDir: join(outputDir, "other"),
        assets,
        optional: false,
        env: { BASTION_BRAND_URL: "http://mirror.example/v1" },
        fetch: fetchSpy,
        log: quiet,
      }),
    ).rejects.toThrow("plain HTTPS");
  });

  it("fails in strict mode when the catalog is unreachable", async () => {
    const { outputDir, assets } = await iconFixture();
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response("denied", { status: 403 }));
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: false,
        env: {},
        fetch: fetchSpy,
        log: quiet,
      }),
    ).rejects.toThrow("HTTP 403");
  });

  it("fails in strict mode when the catalog serves art that does not verify", async () => {
    const { outputDir, assets } = await iconFixture();
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response("tampered", { status: 200 }));
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: false,
        env: {},
        fetch: fetchSpy,
        log: quiet,
      }),
    ).rejects.toThrow(/checksum mismatch/);
    await expect(readFile(join(outputDir, "renderer", "icon.png"))).rejects.toThrow();
  });

  it("still fails in optional mode when a configured mirror is unreachable", async () => {
    const { outputDir, assets } = await iconFixture();
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response("denied", { status: 403 }));
    await expect(
      prepareBastionAssets({
        outputDir,
        assets,
        optional: true,
        env: { BASTION_BRAND_URL: "https://mirror.example/v1" },
        fetch: fetchSpy,
        log: quiet,
      }),
    ).rejects.toThrow("HTTP 403");
  });
});

describe("prepareBastionAvatarPack", () => {
  const pack = `${JSON.stringify({ version: 1, shapes: {}, eyes: {} })}\n`;

  async function packFixture() {
    const root = await temporaryRoot();
    const source = join(root, "pack.json");
    await writeFile(source, pack);
    return { source, destination: join(root, "build", "avatar-pack.generated.json") };
  }

  it("downloads the pinned pack from the default catalog in optional mode", async () => {
    const { destination } = await packFixture();
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response(pack, { status: 200 }));
    await expect(
      prepareBastionAvatarPack({
        destination,
        sha256: sha256(Buffer.from(pack)),
        optional: true,
        env: {},
        fetch: fetchSpy,
        log: quiet,
      }),
    ).resolves.toBe("prepared");
    await expect(readFile(destination, "utf8")).resolves.toBe(pack);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "https://bastion-assets.bmn-luiz.chatgpt.site/avatars/v1/pack.json",
    );
  });

  it.each([
    ["a network failure", async () => Promise.reject(new TypeError("fetch failed"))],
    ["HTTP 403", async () => new Response("denied", { status: 403 })],
    ["a checksum mismatch", async () => new Response("tampered", { status: 200 })],
  ])("writes null with one warning on %s in optional mode", async (_label, respond) => {
    const { destination } = await packFixture();
    await mkdir(join(destination, ".."), { recursive: true });
    await writeFile(destination, pack);
    const log = vi.fn();
    await expect(
      prepareBastionAvatarPack({
        destination,
        optional: true,
        env: {},
        fetch: vi.fn<typeof fetch>(respond),
        log,
      }),
    ).resolves.toBe("unavailable");
    await expect(readFile(destination, "utf8")).resolves.toBe("null\n");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("built-in silhouettes"));
  });

  it("copies a verified pack from BASTION_AVATAR_PACK and then reuses it", async () => {
    const { source, destination } = await packFixture();
    const expected = sha256(Buffer.from(pack));
    await expect(
      prepareBastionAvatarPack({
        destination,
        sha256: expected,
        optional: true,
        env: { BASTION_AVATAR_PACK: source },
        log: quiet,
      }),
    ).resolves.toBe("prepared");
    await expect(readFile(destination, "utf8")).resolves.toBe(pack);
    await expect(
      prepareBastionAvatarPack({
        destination,
        sha256: expected,
        optional: true,
        env: {},
        log: quiet,
      }),
    ).resolves.toBe("cached");
  });

  it("rejects a pack whose checksum does not match the pinned value", async () => {
    const { source, destination } = await packFixture();
    await expect(
      prepareBastionAvatarPack({
        destination,
        optional: true,
        env: { BASTION_AVATAR_PACK: source },
        log: quiet,
      }),
    ).rejects.toThrow("Bastion avatar pack checksum mismatch.");
    await expect(readFile(destination)).rejects.toThrow();
  });

  it("accepts an explicit BASTION_AVATAR_PACK_SHA256 override in optional mode", async () => {
    const { source, destination } = await packFixture();
    await expect(
      prepareBastionAvatarPack({
        destination,
        optional: true,
        env: {
          BASTION_AVATAR_PACK: source,
          BASTION_AVATAR_PACK_SHA256: sha256(Buffer.from(pack)),
        },
        log: quiet,
      }),
    ).resolves.toBe("prepared");
  });

  it("refuses BASTION_AVATAR_PACK_SHA256 in strict mode and writes nothing", async () => {
    const { source, destination } = await packFixture();
    await expect(
      prepareBastionAvatarPack({
        destination,
        optional: false,
        env: {
          BASTION_AVATAR_PACK: source,
          BASTION_AVATAR_PACK_SHA256: sha256(Buffer.from(pack)),
        },
        log: quiet,
      }),
    ).rejects.toThrow("BASTION_AVATAR_PACK_SHA256 is not allowed in strict mode");
    await expect(readFile(destination)).rejects.toThrow();
  });

  it("fails in strict mode when the pack cannot be downloaded", async () => {
    const { destination } = await packFixture();
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response("denied", { status: 403 }));
    await expect(
      prepareBastionAvatarPack({
        destination,
        optional: false,
        env: {},
        fetch: fetchSpy,
        log: quiet,
      }),
    ).rejects.toThrow("HTTP 403");
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "https://bastion-assets.bmn-luiz.chatgpt.site/avatars/v1/pack.json",
    );
  });
});
