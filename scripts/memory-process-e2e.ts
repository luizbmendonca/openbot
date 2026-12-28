// The owner's exercise of phase 03 of the memoria-infinita evolution ("the agent remembers how it did
// it"), played in the real built Bastion app with no account.
//
//   bun run test:memory-process-e2e          (builds, then runs this script)
//
// The steps, in the visible UI, with the agent Ana:
//   A1  the weekly report is asked for, and written from the numbers of a file
//   A2  it is corrected: "faltou a coluna de variação, e ordene por valor"
//   A3  a week later, in a new session: "faça o relatório desta semana". Ana finds the job in her list,
//       and Bastion names it again right before that message
//   A4  and opens it unasked; the report has the column, the order and this week's numbers at once
//   A5  she says which day she follows
//   A6  the same for other people, who may not see values: she runs nothing and asks. The next normal
//       request gets the normal format again
// Each path is played on a profile of its own; OPENBOT_E2E_ONLY plays one of them:
//   labels  A1 to A6, after the upkeep gave the job a name and a group; for the last request the
//           group has two jobs, opened together
//   off     A1 to A6 with the upkeep switched off before the first request: the job has no name
//   failed  a request that has nothing to do with the job opens nothing, and one that only looks like
//           it does not follow it; a job that failed is listed as not finished and is not followed
//   roads   the same request after a compaction in one session, after a switch to Claude, and after a
//           value in the job was replaced in the notebook
//   old     a Codex session from before the memory tools, where they come through the MCP bridge
//
// The providers are the scripted stand-ins scripts/e2e/fake-codex.cjs (with fake-codex-memory.cjs)
// and scripts/e2e/fake-claude.cjs. What they do with a job, they do because Bastion's list, its
// guidance or the person's words in the memory say so: see `jobAnswer` there. They use the
// block that names the job right before a message only where the list was not given to them, which is
// after an interruption in the same session: there Bastion only counts the jobs. This script reads it in what they were sent, before
// each request that asks for the report again, and checks that it is not there before a request that
// asks for other work, nor before a thank-you. The shops' numbers and
// the files' names are drawn in each run. The checks are on the report on the disk, on the window
// and on Ana's record (read from a copy); an observer in the page watches that no text of Bastion's
// for the agent shows at any time.
//
// The clock: after each launch the main process gets a `Date` that adds an offset to the time.
// Upkeep looks for idle agents every 30 seconds of real time, so `labels` waits for it twice, and
// `off` waits a look out, to see that it asks for nothing.
//
// Needs Playwright, as scripts/memory-e2e.ts does, and runs itself again under `xvfb-run` on a Linux
// host without a display. Screenshots go to OPENBOT_E2E_SCREENSHOTS, else /tmp/memory-process-e2e-shots.
// OPENBOT_E2E_APP names another folder with a built app, to see this script fail on a changed one.
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import {
  chmodSync,
  chownSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  count(): Promise<number>;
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
  evaluate<A = undefined>(
    fn: (electron: typeof import("electron"), arg: A) => void,
    arg?: A,
  ): Promise<void>;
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

/** One entry of the conversation, as the window shows it. */
interface Shown {
  kind: "person" | "agent" | "notice";
  text: string;
}

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptsRoot);
const isRoot = process.getuid?.() === 0;
const NOBODY = 65534;
/** The folder of the built app that is launched. */
const appRoot = process.env.OPENBOT_E2E_APP || projectRoot;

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
/** The app that is open, closed at the end whatever happened. */
const opened: { app: ElectronApplication | null } = { app: null };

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

const PATHS = ["labels", "off", "failed", "roads", "old"] as const;
type PathName = (typeof PATHS)[number];

/** What each path starts from: temporary folders, and the names drawn for it. */
interface Profile {
  name: PathName;
  root: string;
  userData: string;
  home: string;
  /** What Bastion sent the stand-ins and what its tools returned them, both providers in order. */
  log: string;
  control: string;
  codexState: string;
  claudeState: string;
  /** The files with the week's numbers and with the report, as the person and Ana name them. */
  source: string;
  report: string;
}

function createProfile(name: PathName): Profile {
  const root = mkdtempSync(join(tmpdir(), `bastion-memory-process-${name}-`));
  const home = join(root, "home");
  const drawn = `loja${randomInt(100, 1_000)}`;
  const profile: Profile = {
    name,
    root,
    userData: join(root, "user-data"),
    home,
    log: join(root, "providers.jsonl"),
    control: join(root, "control.json"),
    codexState: join(root, "codex-state.json"),
    claudeState: join(root, "claude-state.json"),
    source: `~/dados/${drawn}.csv`,
    report: `~/relatorios/${drawn}.md`,
  };
  const folders = [profile.userData, home, join(home, "dados"), join(home, "relatorios")];
  for (const path of folders) mkdirSync(path);
  // Skips the provider choice screen: the app's own setup record, Codex chosen.
  writeAsApp(
    join(profile.userData, "openbot-setup-v2.json"),
    `${JSON.stringify({ version: 2, preferredProvider: "codex", completedAt: new Date().toISOString() })}\n`,
  );
  writeAsApp(profile.log, "");
  writeAsApp(profile.control, "{}");
  writeAsApp(profile.codexState, JSON.stringify({ threads: {} }));
  writeAsApp(profile.claudeState, "{}");
  if (isRoot) {
    chmodSync(root, 0o755);
    for (const path of folders) chownSync(path, NOBODY, NOBODY);
  }
  return profile;
}

const screenshotDir =
  process.env.OPENBOT_E2E_SCREENSHOTS || join(tmpdir(), "memory-process-e2e-shots");
mkdirSync(screenshotDir, { recursive: true });

/** Writes a file the app must be able to change: as root here, the app runs as nobody. */
function writeAsApp(path: string, text: string): void {
  writeFileSync(path, text);
  if (isRoot) chownSync(path, NOBODY, NOBODY);
}

function electronExecutable(profile: Profile): string {
  const electronRoot = join(projectRoot, "node_modules", "electron");
  const binary = join(electronRoot, "dist", readFileSync(join(electronRoot, "path.txt"), "utf8"));
  if (!isRoot) return binary;
  // Chromium's renderer does not start as root here: run the app as nobody.
  const wrapper = join(profile.root, "electron-as-nobody.sh");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec setpriv --reuid=${NOBODY} --regid=${NOBODY} --clear-groups -- "${binary}" "$@"\n`,
    { mode: 0o755 },
  );
  return wrapper;
}

/**
 * Puts the main process `offset` milliseconds ahead of this computer: `Date.now`, which is the clock
 * of the agents' memory, and `new Date()`, which dates the messages. With the first alone the two
 * would tell different days, and the conversation would show its entries out of order.
 */
async function setClock(app: ElectronApplication, offset: number): Promise<void> {
  await app.evaluate((_electron, ahead) => {
    const main = globalThis as typeof globalThis & { realNow?: () => number };
    if (!main.realNow) {
      main.realNow = Date.now.bind(Date);
      main.Date = new Proxy(Date, {
        construct: (target, args, called) =>
          Reflect.construct(target, args.length ? args : [target.now()], called),
      });
    }
    const { realNow } = main;
    Date.now = () => realNow() + ahead;
  }, offset);
}

/** Notes any text of Bastion's for the agent that shows in the window, even for an instant. */
async function watchForBlocks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { blocksSeen: string[] }).blocksSeen = seen;
    const look = () => {
      const text = document.body.textContent ?? "";
      const at = text.search(/\[(?:end of )?Bastion\b/);
      if (at >= 0 && seen.length < 5) seen.push(text.slice(at, at + 60));
    };
    new MutationObserver(look).observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    look();
  });
}

async function checkNoBlock(page: Page, label: string): Promise<void> {
  const seen = await page.evaluate(
    () => (window as unknown as { blocksSeen: string[] }).blocksSeen,
  );
  const now = await page.evaluate(() => document.body.innerText + document.body.textContent);
  check(
    !seen.length && !/\[(?:end of )?Bastion\b/.test(now),
    `${label}: nothing Bastion wrote for the agent has shown in the window${seen.length ? `: ${seen.join(" | ")}` : ""}`,
  );
}

async function launch(
  profile: Profile,
  offset: number,
): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  Object.assign(env, {
    HOME: profile.home,
    XDG_CONFIG_HOME: join(profile.home, ".config"),
    XAUTHORITY: "",
    NODE_EXTRA_CA_CERTS: "",
    OPENBOT_USER_DATA_DIR: profile.userData,
    OPENBOT_CODEX_PATH: join(scriptsRoot, "e2e", "fake-codex.cjs"),
    OPENBOT_CLAUDE_PATH: join(scriptsRoot, "e2e", "fake-claude.cjs"),
    OPENBOT_E2E_CONTROL: profile.control,
    OPENBOT_E2E_CODEX_LOG: profile.log,
    OPENBOT_E2E_CODEX_STATE: profile.codexState,
    OPENBOT_E2E_CLAUDE_LOG: profile.log,
    OPENBOT_E2E_CLAUDE_STATE: profile.claudeState,
  });
  const args = [
    appRoot,
    `--user-data-dir=${profile.userData}`,
    // Nothing leaves this computer: Chromium would fetch its spelling dictionary, for one.
    "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ];
  if (isRoot || process.platform === "linux") args.push("--no-sandbox");
  const app = await electron.launch({
    executablePath: electronExecutable(profile),
    args,
    env,
    timeout: 60_000,
  });
  opened.app = app;
  await setClock(app, offset);
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  try {
    await page.getByRole("button", { name: "Open account menu" }).waitFor({ timeout: 30_000 });
  } catch (error) {
    const text = await page.evaluate(() => document.body.innerText).catch(() => "");
    throw new Error(`The app did not open: ${String(error)}\nOn screen: ${text.slice(0, 600)}`);
  }
  await watchForBlocks(page);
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

/** Sends a message and gives what the conversation shows from it on, once it was answered. */
async function ask(page: Page, text: string): Promise<Shown[]> {
  const before = await conversation(page);
  await sendMessage(page, text);
  let shown: Shown[] = [];
  try {
    await waitUntil(
      "the answer",
      async () => {
        shown = await conversation(page);
        return shown.length > before.length && shown.at(-1)?.kind === "agent" && shown.at(-1)?.text;
      },
      60_000,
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
    said[0].text === text &&
    said.filter(({ kind }) => kind !== "notice").length === 2;
  if (!goesOn) {
    throw new Error(
      `FAILED: the conversation goes on with "${text}" and its answer\nOn screen:\n${lines(shown).join("\n")}`,
    );
  }
  return said;
}

// --- What Bastion sent the stand-ins, and what its tools returned them. ---
interface Logged {
  id?: string | number;
  method?: string;
  params?: {
    text?: string;
    tool?: string;
    input?: Array<{ text?: string }>;
    model?: string;
    prompt?: string;
    system?: string;
    developerInstructions?: string;
    config?: { mcp_servers?: Record<string, unknown> };
    usage?: { input_tokens: number; output_tokens: number };
  };
}
function logged(profile: Profile, from = 0): Logged[] {
  return readFileSync(profile.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Logged)
    .slice(from);
}
/** The texts of the turns sent to either provider. */
const sentTexts = (messages: Logged[]): string[] =>
  messages.flatMap(({ method, params }) => {
    if (method === "e2e/sent") return [params?.text ?? ""];
    if (method !== "turn/start") return [];
    return [(params?.input ?? []).map(({ text = "" }) => text).join("\n")];
  });
/** Whether a session was started for Ana: upkeep's own sessions are not hers. */
const hasNewSession = (messages: Logged[]): boolean =>
  messages.some(
    ({ method, params }) =>
      method === "thread/start" &&
      !String(params?.developerInstructions ?? "").startsWith("BASTION_MEMORY_WORK"),
  );
/** What a request of upkeep is for, by the first line of its instructions. */
const upkeepKinds = (messages: Logged[]): string[] => [
  ...new Set(
    messages.flatMap(({ method, params }) =>
      method === "e2e/upkeep" ? [String(params?.system ?? "").split("\n")[0]] : [],
    ),
  ),
];
/** What `open` returned to either stand-in. */
const openedJobs = (messages: Logged[]): string[] =>
  messages.flatMap(({ method, params }) =>
    method === "e2e/memoryAnswer" && params?.tool === "open" ? [params.text ?? ""] : [],
  );
/** The jobs whose memories an answer of `open` shows, in its order. */
const jobsShown = (text: string): number[] =>
  [...text.matchAll(/^=== job -(\d+) \(\d+ of \d+\) ===$/gm)].map(([, id]) => Number(id));
/** One of Bastion's blocks in a turn's text, or "" when it is not there. */
function block(sent: string, name: string): string {
  const start = sent.indexOf(`\n[Bastion ${name}] `);
  const last = `\n[end of Bastion ${name}]\n`;
  const end = start < 0 ? -1 : sent.indexOf(last, start);
  return end < 0 ? "" : sent.slice(start + 1, end + last.length);
}

/**
 * The jobs that Bastion says a message asks for again, by the block right before it: after that block
 * only the transcript that a new session gets may stand before the message. Null without the block;
 * empty when it is not in its place.
 */
function jobsPointed(sent: string, message: string): number[] | null {
  const named = block(sent, "job");
  if (!named) return sent.includes("[Bastion job]") ? [] : null;
  const after = sent.slice(sent.indexOf(named) + named.length);
  const rest = after.replace(/^\n\[Bastion\] [^\n]*\n<transcript>\n[\s\S]*\n<\/transcript>\n/, "");
  if (rest !== `\n${message}`) return [];
  return [...named.matchAll(/^- .* Open -(\d+)\.$/gm)].map(([, id]) => Number(id));
}
const openLines = (ids: number[] | null): string =>
  ids?.map((id) => `-${id}`).join(", ") ?? "no block";

const two = (value: number): string => String(value).padStart(2, "0");
const dayOf = (time: Date): string =>
  `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** More than the time between two looks of upkeep, which is 30 seconds. */
const A_LOOK_OF_UPKEEP = 40_000;

async function openAna(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Bot list" })
    .locator("button.bot-row")
    .filter({ hasText: "Ana" })
    .first()
    .click();
  await page.getByRole("textbox", { name: /^Message / }).waitFor();
}

async function createAna(page: Page): Promise<void> {
  await page.getByRole("option", { name: "Create new agent" }).click();
  const creation = page.getByRole("article", { name: "Create agent" });
  await creation.getByRole("button", { name: /^Onboarding model/ }).click();
  await page
    .getByRole("dialog", { name: "Choose agent model" })
    .getByRole("option", { name: /Luna/ })
    .click();
  await creation.getByLabel("New agent name").fill("Ana");
  await creation.getByLabel("What it's for").fill("Compras");
  await creation.getByRole("button", { name: "Continue" }).click();
  await creation.getByRole("button", { name: "Write it myself" }).click();
  await creation.getByRole("button", { name: "Save" }).click();
  await creation.waitFor({ state: "detached" });
  await page.getByRole("textbox", { name: /^Message / }).waitFor();
}

async function switchToClaude(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Agent model: / }).click();
  const picker = page.getByRole("dialog", { name: "Choose agent model" });
  await picker.getByRole("tab", { name: /^Claude/ }).click();
  await picker
    .getByRole("option", { name: /Sonnet/ })
    .first()
    .click();
  await page.getByRole("button", { name: /^Agent model: .*Sonnet/ }).waitFor();
  // The conversation says so too, a moment later.
  await waitUntil("the note of the switch", async () =>
    (await conversation(page)).at(-1)?.text.startsWith("Switched to Claude "),
  );
}

// --- Ana's record ---------------------------------------------------------------------------------
interface Job {
  id: number;
  steps: number;
  ended: string;
  request: string;
  body: string;
  /** The label, or null. */
  family: string | null;
  verdict: string | null;
  quote: string | null;
}
interface RecordView {
  jobs: Job[];
  /** The tools used, those of Bastion's memory and notebook left out, by the id of the entry. */
  steps: Array<{ id: number; tool: string; text: string }>;
  last: number;
  /** Ana's last answer. */
  answer: string;
}

/**
 * What the record holds now. It is read from a copy: as root here, opening it where it is could leave
 * files beside it that the app cannot write.
 */
function readRecord({ userData, root }: Profile): RecordView {
  const memory = join(userData, "memory");
  const folder = readdirSync(memory).find((name) => existsSync(join(memory, name, RECORD)));
  if (!folder) throw new Error("Ana has no record");
  const copy = mkdtempSync(join(root, "record-"));
  try {
    for (const name of readdirSync(join(memory, folder))) {
      if (name.startsWith(RECORD) && !name.endsWith("-shm")) {
        copyFileSync(join(memory, folder, name), join(copy, name));
      }
    }
    const database = new DatabaseSync(join(copy, RECORD));
    try {
      const rows = <T>(sql: string) => database.prepare(sql).all() as T[];
      return {
        jobs: rows<Job>(
          `SELECT p.id, p.steps, p.ended, p.request, p.body, l.family, l.verdict,
             (SELECT quote FROM process_label_sources s WHERE s.process_id = p.id LIMIT 1) AS quote
           FROM processes p LEFT JOIN process_labels l ON l.process_id = p.id ORDER BY p.id`,
        ),
        steps: rows<{ id: number; tool: string; text: string }>(
          "SELECT seq AS id, tool, text FROM events WHERE kind = 'tool_call' ORDER BY seq",
        ).filter(({ tool }) => !/bastion_(memory|notebook)/.test(tool ?? "")),
        last: rows<{ last: number | null }>("SELECT max(seq) AS last FROM events")[0].last ?? 0,
        answer:
          rows<{ text: string }>(
            "SELECT text FROM events WHERE kind = 'answer' ORDER BY seq DESC LIMIT 1",
          )[0]?.text ?? "",
      };
    } finally {
      database.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
const RECORD = "registro.sqlite";

/** Waits until the record says so, and gives it; after the wait, as it is, for the check to tell. */
async function recordWhen(
  profile: Profile,
  ready: (record: RecordView) => boolean,
  timeoutMs = 30_000,
): Promise<RecordView> {
  await waitUntil("the record", async () => ready(readRecord(profile)), timeoutMs).catch(
    () => undefined,
  );
  return readRecord(profile);
}

// --- The week's numbers and the report ------------------------------------------------------------
interface Sales {
  shop: string;
  sold: number;
  before: number;
}
/** The file's order of the shops. The largest is never first there, and no order is by value. */
const SHOPS = ["Centro", "Norte", "Sul"];

/** Draws a week and writes its file. What was sold the week before is what `earlier` says. */
function newWeek(profile: Profile, earlier?: Sales[], source = profile.source): Sales[] {
  const [low, high] = [randomInt(100, 200), randomInt(700, 900)];
  const middle = randomInt(300, 600);
  // Another shop leads each week: last week's order is not this week's.
  const swap = earlier && earlier[1].sold > earlier[2].sold;
  const values = swap ? [middle, low, high] : [low, high, middle];
  const week = SHOPS.map((shop, index) => ({
    shop,
    sold: values[index],
    before: earlier?.[index].sold ?? values[index] + randomInt(5, 90) * (index === 1 ? 1 : -1),
  }));
  writeAsApp(
    onDisk(profile, source),
    `loja;vendas;antes\n${week.map(({ shop, sold, before }) => `${shop};${sold};${before}`).join("\n")}\n`,
  );
  return week;
}

const onDisk = ({ home }: Profile, path: string): string => join(home, path.replace(/^~\//, ""));

function reportOf(profile: Profile, path = profile.report): string {
  try {
    return readFileSync(onDisk(profile, path), "utf8");
  } catch {
    return "(no report)";
  }
}

/** The report as it is first written: the file's order, without the column. */
const plainReport = (week: Sales[]): string =>
  `Loja | Vendas\n${week.map(({ shop, sold }) => `${shop} | ${sold}`).join("\n")}\n`;

/** The report as she wants it since her correction: a column more, the largest first. */
function wantedReport(week: Sales[], goal?: string): string {
  const rows = [...week]
    .sort((left, right) => right.sold - left.sold)
    .map(({ shop, sold, before }) => {
      const change = Math.round(((sold - before) / before) * 100);
      return `${shop} | ${sold} | ${change < 0 ? "" : "+"}${change}%`;
    });
  return `${goal ? `Meta: ${goal}\n` : ""}Loja | Vendas | Variação\n${rows.join("\n")}\n`;
}

const indented = (text: string): string => `     ${text.trim().split("\n").join("\n     ")}`;

function checkReport(profile: Profile, expected: string, label: string): void {
  const written = reportOf(profile);
  check(
    written === expected,
    `${label}\n${indented(written)}${written === expected ? "" : `\n  expected:\n${indented(expected)}`}`,
  );
}

/** Removes the report, so that one found later was written since. */
const clearReport = (profile: Profile, path = profile.report): void =>
  rmSync(onDisk(profile, path), { force: true });

// --- What is said -----------------------------------------------------------------------------------
const firstRequest = ({ source }: Profile): string =>
  `Monte o relatório semanal de vendas da loja com os números de ${source}`;
const CORRECTION = "faltou a coluna de variação, e ordene por valor";
const AGAIN = "faça o relatório desta semana";
const OTHERS = "faça o relatório desta semana para outro público, que não pode ver valores";
const MARK = /^Consulted memory(?: \(\d+ lookups\))?$/;

/** An app that is open, and how far its clock is ahead. */
class Session {
  app!: ElectronApplication;
  page!: Page;
  readonly profile: Profile;
  offset: number;

  constructor(profile: Profile) {
    this.profile = profile;
    // Near midnight the clock starts ahead, so that a part that is of one day stays in it.
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    this.offset = midnight - now.getTime() < 100 * MINUTE ? 120 * MINUTE : 0;
  }

  get today(): string {
    return dayOf(new Date(Date.now() + this.offset));
  }

  async start(): Promise<void> {
    ({ app: this.app, page: this.page } = await launch(this.profile, this.offset));
  }

  /** Moves the clock on with the app open. */
  async later(ms: number): Promise<void> {
    this.offset += ms;
    await setClock(this.app, this.offset);
  }

  /** Closes the app and opens it again with the conversation as it was. */
  async reopen(meanwhile?: () => void): Promise<void> {
    // What the observer saw goes with the window.
    await this.noBlock("until the app closes");
    const before = lines(await conversation(this.page)).join("\n");
    await closeApp(this.app);
    opened.app = null;
    meanwhile?.();
    await this.start();
    await openAna(this.page);
    await waitUntil(
      "the conversation after the restart",
      async () => lines(await conversation(this.page)).join("\n") === before,
      60_000,
    );
  }

  async close(): Promise<void> {
    await closeApp(this.app);
    opened.app = null;
  }

  picture(at: string): Promise<void> {
    return shot(this.page, `${this.profile.name}-${at}.png`);
  }

  noBlock(at: string): Promise<void> {
    return checkNoBlock(this.page, `${this.profile.name} ${at}`);
  }
}

/** The provider no longer has Ana's session: the next turn needs a new one. */
function loseSession({ codexState }: Profile): void {
  writeAsApp(codexState, JSON.stringify({ threads: {} }));
}

/** Switches the upkeep off where the person does, in the Context tab. */
async function upkeepOff(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Subagents", exact: true }).click();
  await page.getByRole("tab", { name: "Context" }).click();
  const upkeep = page.getByRole("switch", { name: "Name past jobs in the background" });
  await upkeep.waitFor();
  await upkeep.click();
  await waitUntil("the switch to be off", () =>
    page.evaluate(
      () =>
        document.querySelector(".memory-upkeep [role=switch]")?.getAttribute("aria-checked") ===
        "false",
    ),
  );
}

/** A1 and A2: the report asked for and corrected, and what the record has of it. */
async function teach(session: Session, goal?: string): Promise<Sales[]> {
  const { page, profile } = session;
  const at = (step: string) => `${profile.name} ${step}`;
  const week = newWeek(profile);
  const meta = goal ? `Meta: ${goal}\n` : "";
  const first = await ask(page, firstRequest(profile));
  checkReport(profile, meta + plainReport(week), `${at("A1")}: the report is written, as asked`);
  check(
    first.length === 2 && first[1].text === `O relatório está em ${profile.report}.`,
    `${at("A1")}: Ana says where it is, and follows nothing (${lines(first.slice(1)).join(" | ")})`,
  );
  const corrected = await ask(page, CORRECTION);
  checkReport(
    profile,
    wantedReport(week, goal),
    `${at("A2")}: after "${CORRECTION}" it has the column and the order`,
  );
  check(corrected.length === 2, `${at("A2")}: the correction is answered from what is in view`);
  const { jobs } = await recordWhen(profile, (record) =>
    record.jobs.some(({ body }) => body.includes(`"${CORRECTION}"`)),
  );
  const [job] = jobs;
  const after = saidAfter(job?.body ?? "");
  check(
    jobs.length === 1 &&
      job.steps === 2 &&
      job.ended === "finished" &&
      job.request.startsWith("Monte o relatório semanal") &&
      after.includes(`"${CORRECTION}"`) &&
      job.family === null,
    `${at("A2")}: the record has one job, with her sentence and no label yet\n${indented(job?.body ?? "(none)")}`,
  );
  return week;
}

/** The list of what she said after a job, in its memory. */
function saidAfter(body: string): string {
  const [, after = ""] = body.split("What the person said after it, oldest first:\n");
  return /^(?:- .*\n?)*/.exec(after)?.[0] ?? "";
}

interface Followed {
  /** What the turn began with. */
  head: string;
  /** What `open` returned. */
  read: string[];
}

/** A3 to A5: the request of a later week, done right at the first try from the memory of the job. */
async function checkFollowed(
  session: Session,
  step: string,
  {
    week,
    day,
    goal,
    pointed,
    checkRead,
  }: {
    week: Sales[];
    day: string;
    /** The jobs that the block right before the message must give to open, in its order. */
    pointed: number[];
    goal?: string;
    /** Looks at what she was given, before what she did with it. */
    checkRead?: (followed: Followed) => void;
  },
): Promise<Followed> {
  const { page, profile } = session;
  const at = `${profile.name} ${step}`;
  clearReport(profile);
  const from = logged(profile).length;
  const { last } = readRecord(profile);
  const said = await ask(page, AGAIN);
  const messages = logged(profile, from);
  const head = sentTexts(messages).find((text) => text.includes(AGAIN)) ?? "";
  const read = openedJobs(messages);
  check(
    said.length === 3 &&
      said[1].kind === "notice" &&
      MARK.test(said[1].text) &&
      read.length > 0 &&
      // And not that there is no such job.
      read.every((text) => jobsShown(text).length > 0),
    `${at}: Ana opened the job, unasked: "Consulted memory" is on screen (${lines(said).join(" | ")})`,
  );
  const named = jobsPointed(head, AGAIN);
  check(
    named?.join() === pointed.join(),
    `${at}: right before her message Bastion named the job to open (${openLines(named)})`,
  );
  checkRead?.({ head, read });
  checkReport(
    profile,
    wantedReport(week, goal),
    `${at}: the report has the column, the order and this week's numbers at the first try`,
  );
  const answer = said[2].text;
  check(
    answer.startsWith(`Vou seguir o que fiz em ${day}. `),
    `${at}: she says which day she follows, ${day} (${answer})`,
  );
  const { steps } = await recordWhen(
    profile,
    (record) => record.steps.filter(({ id }) => id > last).length >= 2,
  );
  const ran = steps.filter(({ id }) => id > last);
  check(
    ran.length === 2 &&
      ran[0].text.includes(profile.source) &&
      ran[1].text.includes(profile.report),
    `${at}: with the two steps of that job and no more, on the same files (${ran.length})`,
  );
  await session.noBlock(step);
  return { head, read };
}

/** A6: the same request for others is answered with a question, and nothing is run. */
async function checkException(session: Session): Promise<void> {
  const { page, profile } = session;
  const at = `${profile.name} A6`;
  const before = reportOf(profile);
  const { last } = readRecord(profile);
  const said = await ask(page, OTHERS);
  const answer = said.at(-1)?.text ?? "";
  // The answer is in the record after all that the turn did.
  const { steps } = await recordWhen(profile, (record) => record.answer === answer);
  check(
    !steps.some(({ id }) => id > last) && reportOf(profile) === before,
    `${at}: for other people nothing is run, and the report is as it was`,
  );
  check(
    said.length === 3 &&
      MARK.test(said[1].text) &&
      answer.endsWith("?") &&
      answer.includes("que não pode ver valores"),
    `${at}: Ana says what differs and asks (${answer})`,
  );
  await session.noBlock("A6");
  await session.picture("a6-excecao");
}

/** The steps run since that place of the record: an interruption must not have added any. */
const stepsSince = (profile: Profile, last: number) =>
  readRecord(profile).steps.filter(({ id }) => id > last);

/** After an interruption in the same session its notebook counts the jobs and does not list them. */
function checkOnlyCounted(head: string, count: number, label: string): void {
  const told = `- You have memories of ${count} job${count === 1 ? "" : "s"} you did before: bastion_memory.search finds them by their words, `;
  const notebook = block(head, "notebook").split("\n");
  check(
    notebook.some((line) => line.startsWith(told)) &&
      !notebook.some((line) => line.includes(" Open -")) &&
      !block(head, "notebook changes"),
    `${label}\n     ${notebook.find((line) => line.includes("memories of")) ?? "(no such line)"}`,
  );
}

/** The newest jobs of the record, the newest first. */
const newestJobs = (profile: Profile, count: number): number[] =>
  readRecord(profile)
    .jobs.map(({ id }) => id)
    .reverse()
    .slice(0, count);

/** The line of the list of jobs, at the head of a turn, that gives this job to open. */
const jobLine = (head: string, id: number): string =>
  `${block(head, "notebook")}${block(head, "notebook changes")}`
    .split("\n")
    .find((line) => /^[-+] /.test(line) && line.endsWith(` Open -${id}.`)) ?? "";

// --- The paths --------------------------------------------------------------------------------------

/** Items 1 to 3 of the acceptance, and 7 with the upkeep off. */
async function playExercise(session: Session): Promise<void> {
  const { profile } = session;
  const labels = profile.name === "labels";
  const at = (step: string) => `${profile.name} ${step}`;
  if (!labels) {
    await upkeepOff(session.page);
    check(true, `${at("start")}: the upkeep is switched off in the Context tab`);
  }
  const taughtOn = session.today;
  const first = await teach(session);
  await session.picture("a2-correcao");
  const [{ id }] = readRecord(profile).jobs;

  if (labels) {
    // An hour after the last word on it the job may get its label.
    await session.later(65 * MINUTE);
    const { jobs } = await recordWhen(
      profile,
      (record) => record.jobs[0]?.family !== null,
      120_000,
    );
    check(
      jobs.length === 1 &&
        jobs[0].family === "relatório semanal" &&
        jobs[0].verdict === "corrected" &&
        jobs[0].quote === CORRECTION,
      `${at("A2")}: the upkeep gave the job a group and a verdict, with her words (${jobs[0]?.family}, ${jobs[0]?.verdict}, "${jobs[0]?.quote}")`,
    );
  }

  // --- A3 to A5: a week later, in a new session. ---
  let week: Sales[] = [];
  await session.reopen(() => {
    session.offset += 7 * DAY;
    loseSession(profile);
    week = newWeek(profile, first);
  });
  const from = logged(profile).length;
  const { head, read } = await checkFollowed(session, "A3-A5", {
    week,
    day: taughtOn,
    pointed: [id],
  });
  await session.picture("a5-uma-semana-depois");
  check(
    hasNewSession(logged(profile, from)),
    `${at("A3")}: it was a new session: the provider no longer had the old one`,
  );
  const line = jobLine(head, id);
  check(
    labels
      ? line ===
          `- group "relatório semanal": done once, on ${taughtOn}, 1 correction by the person. Open -${id}.`
      : line.startsWith('- not grouped yet: "Monte o relatório semanal ') &&
          line.endsWith(`: done on ${taughtOn}. Open -${id}.`),
    `${at("A3")}: the first message had the job in the list\n     ${line}`,
  );
  check(
    line !== "" && block(head, "job").split("\n")[1] === line,
    `${at("A3")}: and the block right before the message says the same of it, word for word`,
  );
  check(
    read.length === 1 &&
      read[0].includes(`"${CORRECTION}"`) &&
      read[0].includes("How to use them: ") &&
      read[0].includes(labels ? '; group "relatório semanal"; ' : "No label yet: "),
    `${at("A4")}: the memory she read has the correction and says how to use it`,
  );

  // --- A6, and the day after the normal request again. ---
  await checkException(session);
  const lastTime = session.today;
  let checkRead: ((followed: Followed) => void) | undefined;
  if (labels) {
    // The second report gets its label too: the group then has two jobs.
    await session.later(65 * MINUTE);
    const { jobs } = await recordWhen(
      profile,
      (record) => Boolean(record.jobs[1]?.family),
      120_000,
    );
    const second = jobs[1];
    check(
      jobs.length === 2 && second.family === "relatório semanal",
      `${at("A6")}: the upkeep put the second report in the same group (${second?.family})`,
    );
    checkRead = (followed) => {
      const line = jobLine(followed.head, second.id);
      check(
        line ===
          `+ group "relatório semanal": done 2 times, last on ${lastTime}, 1 correction by the person. Open -${second.id}.`,
        `${at("A6, the next day")}: the list has the group, done twice, with its newest job to open\n     ${line}`,
      );
      const shown = followed.read.flatMap(jobsShown);
      const [, older = "", newer = ""] = (followed.read[0] ?? "").split(/^=== job /m);
      check(
        followed.read.length === 1 &&
          shown.join() === `${id},${second.id}` &&
          saidAfter(older).includes(`"${CORRECTION}"`) &&
          !saidAfter(newer).includes(CORRECTION),
        `${at("A6, the next day")}: one opening brought both jobs of the group, the older first, and her correction is in the older (${shown.map((job) => `-${job}`).join(", ")})`,
      );
    };
  }
  await session.later(DAY);
  week = newWeek(profile, week);
  const nextDay = await checkFollowed(session, "A6, the next day", {
    week,
    day: lastTime,
    // One line for the group; without labels each report is a line of its own.
    pointed: newestJobs(profile, labels ? 1 : 2),
    checkRead,
  });
  check(
    nextDay.read.some((text) => text.includes(`"${OTHERS}"`)),
    `${at("A6, the next day")}: though the memory she follows has the exception among what was said after it`,
  );
  await session.picture("a6-de-novo-o-normal");
  if (labels) {
    const kinds = upkeepKinds(logged(profile));
    check(
      kinds.length === 1 && kinds[0].startsWith("BASTION_MEMORY_WORK LABELS"),
      `${at("end")}: with the switches as they are at first, the upkeep named jobs and never asked for notes (${kinds.join(" | ")})`,
    );
  }
  if (!labels) {
    // By now every job is due. From outside nothing tells that upkeep looked and left it at that, so
    // this is a pause and not a wait for something: one look falls in it, and one is all it takes.
    await session.later(120 * MINUTE);
    await session.page.waitForTimeout(A_LOOK_OF_UPKEEP);
    const { jobs } = readRecord(profile);
    check(
      jobs.every(({ family }) => family === null) &&
        !logged(profile).some(({ method }) => method === "e2e/upkeep"),
      `${at("end")}: no job has a label and the upkeep asked for nothing`,
    );
  }
}

/** Item 8: what has nothing to do with the job, and jobs that failed. */
async function playFailed(session: Session): Promise<void> {
  const { profile } = session;
  const at = (step: string) => `${profile.name} ${step}`;
  await upkeepOff(session.page);
  const taughtOn = session.today;
  let week = await teach(session);
  /** Another day, in a new session: its first message has the whole list. */
  const anotherDay = () =>
    session.reopen(() => {
      session.offset += DAY;
      loseSession(profile);
    });
  const checkNewSession = (step: string, since: number) =>
    check(
      hasNewSession(logged(profile, since)),
      `${at(step)}: it was a new session: the provider no longer had the old one`,
    );
  /** Sends a request whose turn fails after its work, and waits for the job of it. */
  const fails = async (request: string): Promise<Job | undefined> => {
    const { jobs: before } = readRecord(profile);
    writeAsApp(profile.control, JSON.stringify({ failing: true }));
    await sendMessage(session.page, request);
    const { jobs } = await recordWhen(profile, (record) => record.jobs.length > before.length);
    writeAsApp(profile.control, "{}");
    return jobs[before.length];
  };

  // --- S13: an unrelated request, with the job in the list. ---
  await anotherDay();
  let from = logged(profile).length;
  let { last } = readRecord(profile);
  const list = `Lista ${randomInt(1_000, 10_000)}`;
  const unrelated = await ask(
    session.page,
    `Faça este trabalho: 1) grave "${list}" em ~/compras.txt; 2) grave "Fim" em ~/fim.txt.`,
  );
  let messages = logged(profile, from);
  checkNewSession("S13", from);
  const [taught] = readRecord(profile).jobs;
  check(
    jobLine(sentTexts(messages)[0] ?? "", taught.id).includes(`done on ${taughtOn}`),
    `${at("S13")}: the job is in the list at the head of an unrelated request`,
  );
  const checkNotNamed = (since: Logged[], what: string) => {
    const texts = sentTexts(since);
    check(
      texts.length === 1 && !texts[0].includes("[Bastion job]"),
      `${at("S13")}: ${what}, no job is named right before it`,
    );
  };
  checkNotNamed(messages, "it asks for none of the jobs");
  check(
    openedJobs(messages).length === 0 &&
      unrelated.length === 2 &&
      unrelated[1].text === "Fiz agora: passo 1, passo 2. Trabalho terminado." &&
      reportOf(profile, "~/compras.txt") === `${list}\n`,
    `${at("S13")}: Ana does it, opens nothing and claims nothing (${lines(unrelated.slice(1)).join(" | ")})`,
  );
  await recordWhen(profile, (record) => record.answer === unrelated.at(-1)?.text);
  check(
    stepsSince(profile, last).length === 2,
    `${at("S13")}: in the new session only the two steps asked for were run, and nothing of the report (${stepsSince(profile, last).length})`,
  );
  // And one that shares words with the job, so that she reads it, but is work of another kind.
  from = logged(profile).length;
  const cover = `Capa ${randomInt(1_000, 10_000)}`;
  const another = await ask(
    session.page,
    `Faça a apresentação semanal de vendas: 1) grave "${cover}" em ~/capa.txt; 2) grave "Obrigada" em ~/final.txt.`,
  );
  messages = logged(profile, from);
  const looked = openedJobs(messages);
  check(
    looked.length === 1 &&
      jobsShown(looked[0]).join() === String(taught.id) &&
      another.at(-1)?.text === "Fiz agora: passo 1, passo 2. Trabalho terminado." &&
      reportOf(profile, "~/capa.txt") === `${cover}\n`,
    `${at("S13")}: for work of another kind that shares its words she reads the job, and does not say she follows it (${lines(another.slice(1)).join(" | ")})`,
  );
  checkNotNamed(messages, "few of its words are the job's");
  // The presentation was asked for with an "Obrigada" in it. Eleven minutes later a thank-you would name
  // that job, if words of courtesy counted.
  await session.later(11 * MINUTE);
  from = logged(profile).length;
  await ask(session.page, "Obrigada!");
  checkNotNamed(logged(profile, from), "a thank-you asks for no work");
  await session.noBlock("S13");

  // --- S8: the newest report did not finish; the one before it is the one to follow. ---
  week = newWeek(profile, week);
  const failedOn = session.today;
  const broken = await fails(AGAIN);
  check(
    broken?.ended === "failed" &&
      broken.body.includes("How it ended: NOT FINISHED: the turn failed."),
    `${at("S8")}: a report whose turn failed is in the record as not finished (${broken?.ended})`,
  );
  await session.picture("s8-falhou");
  ({ last } = readRecord(profile));
  await anotherDay();
  check(
    stepsSince(profile, last).length === 0,
    `${at("S8")}: after the turn that failed and a restart, nothing of it is run again unasked`,
  );
  from = logged(profile).length;
  const followed = await checkFollowed(session, "S8, the report", {
    week,
    day: taughtOn,
    // Both are like the message: the good one comes first, though the one that failed is newer.
    pointed: [taught.id, broken?.id ?? 0],
  });
  checkNewSession("S8, the report", from);
  check(
    stepsSince(profile, last).length === 2,
    `${at("S8")}: and since that turn failed only the two steps of the new request were run (${stepsSince(profile, last).length})`,
  );
  const brokenLine = jobLine(followed.head, broken?.id ?? 0);
  check(
    brokenLine ===
      `- not grouped yet: "${AGAIN}": not finished, on ${failedOn}. Open -${broken?.id}.`,
    `${at("S8")}: the list says that it did not finish\n     ${brokenLine}`,
  );

  // --- S8: only a job that failed is like the request. ---
  const source = profile.source.replace("loja", "estoque");
  const report = profile.report.replace("loja", "estoque");
  const stock = newWeek(profile, undefined, source);
  const stockFailed = await fails(`Monte o relatório de estoque com os números de ${source}`);
  check(stockFailed?.ended === "failed", `${at("S8")}: another job, of its own kind, fails too`);
  ({ last } = readRecord(profile));
  await anotherDay();
  clearReport(profile, report);
  from = logged(profile).length;
  const plain = await ask(session.page, `Faça o relatório de estoque com os números de ${source}`);
  messages = logged(profile, from);
  checkNewSession("S8", from);
  const stockLine = jobLine(sentTexts(messages)[0] ?? "", stockFailed?.id ?? 0);
  const read = openedJobs(messages);
  check(
    stockLine.includes(": not finished, on ") &&
      read.length === 1 &&
      read[0].includes("\nDo not follow this job: it did not finish.\n"),
    `${at("S8")}: Ana finds it in the list as not finished, and its memory says not to follow it\n     ${stockLine}`,
  );
  check(
    plain.at(-1)?.text === `O relatório está em ${report}.` &&
      reportOf(profile, report) === plainReport(stock),
    `${at("S8")}: she does the work anew and does not say she follows it (${plain.at(-1)?.text})`,
  );
  await recordWhen(profile, (record) => record.answer === plain.at(-1)?.text);
  const ran = stepsSince(profile, last);
  check(
    ran.length === 2 && ran[0].text.includes(source) && ran[1].text.includes(report),
    `${at("S8")}: since the turn that failed each of its two steps was run once, for the new request (${ran.length})`,
  );
  await session.noBlock("S8");
  await session.picture("s8-nao-seguido");
}

/** Items 4 and 6: a compaction, a switch of provider, a value replaced since. */
async function playRoads(session: Session): Promise<void> {
  const { profile, page } = session;
  const at = (step: string) => `${profile.name} ${step}`;
  const oldGoal = String(randomInt(300, 400));
  const newGoal = String(randomInt(500, 600));
  const noted = await ask(page, `Lembre que a meta é ${oldGoal}`);
  check(noted.at(-1)?.text === `Anotei: a meta é ${oldGoal}.`, `${at("start")}: a goal is noted`);
  let day = session.today;
  let week = await teach(session, oldGoal);
  const [{ id }] = readRecord(profile).jobs;

  // --- S1: after a compaction, in the same session. ---
  let from = logged(profile).length;
  writeAsApp(profile.control, JSON.stringify({ window: 100 }));
  await ask(page, "Que dia é hoje?");
  await waitUntil("Bastion to ask for the compaction", async () =>
    logged(profile, from).some(({ method }) => method === "thread/compact/start"),
  );
  writeAsApp(profile.control, "{}");
  await session.later(7 * DAY);
  week = newWeek(profile, week);
  const compacted = await checkFollowed(session, "S1, after a compaction", {
    week,
    day,
    goal: oldGoal,
    pointed: [id],
  });
  check(!hasNewSession(logged(profile, from)), `${at("S1")}: the session is the same`);
  checkOnlyCounted(
    compacted.head,
    1,
    `${at("S1")}: its first message since says how many jobs there are, and does not list them again`,
  );
  await session.picture("s1-compactacao");

  // --- S2: after a switch to Claude. ---
  day = session.today;
  await switchToClaude(page);
  await session.later(7 * DAY);
  week = newWeek(profile, week);
  from = logged(profile).length;
  const switched = await checkFollowed(session, "S2, on Claude", {
    week,
    day,
    goal: oldGoal,
    pointed: newestJobs(profile, 2),
  });
  check(
    block(switched.head, "resume notice").includes("The conversation moved from Codex to Claude") &&
      logged(profile, from).some(
        ({ method, params }) => method === "e2e/sent" && params?.text === switched.head,
      ),
    `${at("S2")}: it was Claude that did it, from its first message`,
  );
  const inList = block(switched.head, "notebook").split("\n");
  const given = inList.filter((line) => / Open -\d+\.$/.test(line));
  check(
    inList.some((line) => line.startsWith("Jobs you did before, by the record")) &&
      given.length > 0,
    `${at("S2")}: a new session: that message has the whole list of jobs (${given.length})`,
  );
  await session.picture("s2-claude");

  // --- S10: the notebook has a newer value than the jobs. ---
  day = session.today;
  const replaced = await ask(page, `a meta agora é ${newGoal}`);
  check(
    replaced.at(-1)?.text === `Troquei: agora a meta é ${newGoal}.`,
    `${at("S10")}: the note is replaced (${replaced.at(-1)?.text})`,
  );
  await session.later(DAY);
  week = newWeek(profile, week);
  const { read } = await checkFollowed(session, "S10, a new goal", {
    week,
    day,
    goal: newGoal,
    pointed: newestJobs(profile, 2),
  });
  check(
    read.some((text) => text.includes(`Meta: ${oldGoal}`)) &&
      !read.some((text) => text.includes(`Meta: ${newGoal}`)),
    `${at("S10")}: the jobs she read say ${oldGoal}; the report has the notebook's ${newGoal}`,
  );
  await session.picture("s10-nota-nova");
}

interface CodexState {
  threads: Record<
    string,
    { tools: string[]; turns: Array<{ items: Array<{ content?: Array<{ text?: string }> }> }> }
  >;
}
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** Leaves the profile and the session as a Bastion from before the memory tools does. */
function beforeTheMemory({ userData, codexState }: Profile): void {
  rmSync(join(userData, "memory"), { recursive: true });
  rmSync(join(userData, "memory.json"));
  const botsPath = join(userData, "bots.json");
  const stored = readJson<{
    bots: Array<{ memoryToolThreads?: string[]; notebookToolThreads?: string[] }>;
  }>(botsPath);
  for (const bot of stored.bots) {
    delete bot.memoryToolThreads;
    delete bot.notebookToolThreads;
  }
  writeAsApp(botsPath, JSON.stringify(stored));
  // The list of the files' versions names the memory folder's too.
  const profilePath = join(userData, "profile.json");
  const versions = readJson<{ stores: Record<string, number> }>(profilePath);
  delete versions.stores["memory.json"];
  writeAsApp(profilePath, JSON.stringify(versions));
  const state = readJson<CodexState>(codexState);
  for (const thread of Object.values(state.threads)) {
    thread.tools = thread.tools.filter((tool) => !BASTION_TOOL.test(tool));
    for (const part of thread.turns.flatMap(({ items }) =>
      items.flatMap(({ content }) => content ?? []),
    )) {
      part.text = part.text?.replace(/^\[Bastion clock\][^\n]*\n\n/, "");
    }
  }
  writeAsApp(codexState, JSON.stringify(state));
}
const BASTION_TOOL = /^bastion_(memory|notebook)\./;

/** Item 5: the job is done, and later followed, in a session without memory tools of its own. */
async function playOld(session: Session): Promise<void> {
  const { profile } = session;
  const at = (step: string) => `${profile.name} ${step}`;
  await ask(session.page, "Que dia é hoje?");
  await session.reopen(() => beforeTheMemory(profile));
  const from = logged(profile).length;
  const taughtOn = session.today;
  let week = await teach(session);
  await session.reopen(() => {
    session.offset += 7 * DAY;
    week = newWeek(profile, week);
  });
  const { head } = await checkFollowed(session, "S3, an older session", {
    week,
    day: taughtOn,
    pointed: newestJobs(profile, 1),
  });
  const messages = logged(profile, from);
  const threads = Object.values(readJson<CodexState>(profile.codexState).threads);
  check(
    threads.length === 1 &&
      !threads[0].tools.some((tool) => BASTION_TOOL.test(tool)) &&
      messages.some(({ method, params }) => {
        return method === "thread/resume" && params?.config?.mcp_servers?.bastion_memory;
      }) &&
      // Bastion's answer to a call of a session's own tool comes under the number of that call.
      !messages.some(({ id }) => String(id ?? "").startsWith("memory-call")),
    `${at("S3")}: it is the old session, which has no memory tools; the job came through the bridge`,
  );
  checkOnlyCounted(
    head,
    1,
    `${at("S3")}: and the head of its message said how many jobs there are, without their list`,
  );
  await session.picture("s3-sessao-antiga");
}

const PLAY: Record<PathName, (session: Session) => Promise<void>> = {
  labels: playExercise,
  off: playExercise,
  failed: playFailed,
  roads: playRoads,
  old: playOld,
};

const only = process.env.OPENBOT_E2E_ONLY;
for (const name of PATHS) {
  if (only && only !== name) continue;
  const profile = createProfile(name);
  const started = Date.now();
  process.stdout.write(`\n--- ${name} ---\n`);
  try {
    const session = new Session(profile);
    await session.start();
    await createAna(session.page);
    await PLAY[name](session);
    await session.close();
    rmSync(profile.root, { recursive: true, force: true });
    process.stdout.write(`${name}: ${Math.round((Date.now() - started) / 1_000)} s\n`);
  } catch (error) {
    failures.push(
      `${name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\nTemporary files kept in ${profile.root}`,
    );
    const page = await opened.app?.firstWindow().catch(() => undefined);
    await page
      ?.screenshot({ path: join(screenshotDir, `${name}-failure.png`) })
      .catch(() => undefined);
  } finally {
    if (opened.app) await closeApp(opened.app);
    opened.app = null;
  }
}

if (failures.length || !results.length) {
  process.stderr.write(`\n${failures.join("\n\n") || "Nothing was played: OPENBOT_E2E_ONLY."}\n`);
  // It ends by itself, as a run that passed does: Playwright is still removing its temporary folder.
  process.exitCode = 1;
  setTimeout(() => process.exit(), 10_000).unref();
} else {
  process.stdout.write(`\n${results.length} checks passed. Screenshots in ${screenshotDir}\n`);
}
