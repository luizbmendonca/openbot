// Run bun run build:pilot, then node scripts/pilot/chat-strategy-desktop.mjs [report.json].
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const itinerary = ["native", "openbot", "siesta", "native", "siesta", "openbot", "native"];
const script = fileURLToPath(import.meta.url);
const model = "strategy-fixture";

async function chat(action, arg) {
  const api = window.openbot.agent;
  const until = async (find, name) => {
    for (let i = 0; i < 250; i++) {
      const found = await find();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw Error(`Could not find ${name}: ${document.body.innerText.slice(-900)}`);
  };
  if (action === "setup") {
    await api.configureProvider({
      provider: "ollama",
      model: arg.model,
      endpoint: arg.endpoint,
      allowFileTool: false,
      contextWindow: 8192,
    });
    await window.openbot.saveSetup({ preferredProvider: "ollama" });
    const ids = [];
    for (const name of ["Strategy test", "Separate conversation"]) {
      const { id } = await api.createBot();
      await api.updateBot({ botId: id, name });
      const r = await api.sendMessage({ botId: id, text: "Olá." });
      await until(
        async () =>
          (await api.listQueue(id)).deliveries.find(
            (d) => d.id === r.deliveries[0].id && d.status === "completed",
          ),
        "setup turn",
      );
      ids.push(id);
    }
    return ids;
  }
  if (action === "open") {
    (
      await until(
        () =>
          [...document.querySelectorAll(".bot-row")].find((el) =>
            el.textContent.includes(arg.name),
          ),
        arg.name,
      )
    ).click();
    await until(
      () => document.querySelector(".conversation-title h1")?.textContent === arg.name,
      "chat title",
    );
    return;
  }
  const selector = () =>
    document.querySelector('select[aria-label="Conversation memory strategy"]:enabled');
  if (action === "expect") {
    await until(() => selector()?.value === arg && selector(), `confirmed ${arg}`);
    return;
  }
  if (action === "choose") {
    const s = await until(selector, "strategy selector");
    const choice = [...s.options].find((o) => o.value === arg && !o.disabled);
    if (!choice) throw Error(`Strategy unavailable: ${arg} / ${s.textContent}`);
    s.value = choice.value;
    s.dispatchEvent(new Event("change", { bubbles: true }));
    await until(() => selector()?.value === arg, "saved strategy");
    return;
  }
  if (action === "send") {
    const edit = await until(
      () => document.querySelector('[contenteditable="true"][role="textbox"]'),
      "composer",
    );
    edit.textContent = arg.text;
    edit.dispatchEvent(new InputEvent("input", { bubbles: true }));
    (
      await until(
        () => document.querySelector('button[aria-label="Send message"]:enabled'),
        "send button",
      )
    ).click();
    return;
  }
  if (action === "result") {
    const d = await until(async () => {
      const row = (await api.listQueue(arg.id)).deliveries.at(-1);
      return (
        row &&
        row.id !== arg.previous &&
        ["failed", "interrupted", "completed"].includes(row.status) &&
        row
      );
    }, "terminal delivery");
    const { messages } = await api.readConversation(arg.id);
    const posted = messages.find((m) => m.author === "assistant" && m.turnId === d.turnId);
    return {
      id: d.id,
      turn: d.turnId,
      status: d.status,
      error: d.error,
      reply: posted?.text ?? null,
    };
  }
}

if (process.versions.electron) {
  const { app } = await import("electron");
  const [phase, root, address] = process.argv.slice(2, 5);
  process.env.OPENBOT_CODEX_PATH = join(root, "unconfigured-codex");
  process.env.OPENBOT_CLAUDE_PATH = join(root, "unconfigured-claude");
  const timeout = setTimeout(() => app.exit(2), 90_000);
  app.once("browser-window-created", (_, win) =>
    win.webContents.once("did-finish-load", async () => {
      const call = (action, arg) =>
        win.webContents.executeJavaScript(
          `(${chat.toString()})(${JSON.stringify(action)},${JSON.stringify(arg)})`,
        );
      try {
        if (phase === "setup")
          await writeFile(
            join(root, "ids.json"),
            JSON.stringify(await call("setup", { model, endpoint: `${address}/v1` })),
          );
        else {
          const ids = JSON.parse(await readFile(join(root, "ids.json"), "utf8"));
          await call("open", { name: "Strategy test" });
          if (phase === "reopen") await call("expect", "siesta");
          else {
            const i = Number(phase.slice("switch-".length));
            const receipts = i
              ? JSON.parse(await readFile(join(root, "receipts.json"), "utf8"))
              : [];
            const choice = itinerary[i];
            await call("expect", choice);
            await call("send", {
              text: `Traduza para inglês: "A janela MEM-TEST-${i} está aberta."`,
            });
            const pending = await fetch(`${address}/fixture/pending`, {
              signal: AbortSignal.timeout(12000),
            });
            assert.equal(await pending.text(), String(i));
            const next = itinerary[i + 1];
            if (next) await call("choose", next);
            const released = await fetch(`${address}/fixture/release`, { method: "POST" });
            assert.equal(released.status, 200);
            receipts.push(await call("result", { id: ids[0], previous: receipts.at(-1)?.id }));
            if (!next) await call("choose", "siesta");
            await writeFile(join(root, "receipts.json"), JSON.stringify(receipts));
          }
          await call("open", { name: "Separate conversation" });
          await call("expect", "native");
        }
        clearTimeout(timeout);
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
  const root = await mkdtemp(join(tmpdir(), "openbot-chat-strategies-"));
  const calls = [];
  let release, observation, pending;
  const server = createServer(async (req, res) => {
    if (req.url === "/fixture/pending") {
      if (pending !== undefined) res.end(String(pending));
      else observation = res;
      return;
    }
    if (req.url === "/fixture/release") {
      pending = undefined;
      release?.();
      release = undefined;
      res.end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/ps")
      return res.end(
        JSON.stringify({ models: [{ name: "strategy-fixture", context_length: 8192 }] }),
      );
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    if (req.url === "/api/show") {
      res.end(JSON.stringify({ capabilities: ["tools"], model_info: {} }));
      return;
    }
    if (req.url !== "/v1/chat/completions") {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    const bytes = [];
    for await (const data of req) bytes.push(data);
    const body = JSON.parse(Buffer.concat(bytes).toString());
    const prompt = body.messages.map((m) => m.content).join("\n");
    const indices = [...prompt.matchAll(/MEM-TEST-(\d+)/g)].map((m) => Number(m[1]));
    const index = indices.length ? Math.max(...indices) : undefined;
    if (index !== undefined) {
      const strategy = itinerary[index];
      calls.push({
        index,
        strategy,
        wake: (prompt.match(/siesta v1/gi) ?? []).length,
        tool: body.tools?.some((t) => t.function.name === "memory_operate") ?? false,
      });
      pending = index;
      observation?.end(String(index));
      observation = undefined;
      await new Promise((r) => {
        release = r;
      });
    }
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: `Reply ${index ?? "ready"}` } }],
        usage: { prompt_tokens: 9, completion_tokens: 2 },
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const phase of ["setup", ...itinerary.map((_, i) => `switch-${i}`), "reopen"]) {
      const child = spawn(
        electron,
        [script, phase, root, address, `--user-data-dir=${join(root, "profile")}`],
        { stdio: "inherit" },
      );
      const [code] = await once(child, "exit");
      assert.equal(code, 0, phase);
    }
    assert.deepEqual(
      calls.map((c) => c.strategy),
      itinerary,
    );
    for (const c of calls) {
      assert.equal(c.wake, Number(c.strategy === "siesta"));
      assert.equal(c.tool, c.strategy === "siesta");
    }
    const receipts = JSON.parse(await readFile(join(root, "receipts.json"), "utf8"));
    assert.equal(new Set(receipts.map((r) => r.id)).size, itinerary.length);
    for (const [i, r] of receipts.entries()) {
      assert.equal(r.status, "completed", r.error);
      assert.equal(r.reply, `Reply ${i}`);
    }
    const report = {
      desktop: "Electron",
      provider: "loopback Ollama fixture",
      switches: 6,
      restartAfterEachSwitch: true,
      reopened: "siesta",
      otherConversation: "native",
      calls,
      receipts,
    };
    if (process.argv[2]) await writeFile(process.argv[2], `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report));
  } finally {
    release?.();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(root, { recursive: true, force: true });
  }
}
