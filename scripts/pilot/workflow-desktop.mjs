// After bun run build, run node scripts/pilot/workflow-desktop.mjs. Uses an isolated test profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function renderer(phase) {
  const api = window.openbot;
  if (phase === "seed") return (await api.agent.createBot()).id;
  const [bot] = await api.agent.listBots();
  async function until(check, label) {
    for (let n = 0; n < 150; n++) {
      const found = await check();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw Error(
      "Desktop did not show " + label + ". Visible text: " + document.body.innerText.slice(0, 1000),
    );
  }
  if (phase === "verify") {
    const saved = await api.agent.readTaskMemory(bot.id);
    const history = await api.agent.readConversation(bot.id);
    if (
      saved.entries.length !== 0 ||
      !history.messages.some((m) => m.text === "MARCADOR-VERDE") ||
      history.messages.some((m) => m.text === "MARCADOR-APAGAR")
    )
      throw Error("Forgotten memory or retained source changed after restart.");
    const board = await api.routines.list(bot.id);
    const run = board.runs[0];
    if (
      run?.state !== "delivered" ||
      !run.receipt ||
      run.version !== 1 ||
      board.routines[0].version !== 2
    )
      throw Error("Workflow or receipt missing after restart.");
    return {
      runId: run.id,
      receipt: run.receipt,
      runVersion: run.version,
      workflowVersion: board.routines[0].version,
      content: run.content,
      memoryEntries: saved.entries.length,
      retainedOriginal: true,
      erasedOriginal: true,
    };
  }
  const title = await until(
    () => document.querySelector('[aria-label="View agent settings"]'),
    "agent settings",
  );
  title.click();
  function input(element, value) {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (phase === "memory") {
    const panel = await until(
      () => document.querySelector('[aria-label="Task memory"]'),
      "task memory",
    );
    const click = async (what) =>
      (
        await until(
          () =>
            [...panel.querySelectorAll("button")].find(
              (b) => b.textContent.trim() === what && !b.disabled,
            ),
          what,
        )
      ).click();
    const field = await until(
      () => panel.querySelector('[aria-label="Memory to save"]'),
      "memory editor",
    );
    input(field, "MARCADOR-CINZA");
    await click("Save memory");
    await click("Correct");
    input(panel.querySelector('[aria-label="Corrected memory"]'), "MARCADOR-VERDE");
    await click("Save correction");
    await until(
      async () =>
        (await api.agent.readTaskMemory(bot.id)).entries.some((e) => e.text === "MARCADOR-VERDE"),
      "correction",
    );
    (
      await until(() => panel.querySelector(".task-memory-entry summary"), "original evidence")
    ).click();
    await until(
      () => panel.querySelector(".task-memory-entry details p")?.textContent === "MARCADOR-VERDE",
      "open correction source",
    );
    await click("Forget");
    await until(
      () =>
        !panel.querySelector(".task-memory-entry") &&
        !panel.querySelector("input[type=checkbox]")?.disabled,
      "scoped forgetting",
    );
    input(
      await until(() => panel.querySelector('[aria-label="Memory to save"]'), "memory editor"),
      "MARCADOR-APAGAR",
    );
    await click("Save memory");
    const choice = await until(
      () =>
        [...panel.querySelectorAll("label")]
          .find((e) => e.textContent.includes("Also erase linked original text"))
          ?.querySelector("input"),
      "erasure choice",
    );
    choice.click();
    await click("Forget and erase original text");
    await until(async () => {
      const native = await api.agent.readConversation(bot.id);
      return (
        !(await api.agent.readTaskMemory(bot.id)).entries.length &&
        !native.messages.some((m) => m.text === "MARCADOR-APAGAR")
      );
    }, "erasure of original");
    return { corrected: true, sourceOpened: true, forgotten: true, erasedOriginal: true };
  }
  const section = await until(
    () =>
      [...document.querySelectorAll("summary")].find(
        (e) => e.textContent.trim() === "Workflows and runs",
      ),
    "workflow editor",
  );
  section.click();
  const panel = await until(
    () => document.querySelector('[aria-label="Workflows"]'),
    "workflow editor form",
  );
  const find = (what) =>
    [...panel.querySelectorAll("button")].find((e) => e.textContent.trim() === what && !e.disabled);
  const click = async (what) => (await until(() => find(what), what)).click();
  input(panel.querySelector("input[maxlength='120']"), "Synthetic pilot");
  input(panel.querySelector('[aria-label="Publication text"]'), "IPÊ-27");
  await click("Add text step");
  input(panel.querySelector('[aria-label="Text step 1"]'), "Reviewed content.");
  await click("Save workflow version");
  await click("Run saved version 1");
  const run = await until(async () => (await api.routines.list(bot.id)).runs.at(0), "pending run");
  input(panel.querySelector('[aria-label="Publication text"]'), "Future revision.");
  await click("Save workflow version");
  await until(
    async () => (await api.routines.list(bot.id)).routines[0]?.version === 2,
    "version two",
  );
  await click("Synthetic pilot · v1 · awaiting-approval");
  await click("Approve this content and destination");
  await click("Publish approved version");
  return until(
    async () =>
      (await api.routines.list(bot.id)).runs.find(
        (r) => r.id === run.id && r.state === "delivered",
      ),
    "publication receipt",
  );
}

if (process.versions.electron) {
  const { app } = await import("electron");
  const [phase, root] = process.argv.slice(2, 4);
  process.env.OPENBOT_CODEX_PATH = join(root, "unconfigured-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "unconfigured-claude");
  const timer = setTimeout(() => app.exit(2), 60_000);
  app.once("browser-window-created", (_, window) =>
    window.webContents.once("did-finish-load", async () => {
      try {
        const result = await window.webContents.executeJavaScript(
          `(${renderer.toString()})(${JSON.stringify(phase)})`,
        );
        await writeFile(join(root, phase + ".json"), JSON.stringify(result));
        clearTimeout(timer);
        app.quit();
      } catch (e) {
        console.error(e.message);
        app.exit(1);
      }
    }),
  );
  await import("../../out/main/index.js");
} else {
  const { default: electron } = await import("electron");
  const root = await mkdtemp(join(tmpdir(), "openbot-workflow-desktop-"));
  try {
    const profile = join(root, "profile");
    await mkdir(profile);
    await writeFile(
      join(profile, "openbot-setup-v2.json"),
      JSON.stringify({
        version: 2,
        preferredProvider: "codex",
        completedAt: new Date().toISOString(),
      }),
    );
    for (const phase of ["seed", "edit", "memory", "verify"]) {
      const child = spawn(
        electron,
        [fileURLToPath(import.meta.url), phase, root, "--user-data-dir=" + profile],
        { stdio: "inherit" },
      );
      const status = await new Promise((resolve) => child.once("exit", resolve));
      assert.equal(status, 0, phase);
    }
    const result = JSON.parse(await readFile(join(root, "verify.json"), "utf8"));
    assert.equal(result.content, "IPÊ-27\n\nReviewed content.");
    console.log(JSON.stringify(result));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
