// End-to-end check of group chat (phase 01 of the chat-em-grupo evolution, "grupo-com-agentes")
// in the real built Bastion app: the owner's exercise, replayed in the visible UI.
//
//   bun run test:groups-e2e          (builds, then runs this script)
//
// It launches out/main through Electron with a fresh userData folder and HOME and the scripted
// stand-in for `codex app-server` (scripts/e2e/fake-codex.cjs; no Claude CLI), then: creates the
// agents Bia and Caio; asks Bia for a pilot plan for 40 customers and Caio who handles support;
// from Bia's conversation "Add to group…" creates "Piloto"; adds the agent Caio and Caio's
// conversation; checks the preview with no model call before Start; starts and sees Caio quote
// Bia; holds a voice and intervenes "e se forem 5 clientes?" (no reply to the old question
// appears); asks "@caio, dá para atender?" (only Caio answers); asks about Friday's weather (the
// utterance shows the web search); asks "manda isso por e-mail ao time" (a card; Refuse; nothing
// is sent); pauses, closes and relaunches (the group is listed, paused, in the same order); and
// opens Bia's and Caio's conversations (unchanged, nothing of the group in them).
//
// Needs Playwright. On a headless Linux host the script re-runs itself under `xvfb-run`. As
// root, Electron runs as `nobody`. Screenshots go to OPENBOT_E2E_SHOTS, else
// /tmp/groups-e2e-shots.
import { spawnSync } from "node:child_process";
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
  getByText(text: string | RegExp, options?: { exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): Locator;
  locator(selector: string): Locator;
  innerText(): Promise<string>;
  textContent(): Promise<string | null>;
  getAttribute(name: string): Promise<string | null>;
  isVisible(): Promise<boolean>;
  isDisabled(): Promise<boolean>;
  scrollIntoViewIfNeeded(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  waitFor(options?: { state?: string; timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
  check(): Promise<void>;
}
interface Page extends Locator {
  url(): string;
  evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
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
interface BotView {
  id: string;
  name: string;
  kind?: string;
}
interface MessageView {
  id: string;
  author: string;
  text: string;
  turnId?: string;
  status?: string;
}
interface UtteranceView {
  id: string;
  seq: number;
  author: { kind: string; participationId?: string; name?: string };
  text: string;
  state: string;
  quoteUtteranceId: string | null;
  toolsUsed: string[];
  error?: string | null;
}
interface GroupView {
  id: string;
  title: string;
  state: string;
  participations: Array<{ id: string; kind: string; botId: string; removedAt: string | null }>;
  utterances: UtteranceView[];
  actions: Array<{ id: string; state: string; request: { kind: string } }>;
  rounds: Array<{ state: string }>;
}
interface OpenbotWindow {
  openbot: {
    agent: {
      listBots(): Promise<BotView[]>;
      readConversation(botId: string): Promise<{ messages: MessageView[] }>;
    };
    groups: {
      list(): Promise<Array<{ id: string; title: string }>>;
      get(id: string): Promise<GroupView>;
    };
    email: { board(): Promise<{ sends: unknown[] }> };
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
    const globalRoot = spawnSync("npm", ["root", "-g"], { encoding: "utf8" }).stdout?.trim();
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

// --- Temporary folders: userData, HOME and the fake's control file. ---
const root = mkdtempSync(join(tmpdir(), "bastion-groups-e2e-"));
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
let control: Record<string, unknown> = {};
setControl({});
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

const screenshotDir = process.env.OPENBOT_E2E_SHOTS || join(tmpdir(), "groups-e2e-shots");
mkdirSync(screenshotDir, { recursive: true });

/** Changes what the fake answers next: parentReply for agents, voice "hold" or "reply". */
function setControl(patch: Record<string, unknown>): void {
  control = { ...control, ...patch };
  writeFileSync(controlPath, JSON.stringify(control));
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
    OPENBOT_E2E_CONTROL: controlPath,
    OPENBOT_E2E_CODEX_LOG: codexLog,
    // No OS keychain here: secrets (none are stored in this run) would use the basic vault.
    OPENBOT_ALLOW_BASIC_SECRET: "1",
  });
  const args = [projectRoot, `--user-data-dir=${userData}`];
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

/** Brings the group's newest message, or its newest card, into view before a screenshot. */
async function showLatest(page: Page, selector = "[data-message-id]"): Promise<void> {
  const latest = page.getByRole("region", { name: "Group conversation" }).locator(selector).last();
  if (await latest.count()) await latest.scrollIntoViewIfNeeded().catch(() => undefined);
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

const api = {
  bots: (page: Page) =>
    page.evaluate(() => (window as unknown as OpenbotWindow).openbot.agent.listBots()),
  conversation: (page: Page, botId: string) =>
    page.evaluate(
      (id) => (window as unknown as OpenbotWindow).openbot.agent.readConversation(id),
      botId,
    ),
  group: (page: Page, groupId: string) =>
    page.evaluate((id) => (window as unknown as OpenbotWindow).openbot.groups.get(id), groupId),
  groups: (page: Page) =>
    page.evaluate(() => (window as unknown as OpenbotWindow).openbot.groups.list()),
  emailBoard: (page: Page) =>
    page.evaluate(() => (window as unknown as OpenbotWindow).openbot.email.board()),
};

function navButton(page: Page, label: string): Locator {
  return page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: label, exact: true });
}

async function openSection(page: Page, label: "Threads" | "Agents"): Promise<Locator> {
  const button = navButton(page, label);
  if ((await button.getAttribute("aria-current")) !== "page") await button.click();
  const list = page.getByRole("navigation", {
    name: label === "Threads" ? "Thread list" : "Bot list",
  });
  await list.waitFor();
  return list;
}

async function openAgent(page: Page, name: string): Promise<void> {
  const list = await openSection(page, "Agents");
  await list.locator("button.bot-row").filter({ hasText: name }).first().click();
  await page
    .getByRole("textbox", { name: /^Message / })
    .first()
    .waitFor();
}

async function createAgent(page: Page, name: string, role: string): Promise<BotView> {
  const before = (await api.bots(page)).length;
  await openSection(page, "Agents");
  const option = page.getByRole("option", { name: "Create new agent" });
  if (!(await option.count())) await page.getByRole("button", { name: "New agent" }).click();
  await option.click();
  const creation = page.getByRole("article", { name: "Create agent" });
  await creation.getByRole("button", { name: /^Onboarding model/ }).click();
  await page
    .getByRole("dialog", { name: "Choose agent model" })
    .getByRole("option", { name: /^Luna/ })
    .click();
  await creation.getByLabel("New agent name").fill(name);
  await creation.getByLabel("What it's for").fill(role);
  await creation.getByRole("button", { name: "Continue" }).click();
  await creation.getByRole("button", { name: "Write it myself" }).click();
  await creation.getByRole("button", { name: "Save" }).click();
  await page.getByRole("article", { name: "Create agent" }).waitFor({ state: "detached" });
  return waitUntil(`the agent ${name}`, async () => {
    const bots = await api.bots(page);
    return bots.length === before + 1 ? bots.find((bot) => bot.name === name) : undefined;
  });
}

async function askAgent(page: Page, text: string, reply: string): Promise<void> {
  setControl({ parentReply: reply });
  const composer = page.getByRole("textbox", { name: /^Message / }).first();
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByText(reply).first().waitFor({ timeout: 20_000 });
}

function codexMessages(): Array<{ method?: string; params?: Record<string, unknown> }> {
  return readFileSync(codexLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });
}

/** Model calls the fake saw: every turn started, on any thread. */
function turnStarts(): number {
  return codexMessages().filter((message) => message.method === "turn/start").length;
}

function voiceThreadStarts(): number {
  return codexMessages().filter(
    (message) =>
      message.method === "thread/start" &&
      String(message.params?.developerInstructions ?? "").includes("Group voice:"),
  ).length;
}

function shown(group: GroupView): UtteranceView[] {
  return [...group.utterances]
    .filter((item) => item.state === "published")
    .sort((left, right) => left.seq - right.seq);
}

/** A comparable view of a conversation: what its screen shows, in order. */
function conversationView(messages: MessageView[]): string {
  return JSON.stringify(
    messages
      .filter((message) => message.text.trim())
      .map((message) => [message.author, message.text.trim()]),
  );
}

async function groupComposerSend(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: "Message the group" });
  await composer.click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

async function waitIdle(page: Page, groupId: string, label: string): Promise<GroupView> {
  return waitUntil(
    label,
    async () => {
      const group = await api.group(page, groupId);
      return group.rounds.at(-1)?.state === "completed" ? group : undefined;
    },
    30_000,
  );
}

const BIA_ASK = "plano de piloto para 40 clientes";
const BIA_REPLY = "Plano de piloto: 4 semanas, 40 clientes, check-in semanal.";
const CAIO_ASK = "quem atende o suporte?";
const CAIO_REPLY = "O suporte é atendido pelo time do Caio, 10 clientes por semana.";
const OLD_QUESTION = "qual o prazo do piloto?";
const CORRECTION = "e se forem 5 clientes?";
const MENTION_TEXT = ", dá para atender?";
const WEATHER = "alguém confere a previsão do tempo de sexta?";
const EMAIL = "manda isso por e-mail ao time";
const BEFORE_PAUSE = "resumam o plano final";
const WHILE_PAUSED = "e o orçamento?";
const GROUP_ONLY = [OLD_QUESTION, CORRECTION, "dá para atender", WEATHER, EMAIL, BEFORE_PAUSE];
let app: ElectronApplication | null = null;

try {
  let launched = await launch();
  app = launched.app;
  let page = launched.page;

  // --- 1: the agents Bia and Caio, and their own conversations. ---
  const bia = await createAgent(page, "Bia", "Planejamento");
  const caio = await createAgent(page, "Caio", "Suporte");
  check(true, "the agents Bia and Caio exist (Codex)");
  await openAgent(page, "Bia");
  await askAgent(page, BIA_ASK, BIA_REPLY);
  await openAgent(page, "Caio");
  await askAgent(page, CAIO_ASK, CAIO_REPLY);
  await shot(page, "01-conversa-do-caio.png");
  const biaBefore = conversationView((await api.conversation(page, bia.id)).messages);
  const caioBefore = conversationView((await api.conversation(page, caio.id)).messages);
  check(
    biaBefore.includes(BIA_REPLY) && caioBefore.includes(CAIO_REPLY),
    "Bia and Caio answered in their own conversations",
  );
  const turnsBeforeGroup = turnStarts();

  // --- 2: "Add to group…" from Bia's conversation creates "Piloto". ---
  await openAgent(page, "Bia");
  await page.getByRole("button", { name: "Add to group…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add Bia to a group" });
  await dialog.waitFor();
  await dialog.getByLabel(/This conversation/).check();
  await dialog.getByLabel("New group").check();
  await dialog.getByRole("textbox", { name: "Group title" }).fill("Piloto");
  await shot(page, "02-adicionar-ao-grupo.png");
  await dialog.getByRole("button", { name: "Add to group" }).click();
  await dialog.waitFor({ state: "detached" });
  const pane = page.getByRole("region", { name: "Group", exact: true });
  await pane.waitFor();
  const groupId = await waitUntil(
    "the group Piloto",
    async () => (await api.groups(page)).find((group) => group.title === "Piloto")?.id,
  );
  check(
    (await pane.getByRole("region", { name: "Shared excerpt" }).count()) > 0 ||
      (await pane.innerText()).includes(BIA_REPLY),
    "Bia's conversation joins with its last question and reply as the excerpt",
  );

  // --- 3: the agent Caio and Caio's conversation. ---
  const add = pane.getByRole("combobox", { name: "Add participant" });
  await add.selectOption(`agent|${caio.id}`);
  await pane.getByRole("button", { name: "Add", exact: true }).click();
  await waitUntil("Caio in the group", async () =>
    (await api.group(page, groupId)).participations.some(
      (item) => item.kind === "agent" && item.botId === caio.id,
    ),
  );
  await add.selectOption(`agent-conversation|${caio.id}`);
  await pane.getByRole("button", { name: "Add", exact: true }).click();
  await waitUntil("Caio's conversation in the group", async () =>
    (await api.group(page, groupId)).participations.some(
      (item) => item.kind === "agent-conversation" && item.botId === caio.id,
    ),
  );
  const done = pane.getByRole("button", { name: "Done" });
  if (await done.count()) await done.click();

  // --- 4: the preview, with no model call before Start. ---
  const preview = pane.getByRole("region", { name: "Before you start" });
  await preview.waitFor();
  const previewText = await preview.innerText();
  check(
    previewText.includes("Nothing is sent to any model until you start") &&
      (await preview.locator("li.group-preview-row").count()) === 3,
    "the preview lists the three participants before Start",
  );
  check(
    previewText.includes("Codex") && previewText.includes(CAIO_REPLY),
    "the preview shows the provider and what Caio's conversation brings",
  );
  check(
    turnStarts() === turnsBeforeGroup && voiceThreadStarts() === 0,
    "inviting and previewing called no model",
  );
  await shot(page, "03-previa.png");

  // --- 5: Start; Caio answers Bia's plan, quoting her. ---
  // From here the person's Codex declares its own MCP server and has ChatGPT apps (codex_apps):
  // voices must turn both off, and Codex must confirm they are off before a voice's turn.
  setControl({ nativeServers: ["gmail_mcp"] });
  await preview.getByRole("button", { name: "Start" }).click();
  let group = await waitIdle(page, groupId, "the first round to end");
  const voiceStarts = codexMessages().filter(
    (message) =>
      message.method === "thread/start" &&
      String(message.params?.developerInstructions ?? "").includes("Group voice:"),
  );
  check(
    voiceStarts.length > 0 &&
      voiceStarts.every((message) => {
        const config = (message.params?.config ?? {}) as Record<string, unknown>;
        return (
          config["features.apps"] === false &&
          config["features.plugins"] === false &&
          config["features.shell_tool"] === false &&
          config["features.unified_exec"] === false &&
          config["mcp_servers.gmail_mcp.enabled"] === false
        );
      }),
    "voice threads turn off Codex's own apps, plugins, declared MCP servers and shell",
  );
  check(
    voiceStarts.every((message) => {
      const cwd = String(message.params?.cwd ?? "");
      return cwd.includes("group-voices") && !message.params?.runtimeWorkspaceRoots;
    }),
    "voices run in the group's own empty folder, never an agent's workspace",
  );
  check(
    codexMessages().some(
      (message) => message.method === "mcpServerStatus/list" && message.params?.threadId,
    ),
    "Codex's own servers are checked on the voice's thread before its turn",
  );
  check(
    !(await preview.isVisible()) &&
      (await pane.getByRole("button", { name: /^Participants \(\d+\)$/ }).isVisible()) &&
      (await pane.getByRole("region", { name: "Group conversation" }).isVisible()),
    "after Start the participants and preview fold away and the conversation is in view",
  );
  const firstRound = shown(group);
  const biaLine = firstRound.find((item) => item.author.name === "Bia");
  const caioQuote = firstRound.find(
    (item) => item.author.name === "Caio" && item.quoteUtteranceId === biaLine?.id,
  );
  check(biaLine && caioQuote, "a Caio utterance quotes Bia's");
  await pane.getByText("Replying to Bia").first().waitFor();
  check(voiceThreadStarts() > 0, "each utterance ran on its own voice thread");
  await showLatest(page);
  await shot(page, "04-caio-cita-bia.png");
  {
    const threadList = await openSection(page, "Threads");
    const groupRow = threadList.locator("button.group-row").filter({ hasText: "Piloto" }).first();
    await groupRow.waitFor();
    check(
      (await groupRow.innerText()).includes("Idle"),
      "a group whose round ended is listed as Idle, not Not started",
    );
    await groupRow.click();
    await pane.waitFor();
  }

  // --- 6: a voice held; the person intervenes; no reply to the old question appears. ---
  setControl({ voice: "hold" });
  await groupComposerSend(page, OLD_QUESTION);
  await pane
    .getByText(/is answering…/)
    .first()
    .waitFor({ timeout: 20_000 });
  await showLatest(page);
  await shot(page, "05-voz-respondendo.png");
  await groupComposerSend(page, CORRECTION);
  await waitUntil("the correction to be recorded", async () =>
    shown(await api.group(page, groupId)).some((item) => item.text === CORRECTION),
  );
  setControl({ voice: "reply" });
  group = await waitIdle(page, groupId, "the corrected round to end");
  const correctionSeq = shown(group).find((item) => item.text === CORRECTION)?.seq ?? 0;
  const afterCorrection = shown(group).filter((item) => item.seq > correctionSeq);
  check(
    afterCorrection.length > 0 &&
      afterCorrection.every((item) => !item.text.includes(OLD_QUESTION)) &&
      afterCorrection.some((item) => item.text.includes(CORRECTION)),
    "after the intervention only answers to the new question appear",
  );
  check(
    group.utterances.every(
      (item) =>
        item.state !== "published" ||
        item.author.kind === "person" ||
        !item.text.includes(OLD_QUESTION),
    ),
    "no reply to the old question was published",
  );
  await showLatest(page);
  await shot(page, "06-intervencao.png");

  // --- 7: "@caio, dá para atender?": only Caio answers. ---
  const caioAgent = group.participations.find(
    (item) => item.kind === "agent" && item.botId === caio.id,
  );
  const composer = page.getByRole("textbox", { name: "Message the group" });
  await composer.click();
  await page.keyboard.type("@Caio");
  const picker = page.getByRole("listbox");
  await picker.waitFor();
  await picker
    .getByRole("option", { name: /^Caio$|^Caio\b(?!.*conversation)/ })
    .first()
    .click();
  await page.keyboard.type(MENTION_TEXT);
  await page.keyboard.press("Enter");
  const mentionSeq = await waitUntil(
    "the mention to be recorded",
    async () =>
      shown(await api.group(page, groupId)).find((item) => item.text.includes("dá para atender"))
        ?.seq,
  );
  group = await waitIdle(page, groupId, "the mention round to end");
  const mentionReplies = shown(group).filter((item) => item.seq > mentionSeq);
  check(
    mentionReplies.length > 0 &&
      mentionReplies.every((item) => item.author.participationId === caioAgent?.id),
    `only Caio answers the mention (${mentionReplies.map((item) => item.author.name).join(", ")})`,
  );
  await showLatest(page);
  await shot(page, "07-mencao-caio.png");

  // --- 8: Friday's weather: a voice searches, and the utterance shows it. ---
  await groupComposerSend(page, WEATHER);
  group = await waitIdle(page, groupId, "the weather round to end");
  const weatherSeq = shown(group).find((item) => item.text === WEATHER)?.seq ?? 0;
  const searched = shown(group).find(
    (item) => item.seq > weatherSeq && item.toolsUsed.some((tool) => tool.startsWith("web_search")),
  );
  check(searched, "a voice searched the web for the weather");
  await pane
    .getByText(/Used: web_search/)
    .first()
    .waitFor();
  check(true, "the utterance shows the web search it used");
  await showLatest(page);
  await shot(page, "08-pesquisa-na-fala.png");

  // --- 9: "manda isso por e-mail ao time": a card; Refuse; nothing is sent. ---
  await groupComposerSend(page, EMAIL);
  const card = pane.locator("section.group-action-card").first();
  await card.waitFor({ timeout: 20_000 });
  const cardText = await card.innerText();
  check(
    cardText.includes("Send email") &&
      cardText.includes("time@example.com") &&
      cardText.includes("Plano do piloto") &&
      cardText.includes("Proposed by"),
    "the card says who proposed it and exactly what would be sent",
  );
  const confirm = card.getByRole("button", { name: "Confirm" });
  check(
    (await confirm.isDisabled()) && cardText.includes("Connect Gmail"),
    "Confirm stays closed while Gmail is not connected, with the reason",
  );
  await pane
    .getByText(/Used: Proposed: Send email/)
    .first()
    .waitFor();
  check(true, "the utterance lists the proposal among the tools it used");
  await showLatest(page, "section.group-action-card");
  await shot(page, "09-cartao-de-email.png");
  await card.getByRole("button", { name: "Refuse" }).click();
  await waitUntil("the refusal", async () =>
    (await api.group(page, groupId)).actions.every((action) => action.state === "refused"),
  );
  await card.getByText("Refused: nothing was done.").waitFor();
  check((await api.emailBoard(page)).sends.length === 0, "nothing was sent: no email send exists");
  await waitIdle(page, groupId, "the email round to end");
  await showLatest(page);
  await shot(page, "10-recusado.png");

  // --- 10: Pause, close, relaunch: listed, paused, same order. ---
  setControl({ voice: "hold" });
  await groupComposerSend(page, BEFORE_PAUSE);
  await pane
    .getByText(/is answering…/)
    .first()
    .waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  group = await waitUntil("the group to pause", async () => {
    const current = await api.group(page, groupId);
    return current.state === "paused" ? current : undefined;
  });
  const orderBefore = shown(group).map((item) => `${item.seq}:${item.id}`);
  await showLatest(page);
  await shot(page, "11-pausado.png");
  setControl({ voice: "reply" });
  const firstProcess = app.process();
  await Promise.race([
    app.close().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 10_000)),
  ]);
  if (firstProcess.exitCode === null && firstProcess.signalCode === null)
    firstProcess.kill("SIGKILL");
  app = null;
  const voiceTurnsBeforeRelaunch = voiceThreadStarts();
  launched = await launch();
  app = launched.app;
  page = launched.page;
  const threads = await openSection(page, "Threads");
  const row = threads.locator("button.group-row").filter({ hasText: "Piloto" }).first();
  await row.waitFor({ timeout: 20_000 });
  check(
    (await row.innerText()).includes("Paused"),
    "after the relaunch the group is listed, paused",
  );
  await row.click();
  await page.getByRole("region", { name: "Group", exact: true }).waitFor();
  group = await api.group(page, groupId);
  check(group.state === "paused", "the group came back paused");
  check(
    JSON.stringify(shown(group).map((item) => `${item.seq}:${item.id}`)) ===
      JSON.stringify(orderBefore),
    "the group's messages came back in the same order, with no duplicate",
  );
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  check(
    voiceThreadStarts() === voiceTurnsBeforeRelaunch,
    "no voice spoke by itself after the relaunch",
  );
  check(
    group.actions.every((action) => action.state === "refused"),
    "the refused card stays refused",
  );
  await showLatest(page);
  await shot(page, "12-apos-reinicio.png");

  // --- 11: Bia's and Caio's conversations: unchanged, nothing of the group in them. ---
  await openAgent(page, "Bia");
  const biaAfter = conversationView((await api.conversation(page, bia.id)).messages);
  const biaScreen = await page.evaluate(() => document.body.innerText);
  await shot(page, "13-conversa-da-bia.png");
  await openAgent(page, "Caio");
  const caioAfter = conversationView((await api.conversation(page, caio.id)).messages);
  const caioScreen = await page.evaluate(() => document.body.innerText);
  await shot(page, "14-conversa-do-caio.png");
  check(biaAfter === biaBefore, "Bia's conversation is exactly as before the group");
  check(caioAfter === caioBefore, "Caio's conversation is exactly as before the group");
  check(
    GROUP_ONLY.every((text) => !biaScreen.includes(text) && !caioScreen.includes(text)),
    "nothing of the group shows in Bia's or Caio's conversation",
  );
  const stores = ["bots.json", "conversation-log.json", "mailbox.json"]
    .map((name) => join(userData, name))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, "utf8"));
  check(
    stores.every((text) => GROUP_ONLY.every((needle) => !text.includes(needle))),
    "no group text was written to the agents' stores",
  );

  // --- 12: a native server Codex keeps on: a message while paused stays paused; on Resume the
  // voice fails closed, with the reason, and no turn reaches Codex. ---
  setControl({ nativeLeak: "gmail_mcp" });
  const groupsList = await openSection(page, "Threads");
  await groupsList.locator("button.group-row").filter({ hasText: "Piloto" }).first().click();
  const groupPane = page.getByRole("region", { name: "Group", exact: true });
  await groupPane.waitFor();
  await groupComposerSend(page, WHILE_PAUSED);
  group = await waitUntil("the message while paused to be recorded", async () => {
    const current = await api.group(page, groupId);
    return shown(current).some((item) => item.text === WHILE_PAUSED) ? current : undefined;
  });
  check(
    group.state === "paused" && group.rounds.at(-1)?.state === "paused",
    "a message while paused is recorded and the round stays paused",
  );
  const turnsBeforeLeak = turnStarts();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  group = await waitUntil("the voice to fail closed", async () => {
    const current = await api.group(page, groupId);
    return current.utterances.some((item) => item.state === "no-response") ? current : undefined;
  });
  const failed = group.utterances.find((item) => item.state === "no-response");
  check(
    String(failed?.error ?? "").includes("connected apps"),
    "a voice whose Codex keeps its own server on does not respond, and says why",
  );
  await groupPane
    .getByText(/Didn't respond: Codex has its own connected apps/)
    .first()
    .waitFor();
  check(turnStarts() === turnsBeforeLeak, "no voice turn reached Codex with its own server on");
  await showLatest(page);
  await shot(page, "15-servidor-nativo-recusado.png");
} catch (error) {
  failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  if (app) {
    const appProcess = app.process();
    try {
      await app
        .windows()[0]
        ?.screenshot({ path: join(screenshotDir, "failure.png") })
        .catch(() => undefined);
    } catch {
      // The window may be gone.
    }
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    if (appProcess.exitCode === null && appProcess.signalCode === null) appProcess.kill("SIGKILL");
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
