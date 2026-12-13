// After bun run build, run node scripts/pilot/workflow-desktop.mjs. Uses an isolated test profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function renderer(phase, pageURL) {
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
    const run = board.runs.find((r) => r.version === 1);
    const next = board.runs.find((r) => r.version === 2);
    if (
      run?.state !== "delivered" ||
      !run.receipt ||
      run.version !== 1 ||
      !next ||
      next.id === run.id ||
      next.state !== "browser" ||
      board.routines[0].version !== 2
    )
      throw Error("Workflow or receipt missing after restart.");
    return {
      runId: run.id,
      occurrence: run.occurrence,
      browserEvents: run.browserEvents,
      nextRunId: next.id,
      nextVersion: next.version,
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
  const control = (text) =>
    until(
      () =>
        [...document.querySelectorAll("button")].find(
          (b) => b.textContent.trim() === text && !b.disabled,
        ),
      text,
    );
  if (phase === "resume") {
    (await control("Return control")).click();
    await until(
      async () => !(await api.browser.getControlState()).operatorControl,
      "browser returned",
    );
  }
  if (phase === "memory") {
    const selector = await until(
      () => document.querySelector('select[aria-label="Conversation memory strategy"]:enabled'),
      "chat memory selector",
    );
    selector.value = "openbot";
    selector.dispatchEvent(new Event("change", { bubbles: true }));
    await until(
      async () => (await api.agent.readMemoryStrategy(bot.id)).effective === "openbot",
      "OpenBot memory selected",
    );
  }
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
  if (!section.parentElement.open) section.click();
  const panel = await until(
    () => document.querySelector('[aria-label="Workflows"]'),
    "workflow editor form",
  );
  const find = (what) =>
    [...panel.querySelectorAll("button")].find((e) => e.textContent.trim() === what && !e.disabled);
  const click = async (what) => (await until(() => find(what), what)).click();
  if (phase === "resume") {
    const [pending] = (await api.routines.list(bot.id)).runs;
    const select = await until(
      () => panel.querySelector('[aria-label="Workflow to edit"]'),
      "workflow selector",
    );
    select.value = pending.routineId;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    if (!find("Read page and click configured button"))
      await click("Synthetic pilot · v1 · browser");
    await click("Read page and click configured button");
    await click("Approve this content and destination");
    await click("Publish approved version");
    await until(
      async () =>
        (await api.routines.list(bot.id)).runs.find(
          (r) => r.id === pending.id && r.state === "delivered",
        ),
      "publication receipt",
    );
    await click("Run saved version 2");
    return until(
      async () => (await api.routines.list(bot.id)).runs.find((r) => r.version === 2),
      "new version two run",
    );
  }
  input(panel.querySelector("input[maxlength='120']"), "Synthetic pilot");
  input(panel.querySelector('[aria-label="Publication text"]'), "IPÊ-27");
  await click("Add text step");
  input(panel.querySelector('[aria-label="Text step 1"]'), "Reviewed content.");
  await click("Add browser step");
  input(panel.querySelector('[aria-label="Browser page 2"]'), pageURL);
  input(panel.querySelector('[aria-label="Browser button 2"]'), "Confirm marker");
  await click("Save workflow version");
  await click("Run saved version 1");
  const run = await until(async () => (await api.routines.list(bot.id)).runs.at(0), "pending run");
  await click("Synthetic pilot · v1 · browser");
  await click("Open workflow page");
  await until(
    async () => (await api.routines.list(bot.id)).runs[0].browserEvents?.length === 1,
    "workflow-owned browser tab",
  );
  input(panel.querySelector('[aria-label="Publication text"]'), "Future revision.");
  await click("Save workflow version");
  await until(
    async () => (await api.routines.list(bot.id)).routines[0]?.version === 2,
    "version two",
  );
  (
    await until(() => document.querySelector('[aria-label="Open computer"]'), "browser panel")
  ).click();
  (await control("Take control")).click();
  await until(
    async () => (await api.browser.getControlState()).operatorControl,
    "operator takeover",
  );
  const error = await api.routines.advanceBrowser(bot.id, run.id).then(
    () => "",
    (e) => String(e),
  );
  if (!error.includes("Return control"))
    throw Error("A browser action was allowed during takeover.");
  const [paused] = (await api.routines.list(bot.id)).runs;
  if (paused.id !== run.id || paused.browserEvents.at(-1).kind !== "paused")
    throw Error("Run did not pause before acting.");
  return paused;
}

if (process.versions.electron) {
  const { app, webContents } = await import("electron");
  const [phase, root, pageURL] = process.argv.slice(2, 5);
  process.env.OPENBOT_CODEX_PATH = join(root, "unconfigured-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "unconfigured-claude");
  const timer = setTimeout(() => app.exit(2), 60_000);
  app.once("browser-window-created", (_, window) =>
    window.webContents.once("did-finish-load", async () => {
      try {
        const invoke = (name) =>
          window.webContents.executeJavaScript(
            `(${renderer.toString()})(${JSON.stringify(name)},${JSON.stringify(pageURL)})`,
          );
        let result = await invoke(phase);
        if (phase === "edit") {
          const page = webContents.getAllWebContents().find((w) => w.getURL() === pageURL);
          assert.ok(page);
          await page.executeJavaScript(
            "document.querySelector('input').focus(); document.querySelector('input').select()",
          );
          await page.insertText("Operator changed marker");
          const observed = await page.executeJavaScript("document.body.innerText");
          assert.ok(observed.includes("Operator changed marker"));
          await writeFile(join(root, "observation.txt"), observed);
          result = await invoke("resume");
        }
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
  const effects = [];
  const server = createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/confirm") {
      let body = "";
      for await (const part of req) body += part;
      effects.push(JSON.parse(body));
      res.end("ok");
    } else {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<!doctype html><input value="Initial marker"><p>Initial marker</p><button>Confirm marker</button>
        <script>
          const input = document.querySelector("input"), p = document.querySelector("p");
          input.oninput = () => { p.textContent=input.value };
          document.querySelector("button").onclick = async e => {
            await fetch("/confirm",{method:"POST",body:JSON.stringify({marker:p.textContent,trusted:e.isTrusted})});
            p.textContent="Confirmed " + p.textContent;
          };
        </script>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const pageURL = `http://127.0.0.1:${server.address().port}/workflow`;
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
        [fileURLToPath(import.meta.url), phase, root, pageURL, "--user-data-dir=" + profile],
        { stdio: "inherit" },
      );
      const status = await new Promise((resolve) => child.once("exit", resolve));
      assert.equal(status, 0, phase);
    }
    const result = JSON.parse(await readFile(join(root, "verify.json"), "utf8"));
    assert.equal(result.content, "IPÊ-27\n\nReviewed content.");
    assert.deepEqual(
      result.browserEvents.map((e) => e.kind),
      ["opened", "paused", "reread", "clicked"],
    );
    assert.equal(new Set(result.browserEvents.map((e) => e.tabId)).size, 1);
    const [opened, , reread, clicked] = result.browserEvents;
    assert.notEqual(opened.pageHash, reread.pageHash);
    assert.ok(clicked.revision > reread.revision && reread.revision > opened.revision);
    const observed = await readFile(join(root, "observation.txt"), "utf8");
    assert.equal(reread.pageHash, createHash("sha256").update(observed).digest("hex"));
    assert.deepEqual(effects, [{ marker: "Operator changed marker", trusted: true }]);
    console.log(JSON.stringify({ ...result, effects }));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}
