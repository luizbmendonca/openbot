// Node 22.12+. Run "seed" on one package and "reopen" on its successor with the same test profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  assertMarkerRecovery,
  assertRecoveryCitations,
  seedMessages,
  verifySeedSources,
} from "./recovery-citations.mjs";

const [phase, executable, profileArg, version] = process.argv.slice(2);
if (
  !["inspect", "feed", "seed", "reopen", "signed-feed"].includes(phase) ||
  !executable ||
  !profileArg ||
  !version
)
  throw Error(
    "Use node scripts/pilot/installed-desktop.mjs <inspect|feed|seed|reopen> <executable> <test-profile> <expected-version>.",
  );

const endpoint = new URL(process.env.OPENBOT_PILOT_OLLAMA_ENDPOINT ?? "http://127.0.0.1:11434/v1");
assert(
  ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname) &&
    ["http:", "https:"].includes(endpoint.protocol) &&
    !endpoint.username &&
    !endpoint.password,
  "Select a loopback Ollama endpoint.",
);
const model = process.env.OPENBOT_PILOT_OLLAMA_MODEL ?? "qwen3:8b";
await mkdir(resolve(profileArg), { recursive: true, mode: 0o700 });
assert(
  !(await lstat(resolve(profileArg))).isSymbolicLink(),
  "The profile cannot be a symbolic link.",
);
const profile = await realpath(resolve(profileArg));
const executableName = basename(executable, ".exe");
const productName =
  executableName === "bastion"
    ? "Bastion"
    : executableName === "openbot-operador"
      ? "OpenBot Operador"
      : executableName;
assert(["Bastion", "OpenBot Operador"].includes(productName));
const [updateCase, fixtureDir, fixturePort] = process.argv.slice(6);
if (phase === "signed-feed") {
  const root = await realpath(fixtureDir);
  assert.equal(process.platform, "darwin");
  assert.equal(profile, join(root, "home/Library/Application Support/OpenBot Operador"));
  const installed = join(root, "previous");
  const [bundle] = (await readdir(installed)).filter((item) => item.endsWith(".app"));
  assert(bundle === "Bastion.app" || bundle === "OpenBot Operador.app");
  assert.equal(
    await realpath(executable),
    join(installed, bundle, "Contents/MacOS", executableName),
  );
  assert(["bad-hash", "other-signer", "accepted", "reopened"].includes(updateCase));
  const config = await readFile(join(executable, "../../Resources/app-update.yml"), "utf8");
  assert(
    Number.isInteger(Number(fixturePort)) &&
      Number(fixturePort) > 0 &&
      Number(fixturePort) <= 65535,
  );
  assert(config.split("\n").includes(`url: http://127.0.0.1:${fixturePort}/`));
}
const marker = join(profile, "openbot-installed-desktop-pilot.json");
let state;
if ((await readdir(profile)).length === 0) {
  assert(phase !== "reopen", "Seed a new pilot profile first.");
  state = { format: "openbot-installed-desktop-pilot/1", profile };
  await writeFile(marker, JSON.stringify(state), { flag: "wx", mode: 0o600 });
} else {
  assert(
    (await lstat(marker).catch(() => null))?.isFile(),
    "Choose an empty directory or a profile created by this pilot.",
  );
  state = JSON.parse(await readFile(marker, "utf8"));
  assert(
    state.format === "openbot-installed-desktop-pilot/1" && state.profile === profile,
    "Invalid pilot profile.",
  );
}
if (phase === "seed")
  assert(
    !state.seedStarted,
    "A seed already started here. Use reopen after success or choose a fresh profile.",
  );
if (phase === "reopen")
  assert(state.ids?.length === 4 && state.bot, "The pilot has no completed seed.");

const save = async () => {
  await writeFile(marker + ".tmp", JSON.stringify(state), { mode: 0o600 });
  await rename(marker + ".tmp", marker);
};
const endpointFile = join(profile, "DevToolsActivePort");
// Keep Electron's instance lock intact. Refuse to attach to an already running desktop.
const existing = await readFile(endpointFile, "utf8").catch(() => "");
if (existing) {
  const port = Number(existing.split("\n")[0]);
  if (Number.isInteger(port) && port > 0 && port <= 65535) {
    const active = await fetch("http://127.0.0.1:" + port + "/json/version", {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    assert(!active?.ok, "Close the application using this pilot profile first.");
  }
}
await rm(endpointFile, { force: true });
const child = spawn(
  resolve(executable),
  [
    "--user-data-dir=" + profile,
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
  ],
  {
    stdio: ["ignore", phase === "signed-feed" ? "pipe" : "ignore", "pipe"],
    env: {
      ...process.env,
      OPENBOT_CODEX_PATH: join(profile, "missing-codex"),
      OPENBOT_CLAUDE_PATH: join(profile, "missing-claude"),
    },
  },
);
let diagnostics = "";
let digestRejected = false;
let signatureRejected = false;
function collectUpdateDiagnostic(data) {
  digestRejected ||= /sha512 checksum mismatch|ERR_CHECKSUM_MISMATCH/i.test(data.toString());
  signatureRejected ||=
    /code failed to satisfy specified code requirement|SQRLCodeSignatureErrorDomain/i.test(
      data.toString(),
    );
}
if (phase === "signed-feed") child.stdout.on("data", collectUpdateDiagnostic);
child.stderr.on("data", (data) => {
  if (phase === "signed-feed") collectUpdateDiagnostic(data);
  diagnostics = (diagnostics + data).slice(-1200);
});
const closed = new Promise((resolve) => child.once("close", resolve));
let startError;
child.once("error", (error) => {
  startError = error;
});
let socket;

async function until(read, label, ms = 60000, interval = 200) {
  const end = Date.now() + ms;
  do {
    if (startError) throw startError;
    if (child.exitCode !== null || child.signalCode) throw Error("Desktop exited: " + diagnostics);
    const value = await read();
    if (value) return value;
    await delay(interval);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + label + ". " + diagnostics);
}

try {
  const page = await until(
    async () => {
      try {
        const port = Number((await readFile(endpointFile, "utf8")).split("\n")[0]);
        const pages = await (
          await fetch("http://127.0.0.1:" + port + "/json/list", {
            signal: AbortSignal.timeout(1000),
          })
        ).json();
        return pages.find((p) => p.type === "page" && p.url === "openbot-app://app/index.html");
      } catch {
        return null;
      }
    },
    "the installed app",
    120000,
  );
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, "open");
  let sequence = 0;
  // Operations are serial, with exactly one pending DevTools request.
  async function evaluate(expression) {
    const id = ++sequence;
    const signal = AbortSignal.timeout(60000);
    const received = once(socket, "message", { signal });
    socket.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
    let [event] = await received;
    let message = JSON.parse(event.data);
    while (message.id !== id) {
      [event] = await once(socket, "message", { signal });
      message = JSON.parse(event.data);
    }
    if (message.error || message.result?.exceptionDetails)
      throw Error(JSON.stringify(message.error ?? message.result.exceptionDetails));
    return message.result.result.value;
  }
  const api = (method, ...args) =>
    evaluate(
      "window.openbot." + method + "(" + args.map((arg) => JSON.stringify(arg)).join(",") + ")",
    );
  await until(
    () =>
      evaluate(
        'Boolean(document.body?.innerText?.includes("Choose your provider") || document.querySelector(\'button[aria-label="Open account menu"]\'))',
      ),
    "the rendered window",
  );
  const info = await api("getAppInfo");
  const hasSelector = await evaluate(
    'typeof window.openbot.agent.setMemoryStrategy === "function"',
  );
  assert.equal(info.name, productName);
  assert.equal(info.version, version);
  if (phase === "signed-feed") {
    const key = "openbot-signed-update-marker";
    if (updateCase === "reopened") {
      assert.equal(await evaluate(`localStorage.getItem("${key}")`), "preserved");
    } else {
      await evaluate(`localStorage.setItem("${key}", "preserved");
        window.pilotUpdatePhases = [];
        window.openbot.update.onEvent(s => window.pilotUpdatePhases.push(s.phase)); true`);
      assert.equal((await api("update.check")).phase, "available");
      await api("update.download");
      const expected = updateCase === "accepted" ? "ready" : "error";
      await until(async () => (await api("update.getStatus")).phase === expected, expected);
      const phases = await evaluate("window.pilotUpdatePhases");
      if (updateCase !== "accepted") {
        assert(
          !phases.includes("ready"),
          "The installation action appeared before signature verification.",
        );
        assert(
          updateCase === "bad-hash" ? digestRejected : signatureRejected,
          "Expected the native integrity diagnostic.",
        );
      }
    }
    console.log("Signed feed", updateCase, "passed on", info.version);
  }
  if (process.env.OPENBOT_PILOT_MANUAL_WINDOWS_UPDATE === "1") {
    assert.equal(info.platform, "win32");
    assert.equal(info.installation.updateChannel, "disabled");
    const status = await api("update.check");
    assert.equal(status.phase, "unsupported");
    assert.match(status.message, /Windows installer/i);
    assert.equal((await api("update.download")).phase, "unsupported");
    await assert.rejects(api("update.install"), /not ready/i);
    console.log("Unsigned NSIS confirmed manual-only updates.");
  }
  console.log(
    "Installation",
    JSON.stringify(info),
    await evaluate("document.body.innerText.slice(0,90)"),
  );
  if (info.installation) assert.equal(await realpath(info.installation.profile), profile);
  if (phase === "feed") console.log("Update check", JSON.stringify(await api("update.check")));
  async function send(text) {
    const receipt = await api("agent.sendMessage", { botId: state.bot, text });
    const id = receipt.deliveries[0].id;
    const delivery = await until(
      async () => {
        const queue = await api("agent.listQueue", state.bot);
        const item = queue.deliveries.find((row) => row.id === id);
        if (item && ["failed", "interrupted", "cancelled"].includes(item.status))
          throw Error("Turn " + id + ": " + (item.error ?? item.status));
        return item?.status === "completed" && item;
      },
      "a model response",
      300000,
      500,
    );
    const { messages } = await api("agent.readConversation", state.bot);
    const reply = messages.find(
      (m) => m.author === "assistant" && m.turnId === delivery.turnId,
    )?.text;
    assert(reply, "Missing assistant reply for " + id);
    console.log("Turn", JSON.stringify({ id, text, reply }));
    return { id, reply };
  }
  if (phase === "seed") {
    state.seedStarted = true;
    await save();
    await api("agent.configureProvider", {
      provider: "ollama",
      model,
      endpoint: endpoint.href,
      allowFileTool: false,
    });
    await api("saveSetup", { preferredProvider: "ollama" });
    state.bot = (await api("agent.createBot")).id;
    state.hasSelectorAtSeed = hasSelector;
    if (hasSelector) {
      assert.equal((await api("agent.readMemoryStrategy", state.bot)).selected, "native");
      assert.equal(
        (await api("agent.setMemoryStrategy", state.bot, "openbot")).effective,
        "openbot",
      );
    } else {
      await api("agent.changeTaskMemory", state.bot, { action: "toggle", enabled: true });
    }
    state.ids = [];
    for (const text of seedMessages) {
      const { id, reply } = await send(text);
      if (!state.ids.length) assertMarkerRecovery(reply, id);
      state.ids.push(id);
      await save();
    }
  }
  if (phase === "reopen") {
    if (hasSelector) {
      const before = await api("agent.readMemoryStrategy", state.bot);
      if (state.hasSelectorAtSeed) assert.equal(before.effective, "openbot");
      else {
        // The 0.2.2 JSON profile cannot prove who chose its legacy default.
        assert.equal(before.selected, "native");
        assert.equal(
          (await api("agent.setMemoryStrategy", state.bot, "openbot")).effective,
          "openbot",
        );
        console.log("Selected OpenBot explicitly after the legacy profile opened in Native.");
      }
    }
    if (info.installation) {
      function installationDetails() {
        const menu = document.querySelector('button[aria-label="Open account menu"]');
        if (!menu) return null;
        menu.click();
        const details = [...document.querySelectorAll("details")].find(
          (element) => element.querySelector("summary")?.textContent === "Installation details",
        );
        if (!details) throw Error("Installation details missing from the account menu.");
        details.querySelector("summary").click();
        const text = details.innerText;
        menu.click();
        return text;
      }
      const visible = await until(
        () => evaluate("(" + installationDetails.toString() + ")()"),
        "the installation details in the account menu",
      );
      for (const value of [
        info.version,
        info.installation.profile,
        info.installation.updateChannel,
        info.installation.repository,
        info.installation.architecture,
        info.installation.revision,
      ]) {
        if (value) assert(visible.includes(value), "Missing installation detail: " + value);
      }
      console.log("Visible installation details", visible);
    }
    const { messages } = await api("agent.readConversation", state.bot);
    const sources = verifySeedSources(messages, state.ids);
    const failures = [];
    try {
      const { reply } = await send("Qual foi o marcador?");
      assertMarkerRecovery(reply, sources.marker);
      console.log("B02 recovered the marker.");
    } catch (error) {
      failures.push("B02: " + error.message);
    }
    try {
      const { reply } = await send(
        "Qual é o teto vigente, qual o ID exato da mensagem de origem da correção e a compra já foi aprovada?",
      );
      assertRecoveryCitations(reply, sources);
      console.log("M01 recovered the decision and source", sources.correction);
    } catch (error) {
      failures.push("M01: " + error.message);
    }
    assert.equal(failures.length, 0, failures.join("\n"));
  }
} finally {
  socket?.close();
  if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
  const stop = await Promise.race([closed.then(() => true), delay(3000, false, { ref: false })]);
  if (!stop) child.kill("SIGKILL");
}
