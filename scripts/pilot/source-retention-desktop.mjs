// Run bun run build:pilot, then node scripts/pilot/source-retention-desktop.mjs <report.json>.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

async function exercise(phase, endpoint, deadline, saved) {
  const api = window.openbot.agent;
  async function until(read, limit = 500) {
    for (let i = 0; i < limit; i++) {
      const value = await read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw Error(
      "Desktop timed out on " +
        read.toString() +
        " in " +
        phase +
        " / " +
        document.body.innerText.slice(-1000),
    );
  }
  async function send(botId, text, replyToMessageId) {
    const sent = await api.sendMessage({ botId, text, replyToMessageId });
    return until(async () =>
      (await api.listQueue(botId)).deliveries.find(
        (d) =>
          d.id === sent.deliveries[0].id &&
          ["completed", "failed", "interrupted"].includes(d.status),
      ),
    );
  }
  async function show(name) {
    (
      await until(() =>
        [...document.querySelectorAll(".bot-row")].find((el) => el.textContent.includes(name)),
      )
    ).click();
    await until(() => document.querySelector(".conversation-title h1")?.textContent === name);
  }
  async function menu(id) {
    (
      await until(() =>
        document
          .getElementById(`message-${id}`)
          ?.querySelector('button[aria-label="More message actions"]'),
      )
    ).click();
    (
      await until(() =>
        [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
          el.textContent.includes("Source retention"),
        ),
      )
    ).click();
    return until(() => document.querySelector('[aria-label="Original source retention"]'));
  }
  if (phase === "setup") {
    await api.configureProvider({
      provider: "ollama",
      model: "source-policy",
      endpoint,
      allowFileTool: false,
      contextWindow: 8192,
    });
    await window.openbot.saveSetup({ preferredProvider: "ollama" });
    const enter = await until(() =>
      [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === "Continue with Ollama",
      ),
    );
    enter.click();
    const rows = [];
    for (const strategy of ["native", "openbot", "siesta"]) {
      const { id } = await api.createBot();
      const name = `Fonte ${strategy}`;
      await api.updateBot({ botId: id, name });
      await api.setMemoryStrategy(id, strategy);
      await show(name);
      const marker = `MARUJO-830-${strategy}`;
      const original = await send(
        id,
        `O teto é R$ 8 mil. O selo temporário é ${marker}. Retenha o selo até ${deadline}.`,
      );
      if (original.status !== "completed") throw Error(`Original: ${original.error}`);
      const visibleReceipt = await until(() =>
        document.getElementById(`message-retention-${original.id}`)?.textContent.includes(deadline),
      );
      const ambiguous = await send(id, "Retenha esta mensagem até 03/04.", original.id);
      if (ambiguous.status !== "failed" || !ambiguous.error.includes("fuso"))
        throw Error(`Ambiguous policy: ${JSON.stringify(ambiguous)}`);
      const manual = await send(id, `O registro manual contém BOTO-498-${strategy}.`);
      const control = await menu(manual.id);
      const field = control.querySelector("input");
      field.value = "2039-11-19T15:45";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      [...control.querySelectorAll("button")]
        .find((b) => b.textContent === "Schedule removal")
        .click();
      await until(() =>
        document
          .querySelector('[aria-label="Original source retention"]')
          ?.textContent.includes("Removal scheduled"),
      );
      const { messages } = await api.readConversation(id);
      rows.push({
        id,
        name,
        strategy,
        source: original.id,
        manual: manual.id,
        marker,
        receipt: messages.find(
          (m) => m.itemType === "retention-receipt" && m.replyToMessageId === original.id,
        )?.text,
        visibleReceipt,
        presentBeforeExpiry: messages.find((m) => m.id === original.id)?.text.includes(marker),
        ambiguousResult: ambiguous.error,
      });
    }
    return rows;
  }
  const rows = [];
  for (const row of saved) {
    await show(row.name);
    const before = (await api.readConversation(row.id)).messages;
    const projected = before.find((m) => m.id === row.source)?.text;
    const resumed = await send(
      row.id,
      `Retome o teto permitido. PROVA-SEM-SELO-${row.strategy}.`,
      row.source,
    );
    if (resumed.status !== "completed") throw Error(resumed.error);
    const control = await menu(row.manual);
    [...control.querySelectorAll("button")]
      .find((b) => b.textContent === "Remove original now")
      .click();
    await until(() =>
      document
        .querySelector('[aria-label="Original source retention"]')
        ?.textContent.includes("Original source removed"),
    );
    const after = (await api.readConversation(row.id)).messages;
    rows.push({
      strategy: row.strategy,
      permitted: projected?.includes("8 mil"),
      sourceLeaks: projected?.includes(row.marker),
      historyLeaks: before.some((m) => m.text.includes(row.marker)),
      manualLeaks: after.some((m) => m.text.includes(`BOTO-498-${row.strategy}`)),
      afterRestartReceipt: after.some(
        (m) => m.itemType === "retention-receipt" && m.replyToMessageId === row.source,
      ),
    });
  }
  return rows;
}

if (process.versions.electron) {
  const { app } = await import("electron");
  const [phase, root, endpoint, deadline] = process.argv.slice(2, 6);
  process.env.OPENBOT_CODEX_PATH = join(root, "absent-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "absent-claude");
  const watchdog = setTimeout(() => app.exit(2), 90000);
  app.once("browser-window-created", (_, win) =>
    win.webContents.once("did-finish-load", async () => {
      try {
        const saved =
          phase === "setup" ? [] : JSON.parse(await readFile(join(root, "setup.json"), "utf8"));
        const out = await win.webContents.executeJavaScript(
          `(${exercise.toString()})(${[phase, endpoint, deadline, saved].map((x) => JSON.stringify(x)).join(",")})`,
        );
        await writeFile(join(root, `${phase}.json`), JSON.stringify(out));
        clearTimeout(watchdog);
        app.quit();
      } catch (e) {
        console.error(e);
        app.exit(1);
      }
    }),
  );
  await import("../../out/main/index.js");
} else {
  const { default: electron } = await import("electron");
  const root = await mkdtemp(join(tmpdir(), "openbot-source-expiry-")),
    file = process.argv[2];
  assert.ok(file);
  const wire = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models")
      return res.end(JSON.stringify({ data: [{ id: "source-policy" }] }));
    if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["tools"] }));
    if (req.url === "/api/ps")
      return res.end(JSON.stringify({ models: [{ name: "source-policy", context_length: 8192 }] }));
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end("{}");
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    wire.push(raw);
    const marker = /MARUJO-830-[a-z]+/u.exec(raw)?.[0];
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: marker ? `Eco sintético ${marker}.` : "Resultado fictício.",
            },
          },
        ],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    const deadline = new Date(Date.now() + 25_000).toISOString();
    for (const phase of ["setup", "reopened"]) {
      if (phase === "reopened")
        await new Promise((r) =>
          setTimeout(r, Math.max(0, Date.parse(deadline) - Date.now() + 500)),
        );
      const cp = spawn(
        electron,
        [
          fileURLToPath(import.meta.url),
          phase,
          root,
          endpoint,
          deadline,
          `--user-data-dir=${join(root, "profile")}`,
        ],
        { stdio: "inherit" },
      );
      const [code] = await once(cp, "exit");
      assert.equal(code, 0, phase);
    }
    const setup = JSON.parse(await readFile(join(root, "setup.json"), "utf8")),
      observations = JSON.parse(await readFile(join(root, "reopened.json"), "utf8"));
    const evidence = {
      engine: "Electron + Ollama adapter; deterministic HTTP server on loopback",
      source:
        "Independent synthetic Portuguese receipt, mixed-source and ambiguous-date cases. No external side effects.",
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      modifiedRuntimeFiles: execFileSync("git", ["status", "--short", "--", "src"], {
        encoding: "utf8",
      })
        .trim()
        .split("\n")
        .filter(Boolean),
      mainSHA256: createHash("sha256")
        .update(await readFile(resolve("out/main/index.js")))
        .digest("hex"),
      deadline,
      setup,
      observations,
      forwardedAmbiguous: wire.some((s) => s.includes("03/04")),
      resumed: setup.map(({ strategy, marker }) => {
        const body = wire.find((s) => s.includes(`PROVA-SEM-SELO-${strategy}`));
        return {
          strategy,
          correctCeiling: body?.includes("8 mil"),
          leaked: body?.includes(marker),
        };
      }),
    };
    await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`);
    for (const r of setup)
      assert.ok(r.receipt?.includes(deadline) && r.visibleReceipt && r.presentBeforeExpiry);
    for (const r of observations)
      assert.ok(
        r.permitted && !r.sourceLeaks && !r.historyLeaks && !r.manualLeaks && r.afterRestartReceipt,
      );
    for (const r of evidence.resumed) assert.ok(r.correctCeiling && !r.leaked);
    assert.equal(evidence.forwardedAmbiguous, false);
    console.log(`3 strategies, 2 Electron processes. ${file}`);
  } finally {
    await new Promise((r) => server.close(r));
    await rm(root, { recursive: true, force: true });
  }
}
