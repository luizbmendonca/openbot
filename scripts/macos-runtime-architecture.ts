import { execFileSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

export type MacArchitecture = "arm64" | "x86_64";

export function verifyMachO(path: string, architecture: MacArchitecture): void {
  const slices = execFileSync("/usr/bin/lipo", ["-archs", path], { encoding: "utf8" })
    .trim()
    .split(/\s+/);
  if (!slices.includes(architecture)) {
    throw new Error(`${path} contains ${slices.join(", ")}. Expected ${architecture}.`);
  }
}

export async function verifyCopilotMacRuntime(resources: string, architecture: MacArchitecture) {
  const cpu = architecture === "arm64" ? "arm64" : "x64";
  const platform = `darwin-${cpu}`;
  const name = `copilot-sdk-${platform}`;
  const root = join(resources, "app.asar.unpacked", "node_modules", "@github", name);
  const spec = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (spec.name !== `@github/${name}` || !spec.cpu?.includes(cpu) || !spec.os?.includes("darwin"))
    throw new Error(`Invalid Copilot package manifest for ${platform}.`);
  for (const file of ["copilot-runtime", "runtime.node"]) {
    const path = join(root, "prebuilds", platform, file);
    await access(path);
    verifyMachO(path, architecture);
  }
}
