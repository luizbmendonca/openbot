// End-to-end check of standalone threads (phase 01 of the threads-soltas evolution) in the real
// built Bastion app.
//
//   bun run test:threads-e2e          (builds, then runs this script)
//
// It launches out/main through Electron with a fresh userData folder and HOME, the scripted
// stand-in for `codex app-server` (scripts/e2e/fake-codex.cjs) and a local HTTP server with four
// fictitious supplier pages, then plays the owner's scenario in the visible UI: create the agent
// Lia, which accepts research; open Threads and press "+"; ask for a comparison of three
// suppliers (an ephemeral research child) and then "peça à Lia para pesquisar o quarto
// fornecedor" (list_agents, then a research child on the "agent" route run by Lia); see both
// children in the thread's Subagents panel and their results with sources in the thread; check
// the Agents list did not change; write a Context "Thread prompt" and check the next turn's
// developer instructions carry it; check the title came from the first message and rename it;
// relaunch with the same profile and find the thread with its title, history and research;
// delete it and check ~/OpenBot/Threads/<id> is gone.
//
// Then phase 02 (agente na thread): start a thread with Lia from "+", ask and check the model got
// Lia's instructions while Lia's own conversation gained nothing; switch to Rui, and remove him
// while a message waits in the queue, each with its note in the right place; follow a third agent
// and delete it, and the thread continues; see Lia's prompt in Context with its warning; relaunch
// and find the choice, the notes and their order.
//
// Then phase 03 (rotinas e transformar): a new thread gets a routine in its Routines tab, fired by
// hand and by a signed webhook, which names the thread; Routines shows its current name; no
// workflow step offers it; deleting it warns about the routine. "Turn into agent" is refused
// during a turn, then makes the agent Nina with the same session, folder, routine and history, and
// makes another agent from the thread that follows Lia, who does not change. Relaunch: all stays.
//
// Needs Playwright. On a headless Linux host the script re-runs itself under `xvfb-run`. As
// root, Electron runs as `nobody`. Screenshots go to OPENBOT_E2E_SCREENSHOTS, else
// /tmp/threads-e2e-shots.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// --- Minimal Playwright surface used here (Playwright is not a project dependency). ---
interface Locator {
  click(options?: { timeout?: number; button?: "left" | "right" }): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  last(): Locator;
  nth(index: number): Locator;
  filter(options: { hasText?: string | RegExp; has?: Locator }): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByTestId(id: string): Locator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): Locator;
  locator(selector: string): Locator;
  innerText(): Promise<string>;
  textContent(): Promise<string | null>;
  getAttribute(name: string): Promise<string | null>;
  isVisible(): Promise<boolean>;
  scrollIntoViewIfNeeded(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  waitFor(options?: { state?: string; timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
  evaluate(fn: (element: HTMLElement) => void): Promise<void>;
}
interface Page extends Locator {
  url(): string;
  evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
  keyboard: {
    type(text: string): Promise<void>;
    press(key: string): Promise<void>;
  };
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}
interface ElectronApplication {
  firstWindow(): Promise<Page>;
  windows(): Page[];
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
interface RunView {
  id: string;
  status: string;
  route: string;
  executorBotId: string;
  childThreadId: string | null;
  childTurnId: string | null;
  deliveredMessageId: string | null;
  question: string;
  pages: Array<{
    url: string;
    state: string;
    origin: string;
    capturePath?: string;
  }>;
  findings: Array<{
    claim: string;
    url: string;
    quote: string;
    verified: boolean;
  }>;
  pending: string[];
}
interface BoardView {
  runs: RunView[];
  revocations: Record<string, string[]>;
}
interface BotView {
  id: string;
  name: string;
  kind?: string;
  acceptsResearch?: boolean;
  agentId?: string;
  updatedAt?: string | null;
  workspacePath: string;
  description: string;
  threadId?: string | null;
}
interface RoutineView {
  id: string;
  name: string;
  botId: string;
}
interface RoutineBoardView {
  routines: RoutineView[];
  occurrences: Array<{ trigger: string; state: string; botId: string }>;
  webhook: { origin: string | null };
}
interface MessageView {
  id: string;
  author: string;
  text: string;
  itemType?: string;
}
interface OpenbotWindow {
  openbot: {
    research: { board(): Promise<BoardView> };
    routines: {
      board(): Promise<RoutineBoardView>;
      configureWebhook(routineId: string, key: string): Promise<unknown>;
    };
    agent: {
      listBots(): Promise<BotView[]>;
      updateBot(input: { botId: string; description: string }): Promise<BotView>;
      readConversation(botId: string): Promise<{ messages: MessageView[] }>;
    };
  };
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
  process.stderr.write("Playwright is required: npm i -g playwright (or a local install).\n");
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

// --- Fixture server: four fictitious supplier pages; every request is logged. ---
const fixtures: Record<string, string> = {};
for (const name of ["fornecedor-a", "fornecedor-b", "fornecedor-c", "fornecedor-d"]) {
  fixtures[`/${name}`] = readFileSync(join(scriptsRoot, "e2e", "fixtures", `${name}.html`), "utf8");
}
const requestLog: string[] = [];
const server = createServer((request, response) => {
  const path = request.url ?? "/";
  requestLog.push(`${request.method} ${path}`);
  const body = fixtures[path];
  if (body === undefined) {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Fixture server did not start.");
const origin = `http://127.0.0.1:${address.port}`;
const PAGE_A = `${origin}/fornecedor-a`;
const PAGE_B = `${origin}/fornecedor-b`;
const PAGE_C = `${origin}/fornecedor-c`;
const PAGE_D = `${origin}/fornecedor-d`;
// --- Temporary folders: userData, HOME and the fake's control file. ---
const root = mkdtempSync(join(tmpdir(), "bastion-threads-e2e-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const controlPath = join(root, "control.json");
const codexLog = join(root, "codex.jsonl");
mkdirSync(userData);
mkdirSync(home);
// Skips the provider choice screen: the app's own setup record, Codex chosen.
writeFileSync(
  join(userData, "openbot-setup-v2.json"),
  `${JSON.stringify({ version: 2, preferredProvider: "codex", completedAt: new Date().toISOString() })}\n`,
);
setControl("script", "open");
writeFileSync(codexLog, "");
if (isRoot) {
  chmodSync(root, 0o755);
  for (const path of [
    userData,
    home,
    controlPath,
    codexLog,
    join(userData, "openbot-setup-v2.json"),
  ]) {
    chownSync(path, NOBODY, NOBODY);
  }
}

const screenshotDir = process.env.OPENBOT_E2E_SCREENSHOTS || join(tmpdir(), "threads-e2e-shots");
mkdirSync(screenshotDir, { recursive: true });
const screenshots: string[] = [];

/** What the fake child does next: the full script or "hold"; a closed gate holds its submit. */
function setControl(
  child: "script" | "hold",
  gate: "open" | "closed",
  parent: { parentReply?: string; parent?: "wait" } = {},
): void {
  writeFileSync(controlPath, JSON.stringify({ child, gate, ...parent }));
  if (isRoot) chownSync(controlPath, NOBODY, NOBODY);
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
    OPENBOT_E2E_ORIGIN: origin,
    OPENBOT_E2E_CONTROL: controlPath,
    OPENBOT_E2E_CODEX_LOG: codexLog,
    OPENBOT_E2E_CODEX_TURNS: join(home, "codex-turns.json"),
  });
  const args = [projectRoot, `--user-data-dir=${userData}`];
  // OPENBOT_E2E_SCALE=2 takes the screenshots at twice the pixels.
  const scale = process.env.OPENBOT_E2E_SCALE;
  if (scale) args.push(`--force-device-scale-factor=${scale}`);
  if (isRoot || process.platform === "linux") args.push("--no-sandbox");
  const app = await electron.launch({
    executablePath: electronExecutable(),
    args,
    env,
    timeout: 60_000,
  });
  await app.firstWindow();
  // The embedded browser's restored tabs are pages too: the app's window is the one not on the
  // fixture origin.
  const page = await waitUntil("the app window", async () =>
    app.windows().find((candidate) => !candidate.url().startsWith(origin)),
  );
  // A larger window than the default so a screenshot holds the reply and the card's header.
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

async function quit(app: ElectronApplication): Promise<void> {
  const appProcess = app.process();
  await Promise.race([
    app.close().catch(() => undefined),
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
  screenshots.push(path);
  process.stdout.write(`screenshot ${path}\n`);
}

async function listBots(page: Page): Promise<BotView[]> {
  return page.evaluate(() => (window as unknown as OpenbotWindow).openbot.agent.listBots());
}

async function board(page: Page): Promise<BoardView> {
  return page.evaluate(() => (window as unknown as OpenbotWindow).openbot.research.board());
}

async function sendMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: /^Message / });
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

function subagentsToggle(page: Page): Locator {
  return page.getByTestId("subagents-toggle");
}

function subagentsPanel(page: Page): Locator {
  return page.getByTestId("subagents-panel");
}

async function openSubagents(page: Page): Promise<Locator> {
  const toggle = subagentsToggle(page);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const panel = subagentsPanel(page);
  await panel.waitFor();
  await panel.getByRole("tab", { name: "Subagents" }).click();
  const back = panel.getByRole("button", { name: "Back to subagents" });
  if (await back.count()) await back.click();
  return panel;
}

async function closeSubagents(page: Page): Promise<void> {
  const toggle = subagentsToggle(page);
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  await waitUntil(
    "the Subagents panel to close",
    async () => (await toggle.getAttribute("aria-expanded")) !== "true",
  );
}

function runRow(page: Page, runId: string): Locator {
  return subagentsPanel(page).locator(`[data-testid="subagent-row"][data-run-id="${runId}"]`);
}

// Result cards of the main conversation, not the copy inside a child chat in the sidebar.
const MAIN = ':not([data-testid="subagents-panel"] *)';

function cards(page: Page): Locator {
  return page.locator(`[data-testid="research-result-card"]${MAIN}`);
}

function cardFor(page: Page, runId: string): Locator {
  return page.locator(`[data-testid="research-result-card"][data-run-id="${runId}"]${MAIN}`);
}

async function newRun(page: Page, known: Set<string>, label: string): Promise<RunView> {
  const run = await waitUntil(
    label,
    async () => (await board(page)).runs.find((candidate) => !known.has(candidate.id)),
    30_000,
  );
  known.add(run.id);
  return run;
}

function navButton(page: Page, label: string): Locator {
  return page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", {
    name: label,
    exact: true,
  });
}

/** Opens the Threads (or Agents) section of the sidebar. */
async function openSection(page: Page, label: "Threads" | "Agents"): Promise<Locator> {
  const button = navButton(page, label);
  if ((await button.getAttribute("aria-current")) !== "page") await button.click();
  const list = page.getByRole("navigation", {
    name: label === "Threads" ? "Thread list" : "Bot list",
  });
  await list.waitFor();
  return list;
}

function rowsOf(list: Locator): Locator {
  return list.locator("button.bot-row");
}

async function rowNames(list: Locator): Promise<string[]> {
  const rows = rowsOf(list);
  const names: string[] = [];
  for (let index = 0; index < (await rows.count()); index += 1) {
    names.push(((await rows.nth(index).locator("strong").first().textContent()) ?? "").trim());
  }
  return names;
}

function codexMessages(): Array<{
  method?: string;
  params?: Record<string, unknown>;
}> {
  return readFileSync(codexLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          method?: string;
          params?: Record<string, unknown>;
        },
    );
}

/** The app's own rule for a thread title (agent-service titleFromText). */
function titleFromText(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((candidate) => candidate.replace(/\s+/g, " ").trim())
      .find((candidate) => candidate.length > 0) ?? "";
  const chars = [...line];
  return chars.length > 60 ? `${chars.slice(0, 59).join("").trimEnd()}…` : line;
}

/** Creates an agent with the prompt the app suggests; the picker for new agents must be open. */
async function createAgent(page: Page, name: string, purpose: string): Promise<void> {
  await page.getByRole("option", { name: "Create new agent" }).click();
  const creation = page.getByRole("article", { name: "Create agent" });
  await creation.getByRole("button", { name: /^Onboarding model/ }).click();
  await page
    .getByRole("dialog", { name: "Choose agent model" })
    .getByRole("option", { name: /Luna/ })
    .click();
  await creation.getByLabel("New agent name").fill(name);
  await creation.getByLabel("What it's for").fill(purpose);
  await creation.getByRole("button", { name: "Continue" }).click();
  await creation.getByRole("button", { name: "Write it myself" }).click();
  await creation.getByRole("button", { name: "Save" }).click();
  await page.getByRole("article", { name: "Create agent" }).waitFor({ state: "detached" });
}

async function agentNamed(page: Page, name: string): Promise<BotView> {
  return waitUntil(`the agent ${name}`, async () =>
    (await listBots(page)).find((bot) => bot.kind !== "thread" && bot.name === name),
  );
}

async function conversation(page: Page, botId: string): Promise<MessageView[]> {
  const read = await page.evaluate(
    (id) => (window as unknown as OpenbotWindow).openbot.agent.readConversation(id),
    botId,
  );
  return read.messages;
}

async function agentNotes(page: Page, botId: string): Promise<string[]> {
  return (await conversation(page, botId))
    .filter((message) => message.itemType === "agentChanged")
    .map((message) => message.text);
}

/** Chooses the agent the open thread follows, in its header. */
async function chooseThreadAgent(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: /^Thread agent:/ }).click();
  await page
    .getByRole("dialog", { name: "Choose thread agent" })
    .getByRole("option", { name, exact: true })
    .click();
  await page.getByRole("button", { name: `Thread agent: ${name}`, exact: true }).waitFor();
}

/** Opens a thread of the Threads list by its title. */
async function openThread(page: Page, title: string): Promise<void> {
  await rowsOf(await openSection(page, "Threads"))
    .filter({ hasText: title })
    .first()
    .click();
  await page.getByRole("button", { name: "Rename thread" }).waitFor();
}

async function routines(page: Page): Promise<RoutineBoardView> {
  return page.evaluate(() => (window as unknown as OpenbotWindow).openbot.routines.board());
}

/** The open conversation's Routines tab. */
async function openRoutinesTab(page: Page): Promise<Locator> {
  const panel = await openSubagents(page);
  await panel.getByRole("tab", { name: /^Routines/ }).click();
  return panel;
}

/** Runs `probe` with a rail panel open (Routines, Workflows), then closes it. */
async function inPanel(
  page: Page,
  name: string,
  probe: (panel: Locator) => Promise<void>,
): Promise<void> {
  await navButton(page, name).click();
  const panel = page.getByRole("dialog", { name, exact: true });
  await panel.waitFor();
  await probe(panel);
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await panel.waitFor({ state: "detached" });
}

/** Opens "Turn into agent" from a thread's row. */
async function openTurnIntoAgent(page: Page, title: string): Promise<Locator> {
  await rowsOf(await openSection(page, "Threads"))
    .filter({ hasText: title })
    .first()
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Thread actions" })
    .getByRole("menuitem", { name: "Turn into agent…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Turn into agent" });
  await dialog.waitFor();
  return dialog;
}

/** The session of the last turn with this message. */
function sessionOf(text: string): unknown {
  return codexMessages().findLast(
    (message) => message.method === "turn/start" && JSON.stringify(message.params).includes(text),
  )?.params?.threadId;
}

/** The open conversation's messages, without the sidebar's previews. */
function chat(page: Page): Locator {
  return page.locator(".conversation-scroll").first();
}

/** Sends a message the fake answers with `reply`, and waits for that answer. */
async function ask(page: Page, text: string, reply: string): Promise<void> {
  setControl("script", "open", { parentReply: reply });
  await sendMessage(page, text);
  await chat(page).getByText(reply, { exact: true }).waitFor({ timeout: 20_000 });
}

/** The texts appear once each in the open conversation, from top to bottom in this order. */
async function shownInOrder(page: Page, texts: string[]): Promise<boolean> {
  const shown = await chat(page).innerText();
  const places = texts.map((text) => shown.indexOf(text));
  return (
    texts.every((text, index) => places[index] >= 0 && shown.lastIndexOf(text) === places[index]) &&
    places.every((place, index) => index === 0 || place > places[index - 1])
  );
}

/** The developer instructions the model holds when the turn with this message starts. */
function instructionsAt(text: string, workspacePath: string): string {
  const messages = codexMessages();
  const turn = messages.findIndex(
    (message) => message.method === "turn/start" && JSON.stringify(message.params).includes(text),
  );
  if (turn < 0) throw new Error(`No turn carried "${text}"`);
  const session = messages[turn].params?.threadId;
  const before = messages.slice(0, turn);
  const injected = before.findLast(
    (message) => message.method === "thread/inject_items" && message.params?.threadId === session,
  );
  if (injected) return injectedText(injected.params);
  const start = before.findLast(
    (message) => message.method === "thread/start" && message.params?.cwd === workspacePath,
  );
  return String(start?.params?.developerInstructions ?? "");
}

/** The same for the last turn with this message, in a session this Codex has injected into. */
function instructionsAtLast(text: string): string {
  const messages = codexMessages();
  const turn = messages.findLastIndex(
    (message) => message.method === "turn/start" && JSON.stringify(message.params).includes(text),
  );
  return injectedText(
    messages
      .slice(0, turn)
      .findLast(
        (message) =>
          message.method === "thread/inject_items" &&
          message.params?.threadId === messages[turn]?.params?.threadId,
      )?.params,
  );
}

function injectedText(params: Record<string, unknown> | undefined): string {
  const items = (params?.items ?? []) as Array<{ content?: Array<{ text?: string }> }>;
  return items.flatMap((item) => (item.content ?? []).map((part) => part.text ?? "")).join("\n");
}

const FIRST = `Compare estes três fornecedores: ${PAGE_A} ${PAGE_B} ${PAGE_C}`;
const ASK_LIA = "peça à Lia para pesquisar o quarto fornecedor";
const THREAD_PROMPT = "responda sempre em tópicos";
const AFTER_PROMPT = "Resuma a comparação para mim";
const RENAMED = "Fornecedores CX-40";
// Phase 02. No message names Lia: the fake would start a research for "Lia".
const ASKS = {
  lia: "Qual fornecedor de caixas tem o melhor prazo?",
  rui: "E o contrato, tem algum risco?",
  busy: "Liste as cláusulas de multa",
  waiting: "Resuma tudo em uma frase",
  test: "Confira os totais do pedido",
  after: "Continue sem agente, por favor",
  back: "Volte aos fornecedores: qual escolher?",
};
const REPLIES = {
  lia: "O fornecedor Beta entrega em 5 dias úteis, o menor prazo dos três.",
  rui: "Há um risco: a cláusula 7 renova o contrato sem aviso prévio.",
  busy: "As multas estão nas cláusulas 7 e 9, ambas de 10% do valor mensal.",
  waiting: "Em resumo: Beta tem o melhor prazo e o contrato pede ajuste na cláusula 7.",
  test: "Os totais conferem com os três orçamentos.",
  after: "Sigo daqui: os totais e as cláusulas já foram conferidos.",
  back: "Escolha o Beta: melhor prazo e preço de R$ 3,90 por caixa.",
};
const NOTES = [
  "Switched from Lia to Rui",
  "Stopped following Rui",
  "Now following Teste",
  "Teste was deleted. This thread continues without an agent.",
  "Now following Lia",
];
// Phase 03.
const ROUTINE_NAME = "Notícias de IA";
const ROUTINE_ASK = "resuma as notícias de IA";
const ROUTINE_REPLIES = [
  "Hoje: um modelo aberto novo e duas rodadas de investimento.",
  "Pelo webhook: saiu a versão final do modelo aberto.",
  "| Notícia | Data |\nNina resume em tabela.",
];
const NEWS_THREAD = "Radar de IA";
const NINA_PROMPT = "Responda sempre em tabela.";
const NINA_NOTE = "This thread became the agent Nina.";
const BIA_NOTE = "This thread became the agent Bia.";
const knownRuns = new Set<string>();
let app: ElectronApplication | null = null;

try {
  let launched = await launch();
  app = launched.app;
  let page = launched.page;

  // --- 1: the agent Lia, which accepts research. ---
  await createAgent(page, "Lia", "Pesquisa de fornecedores");
  const lia = await waitUntil("the agent Lia", async () => {
    const bots = await listBots(page);
    return bots.length === 1 && bots[0].name === "Lia" ? bots[0] : undefined;
  });
  await page.getByRole("button", { name: "View agent settings" }).click();
  const settings = page.getByRole("complementary", { name: "Agent settings" });
  await settings.getByRole("switch", { name: "Accepts research from other agents" }).click();
  await waitUntil("Lia to accept research", async () =>
    (await listBots(page)).find((bot) => bot.id === lia.id && bot.acceptsResearch),
  );
  check(true, "Lia accepts research from other agents");
  await settings.getByRole("button", { name: "Close details" }).click();
  const agentsBefore = await rowNames(await openSection(page, "Agents"));
  check(agentsBefore.join(",") === "Lia", `the Agents list holds Lia only (${agentsBefore})`);

  // --- 2: Threads, "+", the comparison of three suppliers. ---
  const threadList = await openSection(page, "Threads");
  check(
    (await navButton(page, "Threads").getAttribute("aria-current")) === "page",
    "the Threads item of the navigation is open",
  );
  // The Threads "+" offers New thread and New group (Chat em grupo).
  await page.getByRole("button", { name: "New thread or group" }).click();
  await page.getByRole("menuitem", { name: "New thread", exact: true }).click();
  const thread = await waitUntil("the new thread", async () =>
    (await listBots(page)).find((bot) => bot.kind === "thread"),
  );
  await page.getByRole("button", { name: "Rename thread" }).waitFor();
  await shot(page, "01-nova-thread.png");
  await sendMessage(page, FIRST);
  const first = await newRun(page, knownRuns, "the ephemeral research run");
  await cardFor(page, first.id).waitFor({ timeout: 30_000 });
  check(first.route === "ephemeral", "the comparison runs on the ephemeral route");
  const expectedTitle = titleFromText(FIRST);
  await waitUntil("the title from the first message", async () =>
    (await listBots(page)).find((bot) => bot.id === thread.id && bot.name === expectedTitle),
  );
  check(
    (await page.getByRole("button", { name: "Rename thread" }).innerText()).trim() ===
      expectedTitle && (await rowNames(threadList)).includes(expectedTitle),
    `the thread is titled from its first message ("${expectedTitle}")`,
  );

  // --- 3: "peça à Lia ...": list_agents, then the "agent" route run by Lia. ---
  await sendMessage(page, ASK_LIA);
  const second = await newRun(page, knownRuns, "the research run by Lia");
  check(
    second.route === "agent" && second.executorBotId === lia.id,
    "the second research runs on the agent route, by Lia",
  );
  await cardFor(page, second.id).waitFor({ timeout: 30_000 });
  const listed = codexMessages().some(
    (message) =>
      message.method === undefined &&
      JSON.stringify(message).includes('\\"name\\":\\"Lia\\"') &&
      JSON.stringify(message).includes("acceptsResearch"),
  );
  check(listed, "the thread listed the agents and saw Lia");
  await page.getByText("The research result arrived.").nth(1).waitFor({ timeout: 20_000 });
  check((await cards(page).count()) === 2, "two research result cards arrived in the thread");
  const liaCard = cardFor(page, second.id);
  const liaFinding = await liaCard.getByTestId("research-finding").first().innerText();
  check(
    liaFinding.includes(`Source: ${PAGE_D}`) &&
      liaFinding.includes("A caixa modelo CX-40 custa R$ 4,20 por unidade na Delta"),
    "Lia's result shows its source and quote",
  );
  const firstFinding = await cardFor(page, first.id)
    .getByTestId("research-finding")
    .filter({ hasText: "A caixa modelo CX-40 custa R$ 4,80" })
    .first()
    .innerText();
  check(firstFinding.includes(`Source: ${PAGE_A}`), "the comparison result shows its sources");
  await liaCard.scrollIntoViewIfNeeded();
  await shot(page, "02-resultados-na-thread.png");

  const panel = await openSubagents(page);
  await runRow(page, second.id).waitFor();
  const rows = panel.getByTestId("subagent-row");
  check((await rows.count()) === 2, "the thread's Subagents panel lists two children");
  const liaRow = await runRow(page, second.id).innerText();
  const firstRow = await runRow(page, first.id).innerText();
  check(liaRow.includes("Lia"), `one child is run by Lia (${liaRow.replace(/\s+/g, " ")})`);
  check(!firstRow.includes("Lia"), "the other child is the temporary helper");
  await shot(page, "03-subagentes-da-thread.png");

  // --- 4: the Agents list did not change. ---
  const agentsAfter = await rowNames(await openSection(page, "Agents"));
  check(
    agentsAfter.join(",") === agentsBefore.join(",") && !agentsAfter.includes(expectedTitle),
    `the Agents list is unchanged, no thread in it (${agentsAfter})`,
  );
  await shot(page, "04-lista-de-agentes.png");
  const backToThreads = await openSection(page, "Threads");
  await rowsOf(backToThreads).filter({ hasText: expectedTitle }).first().click();
  await page.getByRole("button", { name: "Rename thread" }).waitFor();

  // --- 5: the Context "Thread prompt" reaches the next turn's developer instructions. ---
  await openSubagents(page);
  await subagentsPanel(page).getByRole("tab", { name: "Context" }).click();
  const context = subagentsPanel(page).getByRole("region", { name: "Context" });
  await context.waitFor();
  check(
    (await context.getByText("Thread prompt", { exact: true }).count()) === 1,
    "the thread's Context shows the Thread prompt",
  );
  await context.getByRole("button", { name: "Edit" }).click();
  await context.getByRole("textbox", { name: "Edit thread prompt" }).fill(THREAD_PROMPT);
  await context.getByRole("button", { name: "Save" }).click();
  await context.getByRole("button", { name: "Edit" }).waitFor();
  await waitUntil("the thread prompt to be saved", async () =>
    (await listBots(page)).find(
      (bot) => bot.id === thread.id && bot.description.trim() === THREAD_PROMPT,
    ),
  );
  await shot(page, "05-prompt-da-thread.png");
  await closeSubagents(page);
  const logBefore = codexMessages().length;
  await sendMessage(page, AFTER_PROMPT);
  await page.getByText("Answering in bullet points.").first().waitFor({ timeout: 20_000 });
  const after = codexMessages().slice(logBefore);
  const turn = after.find(
    (message) =>
      message.method === "turn/start" && JSON.stringify(message.params).includes(AFTER_PROMPT),
  );
  check(turn, "the next message started a turn");
  const instructions = [...codexMessages()]
    .filter(
      (message) =>
        (message.method === "thread/start" || message.method === "thread/resume") &&
        String(message.params?.developerInstructions ?? "").includes("standalone conversation"),
    )
    .map((message) => String(message.params?.developerInstructions));
  const latest = instructions.at(-1) ?? "";
  check(
    latest.includes(`<thread_prompt>\n${THREAD_PROMPT}\n</thread_prompt>`),
    "the next turn's developer instructions carry the thread prompt",
  );
  check(
    !codexMessages().some(
      (message) =>
        (message.method === "thread/start" || message.method === "thread/resume") &&
        !String(message.params?.developerInstructions ?? "").includes("standalone conversation") &&
        String(message.params?.developerInstructions ?? "").includes(THREAD_PROMPT),
    ),
    "the thread prompt reached no other conversation (Lia, the children)",
  );
  await shot(page, "06-resposta-em-topicos.png");

  // --- 6: rename the thread. ---
  await page.getByRole("button", { name: "Rename thread" }).click();
  const titleField = page.getByRole("textbox", { name: "Thread title" });
  await titleField.fill(RENAMED);
  await page.keyboard.press("Enter");
  await waitUntil("the rename to be saved", async () =>
    (await listBots(page)).find((bot) => bot.id === thread.id && bot.name === RENAMED),
  );
  await waitUntil("the sidebar to show the new title", async () =>
    (await rowNames(page.getByRole("navigation", { name: "Thread list" }))).includes(RENAMED),
  );
  check(true, "the thread was renamed in the header and the sidebar");

  // --- 7: relaunch with the same profile. ---
  const workspace = thread.workspacePath;
  check(
    workspace === join(home, "OpenBot", "Threads", thread.id) && existsSync(workspace),
    `the thread's workspace is ~/OpenBot/Threads/<id> (${workspace})`,
  );
  await quit(app);
  app = null;
  launched = await launch();
  app = launched.app;
  page = launched.page;
  const relaunchedList = await openSection(page, "Threads");
  const row = rowsOf(relaunchedList).filter({ hasText: RENAMED }).first();
  await row.waitFor({ timeout: 20_000 });
  await row.click();
  await cardFor(page, second.id).waitFor({ timeout: 20_000 });
  check(
    (await page.getByRole("button", { name: "Rename thread" }).innerText()).trim() === RENAMED,
    "after the relaunch the thread keeps its title",
  );
  const body = await page.evaluate(() => document.body.innerText);
  check(
    body.includes(ASK_LIA) && body.includes(AFTER_PROMPT) && body.includes(PAGE_A),
    "after the relaunch the thread keeps its history",
  );
  check((await cards(page).count()) === 2, "after the relaunch both research results are there");
  await openSubagents(page);
  await runRow(page, second.id).waitFor();
  check(
    (await subagentsPanel(page).getByTestId("subagent-row").count()) === 2,
    "after the relaunch the Subagents panel still lists both children",
  );
  check(
    (await rowNames(await openSection(page, "Agents"))).join(",") === "Lia",
    "after the relaunch the Agents list still holds Lia only",
  );
  await openSection(page, "Threads");
  await rowsOf(page.getByRole("navigation", { name: "Thread list" }))
    .filter({ hasText: RENAMED })
    .first()
    .click();
  await page.getByRole("button", { name: "Rename thread" }).waitFor();
  await shot(page, "07-apos-reinicio.png");

  // --- 8: delete the thread. ---
  await rowsOf(page.getByRole("navigation", { name: "Thread list" }))
    .filter({ hasText: RENAMED })
    .first()
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Thread actions" })
    .getByRole("menuitem", {
      name: "Delete thread",
    })
    .click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  check(
    (await dialog.innerText()).includes(`Delete ${RENAMED}?`),
    "deleting asks for confirmation",
  );
  await shot(page, "08-confirmar-exclusao.png");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await waitUntil("the thread to be gone", async () =>
    (await listBots(page)).every((bot) => bot.id !== thread.id),
  );
  await waitUntil("the thread's folder to be removed", async () => !existsSync(workspace));
  check(true, "the thread and ~/OpenBot/Threads/<id> are gone");
  check(
    (await rowNames(page.getByRole("navigation", { name: "Thread list" }))).length === 0,
    "the Thread list is empty",
  );
  check(
    (await listBots(page)).map((bot) => bot.name).join(",") === "Lia",
    "Lia is untouched by the delete",
  );
  await shot(page, "09-thread-apagada.png");

  // --- 9: phase 02, a thread that follows an agent. Two more agents to choose from. ---
  for (const [name, purpose] of [
    ["Rui", "Revisão de contratos"],
    ["Teste", "Agente de teste"],
  ]) {
    await openSection(page, "Agents");
    await page.getByRole("button", { name: "New agent", exact: true }).click();
    await createAgent(page, name, purpose);
  }
  const rui = await agentNamed(page, "Rui");
  const liaBefore = JSON.stringify([
    (await listBots(page)).find((bot) => bot.id === lia.id),
    await conversation(page, lia.id),
  ]);

  await openSection(page, "Threads");
  await page.getByRole("button", { name: "New thread or group" }).click();
  await page.getByRole("menuitem", { name: "New thread with an agent…" }).click();
  await page
    .getByRole("dialog", { name: "New thread with an agent" })
    .getByRole("option", { name: "Lia", exact: true })
    .click();
  await page.getByRole("button", { name: "Thread agent: Lia", exact: true }).waitFor();
  const followed = await waitUntil("the thread with Lia", async () =>
    (await listBots(page)).find((bot) => bot.kind === "thread" && bot.agentId === lia.id),
  );
  await shot(page, "10-nova-thread-com-agente.png");

  // --- 10: ask; the instructions are Lia's and her own conversation gains nothing. ---
  await ask(page, ASKS.lia, REPLIES.lia);
  const withLia = instructionsAt(ASKS.lia, followed.workspacePath);
  check(
    withLia.includes("You are Lia,") && withLia.includes("Pesquisa de fornecedores"),
    "the thread's instructions are Lia's",
  );
  check((await agentNotes(page, followed.id)).length === 0, "starting with an agent adds no note");

  // --- 11: switch to Rui; the same session gets his instructions, and the thread a note. ---
  await page.getByRole("button", { name: "Thread agent: Lia", exact: true }).click();
  await page.getByRole("dialog", { name: "Choose thread agent" }).waitFor();
  await shot(page, "11-seletor-aberto.png");
  await page.keyboard.press("Escape");
  await chooseThreadAgent(page, "Rui");
  await page.getByText(NOTES[0], { exact: true }).waitFor();
  await ask(page, ASKS.rui, REPLIES.rui);
  check(
    instructionsAt(ASKS.rui, followed.workspacePath).includes(`You are ${rui.name},`),
    "after the switch the same session gets Rui's instructions",
  );
  const untilRui = [ASKS.lia, REPLIES.lia, NOTES[0], ASKS.rui, REPLIES.rui];
  check(await shownInOrder(page, untilRui), "the switch note sits between the two answers");

  // --- 12: remove Rui while he works and another message waits in the queue. ---
  setControl("script", "open", { parentReply: REPLIES.busy, parent: "wait" });
  await sendMessage(page, ASKS.busy);
  await page.getByRole("status", { name: /is working$/ }).waitFor();
  // The button stops the turn now: Enter puts the message in the queue.
  await page.getByRole("textbox", { name: /^Message / }).click();
  await page.keyboard.type(ASKS.waiting);
  await page.keyboard.press("Enter");
  await waitUntil("the waiting message", async () =>
    (await conversation(page, followed.id)).some((message) => message.text === ASKS.waiting),
  );
  await chooseThreadAgent(page, "No agent");
  check(
    !codexMessages().some(
      (message) =>
        message.method === "turn/start" && JSON.stringify(message.params).includes(ASKS.waiting),
    ),
    "the second message waits in the queue while Rui works",
  );
  setControl("script", "open", { parentReply: REPLIES.waiting });
  await chat(page).getByText(REPLIES.waiting, { exact: true }).waitFor({ timeout: 20_000 });
  check(
    instructionsAt(ASKS.busy, followed.workspacePath).includes("You are Rui,") &&
      instructionsAt(ASKS.waiting, followed.workspacePath).includes("standalone conversation"),
    "the turn at work keeps Rui; the message in the queue goes without an agent",
  );
  // Read back from Codex, as when a conversation is opened again.
  await openSection(page, "Agents");
  await openThread(page, titleFromText(ASKS.lia));
  const untilWaiting = [...untilRui, ASKS.busy, REPLIES.busy, NOTES[1], REPLIES.waiting];
  await waitUntil("the conversation read back in order", () => shownInOrder(page, untilWaiting));
  check(true, "read back, each answer stays on its side of the notes, also the queued one's");
  await shot(page, "12-notas-apos-trocas.png");

  // --- 13: follow a test agent and delete it: the thread continues without one. ---
  await chooseThreadAgent(page, "Teste");
  await ask(page, ASKS.test, REPLIES.test);
  await rowsOf(await openSection(page, "Agents"))
    .filter({ hasText: "Teste" })
    .first()
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Agent actions" })
    .getByRole("menuitem", { name: "Delete agent" })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  await openThread(page, titleFromText(ASKS.lia));
  await page.getByRole("button", { name: "Thread agent: No agent", exact: true }).waitFor();
  await page.getByText(NOTES[3], { exact: true }).waitFor();
  await ask(page, ASKS.after, REPLIES.after);
  check(
    instructionsAt(ASKS.after, followed.workspacePath).includes("standalone conversation"),
    "with its agent deleted the thread continues without one",
  );
  await shot(page, "13-agente-apagado.png");

  // --- 14: follow Lia again: Context shows her prompt and warns that it is hers. ---
  await chooseThreadAgent(page, "Lia");
  await page.getByText(NOTES[4], { exact: true }).waitFor();
  await openSubagents(page);
  await subagentsPanel(page).getByRole("tab", { name: "Context" }).click();
  await subagentsPanel(page).getByText("Lia's prompt", { exact: true }).waitFor();
  check(
    (await subagentsPanel(page).getByRole("note").innerText()).includes(
      "This thread follows Lia. Editing here changes Lia everywhere.",
    ),
    "Context shows Lia's prompt and warns that an edit changes Lia everywhere",
  );
  await shot(page, "14-context-com-aviso.png");
  await closeSubagents(page);
  const notes = await agentNotes(page, followed.id);
  check(notes.join("|") === NOTES.join("|"), `one note per change (${notes.join(" | ")})`);
  const liaAfter = JSON.stringify([
    (await listBots(page)).find((bot) => bot.id === lia.id),
    await conversation(page, lia.id),
  ]);
  check(liaAfter === liaBefore, "Lia and her own conversation gained nothing");

  // --- 15: relaunch: the choice, the notes and the order stay, nothing repeated. ---
  await quit(app);
  app = null;
  launched = await launch();
  app = launched.app;
  page = launched.page;
  await openThread(page, titleFromText(ASKS.lia));
  await page.getByRole("button", { name: "Thread agent: Lia", exact: true }).waitFor();
  check(true, "after the relaunch the thread still follows Lia");
  await waitUntil("the whole conversation in order", () =>
    shownInOrder(page, [
      ...untilWaiting,
      NOTES[2],
      ASKS.test,
      REPLIES.test,
      NOTES[3],
      ASKS.after,
      REPLIES.after,
      NOTES[4],
    ]),
  );
  check(
    (await agentNotes(page, followed.id)).join("|") === NOTES.join("|"),
    "after the relaunch the notes are the same, in order, none repeated",
  );
  await ask(page, ASKS.back, REPLIES.back);
  check(
    instructionsAt(ASKS.back, followed.workspacePath).includes("You are Lia,"),
    "after the relaunch the next message goes with Lia's instructions",
  );
  await shot(page, "15-agente-apos-reinicio.png");

  // --- 16: a routine of a new thread, by hand and by webhook; it names the thread. ---
  await openSection(page, "Threads");
  await page.getByRole("button", { name: "New thread or group" }).click();
  await page.getByRole("menuitem", { name: "New thread", exact: true }).click();
  const news = await waitUntil("the thread for the routine", async () =>
    (await listBots(page)).find((bot) => bot.kind === "thread" && bot.id !== followed.id),
  );
  let tab = await openRoutinesTab(page);
  await tab.getByRole("button", { name: "New routine" }).click();
  const routineForm = tab.getByRole("form", { name: "New routine" });
  await routineForm.getByLabel("Name", { exact: true }).fill(ROUTINE_NAME);
  await routineForm.getByLabel("Request", { exact: true }).fill(ROUTINE_ASK);
  await routineForm.getByLabel(/^Schedule/).selectOption("daily");
  await routineForm.getByRole("button", { name: "Save routine" }).click();
  setControl("script", "open", { parentReply: ROUTINE_REPLIES[0] });
  await tab.getByRole("button", { name: `Fire ${ROUTINE_NAME} now` }).click();
  await chat(page).getByText(ROUTINE_REPLIES[0], { exact: true }).waitFor({ timeout: 20_000 });
  const routineTitle = titleFromText(ROUTINE_ASK);
  await waitUntil("the title from the routine", async () =>
    (await listBots(page)).find((bot) => bot.id === news.id && bot.name === routineTitle),
  );
  check(
    await shownInOrder(page, [ROUTINE_ASK, ROUTINE_REPLIES[0]]),
    `the routine's request and reply are in the thread, titled "${routineTitle}"`,
  );
  await shot(page, "16-rotina-da-thread.png");

  const keys = generateKeyPairSync("ed25519");
  const routine = (await routines(page)).routines[0];
  await page.evaluate(
    ([id, key]) => (window as unknown as OpenbotWindow).openbot.routines.configureWebhook(id, key),
    [routine.id, keys.publicKey.export({ type: "spki", format: "pem" }).toString()],
  );
  const event = JSON.stringify({ id: randomUUID(), routineId: routine.id });
  setControl("script", "open", { parentReply: ROUTINE_REPLIES[1] });
  const answer = await fetch(`${(await routines(page)).webhook.origin}/routines/${routine.id}`, {
    method: "POST",
    body: event,
    headers: {
      "x-openbot-signature": sign(null, Buffer.from(event), keys.privateKey).toString("hex"),
    },
  });
  check(answer.status === 200, `the thread's webhook accepts a signed event (${answer.status})`);
  await chat(page).getByText(ROUTINE_REPLIES[1], { exact: true }).waitFor({ timeout: 20_000 });
  check(true, "the webhook's reply is in the thread too");
  await closeSubagents(page);

  await inPanel(page, "Routines", async (panel) => {
    await panel.getByText(`Thread: ${routineTitle}`, { exact: true }).waitFor();
  });
  await page.getByRole("button", { name: "Rename thread" }).click();
  await page.getByRole("textbox", { name: "Thread title" }).fill(NEWS_THREAD);
  await page.keyboard.press("Enter");
  await waitUntil("the rename to be saved", async () =>
    (await listBots(page)).find((bot) => bot.id === news.id && bot.name === NEWS_THREAD),
  );
  await inPanel(page, "Routines", async (panel) => {
    await panel.getByText(`Thread: ${NEWS_THREAD}`, { exact: true }).waitFor();
    await shot(page, "17-pagina-de-rotinas.png");
  });
  check(true, "Routines shows the thread's name, before and after the rename");

  // --- 17: no workflow step for a thread; deleting it warns about its routine. ---
  await inPanel(page, "Workflows", async (panel) => {
    await panel.getByRole("button", { name: "New workflow" }).click();
    const offered = await panel
      .getByRole("form", { name: "New workflow" })
      .getByLabel("Agent", { exact: true })
      .innerText();
    check(
      offered.includes("Lia") && !offered.includes(NEWS_THREAD),
      "a workflow step offers Lia and never the thread",
    );
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  });
  await rowsOf(await openSection(page, "Threads"))
    .filter({ hasText: NEWS_THREAD })
    .first()
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Thread actions" })
    .getByRole("menuitem", { name: "Delete thread" })
    .click();
  const warning = page.getByRole("alertdialog");
  check(
    (await warning.innerText()).includes("Its routine stops; you can point it to another agent"),
    "deleting the thread warns that its routine stops",
  );
  await shot(page, "18-aviso-ao-apagar.png");
  await warning.getByRole("button", { name: "Cancel", exact: true }).click();

  // --- 18: turn into agent: refused during a turn, cancelled, then done. ---
  await openThread(page, NEWS_THREAD);
  setControl("script", "open", { parentReply: "Pronto.", parent: "wait" });
  await sendMessage(page, "Procure mais uma notícia");
  await page.getByRole("status", { name: /is working$/ }).waitFor();
  let turning = await openTurnIntoAgent(page, NEWS_THREAD);
  await turning.getByRole("button", { name: "Turn into agent", exact: true }).click();
  await turning
    .getByText("Stop the current reply before turning this thread into an agent.")
    .waitFor();
  check(
    (await listBots(page)).find((bot) => bot.id === news.id)?.kind === "thread",
    "during a turn it is refused, and the thread stays",
  );
  await turning.getByRole("button", { name: "Cancel", exact: true }).click();
  setControl("script", "open", { parentReply: "Pronto." });
  await chat(page).getByText("Pronto.", { exact: true }).waitFor({ timeout: 20_000 });
  await page.getByRole("status", { name: /is working$/ }).waitFor({ state: "detached" });
  const beforeTurning = (await listBots(page)).find((bot) => bot.id === news.id);
  await (await openTurnIntoAgent(page, NEWS_THREAD))
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  check(
    JSON.stringify((await listBots(page)).find((bot) => bot.id === news.id)) ===
      JSON.stringify(beforeTurning),
    "cancelling changes nothing",
  );
  await page.getByRole("button", { name: "Turn into agent…" }).click();
  turning = page.getByRole("dialog", { name: "Turn into agent" });
  await turning.getByLabel("Agent name").fill("Nina");
  await turning.getByLabel("Agent title").fill("Radar de notícias");
  await turning.getByLabel("Agent prompt").fill(NINA_PROMPT);
  await shot(page, "19-dialogo-avulsa.png");
  await turning.getByRole("button", { name: "Edit agent avatar" }).click();
  await turning.getByRole("button", { name: "Blue character color" }).click();
  await shot(page, "20-dialogo-avatar.png");
  await turning.getByRole("button", { name: "Turn into agent", exact: true }).click();
  await turning.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "View agent settings" }).waitFor();
  const nina = await agentNamed(page, "Nina");
  check(
    nina.id === news.id &&
      nina.workspacePath === news.workspacePath &&
      existsSync(nina.workspacePath) &&
      nina.threadId === beforeTurning?.threadId,
    "Nina keeps the thread's id, folder and session",
  );
  check(
    (await navButton(page, "Agents").getAttribute("aria-current")) === "page" &&
      (await rowNames(page.getByRole("navigation", { name: "Bot list" }))).filter(
        (name) => name === "Nina",
      ).length === 1,
    "Nina is open in Agents, once",
  );
  await chat(page).getByText(NINA_NOTE, { exact: true }).waitFor();
  check((await agentNotes(page, nina.id)).join("|") === NINA_NOTE, "with a single note");
  tab = await openRoutinesTab(page);
  await tab.getByRole("button", { name: `Fire ${ROUTINE_NAME} now` }).waitFor();
  await shot(page, "21-agente-convertido.png");
  check(
    !(await rowNames(await openSection(page, "Threads"))).includes(NEWS_THREAD),
    "the thread left Threads",
  );

  // --- 19: the routine goes on, in the same session, with Nina's profile. ---
  await rowsOf(await openSection(page, "Agents"))
    .filter({ hasText: "Nina" })
    .first()
    .click();
  tab = await openRoutinesTab(page);
  setControl("script", "open", { parentReply: ROUTINE_REPLIES[2] });
  await tab.getByRole("button", { name: `Fire ${ROUTINE_NAME} now` }).click();
  await chat(page).getByText("Nina resume em tabela.").waitFor({ timeout: 20_000 });
  const asNina = instructionsAtLast(ROUTINE_ASK);
  check(
    sessionOf(ROUTINE_ASK) === beforeTurning?.threadId &&
      asNina.includes(NINA_PROMPT) &&
      asNina.includes('"name": "Nina"') &&
      asNina.includes("Use openbot.send_message"),
    "the routine runs in the same session with Nina's profile",
  );
  const newsStart = codexMessages().find(
    (message) => message.method === "thread/start" && message.params?.cwd === news.workspacePath,
  );
  check(
    JSON.stringify(newsStart?.params?.dynamicTools).includes('"send_message"'),
    "that session had send_message since it was a thread",
  );
  await closeSubagents(page);

  // --- 20: the thread that follows Lia: her prompt is the start, and she does not change. ---
  await page.evaluate(
    (botId) =>
      (window as unknown as OpenbotWindow).openbot.agent
        .updateBot({ botId, description: "Cite sempre o prazo de entrega." })
        .then(() => undefined),
    followed.id,
  );
  const liaNow = async () =>
    JSON.stringify((await listBots(page)).find((bot) => bot.id === lia.id));
  const liaKept = await liaNow();
  turning = await openTurnIntoAgent(page, titleFromText(ASKS.lia));
  await turning.getByText(/Lia itself does not change/).waitFor();
  await turning.getByLabel("Agent name").fill("Bia");
  await shot(page, "22-dialogo-com-agente.png");
  await turning.getByRole("button", { name: "Add to the prompt" }).click();
  await turning.getByRole("button", { name: "Turn into agent", exact: true }).click();
  await turning.waitFor({ state: "detached" });
  const bia = await agentNamed(page, "Bia");
  check(
    bia.id === followed.id &&
      bia.description.includes("Pesquisa de fornecedores") &&
      bia.description.endsWith("Cite sempre o prazo de entrega."),
    "Bia starts from Lia's prompt plus the thread's own",
  );
  check((await liaNow()) === liaKept, "Lia is identical");
  const biaNotes = [...NOTES, BIA_NOTE].join("|");
  check((await agentNotes(page, bia.id)).join("|") === biaNotes, "the earlier notes stay");

  // --- 21: relaunch: agents, notes, routine and history stay, nothing repeated. ---
  const said = async (botId: string) =>
    JSON.stringify((await conversation(page, botId)).map((message) => message.text));
  const saidBefore = [await said(nina.id), await said(bia.id)];
  await quit(app);
  app = null;
  launched = await launch();
  app = launched.app;
  page = launched.page;
  const names = await rowNames(await openSection(page, "Agents"));
  check(
    ["Lia", "Nina", "Bia"].every((name) => names.filter((other) => other === name).length === 1),
    `after the relaunch each agent is listed once (${names})`,
  );
  await rowsOf(page.getByRole("navigation", { name: "Bot list" }))
    .filter({ hasText: "Nina" })
    .first()
    .click();
  await chat(page).getByText(NINA_NOTE, { exact: true }).waitFor({ timeout: 20_000 });
  check(
    (await agentNotes(page, nina.id)).join("|") === NINA_NOTE &&
      (await agentNotes(page, bia.id)).join("|") === biaNotes,
    "the notes are the same",
  );
  const saidAfter = [await said(nina.id), await said(bia.id)];
  check(saidAfter.join() === saidBefore.join(), "both histories are the same");
  const kept = await routines(page);
  check(
    kept.routines.length === 1 &&
      kept.routines[0].botId === nina.id &&
      kept.occurrences
        .map((occurrence) => occurrence.trigger)
        .sort()
        .join() === "manual,manual,webhook",
    "the routine and its runs are Nina's",
  );
} catch (error) {
  failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  if (app) {
    const appProcess = app.process();
    try {
      const page = app.windows().find((candidate) => !candidate.url().startsWith(origin));
      await page?.screenshot({ path: join(screenshotDir, "failure.png") }).catch(() => undefined);
    } catch {
      // The window may be gone.
    }
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    if (appProcess.exitCode === null && appProcess.signalCode === null) appProcess.kill("SIGKILL");
  }
  server.close();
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
