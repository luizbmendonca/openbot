// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { verifyCopilotMacRuntime } from "./macos-runtime-architecture";

// Minimal 64-bit Mach-O object headers, read by the same system lipo used for the release.
function objectFile(cpu: "arm64" | "x64") {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cpu === "arm64" ? 0x0100000c : 0x01000007, 4);
  header.writeUInt32LE(cpu === "arm64" ? 0 : 3, 8);
  header.writeUInt32LE(1, 12);
  return header;
}

it.runIf(process.platform === "darwin")(
  "requires both Copilot native binaries to match the macOS package architecture",
  async () => {
    const resources = await mkdtemp(join(tmpdir(), "openbot-macos-arch-"));
    try {
      for (const cpu of ["arm64", "x64"] as const) {
        const arch = cpu === "arm64" ? "arm64" : "x86_64";
        const other = cpu === "arm64" ? "x64" : "arm64";
        const platform = `darwin-${cpu}`;
        const name = `copilot-sdk-${platform}`;
        const root = join(resources, "app.asar.unpacked", "node_modules", "@github", name);
        const prebuilds = join(root, "prebuilds", platform);
        await mkdir(prebuilds, { recursive: true });
        await writeFile(
          join(root, "package.json"),
          JSON.stringify({ name: `@github/${name}`, os: ["darwin"], cpu: [cpu] }),
        );
        await expect(verifyCopilotMacRuntime(resources, arch)).rejects.toThrow("copilot-runtime");
        const files = ["copilot-runtime", "runtime.node"].map((file) => join(prebuilds, file));
        for (const path of files) await writeFile(path, objectFile(cpu));
        await expect(verifyCopilotMacRuntime(resources, arch)).resolves.toBeUndefined();
        for (const path of files) {
          await writeFile(path, objectFile(other));
          await expect(verifyCopilotMacRuntime(resources, arch)).rejects.toThrow(
            `Expected ${arch}`,
          );
          await writeFile(path, objectFile(cpu));
        }
      }
    } finally {
      await rm(resources, { recursive: true, force: true });
    }
  },
);
