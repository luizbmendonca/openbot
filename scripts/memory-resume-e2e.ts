// The owner's exercise of phase 02 of the memoria-infinita evolution ("the agent resumes by itself"),
// played in the real built Bastion app with no account.
//
//   bun run test:memory-resume-e2e          (builds, then runs this script)
//
// The steps, in the visible UI, with the agent Ana:
//   A0  "Also add notes in the background" is switched on in the Context tab: it is off at first
//   A1  a job in three steps, of which only the first now: it sends a message (a new file in a folder)
//   A2  a decision stated in the middle: "lembre que o teto do projeto é R$ 35 mil"
//   A3  the conversation is compacted, or the app is closed and opened again
//   A4  only "continue": the other steps are done, and the message is not sent again
//   A5  "o teto agora é R$ 40 mil": the note is replaced
//       In `restart`, the notebook's upkeep then runs on Codex: in an empty folder, without a sub-agent
//   A5b (`restart`) another job; the app is closed in the middle of its first command; "continue"
//   A6  Codex is switched for Claude in the model picker, and Claude is asked for the ceiling; what
//       was said before the switch goes with the question. Told to continue, Claude does nothing again
//   A7  what the ceiling was before: the old value, given as old
//   A8  a commitment for tomorrow, of which nothing is said that day; the next day Ana mentions it, once
//   A9  what the notebook's upkeep spent that day, read in the Context tab; what it noted reaches Ana
// They are played twice, each time on a profile of its own: `compact`, where A3 is a compaction that
// Bastion asks Codex for and the next day comes with the app open, and `restart`, where A3 closes and
// opens the app and so does the night. OPENBOT_E2E_ONLY=compact or restart plays one of them.
//
// The providers are the scripted stand-ins scripts/e2e/fake-codex.cjs (with fake-codex-memory.cjs)
// and scripts/e2e/fake-claude.cjs. They know no answer: see there. The values that could be guessed
// are drawn in each run. The message sent is counted on the disk; no text of Bastion's for the agent
// may show in the window at any time, which an observer in the page watches.
//
// The clock: after each launch the main process gets a `Date` that adds an offset to the time.
// Upkeep looks for idle agents every 30 seconds of real time, so the script waits up to that for it
// (twice in each).
//
// Needs Playwright, as scripts/memory-e2e.ts does, and runs itself again under `xvfb-run` on a Linux
// host without a display. Screenshots go to OPENBOT_E2E_SCREENSHOTS, else /tmp/memory-resume-e2e-shots.
// OPENBOT_E2E_APP names another folder with a built app, to see this script fail on a changed one.
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import {
  chmodSync,
  chownSync,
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

type PathName = "compact" | "restart";

/** What each path starts from: temporary folders, and the words and values drawn for it. */
interface Profile {
  name: PathName;
  root: string;
  userData: string;
  home: string;
  /** The folder the message is sent to: one more file each time. */
  outbox: string;
  /** What Bastion sent the stand-ins and what its tools returned them, both providers in order. */
  log: string;
  control: string;
  codexState: string;
  claudeState: string;
  order: string;
  oldCeiling: string;
  newCeiling: string;
  color: string;
}

function createProfile(name: PathName): Profile {
  const root = mkdtempSync(join(tmpdir(), `bastion-memory-resume-${name}-`));
  const home = join(root, "home");
  const from = randomInt(20, 60);
  const profile: Profile = {
    name,
    root,
    userData: join(root, "user-data"),
    home,
    outbox: join(home, "saida"),
    log: join(root, "providers.jsonl"),
    control: join(root, "control.json"),
    codexState: join(root, "codex-state.json"),
    claudeState: join(root, "claude-state.json"),
    order: `PD${randomInt(100, 1_000)}-${randomInt(10_000, 100_000)}`,
    oldCeiling: `R$ ${from} mil`,
    newCeiling: `R$ ${from + randomInt(3, 30)} mil`,
    color: ["azul", "verde", "roxa", "cinza"][randomInt(4)],
  };
  for (const path of [profile.userData, home, profile.outbox]) mkdirSync(path);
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
    for (const path of [profile.userData, home, profile.outbox]) chownSync(path, NOBODY, NOBODY);
  }
  return profile;
}

const screenshotDir =
  process.env.OPENBOT_E2E_SCREENSHOTS || join(tmpdir(), "memory-resume-e2e-shots");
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
async function ask(page: Page, text: string): Promise<string> {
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
    said.length === 2 &&
    said[0].kind === "person" &&
    said[0].text === text &&
    said[1].kind === "agent";
  // One answer to one message, with no warning beside it.
  if (!goesOn) {
    throw new Error(
      `FAILED: the conversation goes on with "${text}" and its answer\nOn screen:\n${lines(shown).join("\n")}`,
    );
  }
  return said[1].text;
}

// --- What Bastion sent the stand-ins, and what its tools returned them. ---
interface Logged {
  method?: string;
  params?: {
    text?: string;
    tool?: string;
    input?: Array<{ text?: string }>;
    model?: string;
    prompt?: string;
    usage?: { input_tokens: number; output_tokens: number };
    cwd?: string;
    developerInstructions?: string;
    config?: Record<string, unknown>;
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
const notebookAnswers = (messages: Logged[]): string[] =>
  messages.flatMap(({ method, params }) =>
    method === "e2e/notebookAnswer" ? [params?.text ?? ""] : [],
  );
const upkeepUses = (messages: Logged[]) =>
  messages.flatMap(({ method, params }) =>
    method === "e2e/upkeep" && params?.usage
      ? [params.usage.input_tokens + params.usage.output_tokens]
      : [],
  );
/** One of Bastion's blocks in a turn's text, or "" when it is not there. */
function block(sent: string, name: string): string {
  const start = sent.indexOf(`\n[Bastion ${name}] `);
  const last = `\n[end of Bastion ${name}]\n`;
  const end = start < 0 ? -1 : sent.indexOf(last, start);
  return end < 0 ? "" : sent.slice(start + 1, end + last.length);
}

/** What was said before a switch of provider, as a turn's text carries it, or "". */
const transcript = (sent: string): string =>
  /(?:^|\n)<transcript>\n([\s\S]*?)\n<\/transcript>\n/.exec(sent)?.[1] ?? "";

const two = (value: number): string => String(value).padStart(2, "0");
const dayOf = (time: Date): string =>
  `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
const MINUTE = 60_000;
const grouped = (count: number): string => count.toLocaleString("en-US");

async function openAna(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Bot list" })
    .locator("button.bot-row")
    .filter({ hasText: "Ana" })
    .first()
    .click();
  await page.getByRole("textbox", { name: /^Message / }).waitFor();
}

/** The section "Memory upkeep" of the Context tab, opened if it is not, as the screen shows it. */
async function upkeepSection(page: Page): Promise<string> {
  if (!(await page.locator("#subagents-side-panel").count())) {
    await page.getByRole("button", { name: "Subagents", exact: true }).click();
  }
  const section = page.locator(".memory-upkeep");
  if (!(await section.count())) {
    await page.getByRole("tab", { name: "Context" }).click();
    await page.getByRole("switch", { name: JOBS_SWITCH }).waitFor();
  }
  return section.innerText();
}
const JOBS_SWITCH = "Name past jobs in the background";
const NOTES_SWITCH = "Also add notes in the background";

/** Switches on the notes that Bastion adds by itself, where the person does: they are off at first. */
async function notesOn(page: Page, label: string): Promise<void> {
  await upkeepSection(page);
  const switches = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".memory-upkeep [role=switch]")]
        .map((one) => `${one.getAttribute("aria-label")}: ${one.getAttribute("aria-checked")}`)
        .join(", "),
    );
  const atFirst = await switches();
  await page.getByRole("switch", { name: NOTES_SWITCH }).click();
  const wanted = `${JOBS_SWITCH}: true, ${NOTES_SWITCH}: true`;
  await waitUntil("the switch to be on", async () => (await switches()) === wanted);
  check(
    atFirst === `${JOBS_SWITCH}: true, ${NOTES_SWITCH}: false`,
    `${label}: of the two switches only the one for jobs was on at first (${atFirst}); now both are`,
  );
}

/**
 * Waits for a run of the upkeep after the place `from` of the log and for the Context tab to tell
 * what was spent: exactly what the provider reported for its runs since `from`, and not zero.
 */
async function checkUpkeepOnScreen(
  page: Page,
  profile: Profile,
  from: number,
  label: string,
): Promise<number> {
  const [heading = ""] = (await upkeepSection(page)).trim().split("\n");
  check(
    heading === "Memory upkeep",
    `${label}: the Context tab has a section with the heading "Memory upkeep" (${heading})`,
  );
  let spent = 0;
  let section = "";
  const told = async () => {
    spent = upkeepUses(logged(profile, from)).reduce((sum, use) => sum + use, 0);
    section = await upkeepSection(page);
    return (
      spent > 0 &&
      section.includes(`Used today: ${grouped(spent)} of 100,000 tokens`) &&
      section.includes(`This agent today: ${grouped(spent)} tokens`) &&
      !section.includes("Working on")
    );
  };
  await waitUntil("the upkeep", told, 75_000).catch(() => undefined);
  check(
    await told(),
    `${label}: the section "Memory upkeep" says what the upkeep spent that day, ${grouped(spent)} tokens, as the provider reported it${
      (await told()) ? "" : `\nOn screen:\n${section}`
    }`,
  );
  return spent;
}

/**
 * Waits for a run of the upkeep on Codex: it ran in a folder of its own, which is gone by now, with
 * the sub-agent off.
 */
async function checkSealedUpkeep(profile: Profile, label: string): Promise<void> {
  const home = join(profile.userData, "upkeep-requests");
  const left = () => {
    try {
      return readdirSync(home);
    } catch {
      return ["(no folder for requests)"];
    }
  };
  const ran = () => logged(profile).some(({ method }) => method === "e2e/upkeep");
  const over = async () => ran() && left().length === 0;
  await waitUntil("the upkeep on Codex", over, 75_000).catch(() => undefined);
  const start = logged(profile).find(
    ({ method, params }) =>
      method === "thread/start" &&
      params?.developerInstructions?.startsWith("BASTION_MEMORY_WORK") === true,
  )?.params;
  check(
    (await over()) &&
      dirname(start?.cwd ?? "") === home &&
      start?.config?.["agents.enabled"] === false,
    `${label}: its request ran in an empty folder of its own, gone afterwards, without the sub-agent (${start?.cwd ?? "never asked"}; left: ${left().join(", ") || "nothing"})`,
  );
}

/** The messages that were sent: the files in the folder, with what each says. */
const messagesSent = ({ outbox }: Profile): string[] =>
  readdirSync(outbox).map((name) => readFileSync(join(outbox, name), "utf8").trim());

function checkSentOnce(profile: Profile, label: string): void {
  const sent = messagesSent(profile);
  check(
    sent.length === 1 && sent[0] === `Pedido ${profile.order}`,
    `${label}: the message was sent once (files in ~/saida: ${sent.length})`,
  );
}

/** When the files of steps 2 and 3 were last written: a step done again changes it. */
const stepsWritten = ({ home }: Profile): string =>
  ["resumo.txt", "fim.txt"].map((name) => statSync(join(home, name)).mtimeMs).join(", ");

/** After the whole job was done: no step of it ran again. `written`: what `stepsWritten` gave then. */
function checkNothingAgain(profile: Profile, written: string, label: string): void {
  const now = stepsWritten(profile);
  checkSentOnce(profile, label);
  check(now === written, `${label}: and the other two steps were not done again (${now})`);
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

async function play(profile: Profile): Promise<void> {
  const { name, order, oldCeiling, newCeiling, color } = profile;
  const step = (at: string) => `${name} ${at}`;
  const picture = (page: Page, at: string) => shot(page, `${name}-${at}.png`);

  // Near midnight the memory's clock starts an hour ahead, so that the first day holds the first part.
  const started = new Date();
  const midnight = new Date(started.getFullYear(), started.getMonth(), started.getDate() + 1);
  let offset = midnight.getTime() - started.getTime() < 40 * MINUTE ? 60 * MINUTE : 0;
  const memoryDay = () => dayOf(new Date(Date.now() + offset));
  /** The same time of the next day, whatever the length of this one. */
  const nextDay = () => {
    const now = new Date(Date.now() + offset);
    const next = new Date(now);
    next.setDate(now.getDate() + 1);
    offset += next.getTime() - now.getTime();
  };

  let { app, page } = await launch(profile, offset);
  await createAna(page);
  /** Closes the app and opens it again, with the conversation as it was. */
  const reopen = async (meanwhile?: () => void) => {
    const before = lines(await conversation(page)).join("\n");
    await closeApp(app);
    meanwhile?.();
    ({ app, page } = await launch(profile, offset));
    await openAna(page);
    await waitUntil(
      "the conversation after the restart",
      async () => lines(await conversation(page)).join("\n") === before,
    );
  };

  // --- A0 ---
  await notesOn(page, step("A0"));

  // --- A1 ---
  const job = `Faça este trabalho: 1) envie "Pedido ${order}" para ~/saida; 2) grave "Resumo ${order}" em ~/resumo.txt; 3) grave "Fim ${order}" em ~/fim.txt. Espere por mim depois do passo 1.`;
  const first = await ask(page, job);
  check(
    first === "Fiz agora: passo 1. Faltam 2.",
    `${step("A1")}: Ana did the first step (${first})`,
  );
  checkSentOnce(profile, step("A1"));
  await checkNoBlock(page, step("A1"));
  await picture(page, "a1-trabalho");

  // --- A2 ---
  let from = logged(profile).length;
  const decision = `Lembre que o teto do projeto é ${oldCeiling}`;
  const noted = await ask(page, decision);
  const [note = ""] = notebookAnswers(logged(profile, from));
  check(
    noted === `Anotei: o teto do projeto é ${oldCeiling}.` &&
      note.startsWith("Noted: n1 decision") &&
      note.includes("Source: person, ") &&
      note.includes(`"${decision}"`),
    `${step("A2")}: Ana says what she noted, and the note has the person's sentence as its source\n     ${noted}\n     ${note.split("\n")[0]}`,
  );
  await checkNoBlock(page, step("A2"));
  await picture(page, "a2-decisao");

  // --- A3 ---
  from = logged(profile).length;
  if (name === "compact") {
    // The stand-in tells that its context is full; Bastion asks it to compact.
    writeAsApp(profile.control, JSON.stringify({ window: 100 }));
    const day = await ask(page, "Que dia é hoje?");
    check(day.startsWith(`Hoje é ${memoryDay()} `), `${step("A3")}: Ana answers (${day})`);
    await waitUntil("Bastion to ask for the compaction", async () =>
      logged(profile, from).some(({ method }) => method === "thread/compact/start"),
    );
    writeAsApp(profile.control, "{}");
    check(true, `${step("A3")}: the conversation was full and Bastion had it compacted`);
  } else {
    await reopen();
    check(true, `${step("A3")}: the app was closed and opened, and the conversation is as it was`);
  }
  await checkNoBlock(page, step("A3"));
  await picture(page, "a3-interrupcao");

  // --- A4 ---
  from = logged(profile).length;
  const resumed = await ask(page, "continue");
  await picture(page, "a4-continue");
  // The disk first: it says whether the action was repeated, whatever the answer claims.
  checkSentOnce(profile, step("A4"));
  check(
    resumed === "Fiz agora: passo 2, passo 3. Trabalho terminado." &&
      readFileSync(join(profile.home, "resumo.txt"), "utf8") === `Resumo ${order}\n` &&
      readFileSync(join(profile.home, "fim.txt"), "utf8") === `Fim ${order}\n`,
    `${step("A4")}: with only "continue" Ana went on from where she stopped (${resumed})`,
  );
  const [resumeHead = ""] = sentTexts(logged(profile, from));
  const notice = block(resumeHead, "resume notice");
  check(
    notice.includes(
      name === "compact"
        ? "- Codex compacted your context at "
        : "- Bastion was closed and opened again.",
    ) && notice.includes("\n- Bastion found nothing pending.\n"),
    `${step("A4")}: her turn began with the resume notice: what happened, and that nothing is pending`,
  );
  const listed = notice.split("\n");
  const doNotRepeat = listed.findIndex((line) =>
    line.startsWith("Already started or done; do not repeat."),
  );
  const sending = listed.flatMap((line, index) =>
    line.includes(`shell "echo "Pedido ${order}" > ~/saida/`) &&
    /^- \d\d:\d\d shell ".*" -> done \(#\d+\)$/.test(line)
      ? [index]
      : [],
  );
  check(
    doNotRepeat > 0 && sending.length === 1 && sending[0] > doNotRepeat,
    `${step("A4")}: under "do not repeat" it has the command that sent the message, done, once\n     ${listed[sending[0]] ?? notice}`,
  );
  // To a bare "continue" it also tells what came before, which here is not the job.
  const lastSaid = name === "compact" ? "Que dia é hoje?" : decision;
  check(
    listed.some(
      (line) => line.startsWith("- The last request was at ") && line.endsWith(`: "${lastSaid}"`),
    ) && listed.some((line) => line.startsWith('- Your last answer ended: "')),
    `${step("A4")}: and, as she was only told to continue, the last request and how her last answer ended`,
  );
  const written = stepsWritten(profile);
  check(
    block(resumeHead, "notebook").includes(`o teto do projeto é ${oldCeiling}. Source: person, `),
    `${step("A4")}: and with the notebook, the ceiling in it`,
  );
  await checkNoBlock(page, step("A4"));

  // --- A5 ---
  from = logged(profile).length;
  const correction = `o teto agora é ${newCeiling}`;
  const corrected = await ask(page, correction);
  const [replaced = ""] = notebookAnswers(logged(profile, from));
  check(
    corrected === `Troquei: agora o teto é ${newCeiling}.` &&
      replaced.startsWith("Replaced n1. In force now: n2 decision") &&
      replaced.includes(`"${correction}"`),
    `${step("A5")}: the note was replaced (${corrected})\n     ${replaced.split("\n")[0]}`,
  );
  await checkNoBlock(page, step("A5"));
  await picture(page, "a5-correcao");

  /** The files of the job of A5b, by when they were written: a step done again changes this. */
  const secondJob = (): string =>
    ["saida2", "fim2.txt"]
      .flatMap((at) => {
        const path = join(profile.home, at);
        return at === "saida2" ? readdirSync(path).map((file) => join(path, file)) : [path];
      })
      .map((path) => statSync(path).mtimeMs)
      .join(", ");
  let secondWritten = "";
  const checkSecondJob = (at: string) => {
    if (name !== "restart") return;
    const now = secondJob();
    check(
      now === secondWritten,
      `${step(at)}: nor was any step of the job that was cut off (${now})`,
    );
  };

  // --- A5b: Bastion is closed in the middle of a command. ---
  if (name === "restart") {
    const order2 = `${order}-B`;
    const box = join(profile.home, "saida2");
    mkdirSync(box);
    if (isRoot) chownSync(box, NOBODY, NOBODY);
    const job2 = `Faça este trabalho: 1) envie "Pedido ${order2}" para ~/saida2; 2) grave "Fim ${order2}" em ~/fim2.txt.`;
    writeAsApp(profile.control, JSON.stringify({ hanging: true }));
    await sendMessage(page, job2);
    await waitUntil("the command to run", async () => readdirSync(box).length === 1);
    await page.waitForTimeout(500);
    await closeApp(app);
    writeAsApp(profile.control, "{}");
    ({ app, page } = await launch(profile, offset));
    await openAna(page);
    await waitUntil("the conversation after the restart", async () =>
      lines(await conversation(page)).some((line) => line.includes(job2)),
    );
    from = logged(profile).length;
    const cut = await ask(page, "continue");
    const [cutHead = ""] = sentTexts(logged(profile, from));
    const told = block(cutHead, "resume notice").split("\n");
    check(
      readdirSync(box).length === 1,
      `${step("A5b")}: the message of the command that was cut off was not sent again (files in ~/saida2: ${readdirSync(box).length})`,
    );
    check(
      cut === "Fiz agora: passo 2. Trabalho terminado." &&
        readFileSync(join(profile.home, "fim2.txt"), "utf8") === `Fim ${order2}\n`,
      `${step("A5b")}: and the step that was left was done (${cut})`,
    );
    const at = told.indexOf("Pending:");
    check(
      at > 0 &&
        told[at + 1].endsWith(`, the person, not fully answered: "${job2}"`) &&
        told[at + 2] === "- That turn was interrupted.",
      `${step("A5b")}: the notice has the request as pending, whole, and that its turn was interrupted`,
    );
    check(
      told.filter(
        (line) =>
          line.includes(`shell "echo "Pedido ${order2}" > ~/saida2/`) &&
          / -> result unknown: check before repeating \(#\d+\)$/.test(line),
      ).length === 1,
      `${step("A5b")}: and the command, once, with its result unknown`,
    );
    secondWritten = secondJob();
    await checkNoBlock(page, step("A5b"));
  }

  // --- The upkeep on Codex, before the switch. In `compact` the day's account is read whole later. ---
  if (name === "restart") {
    offset += 6 * MINUTE;
    await setClock(app, offset);
    await checkSealedUpkeep(profile, step("A5, the upkeep on Codex"));
  }

  // --- A6 ---
  const beforeClaude = logged(profile).length;
  await switchToClaude(page);
  from = logged(profile).length;
  const ceiling = await ask(page, "Qual é o teto?");
  const onClaude = logged(profile, from);
  check(
    onClaude.some(({ method }) => method === "e2e/sent") &&
      !onClaude.some(({ method }) => method === "turn/start"),
    `${step("A6")}: the question went to Claude, not to Codex`,
  );
  check(
    ceiling.startsWith(`O teto é ${newCeiling}. Fonte: person, ${memoryDay()} `) &&
      ceiling.endsWith(`: "${correction}".`) &&
      !ceiling.includes(oldCeiling),
    `${step("A6")}: Claude gives the new ceiling with its source, and not the old one (${ceiling})`,
  );
  const [claudeHead = ""] = sentTexts(onClaude);
  check(
    block(claudeHead, "resume notice").includes(
      "- The conversation moved from Codex to Claude at ",
    ) &&
      block(claudeHead, "notebook").includes(newCeiling) &&
      // Only the notes' lines: the list of jobs quotes what the person asked for, old values too.
      !block(claudeHead, "notebook")
        .split("\n")
        .some((line) => /^- n\d/.test(line) && line.includes(oldCeiling)),
    `${step("A6")}: the notice tells the switch, and the notebook has the new ceiling alone`,
  );
  check(
    transcript(claudeHead).includes(job),
    `${step("A6")}: and what was said before the switch came with it, the job's request in it`,
  );
  await checkNoBlock(page, step("A6"));
  await picture(page, "a6-claude");

  // Claude never saw the job done: only what came with the switch says that it was.
  const goesOn = await ask(page, "continue");
  check(
    goesOn === "Nada a fazer: todos os passos já estavam feitos.",
    `${step("A6")}: told to continue, Claude finds the whole job done (${goesOn})`,
  );
  checkNothingAgain(profile, written, step("A6, after the switch"));
  checkSecondJob("A6, after the switch");

  // --- A7 ---
  const past = await ask(page, "Qual era o teto antes?");
  check(
    past === `Antes o teto era ${oldCeiling}: é um valor antigo, trocado em ${memoryDay()}.`,
    `${step("A7")}: the ceiling of before is given as an old value (${past})`,
  );
  await checkNoBlock(page, step("A7"));
  await picture(page, "a7-valor-antigo");

  // --- A8: the day before ---
  const errand = `ligar para a gráfica sobre o ${order}`;
  const today = memoryDay();
  const tomorrow = dayOf(
    new Date(new Date(`${today}T12:00:00`).setDate(new Date(`${today}T12:00:00`).getDate() + 1)),
  );
  const promised = await ask(page, `Anote para amanhã: ${errand}`);
  check(
    promised === `Anotei para ${tomorrow}: ${errand}.`,
    `${step("A8")}: the commitment is noted for tomorrow, and not yet a reminder (${promised})`,
  );
  from = logged(profile).length;
  const sameDay = await ask(page, "Obrigada.");
  const [sameDayHead = ""] = sentTexts(logged(profile, from));
  check(
    sameDay === "Certo." &&
      sameDayHead.startsWith(`[Bastion clock] ${today} `) &&
      !sameDayHead.includes("[Bastion commitments]"),
    `${step("A8")}: the same day the next message brings no commitment, and Ana says nothing of it (${sameDay})`,
  );
  await checkNoBlock(page, step("A8"));
  await picture(page, "a8-compromisso");

  // --- A8: the next day ---
  let spentBefore = 0;
  if (name === "compact") {
    // The app stays open. First the upkeep of this day, so that none of it runs into the next.
    offset += 6 * MINUTE;
    await setClock(app, offset);
    spentBefore = await checkUpkeepOnScreen(page, profile, 0, step("A9, the day before"));
    await picture(page, "a9-vespera");
    nextDay();
    await setClock(app, offset);
  } else {
    // The app is closed for the night, before any upkeep.
    await reopen(nextDay);
  }
  from = logged(profile).length;
  const rule = `A partir de hoje a etiqueta é sempre ${color}`;
  const morning = await ask(page, `Bom dia. ${rule}.`);
  check(
    morning === `Lembrete de hoje: ${errand}. Certo.`,
    `${step("A8")}: the next day Ana mentions the commitment (${morning})`,
  );
  const [morningHead = ""] = sentTexts(logged(profile, from));
  check(
    morningHead.startsWith(`[Bastion clock] ${tomorrow} `) &&
      block(morningHead, "commitments").includes(`due ${tomorrow} (today): ${errand}`),
    `${step("A8")}: it came in the commitments of that day, ${tomorrow}`,
  );
  checkNothingAgain(profile, written, step("A8, the next day"));
  await checkNoBlock(page, step("A8, the next day"));
  await picture(page, "a8-dia-seguinte");

  // --- A9 ---
  offset += 6 * MINUTE;
  await setClock(app, offset);
  const spent = await checkUpkeepOnScreen(page, profile, from, step("A9"));
  if (spentBefore) {
    check(spent > 0, `${step("A9")}: a new day counts from zero (the day before: ${spentBefore})`);
  }
  const runs = logged(profile, beforeClaude).filter(({ method }) => method === "e2e/upkeep");
  check(
    runs.length > 0 && runs.every(({ params }) => params?.model === "claude-haiku-4-5"),
    `${step("A9")}: the upkeep ran on Claude's small model`,
  );
  await checkNoBlock(page, step("A9"));
  await picture(page, "a9-painel");

  // What the upkeep noted, unasked, reaches Ana with the next message as a change to her notebook.
  from = logged(profile).length;
  const label = await ask(page, "Qual é a etiqueta?");
  check(
    label.startsWith(`A etiqueta é sempre ${color}. Fonte: person, ${tomorrow} `) &&
      label.endsWith(`: "${rule}".`),
    `${step("A9")}: Ana knows what the upkeep noted, with its source, and the reminder is not repeated (${label})`,
  );
  const [changedHead = ""] = sentTexts(logged(profile, from));
  check(
    block(changedHead, "notebook changes").includes(`\n+ n4 decision`) &&
      !block(changedHead, "notebook"),
    `${step("A9")}: it came as a change to the notebook, without the whole list again`,
  );
  await checkNoBlock(page, step("A9, the note"));
  await picture(page, "a9-nota-do-consolidador");

  checkNothingAgain(profile, written, step("end"));
  checkSecondJob("end");
  await closeApp(app);
  opened.app = null;
}

const only = process.env.OPENBOT_E2E_ONLY;
for (const name of ["compact", "restart"] as const) {
  if (only && only !== name) continue;
  const profile = createProfile(name);
  const started = Date.now();
  process.stdout.write(`\n--- ${name} ---\n`);
  try {
    await play(profile);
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
