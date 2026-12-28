// End-to-end check of the agents' memory (phase 01 of the memoria-infinita evolution) in the real
// built Bastion app.
//
//   bun run test:memory-e2e          (builds, then runs this script)
//
// It launches out/main through Electron with a fresh userData folder and HOME and the scripted
// stand-in for `codex app-server` (scripts/e2e/fake-codex.cjs with fake-codex-memory.cjs), then
// plays the owner's scenario in the visible UI: the agent Ana reads a document whose codes are
// drawn in each run and enter the conversation only as the output of a command; the document is
// erased; the person asks for one code and Ana finds it with Bastion's memory search; asks what day
// it is; asks for the first request of the day (the timeline); asks Ana to remember a value, which she
// notes in her notebook; the app is closed and opened again, and the first turn starts with the
// notice and the note; another code is found, and the first one again; the profile and the session are turned into what a Bastion without
// memory leaves, and after that "update" the old code is found in the imported conversation,
// through the MCP bridge, and so is a code that only the command had shown before it, which Bastion reads
// from the provider's own session; a value is noted through the bridge too; Ana is deleted, and her record with her.
//
// Every time shown must be the local time of the request it stands for, and what the memory tools
// returned must hold each entry as often as it was said: once, unless it was said again.
//
// The stand-in knows no answer: see fake-codex-memory.cjs. No account, no network beyond the
// loopback, nothing of the person's is read or written.
//
// Needs Playwright, which is not a dependency of the project. Two ways work: a local or global
// install (`npm i -g playwright`) that `npm root -g` finds, or NODE_PATH set to the folder that
// holds `playwright` (needed with Volta, where global packages live elsewhere). On a headless Linux host the script re-runs itself under `xvfb-run`. As
// root, Electron runs as `nobody`. Screenshots go to OPENBOT_E2E_SCREENSHOTS, else
// /tmp/memory-e2e-shots.
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// --- Minimal Playwright surface used here (Playwright is not a project dependency). ---
interface Locator {
  click(options?: { button?: "left" | "right" }): Promise<void>;
  first(): Locator;
  filter(options: { hasText?: string | RegExp }): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): Locator;
  locator(selector: string): Locator;
  innerText(): Promise<string>;
  waitFor(options?: { state?: string; timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
}
interface Page extends Locator {
  evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
  keyboard: {
    type(text: string): Promise<void>;
  };
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}
interface ElectronApplication {
  firstWindow(): Promise<Page>;
  close(): Promise<void>;
  evaluate(fn: (electron: typeof import("electron")) => void): Promise<void>;
  process(): import("node:child_process").ChildProcess;
}
interface ElectronLauncher {
  launch(options: {
    executablePath: string;
    args: string[];
    env: Record<string, string>;
    timeout?: number;
  }): Promise<ElectronApplication>;
}

// The parts of the app's state read through window.openbot for checks.
interface BotView {
  id: string;
  name: string;
}
interface OpenbotWindow {
  openbot: { agent: { listBots(): Promise<BotView[]> } };
}
/** One entry of the conversation, as the window shows it. */
interface Shown {
  kind: "person" | "agent" | "notice";
  text: string;
}

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptsRoot);
const isRoot = process.getuid?.() === 0;
const NOBODY = 65534;

if (process.platform === "linux" && !process.env.DISPLAY && !process.env.OPENBOT_E2E_IN_XVFB) {
  const result = spawnSync(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-ac -screen 0 1440x900x24",
      process.execPath,
      ...process.execArgv,
      fileURLToPath(import.meta.url),
    ],
    { stdio: "inherit", env: { ...process.env, OPENBOT_E2E_IN_XVFB: "1" } },
  );
  if (result.error) {
    process.stderr.write(`Could not start xvfb-run: ${result.error.message}\n`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const electron = loadPlaywright()._electron;
const failures: string[] = [];
const results: string[] = [];

function loadPlaywright(): { _electron: ElectronLauncher } {
  const require = createRequire(import.meta.url);
  try {
    return require("playwright");
  } catch {
    const globalRoot = spawnSync("npm", ["root", "-g"], {
      encoding: "utf8",
    }).stdout?.trim();
    if (globalRoot) {
      try {
        return createRequire(join(globalRoot, "noop.js"))("playwright");
      } catch {
        // Reported below.
      }
    }
  }
  process.stderr.write(
    [
      "Playwright is required and was not found. Two ways work:",
      "- a local or global install (npm i -g playwright) that `npm root -g` finds;",
      "- NODE_PATH set to the folder that holds `playwright` (needed with Volta, where global",
      "  packages live elsewhere, for example in",
      "  ~/.volta/tools/image/packages/playwright/lib/node_modules).",
      "",
    ].join("\n"),
  );
  process.exit(1);
}

function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
  results.push(`ok - ${message}`);
  process.stdout.write(`ok - ${message}\n`);
}

async function waitUntil<T>(
  label: string,
  probe: () => Promise<T | undefined | null | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}${last ? ` (${String(last)})` : ""}`);
}

// --- What nobody could guess: codes drawn in each run, inside a document. ---
function drawCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const letter = () => letters[randomInt(letters.length)];
  return `${letter()}${letter()}${randomInt(100, 1_000)}-${randomInt(10_000, 100_000)}`;
}
const PROTOCOL = drawCode();
const SEAL = drawCode();
/** Asked for only after the "update": until then nobody says it. */
const STAMP = drawCode();
const CLAUSE =
  "As partes ajustam que a entrega ocorre em dias úteis, no endereço indicado, com conferência no ato.";
const documentText = [
  "Contrato de fornecimento de caixas",
  ...Array.from({ length: 12 }, (_, index) => `Cláusula ${index + 1}. ${CLAUSE}`),
  `Protocolo: ${PROTOCOL}`,
  ...Array.from({ length: 12 }, (_, index) => `Cláusula ${index + 13}. ${CLAUSE}`),
  `Lacre: ${SEAL}`,
  ...Array.from({ length: 12 }, (_, index) => `Cláusula ${index + 25}. ${CLAUSE}`),
  `Carimbo: ${STAMP}`,
  ...Array.from({ length: 6 }, (_, index) => `Cláusula ${index + 37}. ${CLAUSE}`),
  "",
].join("\n");

// --- Temporary folders: userData, HOME, the document, the stand-in's log and state. ---
const root = mkdtempSync(join(tmpdir(), "bastion-memory-e2e-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const documentPath = join(home, "contrato.txt");
const codexLog = join(root, "codex.jsonl");
const codexState = join(root, "codex-state.json");
mkdirSync(userData);
mkdirSync(home);
// Skips the provider choice screen: the app's own setup record, Codex chosen.
writeAsApp(
  join(userData, "openbot-setup-v2.json"),
  `${JSON.stringify({ version: 2, preferredProvider: "codex", completedAt: new Date().toISOString() })}\n`,
);
writeAsApp(documentPath, documentText);
writeAsApp(codexLog, "");
writeAsApp(codexState, JSON.stringify({ threads: {} }));
// Codex keeps what a command printed beside its session: the stand-in's model never reads it there.
writeAsApp(`${codexState}.tools`, "{}");
if (isRoot) {
  chmodSync(root, 0o755);
  for (const path of [userData, home]) chownSync(path, NOBODY, NOBODY);
}

const screenshotDir = process.env.OPENBOT_E2E_SCREENSHOTS || join(tmpdir(), "memory-e2e-shots");
mkdirSync(screenshotDir, { recursive: true });

/** Writes a file the app must be able to change: as root here, the app runs as nobody. */
function writeAsApp(path: string, text: string): void {
  writeFileSync(path, text);
  if (isRoot) chownSync(path, NOBODY, NOBODY);
}

function electronExecutable(): string {
  const electronRoot = join(projectRoot, "node_modules", "electron");
  const binary = join(electronRoot, "dist", readFileSync(join(electronRoot, "path.txt"), "utf8"));
  if (!isRoot) return binary;
  // Chromium's renderer does not start as root here: run the app as nobody.
  const wrapper = join(root, "electron-as-nobody.sh");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec setpriv --reuid=${NOBODY} --regid=${NOBODY} --clear-groups -- "${binary}" "$@"\n`,
    { mode: 0o755 },
  );
  return wrapper;
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XAUTHORITY: "",
    NODE_EXTRA_CA_CERTS: "",
    OPENBOT_USER_DATA_DIR: userData,
    OPENBOT_CODEX_PATH: join(scriptsRoot, "e2e", "fake-codex.cjs"),
    OPENBOT_CLAUDE_PATH: join(root, "no-claude-cli"),
    OPENBOT_E2E_CODEX_LOG: codexLog,
    OPENBOT_E2E_CODEX_STATE: codexState,
  });
  const args = [
    projectRoot,
    `--user-data-dir=${userData}`,
    // Nothing leaves this computer: Chromium would fetch its spelling dictionary, for one.
    "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ];
  if (isRoot || process.platform === "linux") args.push("--no-sandbox");
  const app = await electron.launch({
    executablePath: electronExecutable(),
    args,
    env,
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  try {
    await page.getByRole("button", { name: "Open account menu" }).waitFor({ timeout: 30_000 });
  } catch (error) {
    await page
      .screenshot({ path: join(screenshotDir, "launch-failure.png") })
      .catch(() => undefined);
    const text = await page.evaluate(() => document.body.innerText).catch(() => "");
    throw new Error(`The app did not open: ${String(error)}\nOn screen: ${text.slice(0, 600)}`);
  }
  return { app, page };
}

async function closeApp(running: ElectronApplication): Promise<void> {
  const appProcess = running.process();
  await Promise.race([
    running.close().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 10_000)),
  ]);
  if (appProcess.exitCode === null && appProcess.signalCode === null) appProcess.kill("SIGKILL");
}

async function shot(page: Page, name: string): Promise<void> {
  const path = join(screenshotDir, name);
  await waitUntil("the layout to settle", () =>
    page.evaluate(() =>
      document.getAnimations().every((animation) => !(animation instanceof CSSTransition)),
    ),
  );
  await page.screenshot({ path });
  process.stdout.write(`screenshot ${path}\n`);
}

async function listBots(page: Page): Promise<BotView[]> {
  return page.evaluate(() => (window as unknown as OpenbotWindow).openbot.agent.listBots());
}

async function sendMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: /^Message / });
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

/**
 * The conversation as the window shows it, in order. The folded "Thinking" steps are left out: a
 * provider's session does not give them back, so they are gone after a restart, memory or not. So is
 * the greeting of an empty conversation, which is no message.
 */
async function conversation(page: Page): Promise<Shown[]> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        ".conversation-notice, .message-entry[data-message-id]",
      ),
    ].map((entry) => {
      if (entry.matches(".conversation-notice")) {
        return { kind: "notice" as const, text: entry.innerText.trim() };
      }
      const bubble = entry.querySelector<HTMLElement>(".user-bubble, .bot-bubble");
      return {
        kind: entry.matches(".message-entry-user") ? ("person" as const) : ("agent" as const),
        text: (bubble?.innerText ?? "").trim(),
      };
    }),
  );
}

const lines = (shown: Shown[]): string[] => shown.map(({ kind, text }) => `${kind}: ${text}`);

/** Everything the window holds, folded parts included. */
async function wholeWindow(page: Page): Promise<string> {
  return page.evaluate(() => `${document.body.innerText}\n${document.body.textContent}`);
}

/** What was said to and by Ana, and what her command printed, each with the time of its request. */
interface Said {
  who: "person" | "agent" | "tool";
  text: string;
  at: number;
}
const ledger: Said[] = [];

/** Sends a message and gives what the conversation shows from it on, once it was answered. */
async function ask(page: Page, text: string): Promise<Shown[]> {
  const before = await conversation(page);
  const at = Date.now();
  await sendMessage(page, text);
  let shown: Shown[] = [];
  try {
    await waitUntil(
      "the answer",
      async () => {
        shown = await conversation(page);
        return shown.length > before.length && shown.at(-1)?.kind === "agent" && shown.at(-1)?.text;
      },
      30_000,
    );
    // The answer may still be moving, and a warning may follow it.
    await waitUntil("the conversation to settle", async () => {
      const last = JSON.stringify(shown);
      await page.waitForTimeout(700);
      shown = await conversation(page);
      return JSON.stringify(shown) === last;
    });
  } catch (error) {
    throw new Error(`"${text}": ${String(error)}\nOn screen:\n${lines(shown).join("\n")}`);
  }
  const said = shown.slice(before.length);
  const goesOn =
    lines(shown.slice(0, before.length)).join("\n") === lines(before).join("\n") &&
    said[0]?.kind === "person" &&
    said[0]?.text === text;
  check(
    goesOn,
    `the conversation goes on with "${text}"${goesOn ? "" : `\nOn screen:\n${lines(shown).join("\n")}`}`,
  );
  check(
    !holdsHead(await wholeWindow(page)),
    "the clock line, the resume notice and the notebook are nowhere in the window",
  );
  for (const { kind, text } of said) if (kind !== "notice") ledger.push({ who: kind, text, at });
  return said;
}

/** An answer that came from memory: the message, the one mark, the answer, and nothing else. */
function checkLookup(turn: Shown[], expected: RegExp, label: string): void {
  check(
    turn.length === 3 &&
      turn[1].kind === "notice" &&
      turn[1].text === MARK &&
      turn[2].kind === "agent" &&
      expected.test(turn[2].text),
    `${label}\n     ${lines(turn).join("\n     ")}`,
  );
}

/** A value that was noted: the message and the answer, without a mark, and what Bastion answered. */
function checkNoted(turn: Shown[], value: string, label: string): void {
  const answers = codexMessages()
    .slice(logBefore)
    .filter((message) => message.method === "e2e/notebookAnswer")
    .map((message) => message.params?.text ?? "");
  check(
    turn.length === 2 &&
      turn[1].text === `Anotei: ${value}.` &&
      answers.length === 1 &&
      answers[0].startsWith("Noted: n1 decision") &&
      answers[0].includes(`"Lembre que ${value}"`),
    `${label}\n     ${[...lines(turn), ...answers].join("\n     ")}`,
  );
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface CodexMessage {
  method?: string;
  params?: {
    threadId?: string;
    text?: string;
    input?: Array<{ text?: string }>;
    config?: { mcp_servers?: Record<string, unknown> };
  };
}
/**
 * Everything Bastion sent the stand-in: requests, and its answers to tool calls. The stand-in adds
 * an `e2e/memoryAnswer` for each call of a memory tool, and an `e2e/notebookAnswer` for one of a
 * notebook tool, with the text it was given.
 */
function codexMessages(): CodexMessage[] {
  return readFileSync(codexLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CodexMessage);
}

interface CodexState {
  threads: Record<
    string,
    {
      tools: string[];
      turns: Array<{ startedAt: number; items: Array<{ content?: Array<{ text?: string }> }> }>;
    }
  >;
}
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

const two = (value: number): string => String(value).padStart(2, "0");
const dayOf = (time: Date): string =>
  `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
const today = (): string => dayOf(new Date());

/** `2026-12-19 14:23 Sat`, on this computer's clock: how a memory tool shows a time. */
function stampOf(at: number): string {
  const time = new Date(at);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(time);
  return `${dayOf(time)} ${two(time.getHours())}:${two(time.getMinutes())} ${weekday}`;
}
/** What may be shown for a request made at that time: its minute, or the next one. */
const stampsOf = (at: number): string[] => [stampOf(at), stampOf(at + 60_000)];
/** The same for any of these, as a part of a pattern. */
const stampPattern = (said: Said[]): string =>
  `(?:${[...new Set(said.flatMap(({ at }) => stampsOf(at)))].join("|")})`;

/**
 * What Bastion's memory returned for the last question, asked once: every entry is something that
 * was said (or the document), as often as it was said, at the time it was said. `present` must be
 * there, so an answer without the old messages does not pass for one without repeats.
 */
function checkReturned(logBefore: number, present: string[], label: string): void {
  const answers = codexMessages()
    .slice(logBefore)
    .filter((message) => message.method === "e2e/memoryAnswer");
  const text = answers.map((message) => message.params?.text ?? "").join("\n");
  const entries = [...text.matchAll(/^#\d+ \[([^\]]+)\] ([^:]+): (.*)$/gm)].map(
    ([, stamp, who, excerpt]) => ({ stamp, who: /^tool\b/.test(who) ? "tool" : who, excerpt }),
  );
  const wrong = entries.flatMap((entry) => {
    const same = (other: { who: string }, words: string) =>
      other.who === entry.who && (entry.who === "tool" || words === entry.excerpt);
    const said = ledger.filter((one) => same(one, one.text));
    const times = entries.filter((other) => same(other, other.excerpt)).length;
    const problems: string[] = [];
    if (times !== said.length) problems.push(`returned ${times}x, said ${said.length}x`);
    if (said.length && !said.some(({ at }) => stampsOf(at).includes(entry.stamp))) {
      problems.push(`said at ${said.map(({ at }) => stampOf(at)).join(", ")}`);
    }
    return problems.length ? [`[${entry.stamp}] ${entry.who}: ${problems.join("; ")}`] : [];
  });
  const missing = present.filter((words) => !entries.some(({ excerpt }) => excerpt === words));
  check(
    answers.length === 1 && !wrong.length && !missing.length,
    `${label}${
      answers.length === 1 && !wrong.length && !missing.length
        ? ` (${entries.length} entries)`
        : `\nCalls: ${answers.length}\nWrong:\n${wrong.join("\n")}\nMissing:\n${missing.join("\n")}\nReturned:\n${text}`
    }`,
  );
}

/** A run that crosses midnight would ask about two days: it waits for the new one instead. */
async function avoidMidnight(): Promise<void> {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const left = midnight - now.getTime();
  if (left > 4 * 60_000) return;
  process.stdout.write("Waiting for midnight to pass.\n");
  await new Promise((resolve) => setTimeout(resolve, left + 1_000));
}

/** The commands the agent ran, all sessions together, as the stand-in keeps them beside its state. */
function checkReadOnce(label: string): void {
  const kept = readJson<Record<string, Array<{ command?: string }>>>(`${codexState}.tools`);
  const ran = Object.values(kept)
    .flat()
    .map(({ command }) => command);
  check(
    ran.length === 1 && ran[0] === "cat ~/contrato.txt",
    `${label}: the document was read once, and no other command was run (${ran.join(" | ")})`,
  );
}

function anaRow(page: Page): Locator {
  return page
    .getByRole("navigation", { name: "Bot list" })
    .locator("button.bot-row")
    .filter({ hasText: "Ana" })
    .first();
}

async function openAna(page: Page): Promise<void> {
  await anaRow(page).click();
  await page.getByRole("textbox", { name: /^Message / }).waitFor();
}

/** The conversation comes to show exactly this, and stays so: nothing missing, no card added. */
async function checkConversation(page: Page, expected: Shown[], label: string): Promise<void> {
  const wanted = lines(expected).join("\n");
  let shown = "";
  const same = async () => {
    shown = lines(await conversation(page)).join("\n");
    return shown === wanted;
  };
  await waitUntil("the conversation", same, 20_000).catch(() => undefined);
  await page.waitForTimeout(1_500);
  check(
    await same(),
    `${label}${shown === wanted ? "" : `\nExpected:\n${wanted}\nOn screen:\n${shown}`}`,
  );
}

/**
 * With the app closed, turns the profile and the stand-in's session into what a Bastion without
 * memory leaves: no record, no mark of which sessions have memory or notebook tools, a session started without
 * them, and turns sent without the clock line and the blocks after it.
 *
 * The run takes seconds, so the time of the update would pass for the time of the conversation. The
 * conversation is therefore put UPDATE_GAP_MS earlier, wherever Bastion and the session dated it.
 */
function leaveAsMainWould(): void {
  rmSync(join(userData, "memory"), { recursive: true });
  rmSync(join(userData, "memory.json"));
  const botsPath = join(userData, "bots.json");
  const stored = readJson<{
    bots: Array<{ memoryToolThreads?: string[]; notebookToolThreads?: string[] }>;
  }>(botsPath);
  check(
    stored.bots[0].memoryToolThreads?.length === 1 &&
      stored.bots[0].notebookToolThreads?.length === 1,
    "f: Bastion had noted the session's tools",
  );
  for (const bot of stored.bots) {
    delete bot.memoryToolThreads;
    delete bot.notebookToolThreads;
  }
  writeAsApp(botsPath, JSON.stringify(stored));
  // The list of the files' versions names the memory folder's too.
  const profilePath = join(userData, "profile.json");
  const profile = readJson<{ stores: Record<string, number> }>(profilePath);
  delete profile.stores["memory.json"];
  writeAsApp(profilePath, JSON.stringify(profile));
  const state = readJson<CodexState>(codexState);
  for (const thread of Object.values(state.threads)) {
    thread.tools = thread.tools.filter((tool) => !BASTION_TOOL.test(tool));
    for (const part of thread.turns.flatMap((turn) =>
      turn.items.flatMap((item) => item.content ?? []),
    )) {
      part.text = part.text?.replace(TURN_HEAD, "");
    }
    for (const turn of thread.turns) turn.startedAt -= UPDATE_GAP_MS / 1_000;
  }
  writeAsApp(codexState, JSON.stringify(state));
  const earlier = (key: string, value: unknown): unknown =>
    (key === "createdAt" || key === "loggedAt") && typeof value === "string"
      ? new Date(Date.parse(value) - UPDATE_GAP_MS).toISOString()
      : value;
  for (const name of ["conversation-log.json", "mailbox.json"]) {
    const path = join(userData, name);
    const moved = JSON.stringify(JSON.parse(readFileSync(path, "utf8"), earlier));
    check(moved !== JSON.stringify(readJson(path)), `f: the times in ${name} are earlier`);
    writeAsApp(path, moved);
  }
  for (const said of ledger) said.at -= UPDATE_GAP_MS;
}

const MARK = "Consulted memory";
/** The clock line and the blocks after it, as src/backend/memory/turn-head.ts composes them. */
const TURN_HEAD =
  /^\[Bastion clock\][^\n]*\n+(?:\[Bastion ([^\]\n]+)\][^\n]*\n[\s\S]*?\n\[end of Bastion \1\]\n\n)*/;
const NOTICE_PREFIX = "[Bastion resume notice]";
const NOTEBOOK_PREFIX = "[Bastion notebook]";
/** The memory and the notebook tools, as a session's list names them. */
const BASTION_TOOL = /^bastion_(?:memory|notebook)\b/;
/** Whether a text shows any of what Bastion puts before a message for the agent alone. */
const holdsHead = (text: string): boolean =>
  text.includes("[Bastion clock]") ||
  text.includes(NOTICE_PREFIX) ||
  text.includes("[Bastion notebook") ||
  text.includes("[Bastion commitments]");
const READ = "Leia o documento ~/contrato.txt";
const ASK_PROTOCOL = "Qual era o protocolo daquele documento?";
const ASK_DAY = "Que dia é hoje?";
const ASK_FIRST = "Qual foi a primeira coisa que eu te pedi hoje?";
const CEILING = "o teto do contrato é R$ 35 mil";
const REMEMBER = `Lembre que ${CEILING}`;
const REMEMBER_AFTER_UPDATE = "Lembre que o prazo do contrato é sexta";
const ASK_SEAL = "E qual era o lacre?";
const ASK_AFTER_RESTART = "Depois de reiniciar: qual era o protocolo?";
const ASK_AFTER_UPDATE = "Bastion atualizado. Qual era o protocolo mesmo?";
const ASK_STAMP = "E qual era o carimbo?";
const UPDATE_GAP_MS = 10 * 60_000;
/** Where the log stood before the last question: what follows is that question's. */
let logBefore = 0;
let app: ElectronApplication | null = null;

try {
  await avoidMidnight();
  let launched = await launch();
  app = launched.app;
  let page = launched.page;

  // --- a: a new agent on Codex reads a document with one of its own tools. ---
  await page.getByRole("option", { name: "Create new agent" }).click();
  const creation = page.getByRole("article", { name: "Create agent" });
  await creation.getByRole("button", { name: /^Onboarding model/ }).click();
  await page
    .getByRole("dialog", { name: "Choose agent model" })
    .getByRole("option", { name: /Luna/ })
    .click();
  await creation.getByLabel("New agent name").fill("Ana");
  await creation.getByLabel("What it's for").fill("Contratos");
  await creation.getByRole("button", { name: "Continue" }).click();
  await creation.getByRole("button", { name: "Write it myself" }).click();
  await creation.getByRole("button", { name: "Save" }).click();
  await creation.waitFor({ state: "detached" });
  const ana = await waitUntil("the agent Ana", async () => {
    const bots = await listBots(page);
    return bots.length === 1 && bots[0].name === "Ana" ? bots[0] : undefined;
  });
  const memoryFolder = join(userData, "memory", ana.id);
  const registro = join(memoryFolder, "registro.sqlite");

  const read = await ask(page, READ);
  check(
    read.length === 2 && read[1].text.startsWith("Li o documento"),
    "a: the agent read the document",
  );
  const [reading] = ledger;
  ledger.push({ ...reading, who: "tool", text: documentText });
  // The document is gone: from here on its codes are only where Bastion kept them.
  rmSync(documentPath);
  const outside = [
    await wholeWindow(page),
    readFileSync(codexState, "utf8"),
    readFileSync(codexLog, "utf8"),
  ].join("\n");
  check(
    [PROTOCOL, SEAL, STAMP].every((code) => !outside.includes(code)),
    "a: the codes are not in the window, in the stand-in's session or in what Bastion sent it",
  );
  await shot(page, "01-documento-lido.png");

  // --- b: the code that only the tool returned, found by Bastion's search. ---
  logBefore = codexMessages().length;
  checkLookup(
    await ask(page, ASK_PROTOCOL),
    new RegExp(
      `^O protocolo é ${PROTOCOL}\\. Registrado em ${stampPattern([reading])}, origem: tool .+ result\\.$`,
    ),
    `b: the answer shows ${PROTOCOL}, the time it was read (${stampOf(reading.at)}) and its origin, a tool result, under "${MARK}"`,
  );
  const protocolAnswer = ledger.at(-1)?.text ?? "";
  checkReturned(logBefore, [ASK_PROTOCOL], "b: the search returned each entry once, at its time");
  check(
    codexMessages().some(
      (message) => !message.method && JSON.stringify(message).includes(PROTOCOL),
    ),
    "b: the code came in Bastion's answer to the search",
  );
  await shot(page, "02-protocolo-encontrado.png");

  // --- h: the record is in the profile. ---
  check(
    existsSync(registro) && statSync(registro).size > 0,
    "h: memory/<agent>/registro.sqlite is in the profile",
  );

  // --- c: the date, from the clock line. ---
  const day = await ask(page, ASK_DAY);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(new Date());
  check(
    day.length === 2 && day[1].text === `Hoje é ${today()} (${weekday}).`,
    `c: the answer shows today's date, and no lookup (${day.at(-1)?.text})`,
  );
  await shot(page, "03-que-dia-e-hoje.png");

  // --- d: the timeline. ---
  logBefore = codexMessages().length;
  checkLookup(
    await ask(page, ASK_FIRST),
    new RegExp(`^O primeiro pedido, em ${stampPattern([reading])}, foi: ${escaped(READ)}$`),
    `d: the timeline gives the first request and its time (${stampOf(reading.at)}), under "${MARK}"`,
  );
  checkReturned(
    logBefore,
    [READ, ASK_PROTOCOL, ASK_DAY, ASK_FIRST],
    "d: the timeline returned each request once, at its time",
  );
  await shot(page, "04-linha-do-tempo.png");

  // --- n: a value the person asks to remember. ---
  logBefore = codexMessages().length;
  checkNoted(await ask(page, REMEMBER), CEILING, "n: the value is noted with the person's words");
  await shot(page, "05-anotado.png");

  // --- e: closed and opened on the same profile. ---
  const beforeRestart = await conversation(page);
  await closeApp(app);
  app = null;
  launched = await launch();
  app = launched.app;
  page = launched.page;
  await openAna(page);
  await checkConversation(
    page,
    beforeRestart,
    `e: after the restart the conversation is as it was, each "${MARK}" in its place`,
  );
  check(
    !holdsHead(await wholeWindow(page)),
    "e: neither the clock line nor a block is shown in the conversation read back",
  );
  await shot(page, "06-apos-reinicio.png");
  check(!beforeRestart.some(({ text }) => text.includes(SEAL)), "e: the seal was never said");
  logBefore = codexMessages().length;
  checkLookup(
    await ask(page, ASK_SEAL),
    new RegExp(
      `^O lacre é ${SEAL}\\. Registrado em ${stampPattern([reading])}, origem: tool .+ result\\.$`,
    ),
    `e: another code of the document, ${SEAL}, is found after the restart, with the time it was read (${stampOf(reading.at)})`,
  );
  checkReturned(logBefore, [ASK_SEAL], "e: the search returned each entry once, at its time");
  const sentAfterRestart = codexMessages()
    .slice(logBefore)
    .find((message) => message.method === "turn/start");
  check(
    JSON.stringify(sentAfterRestart).includes(NOTICE_PREFIX),
    "e: the first turn after the restart started with the resume notice",
  );
  const head = (sentAfterRestart?.params?.input ?? []).map(({ text = "" }) => text).join("\n");
  const notebook = head.slice(head.indexOf(`\n${NOTEBOOK_PREFIX}`));
  check(
    notebook.startsWith(`\n${NOTEBOOK_PREFIX}`) &&
      notebook.includes(`: ${CEILING}. Source: person, `) &&
      notebook.includes(`"${REMEMBER}"`),
    "e: the notebook follows it, with the value and the person's words",
  );
  await shot(page, "07-lacre-encontrado.png");
  // The seal is in nothing said before the restart. The protocol is: a question and an answer that
  // Bastion has read back from the session since.
  logBefore = codexMessages().length;
  const answered = ledger.filter(({ who, text }) => who === "agent" && text === protocolAnswer);
  checkLookup(
    await ask(page, ASK_AFTER_RESTART),
    new RegExp(
      `^O protocolo é ${PROTOCOL}\\. Registrado em (?:${stampPattern([reading])}, origem: tool .+ result|${stampPattern(answered)}, origem: agent)\\.$`,
    ),
    `e: ${PROTOCOL} is found again after the restart, with the time of its origin`,
  );
  checkReturned(
    logBefore,
    [ASK_PROTOCOL, protocolAnswer, ASK_AFTER_RESTART],
    "e: what was said before the restart is returned once, at its time",
  );

  checkReadOnce("e: after the restart");

  // --- f: the day of the update. ---
  const beforeUpdate = await conversation(page);
  await closeApp(app);
  app = null;
  leaveAsMainWould();
  check(
    !existsSync(join(userData, "memory")) && !existsSync(join(userData, "memory.json")),
    "f: the profile holds no memory, as before the update",
  );
  logBefore = codexMessages().length;
  launched = await launch();
  app = launched.app;
  page = launched.page;
  await openAna(page);
  // Bastion brings the old conversation into the new record twice over: from its own files, and from
  // what the session gives back. This shows that it is there, not which of the two brought it.
  // The lookups were in the record that is gone: a Bastion without memory never showed any.
  await checkConversation(
    page,
    beforeUpdate.filter(({ kind }) => kind !== "notice"),
    "f: after the update the old conversation is as it was, without a warning",
  );
  await shot(page, "08-apos-atualizacao.png");
  // The command's output was in the record that is gone, and a Bastion without memory kept none. The
  // new one reads it from the provider's session, in the background: the mark of that is its last write.
  const recordHolds = (text: string) =>
    [registro, `${registro}-wal`].some(
      (path) => existsSync(path) && readFileSync(path).includes(text),
    );
  await waitUntil("the old tool results", async () => recordHolds("tools_recovered:codex:"));
  const saidBefore = ledger.filter(({ who, text }) => who === "agent" && text.includes(PROTOCOL));
  checkLookup(
    await ask(page, ASK_AFTER_UPDATE),
    new RegExp(
      `^O protocolo é ${PROTOCOL}\\. Registrado em (?:${stampPattern([reading])}, origem: tool .+ result|${stampPattern(saidBefore)}, origem: agent)\\.$`,
    ),
    `f: the old code is found in what is from before the update, with its time (${stampOf(saidBefore[0].at)}, not that of the update), under "${MARK}", without a warning`,
  );
  checkReturned(
    logBefore,
    [ASK_PROTOCOL, protocolAnswer, ASK_AFTER_RESTART, ASK_AFTER_UPDATE],
    "f: what was said before the update is returned once, at its original time",
  );
  const [session] = Object.values(readJson<CodexState>(codexState).threads);
  const resumed = codexMessages()
    .slice(logBefore)
    .filter((message) => message.method === "thread/resume");
  check(
    !session.tools.some((tool) => BASTION_TOOL.test(tool)) &&
      resumed.length > 0 &&
      resumed.every(({ params }) =>
        ["bastion_memory", "bastion_notebook"].every((name) => params?.config?.mcp_servers?.[name]),
      ),
    "f: the session has no memory or notebook tools of its own; Bastion gave it both at the resume",
  );
  // What nobody ever said: only the command had shown it, before the update.
  check(
    !lines(await conversation(page))
      .join("\n")
      .includes(STAMP) && !readFileSync(codexState, "utf8").includes(STAMP),
    "f: the stamp was never said, nor is it in what the stand-in reads",
  );
  logBefore = codexMessages().length;
  checkLookup(
    await ask(page, ASK_STAMP),
    new RegExp(
      `^O carimbo é ${STAMP}\\. Registrado em ${stampPattern([reading])}, origem: tool .+ result\\.$`,
    ),
    `f: a code that only a command had shown before the update, ${STAMP}, is found, with the time it was shown (${stampOf(reading.at)})`,
  );
  checkReturned(logBefore, [ASK_STAMP], "f: the search returned the old result once, at its time");
  await shot(page, "12-carimbo-apos-atualizacao.png");
  logBefore = codexMessages().length;
  checkNoted(
    await ask(page, REMEMBER_AFTER_UPDATE),
    REMEMBER_AFTER_UPDATE.slice("Lembre que ".length),
    "f: a value is noted through the bridge",
  );
  check(
    !codexMessages()
      .slice(logBefore)
      .some((message) => message.method === "thread/start"),
    "f: the session was not replaced",
  );
  checkReadOnce("f: after the update");
  check(existsSync(registro) && statSync(registro).size > 0, "f: the agent has a record again");
  await shot(page, "09-protocolo-apos-atualizacao.png");

  // --- g: deleting the agent deletes its record. ---
  await anaRow(page).click({ button: "right" });
  await page
    .getByRole("menu", { name: "Agent actions" })
    .getByRole("menuitem", { name: "Delete agent" })
    .click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  check((await dialog.innerText()).includes("Delete Ana?"), "g: deleting asks for confirmation");
  await shot(page, "10-confirmar-exclusao.png");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await waitUntil("the agent to be gone", async () => (await listBots(page)).length === 0);
  await waitUntil("the agent's memory to be removed", async () => !existsSync(memoryFolder));
  check(true, "g: the agent is gone, and its folder under memory/ with it");
  await shot(page, "11-agente-apagado.png");
} catch (error) {
  failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  if (app) {
    const page = await app.firstWindow().catch(() => undefined);
    if (failures.length) {
      await page?.screenshot({ path: join(screenshotDir, "failure.png") }).catch(() => undefined);
    }
    await closeApp(app);
  }
}

if (failures.length) {
  process.stderr.write(`\n${failures.join("\n")}\n`);
  process.stderr.write(`Temporary files kept in ${root}\n`);
  process.exit(1);
}
process.stdout.write(
  `\n${results.length} checks passed. Screenshots in ${screenshotDir}: ${readdirSync(screenshotDir)
    .filter((name) => /^\d\d-.*\.png$/.test(name))
    .join(", ")}\n`,
);
rmSync(root, { recursive: true, force: true });
