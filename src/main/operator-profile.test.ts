// @vitest-environment node

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BotStore } from "../backend/bot-store";
import { operatorProfile } from "./operator-profile";

it("D03 isolates both Electron state and workspaces of development, installed and test profiles", async () => {
  const root = await mkdtemp(join(tmpdir(), "operator-profile-"));
  try {
    const home = join(root, "home");
    const appData = join(root, "apps");
    const original = new BotStore(join(appData, "OpenBot Dev"), home);
    await original.initialize();
    await writeFile(join(original.sharedRoot, "marker.txt"), "IPÊ-27");
    const before = await readFile(join(appData, "OpenBot Dev", "bots.json"));
    const stores = [];
    for (const [packaged, override] of [
      [false, ""],
      [true, ""],
      [false, join(root, "pilot")],
    ] as const) {
      const p = operatorProfile(appData, home, packaged, override);
      const store = new BotStore(p.userData, p.workspaceParent, p.workspaceName);
      await store.initialize();
      await store.getOrCreate("pilot");
      stores.push(store.sharedRoot);
    }
    expect(new Set([original.sharedRoot, ...stores]).size).toBe(4);
    expect(await readFile(join(original.sharedRoot, "marker.txt"), "utf8")).toBe("IPÊ-27");
    expect(await readFile(join(appData, "OpenBot Dev", "bots.json"))).toEqual(before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
