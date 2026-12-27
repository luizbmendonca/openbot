// End-to-end check of group chat (phases 01, "grupo-com-agentes", and 02, "subthreads-e-novidades",
// of the chat-em-grupo evolution) in the real built Bastion app: the owner's exercises, replayed in
// the visible UI.
//
//   bun run test:groups-e2e          (builds, then runs this script)
//
// Phase 01 launches out/main through Electron with a fresh userData folder and HOME and the scripted
// stand-in for `codex app-server` (scripts/e2e/fake-codex.cjs; no Claude CLI), then: creates the
// agents Bia and Caio; asks Bia for a pilot plan for 40 customers and Caio who handles support;
// from Bia's conversation "Add to group…" creates "Piloto"; adds the agent Caio and Caio's
// conversation; checks the preview with no model call before Start; starts and sees Caio quote
// Bia; holds a voice and intervenes "e se forem 5 clientes?" (no reply to the old question
// appears); asks "@caio, dá para atender?" (only Caio answers); asks about Friday's weather (the
// utterance shows the web search); asks "manda isso por e-mail ao time" (a card; Refuse; nothing
// is sent); connects Gmail (a local fake SMTP and IMAP server, nothing leaves the machine) and asks
// again: Confirm sends exactly one email, the one on the card; pauses, closes and relaunches (the
// group is listed, paused, in the same order); and opens Bia's and Caio's conversations
// (unchanged, their stored records byte-identical, nothing of the group in them). While the person
// intervenes, the held voice ignores the interrupt and answers late: that reply never appears.
//
// Phase 02 starts from another fresh userData folder: asks Bia for a research on the support's
// capacity (a local fixture page) and, while it runs, adds it to "Piloto" from Subagents; runs a
// workflow whose step fails and is retried, and adds attempt 2; creates "Só subthreads" with those
// two alone; starts and asks "@suporte, quantos clientes cabem?" (only the research answers, that
// it has no result); lets the research finish: a notice, Review, Use this result while a voice is
// held (its late reply never appears) and the next one uses the new number and names v2; adds the
// thread "Agenda da equipe" and asks it about the hours, and promotes it to a group of its own;
// uses the Threads filter; relaunches (groups, versions and the notice not reviewed yet come back);
// and compares the raw records of the agents, the thread, the research and the step.
//
// Needs Playwright. On a headless Linux host the script re-runs itself under `xvfb-run`. As
// root, Electron runs as `nobody`. Screenshots go to OPENBOT_E2E_SHOTS, else
// /tmp/groups-e2e-shots, at twice the pixels (OPENBOT_E2E_SCALE changes it). OPENBOT_E2E_PHASE=1
// or 2 runs that phase alone.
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
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SMTPServer } from "smtp-server";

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
  evaluate<A = unknown>(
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

// The parts of the app's state read through window.openbot for checks.
interface BotView {
  id: string;
  name: string;
  kind?: string;
}
interface ResearchRunView {
  id: string;
  question: string;
  status: string;
}
interface WorkflowRunView {
  id: string;
  step: { state: string; attempt: number; reason: string | null };
  sessions: Array<{ id: string; attempt: number; status: string }>;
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
  roundId?: string | null;
  error?: string | null;
}
interface GroupView {
  id: string;
  title: string;
  state: string;
  participations: Array<{
    id: string;
    origin: { kind: string };
    botId: string;
    identity: { label: string };
    excerptId: string | null;
    removedAt: string | null;
  }>;
  excerpts: Array<{ id: string; participationId: string; version: number; text: string }>;
  utterances: UtteranceView[];
  actions: Array<{
    id: string;
    state: string;
    request: { kind: string };
    decidedAt: string | null;
    resultRef: string | null;
  }>;
  rounds: Array<{ id: string; state: string }>;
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
    research: { board(): Promise<{ runs: ResearchRunView[] }> };
    workflows: { board(): Promise<{ runs: WorkflowRunView[] }> };
    email: {
      board(): Promise<{ sends: Array<{ key: string; state: string; to: string | null }> }>;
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
      "-ac -screen 0 2880x1800x24",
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

// --- The page the research reads. ---
const RESEARCH_PATH = "/capacidade-suporte";
const researchPage = readFileSync(
  join(scriptsRoot, "e2e", "fixtures", "capacidade-suporte.html"),
  "utf8",
);
const fixtureServer = createHttpServer((request, response) => {
  const found = request.url === RESEARCH_PATH;
  response.writeHead(found ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  response.end(found ? researchPage : "not found");
});
await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
const fixtureAddress = fixtureServer.address();
if (!fixtureAddress || typeof fixtureAddress === "string") {
  throw new Error("The fixture server did not start.");
}
const origin = `http://127.0.0.1:${fixtureAddress.port}`;

// --- Temporary folders: the fake's control file, and userData and HOME for each phase. ---
const root = mkdtempSync(join(tmpdir(), "bastion-groups-e2e-"));
const controlPath = join(root, "control.json");
const codexLog = join(root, "codex.jsonl");
let userData = "";
let home = "";
let control: Record<string, unknown> = {};
setControl({});
writeFileSync(codexLog, "");
if (isRoot) {
  chmodSync(root, 0o755);
  chownSync(codexLog, NOBODY, NOBODY);
}

/** An app never opened before, past the provider choice screen: its own setup record, Codex. */
function freshProfile(name: string): void {
  userData = join(root, `${name}-user-data`);
  home = join(root, `${name}-home`);
  const setup = join(userData, "openbot-setup-v2.json");
  mkdirSync(userData);
  mkdirSync(home);
  writeFileSync(
    setup,
    `${JSON.stringify({ version: 2, preferredProvider: "codex", completedAt: new Date().toISOString() })}\n`,
  );
  if (isRoot) for (const path of [userData, home, setup]) chownSync(path, NOBODY, NOBODY);
  control = {};
  setControl({});
}

const screenshotDir = process.env.OPENBOT_E2E_SHOTS || join(tmpdir(), "groups-e2e-shots");
mkdirSync(screenshotDir, { recursive: true });

// --- A fake Gmail: an SMTP server that keeps what it accepts and enough IMAP to connect and to
// find a message by Message-ID. Nothing leaves the machine. ---
const GMAIL_ACCOUNT = "owner.e2e@gmail.com";
const GMAIL_PASSWORD = "abcdefghijklmnop";
interface Mail {
  uid: number;
  messageId: string;
  from: string;
  to: string[];
  subject: string;
  raw: string;
}
const mails: Mail[] = [];

function headerOf(raw: string, name: string): string {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ");
  return new RegExp(`^${name}:\\s*(.*)$`, "im").exec(head)?.[1]?.trim() ?? "";
}

/** The text part of a message as a person reads it (quoted-printable or base64 decoded). */
function mailText(raw: string): string {
  const [head, ...rest] = raw.split(/\r?\n\r?\n/);
  const body = rest.join("\n\n");
  const encoding = /content-transfer-encoding:\s*([\w-]+)/i.exec(head)?.[1]?.toLowerCase();
  if (encoding === "base64")
    return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (encoding === "quoted-printable") {
    const joined = body.replace(/=\r?\n/g, "");
    const bytes: number[] = [];
    for (let index = 0; index < joined.length; index += 1) {
      const hex = joined.slice(index + 1, index + 3);
      if (joined[index] === "=" && /^[0-9A-F]{2}$/i.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 2;
      } else bytes.push(...Buffer.from(joined[index] as string, "utf8"));
    }
    return Buffer.from(bytes).toString("utf8");
  }
  return body;
}

async function startFakeGmail(): Promise<{ smtp: number; imap: number; close: () => void }> {
  const smtp = new SMTPServer({
    secure: false,
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authMethods: ["PLAIN", "LOGIN"],
    logger: false,
    onAuth(auth, _session, callback) {
      if (auth.username === GMAIL_ACCOUNT && auth.password === GMAIL_PASSWORD) {
        callback(null, { user: auth.username });
      } else callback(Object.assign(new Error("Invalid credentials"), { responseCode: 535 }));
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        mails.push({
          uid: mails.length + 1,
          messageId: headerOf(raw, "Message-ID"),
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : "",
          to: session.envelope.rcptTo.map((rcpt) => rcpt.address),
          subject: headerOf(raw, "Subject"),
          raw,
        });
        callback(null, "2.0.0 OK accepted");
      });
    },
  });
  await new Promise<void>((done) => smtp.listen(0, "127.0.0.1", done));
  const smtpAddress = smtp.server.address();
  const quote = (value: string) => `"${value.replace(/["\\]/g, (char) => `\\${char}`)}"`;
  const address = (value: string) => {
    const [user, host] = value.split("@");
    return `((NIL NIL ${quote(user ?? "")} ${quote(host ?? "")}))`;
  };
  const capability = "IMAP4rev1 SPECIAL-USE X-GM-EXT-1";
  const respond = (socket: Socket, line: string) => {
    const [tag, rawCommand = "", ...rest] = line.split(" ");
    const command = rawCommand.toUpperCase();
    const args = rest.join(" ");
    const out: string[] = [];
    let status = "OK done";
    if (command === "CAPABILITY") out.push(`* CAPABILITY ${capability}`);
    else if (command === "LOGIN") {
      status =
        args.includes(GMAIL_ACCOUNT) && args.includes(GMAIL_PASSWORD)
          ? `OK [CAPABILITY ${capability}] authenticated (Success)`
          : "NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)";
    } else if (command === "LIST") {
      if (args === '"" ""') out.push('* LIST (\\Noselect) "/" ""');
      else {
        out.push('* LIST (\\HasNoChildren) "/" "INBOX"');
        out.push('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"');
        out.push('* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"');
      }
    } else if (command === "SELECT" || command === "EXAMINE") {
      out.push(`* ${mails.length} EXISTS`, "* OK [UIDVALIDITY 7] ok");
      out.push(`* OK [UIDNEXT ${mails.length + 1}] ok`);
      status = "OK [READ-ONLY] selected";
    } else if (command === "UID" && (rest[0] ?? "").toUpperCase() === "SEARCH") {
      const wanted =
        /rfc822msgid:([^"\s]+)/i.exec(args)?.[1] ?? /MESSAGE-ID "?<?([^">\s]+)/i.exec(args)?.[1];
      const hits = mails.filter((mail) => mail.messageId.replace(/^<|>$/g, "") === wanted);
      out.push(`* SEARCH${hits.map((mail) => ` ${mail.uid}`).join("")}`);
    } else if (command === "UID" && (rest[0] ?? "").toUpperCase() === "FETCH") {
      const uids = new Set((rest[1] ?? "").split(",").map(Number));
      for (const mail of mails.filter((item) => uids.has(item.uid))) {
        const envelope = `(${quote(new Date().toUTCString())} ${quote(mail.subject)} ${address(mail.from)} NIL NIL ${mail.to.map(address).join("")} NIL NIL NIL ${quote(mail.messageId)})`;
        out.push(
          `* ${mail.uid} FETCH (UID ${mail.uid} X-GM-MSGID ${1790000000000000000n + BigInt(mail.uid)} INTERNALDATE "01-Jan-2026 00:00:00 +0000" ENVELOPE ${envelope})`,
        );
      }
    } else if (command === "LOGOUT") out.push("* BYE bye");
    socket.write([...out, `${tag} ${status}`].map((item) => `${item}\r\n`).join(""));
    if (command === "LOGOUT") socket.end();
  };
  const imap = createServer((socket) => {
    socket.write(`* OK [CAPABILITY ${capability}] fake Gmail ready\r\n`);
    let buffer = "";
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let index = buffer.indexOf("\r\n"); index >= 0; index = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        respond(socket, line);
      }
    });
  });
  await new Promise<void>((done) => imap.listen(0, "127.0.0.1", done));
  const imapAddress = imap.address();
  if (
    !smtpAddress ||
    typeof smtpAddress === "string" ||
    !imapAddress ||
    typeof imapAddress === "string"
  ) {
    throw new Error("The fake Gmail did not start.");
  }
  return {
    smtp: smtpAddress.port,
    imap: imapAddress.port,
    close: () => {
      smtp.close(() => undefined);
      imap.close();
    },
  };
}
const gmail = await startFakeGmail();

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
    OPENBOT_E2E_ORIGIN: origin,
    OPENBOT_E2E_CONTROL: controlPath,
    OPENBOT_E2E_CODEX_LOG: codexLog,
    OPENBOT_E2E_CODEX_TURNS: join(home, "codex-turns.json"),
    OPENBOT_GMAIL_SMTP: `127.0.0.1:${gmail.smtp}`,
    OPENBOT_GMAIL_IMAP: `127.0.0.1:${gmail.imap}`,
    OPENBOT_GMAIL_INSECURE: "1",
    // No OS keychain here: secrets (none are stored in this run) would use the basic vault.
    OPENBOT_ALLOW_BASIC_SECRET: "1",
  });
  const args = [
    projectRoot,
    `--user-data-dir=${userData}`,
    `--force-device-scale-factor=${process.env.OPENBOT_E2E_SCALE || "2"}`,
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

async function quit(): Promise<void> {
  if (!app) return;
  const appProcess = app.process();
  await Promise.race([
    app.close().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 10_000)),
  ]);
  if (appProcess.exitCode === null && appProcess.signalCode === null) appProcess.kill("SIGKILL");
  app = null;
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
  researches: async (page: Page) =>
    (await page.evaluate(() => (window as unknown as OpenbotWindow).openbot.research.board())).runs,
  workflowRuns: async (page: Page) =>
    (await page.evaluate(() => (window as unknown as OpenbotWindow).openbot.workflows.board()))
      .runs,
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
    .getByRole("option", { name: /Luna/ })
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

/**
 * The agents' own stored records, raw: their bots.json entries, their conversation-log.json
 * entries and the whole mailbox.json. The group must leave them byte-identical.
 */
function originRecords(botIds: string[]): string {
  const read = (name: string): unknown => {
    const path = join(userData, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  };
  const bots = read("bots.json") as { bots?: Array<{ id: string }> } | null;
  const log = read("conversation-log.json") as { bots?: Record<string, unknown> } | null;
  const mailboxPath = join(userData, "mailbox.json");
  return JSON.stringify({
    bots: botIds.map((id) => bots?.bots?.find((bot) => bot.id === id) ?? null),
    conversationLog: botIds.map((id) => log?.bots?.[id] ?? null),
    mailbox: existsSync(mailboxPath) ? readFileSync(mailboxPath, "utf8") : null,
  });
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
const EMAIL_AGAIN = "agora sim, manda o plano por e-mail ao time";
const BEFORE_PAUSE = "resumam o plano final";
const WHILE_PAUSED = "e o orçamento?";
const GROUP_ONLY = [
  OLD_QUESTION,
  CORRECTION,
  "dá para atender",
  WEATHER,
  EMAIL,
  EMAIL_AGAIN,
  BEFORE_PAUSE,
];
let app: ElectronApplication | null = null;

/** Phase 01: agents and their conversations in a group. */
async function agentsInAGroup(): Promise<void> {
  freshProfile("agents");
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
  const recordsBefore = originRecords([bia.id, caio.id]);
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
      (item) => item.origin.kind === "agent" && item.botId === caio.id,
    ),
  );
  await add.selectOption(`conversation|${caio.id}`);
  await pane.getByRole("button", { name: "Add", exact: true }).click();
  await waitUntil("Caio's conversation in the group", async () =>
    (await api.group(page, groupId)).participations.some(
      (item) => item.origin.kind === "conversation" && item.botId === caio.id,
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
          config["mcp_servers.gmail_mcp.enabled"] === false &&
          JSON.stringify(message.params?.environments) === "[]"
        );
      }),
    "voice threads turn off Codex's own apps, plugins, declared MCP servers, shell and execution environment",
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
  const biaLine = firstRound.find((item) => item.author.name === "Bia · conversation");
  const caioQuote = firstRound.find(
    (item) =>
      /^Caio( · conversation)?$/.test(item.author.name ?? "") &&
      item.quoteUtteranceId === biaLine?.id,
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

  // --- 6: a voice held; the person intervenes; no reply to the old question appears, not even
  // the one the voice sends late, after ignoring the interrupt. ---
  setControl({ voice: "hold", voiceLate: true });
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
  const lateAnswers = await waitUntil("the held voice's late answer", async () => {
    const late = codexMessages().filter((message) => message.method === "fake/lateVoiceAnswer");
    return late.length > 0 ? late : undefined;
  });
  setControl({ voiceLate: false });
  check(
    lateAnswers.some((message) => String(message.params?.text ?? "").includes(OLD_QUESTION)),
    "the held voice ignored the interrupt and answered the old question late",
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  group = await api.group(page, groupId);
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
    (item) => item.origin.kind === "agent" && item.botId === caio.id,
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
  const mentionText =
    shown(await api.group(page, groupId)).find((item) => item.seq === mentionSeq)?.text ?? "";
  check(
    /^@\S.*[^ ], dá para atender\?$/.test(mentionText),
    `the comma sits right after the mention (${JSON.stringify(mentionText)})`,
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
  await waitUntil("the stream to follow the latest message", () =>
    page.evaluate(() => {
      const body = document.querySelector(".group-body");
      return Boolean(body && body.scrollHeight - body.scrollTop - body.clientHeight <= 80);
    }),
  );
  check(true, "the group stream follows new messages to the bottom");
  const lastRound = (await api.group(page, groupId)).rounds.at(-1);
  const roundReplies = shown(await api.group(page, groupId)).filter(
    (item) => item.author.kind === "participant" && item.roundId === lastRound?.id,
  ).length;
  const usageText = await pane.locator(".group-usage").innerText();
  check(
    usageText.startsWith(`This round: ${roundReplies} ${roundReplies === 1 ? "reply" : "replies"}`),
    `the round's footer counts the replies shown (${usageText}; ${roundReplies} shown)`,
  );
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
    .getByText(/^Proposed: Send email$/)
    .first()
    .waitFor();
  check(
    (await pane.getByText(/Used: Proposed/).count()) === 0,
    "the utterance lists the proposal apart from the tools it used",
  );
  await showLatest(page, "section.group-action-card");
  await shot(page, "09-cartao-de-email.png");
  await card.getByRole("button", { name: "Refuse" }).click();
  await waitUntil("the refusal", async () =>
    (await api.group(page, groupId)).actions.every((action) => action.state === "refused"),
  );
  await card.getByText("Refused: nothing was done.").waitFor();
  const refused = (await api.group(page, groupId)).actions[0];
  check(
    refused?.state === "refused" && Boolean(refused.decidedAt) && refused.resultRef === null,
    "the refused card is refused, with when it was decided and no result",
  );
  check((await api.emailBoard(page)).sends.length === 0, "nothing was sent: no email send exists");
  await waitIdle(page, groupId, "the email round to end");
  await showLatest(page);
  await shot(page, "10-recusado.png");

  // --- 9b: Gmail connected (the fake); asked again, Confirm sends exactly the card's email. ---
  await navButton(page, "Email").click();
  const emailDialog = page.getByRole("dialog", { name: "Email" });
  await emailDialog.waitFor();
  const connectForm = page.getByRole("form", { name: "Connect Gmail" });
  await connectForm.getByLabel("Gmail address").fill(GMAIL_ACCOUNT);
  await connectForm.getByLabel("App password").fill(GMAIL_PASSWORD);
  await connectForm.getByRole("button", { name: "Connect Gmail" }).click();
  await page.getByRole("region", { name: "Connected account" }).getByText(GMAIL_ACCOUNT).waitFor();
  await emailDialog.getByRole("button", { name: "Close" }).click();
  check(mails.length === 0, "connecting Gmail sent nothing");
  await groupComposerSend(page, EMAIL_AGAIN);
  const second = await waitUntil("the second email card", async () => {
    const current = await api.group(page, groupId);
    return current.actions.find(
      (action) => action.id !== refused?.id && action.state === "proposed",
    );
  });
  const secondCard = pane.locator(`section[data-action-id="${second.id}"]`);
  await secondCard.waitFor();
  const secondConfirm = secondCard.getByRole("button", { name: "Confirm" });
  await waitUntil(
    "Confirm to open once Gmail is connected",
    async () => !(await secondConfirm.isDisabled()),
  );
  const secondText = await secondCard.innerText();
  check(
    secondText.includes("Segue o plano do piloto discutido no grupo: 4 semanas, 5 clientes.") &&
      secondText.includes('Sent by Bastion from the group "Piloto"'),
    "the card shows the whole body and the signature Bastion adds",
  );
  await showLatest(page, "section.group-action-card");
  await shot(page, "10b-cartao-para-confirmar.png");
  await secondConfirm.click();
  const confirmed = await waitUntil("the confirmed email to be sent", async () => {
    const current = await api.group(page, groupId);
    const action = current.actions.find((item) => item.id === second.id);
    return action?.state === "done" ? action : undefined;
  });
  const board = await api.emailBoard(page);
  check(
    mails.length === 1 &&
      board.sends.length === 1 &&
      board.sends[0]?.key === `group.${groupId}.${second.id}` &&
      board.sends[0]?.state === "sent" &&
      confirmed.resultRef !== null,
    "Confirm sent exactly one email, for the confirmed card; the refused one sent nothing",
  );
  const mail = mails[0] as Mail;
  const sentText = mailText(mail.raw);
  check(
    JSON.stringify(mail.to) === JSON.stringify(["time@example.com"]) &&
      mail.from === GMAIL_ACCOUNT &&
      mail.subject === "Plano do piloto" &&
      sentText.includes("Segue o plano do piloto discutido no grupo: 4 semanas, 5 clientes.") &&
      sentText.includes('Sent by Bastion from the group "Piloto": proposed by'),
    "the email that reached Gmail is the one on the card: recipients, subject, body, signature",
  );
  await secondCard.getByText("Done").first().waitFor();
  await waitIdle(page, groupId, "the second email round to end");
  await showLatest(page, "section.group-action-card");
  await shot(page, "10c-email-enviado.png");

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
  await quit();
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
    group.actions.find((action) => action.id === refused?.id)?.state === "refused" &&
      group.actions.find((action) => action.id === second.id)?.state === "done" &&
      mails.length === 1,
    "the refused card stays refused and the sent one done; nothing was sent again",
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
  check(
    originRecords([bia.id, caio.id]) === recordsBefore,
    "Bia's and Caio's stored records (bots.json, conversation-log.json, mailbox.json) are byte-identical",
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
}

const RESEARCH_QUESTION = "Capacidade do suporte: quantos clientes por semana?";
const RESEARCH_ANSWER = "25 clientes por semana";
const ROUTINE = "Plano do piloto";
const STEP_ANSWER = "Convites prontos para 8 clientes por semana.";
const THREAD_TITLE = "Agenda da equipe";
const THREAD_REPLY = "A equipe atende de segunda a sexta, das 9h às 18h.";
const SUPPORT_QUESTION = ", quantos clientes cabem?";
const SUPPORT_AGAIN = ", e com o que há de novo?";
const HOURS_QUESTION = ", quais são os horários?";

function groupPane(page: Page): Locator {
  return page.getByRole("region", { name: "Group", exact: true });
}

async function openGroup(page: Page, title: string): Promise<Locator> {
  const list = await openSection(page, "Threads");
  await list.locator("button.group-row").filter({ hasText: title }).first().click();
  const pane = groupPane(page);
  await pane.getByRole("heading", { name: title, exact: true }).waitFor();
  return pane;
}

async function openSubagents(page: Page): Promise<Locator> {
  const toggle = page.locator('[data-testid="subagents-toggle"]');
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const panel = page.locator('[data-testid="subagents-panel"]');
  await panel.getByRole("tab", { name: "Subagents" }).click();
  return panel;
}

async function closeSubagents(page: Page): Promise<void> {
  const toggle = page.locator('[data-testid="subagents-toggle"]');
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
}

async function openPanel(page: Page, label: "Routines" | "Workflows"): Promise<Locator> {
  await navButton(page, label).click();
  const dialog = page.getByRole("dialog", { name: label });
  await dialog.waitFor();
  return dialog;
}

async function closePanel(page: Page, label: "Routines" | "Workflows"): Promise<void> {
  const dialog = page.getByRole("dialog", { name: label });
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await dialog.waitFor({ state: "detached" });
}

/** Fills the open "Add … to a group" dialog: a group by its title, created when it is new. */
async function addToGroup(page: Page, title: string, isNew: boolean): Promise<void> {
  const dialog = page.getByRole("dialog", { name: /^Add .* to a group$/ });
  await dialog.waitFor();
  await dialog.getByLabel(isNew ? "New group" : title, { exact: true }).check();
  if (isNew) await dialog.getByRole("textbox", { name: "Group title" }).fill(title);
  await dialog.getByRole("button", { name: "Add to group" }).click();
  await dialog.waitFor({ state: "detached" });
}

async function groupNamed(page: Page, title: string): Promise<GroupView> {
  const id = await waitUntil(
    `the group ${title}`,
    async () => (await api.groups(page)).find((group) => group.title === title)?.id,
  );
  return api.group(page, id);
}

function participant(group: GroupView, kind: string): GroupView["participations"][number] {
  const found = group.participations.find((item) => item.origin.kind === kind && !item.removedAt);
  if (!found) throw new Error(`No ${kind} in ${group.title}`);
  return found;
}

/** The version of the excerpt a participant shares now. */
function sharedVersion(group: GroupView, kind: string): number | undefined {
  const { excerptId } = participant(group, kind);
  return group.excerpts.find((excerpt) => excerpt.id === excerptId)?.version;
}

/** Types "@query", picks its only participant in the mention list, then the rest, and sends. */
async function mention(page: Page, query: string, rest: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: "Message the group" });
  await composer.click();
  await page.keyboard.type(`@${query}`);
  const options = page.getByRole("listbox").getByRole("option");
  await options.first().waitFor();
  check((await options.count()) === 1, `"@${query}" finds one participant`);
  await options.first().click();
  await page.keyboard.type(rest);
  await page.keyboard.press("Enter");
}

/** What was said after the person's newest message, once the round ended. */
async function repliesTo(page: Page, groupId: string, text: string): Promise<UtteranceView[]> {
  await waitUntil(`"${text}" to be recorded`, async () =>
    shown(await api.group(page, groupId)).some((item) => item.text.includes(text)),
  );
  const said = shown(await waitIdle(page, groupId, `the round of "${text}" to end`));
  const asked = said.filter((item) => item.text.includes(text)).at(-1);
  return said.filter((item) => item.seq > (asked?.seq ?? 0));
}

/** The raw records of the researches and workflow runs, with their steps' sessions. */
function workRecords(): string {
  return ["research.json", "workflows.json"]
    .map((name) => join(userData, name))
    .map((path) => (existsSync(path) ? readFileSync(path, "utf8") : ""))
    .join("\n");
}

/** Phase 02: researches, steps and threads in a group, and the news of their work. */
async function subthreadsAndNews(): Promise<void> {
  freshProfile("subthreads");
  setControl({
    gate: "closed",
    voiceReads: "(\\d+ clientes por semana|das \\d+h às \\d+h)",
    research: {
      path: RESEARCH_PATH,
      question: RESEARCH_QUESTION,
      result: {
        summary: `O suporte atende ${RESEARCH_ANSWER}.`,
        findings: [
          {
            claim: `Com a equipe atual cabem ${RESEARCH_ANSWER}`,
            quote: "o suporte atende 25 clientes por semana sem fila",
          },
          // Invented: on no page, so it can only come as not supported.
          { claim: "A equipe dobra em março", quote: "a equipe dobra de tamanho em março" },
        ],
        pending: ["Quantos clientes cabem em um feriado"],
      },
    },
  });
  let launched = await launch();
  app = launched.app;
  let page = launched.page;
  const resize = async (width: number, height: number) => {
    // The function runs in the app's own process: nothing of this one is in it.
    await app?.evaluate(
      ({ BrowserWindow }, size) =>
        BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height),
      { width, height },
    );
    await waitUntil("the window to resize", () =>
      page.evaluate((size) => Math.abs(window.innerWidth - size) < 20, width),
    );
  };
  /** The same screen in the smallest window the app allows, then back. */
  const shotSmall = async (name: string, bring?: () => Promise<void>) => {
    await resize(960, 640);
    await bring?.();
    await shot(page, name);
    await resize(1440, 900);
  };

  // --- 1: Bia researches the support's capacity; while it runs, it joins "Piloto". ---
  const bia = await createAgent(page, "Bia", "Planejamento");
  const caio = await createAgent(page, "Caio", "Convites");
  await openAgent(page, "Bia");
  await askAgent(page, BIA_ASK, BIA_REPLY);
  await page.getByRole("button", { name: "Add to group…" }).click();
  await page
    .getByRole("dialog", { name: "Add Bia to a group" })
    .getByLabel(/This conversation/)
    .check();
  await addToGroup(page, "Piloto", true);
  const piloto = (await groupNamed(page, "Piloto")).id;
  await openAgent(page, "Bia");
  await page.getByRole("textbox", { name: "Message Bia" }).click();
  await page.keyboard.type(`pesquise a capacidade do suporte em ${origin}${RESEARCH_PATH}`);
  await page.getByRole("button", { name: "Send message" }).click();
  const runId = await waitUntil("the research to read its page and wait", async () => {
    const [run] = await api.researches(page);
    return run?.status === "running" && workRecords().includes("Capacidade do suporte (fictício)")
      ? run.id
      : undefined;
  });
  await page
    .getByText(/Route I chose/)
    .first()
    .waitFor();
  let subagents = await openSubagents(page);
  const researchRow = subagents.getByRole("button", {
    name: `Add research ${RESEARCH_QUESTION} to group…`,
  });
  await researchRow.waitFor();
  await shot(page, "20-subagents-com-adicionar.png");
  await shotSmall("20b-subagents-janela-pequena.png");
  await researchRow.click();
  await page.getByRole("dialog", { name: /^Add .* to a group$/ }).waitFor();
  await shot(page, "21-adicionar-pesquisa.png");
  await addToGroup(page, "Piloto", false);
  const pane = groupPane(page);
  await pane.waitFor();
  const review = pane.getByRole("region", { name: "Participant review" });
  await review.getByText(/^Unfinished: this research is still running/).waitFor();
  check(true, "a research still running joins Piloto, and its review says Unfinished");
  await shot(page, "22-pesquisa-inacabada.png");
  await review.getByRole("button", { name: "Done" }).click();

  // --- 2: a workflow whose step fails and is retried; attempt 2 joins. ---
  const routines = await openPanel(page, "Routines");
  await routines.getByRole("button", { name: "New routine" }).click();
  const routineForm = routines.getByRole("form", { name: "New routine" });
  await routineForm.getByLabel("Name").fill(ROUTINE);
  await routineForm.getByLabel("Agent").selectOption(caio.id);
  await routineForm.getByLabel("Request").fill("Monte o plano do piloto.");
  await routineForm.getByLabel("Schedule").selectOption("daily");
  const later = new Date(Date.now() + 12 * 3_600_000);
  await routineForm
    .getByLabel("Time 1")
    .fill([later.getHours(), later.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":"));
  await routineForm.getByRole("button", { name: "Save routine" }).click();
  await routines.getByRole("button", { name: `Use ${ROUTINE} in a workflow` }).click();
  const workflows = page.getByRole("dialog", { name: "Workflows" });
  const editor = workflows.getByRole("form", { name: "New workflow" });
  await editor.getByLabel("Name").fill("Convites do piloto");
  await editor.getByLabel("Agent").selectOption(caio.id);
  await editor.getByLabel("Request").fill("Escreva os convites do piloto.");
  await editor.getByRole("button", { name: "Activate" }).click();
  await workflows.getByText("Version 1 active").waitFor();
  await closePanel(page, "Workflows");
  setControl({ parentReply: "Plano pronto.", step: "fail" });
  await openPanel(page, "Routines");
  await routines.getByRole("button", { name: `Fire ${ROUTINE} now` }).click();
  await closePanel(page, "Routines");
  const failedRun = await waitUntil("the step to fail", async () =>
    (await api.workflowRuns(page)).find((run) => run.step.state === "failed"),
  );
  setControl({ step: "reply", stepReply: STEP_ANSWER });
  await openPanel(page, "Workflows");
  await workflows.getByRole("button", { name: "Runs of Convites do piloto" }).click();
  await workflows.getByRole("button", { name: /^Open the run of / }).click();
  await workflows.getByRole("button", { name: "Retry step" }).click();
  await waitUntil("attempt 2 to complete", async () =>
    (await api.workflowRuns(page)).some(
      (run) => run.id === failedRun.id && run.step.state === "completed" && run.step.attempt === 2,
    ),
  );
  await workflows.getByRole("button", { name: "Back to runs" }).click();
  await workflows.getByRole("button", { name: "Back to workflows" }).click();
  await closePanel(page, "Workflows");
  await openAgent(page, "Caio");
  subagents = await openSubagents(page);
  const stepButton = (attempt: number) =>
    subagents.getByRole("button", {
      name: new RegExp(`^Add workflow step .*, attempt ${attempt} to group…$`),
    });
  await stepButton(1).waitFor();
  check((await stepButton(2).count()) === 1, "Subagents lists both attempts of the step");
  await shot(page, "23-tentativas-na-aba-subagents.png");
  const whileRunning = originRecords([bia.id, caio.id]) + workRecords();
  await stepButton(2).click();
  await addToGroup(page, "Piloto", false);
  await review.getByText("Result of this attempt.").waitFor();
  check(
    (await review.innerText()).includes(STEP_ANSWER) &&
      participant(await api.group(page, piloto), "step").identity.label.endsWith("· attempt 2"),
    "the retried step joins by its attempt 2, with that attempt's result",
  );
  await shot(page, "24-tentativa-2.png");
  await review.getByRole("button", { name: "Done" }).click();
  await closeSubagents(page).catch(() => undefined);

  // --- 3: a group of only the two subthreads, without Bia. ---
  await openAgent(page, "Bia");
  subagents = await openSubagents(page);
  await subagents
    .getByRole("button", { name: `Add research ${RESEARCH_QUESTION} to group…` })
    .click();
  await addToGroup(page, "Só subthreads", true);
  await openAgent(page, "Caio");
  subagents = await openSubagents(page);
  await stepButton(2).click();
  await addToGroup(page, "Só subthreads", false);
  const only = (await groupNamed(page, "Só subthreads")).id;
  await waitUntil("both subthreads in the group", async () => {
    const kinds = (await api.group(page, only)).participations.map((item) => item.origin.kind);
    return JSON.stringify(kinds) === JSON.stringify(["research", "step"]);
  });
  check(true, "a second group has only the research and the step, without Bia");
  const preview = pane.getByRole("region", { name: "Before you start" });
  await preview.waitFor();
  check(
    (await preview.locator("li.group-preview-row").count()) === 2 &&
      !(await preview.getByRole("button", { name: "Start" }).isDisabled()),
    "it can start with those two alone",
  );
  await shot(page, "25-grupo-so-com-subthreads.png");

  // --- 4: Start Piloto; "@suporte": only the research answers, that it has no result. ---
  await openGroup(page, "Piloto");
  await shot(page, "26-participantes-do-piloto.png");
  await shotSmall("26b-participantes-janela-pequena.png");
  const news = pane.getByRole("button", { name: /^There's a new result from / });
  await pane
    .getByRole("button", { name: "There's a new result from Bia · conversation · Review" })
    .waitFor();
  check(
    (await news.count()) === 1,
    "only Bia's conversation, which went on, has something new; the running research has not",
  );
  await preview.getByRole("button", { name: "Start" }).click();
  await waitIdle(page, piloto, "Piloto's first round to end");
  check(
    new Set(shown(await api.group(page, piloto)).map((item) => item.author.participationId))
      .size === 3,
    "in the first round the conversation, the research and the step all speak",
  );
  await mention(page, "suporte", SUPPORT_QUESTION);
  let replies = await repliesTo(page, piloto, SUPPORT_QUESTION);
  const researchId = participant(await api.group(page, piloto), "research").id;
  check(
    replies.length === 1 &&
      replies[0]?.author.participationId === researchId &&
      replies[0].text.includes("has not finished"),
    `only the research answers, and says it has not finished (${JSON.stringify(replies[0]?.text)})`,
  );
  check(
    originRecords([bia.id, caio.id]) + workRecords() === whileRunning,
    "adding, starting and asking left the agents', the research's and the step's records as they were",
  );
  await showLatest(page);
  await shot(page, "27-suporte-sem-resultado.png");

  // --- 5: the research finishes: a notice, a review, and nothing taken by itself. ---
  setControl({ gate: "open" });
  await waitUntil("the research to finish", async () =>
    (await api.researches(page)).some((run) => run.id === runId && run.status !== "running"),
  );
  const notice = pane.getByRole("list", { name: "New results" }).getByRole("button", {
    name: /^There's a new result from .*Capacidade do suporte.* · Review$/,
  });
  await notice.waitFor();
  check((await news.count()) === 2, "a notice for the research joins the conversation's");
  check(
    sharedVersion(await api.group(page, piloto), "research") === 1,
    "the group keeps version 1 until the person decides",
  );
  await shot(page, "28-aviso-de-resultado-novo.png");
  await shotSmall("28b-aviso-janela-pequena.png");
  await waitUntil("Bia to be told the result", async () =>
    (await api.conversation(page, bia.id)).messages.some((message) =>
      message.text.includes("The research result arrived"),
    ),
  );
  const finished = await waitUntil("the records to settle", async () => {
    const first = originRecords([bia.id, caio.id]) + workRecords();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return first === originRecords([bia.id, caio.id]) + workRecords() ? first : undefined;
  });

  // --- 6: a voice is held on the old result; the new one is accepted; its late reply never
  // appears and the next one uses the new number. ---
  setControl({ voice: "hold", voiceLate: true });
  await mention(page, "suporte", SUPPORT_AGAIN);
  await pane
    .getByText(/is answering…/)
    .first()
    .waitFor({ timeout: 20_000 });
  await shot(page, "29-aviso-com-voz-respondendo.png");
  await notice.click();
  const offer = pane.getByRole("region", { name: "New result" });
  await offer
    .getByText(/25 clientes por semana/)
    .first()
    .waitFor();
  const offered = await offer.innerText();
  check(
    offered.split("A equipe dobra em março").length === 2 &&
      offered.includes("A equipe dobra em março (not supported)") &&
      offered.includes("Quantos clientes cabem em um feriado") &&
      (await review.innerText()).includes("Unfinished"),
    "the review shows the new result beside the old, with what is not supported and the gap",
  );
  await waitUntil("the review to come into view", () =>
    page.evaluate(() => {
      const body = document.querySelector(".group-body")?.getBoundingClientRect();
      const top = document.querySelector(".group-review")?.getBoundingClientRect().top;
      return Boolean(body && top !== undefined && top >= body.top - 2 && top < body.bottom - 80);
    }),
  );
  await shot(page, "30-revisao-do-resultado-novo.png");
  await shotSmall("30b-revisao-janela-pequena.png", () =>
    offer.getByRole("button", { name: "Use this result" }).scrollIntoViewIfNeeded(),
  );
  const lateBefore = lateVoices();
  await offer.getByRole("button", { name: "Use this result" }).click();
  await waitUntil(
    "version 2 to be shared",
    async () => sharedVersion(await api.group(page, piloto), "research") === 2,
  );
  await notice.waitFor({ state: "detached" });
  setControl({ voice: "reply" });
  replies = await repliesTo(page, piloto, SUPPORT_AGAIN);
  await waitUntil("the held voice's late reply", async () => lateVoices() > lateBefore);
  setControl({ voiceLate: false });
  await new Promise((resolve) => setTimeout(resolve, 500));
  replies = await repliesTo(page, piloto, SUPPORT_AGAIN);
  check(
    replies.length === 1 &&
      replies[0]?.author.participationId === researchId &&
      replies[0].text.includes(RESEARCH_ANSWER),
    `the late reply on the old result never appears; the next uses the new number (${JSON.stringify(replies.map((item) => item.text))})`,
  );
  await pane
    .getByText(/^Excerpts: .*Capacidade do suporte.* v2/)
    .first()
    .waitFor();
  check(true, "the utterance names the version it read: v2");
  await showLatest(page);
  await shot(page, "31-fala-com-o-numero-novo.png");
  await shotSmall("31b-fala-janela-pequena.png", () => showLatest(page));
  check(
    originRecords([bia.id, caio.id]) + workRecords() === finished,
    "reviewing and accepting changed no record of the agents, the research or the step",
  );

  // --- 7: the thread "Agenda da equipe" joins the second group, which asks it the hours. ---
  await openSection(page, "Threads");
  await page.getByRole("button", { name: "New thread or group" }).click();
  await page.getByRole("menuitem", { name: "New thread", exact: true }).click();
  await page.getByRole("button", { name: "Rename thread" }).waitFor();
  await askAgent(page, THREAD_TITLE, THREAD_REPLY);
  const thread = await waitUntil("the thread and its title", async () =>
    (await api.bots(page)).find((bot) => bot.kind === "thread" && bot.name === THREAD_TITLE),
  );
  const origins = [bia.id, caio.id, thread.id];
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const withThread = originRecords(origins) + workRecords();
  await openGroup(page, "Só subthreads");
  await pane
    .getByRole("combobox", { name: "Add participant" })
    .selectOption(`conversation|${thread.id}`);
  await pane.getByRole("button", { name: "Add", exact: true }).click();
  await review.getByText(THREAD_REPLY).first().waitFor();
  await review.getByRole("button", { name: "Done" }).click();
  await mention(page, "Agenda", HOURS_QUESTION);
  replies = await repliesTo(page, only, HOURS_QUESTION);
  check(
    replies.length === 1 &&
      replies[0]?.author.participationId ===
        participant(await api.group(page, only), "conversation").id &&
      replies[0].text.includes("das 9h às 18h"),
    `only the thread answers about the hours (${JSON.stringify(replies[0]?.text)})`,
  );
  check(
    (await news.count()) === 1 && sharedVersion(await api.group(page, only), "research") === 1,
    "accepting in Piloto took nothing here: this group still has its notice",
  );
  await showLatest(page);
  await shot(page, "32-thread-responde-horarios.png");

  // --- 8: the thread is promoted to a group of its own; the Threads filter. ---
  const list = await openSection(page, "Threads");
  const threadRow = list.locator("button.bot-row").filter({ hasText: THREAD_TITLE }).first();
  await threadRow.click();
  await page.getByRole("button", { name: "Rename thread" }).waitFor();
  await page.getByRole("button", { name: "Add to group…" }).first().click();
  await page.getByRole("dialog", { name: `Add ${THREAD_TITLE} to a group` }).waitFor();
  await shot(page, "33-promover-thread.png");
  await addToGroup(page, "Horários", true);
  const promoted = await groupNamed(page, "Horários");
  await pane.waitFor();
  check(
    promoted.participations.length === 1 &&
      promoted.participations[0]?.origin.kind === "conversation" &&
      promoted.participations[0].botId === thread.id &&
      (await pane.innerText()).includes(THREAD_REPLY),
    "a thread is promoted to a new group, with its last question and reply",
  );
  const filter = page.getByRole("group", { name: "Show in Threads" });
  const groupRows = list.locator("button.group-row");
  await shot(page, "34-filtro-tudo.png");
  await filter.getByRole("button", { name: "Groups" }).click();
  check(
    (await groupRows.count()) === 3 && (await threadRow.count()) === 0,
    "Groups lists the three groups and no thread",
  );
  await shot(page, "34b-filtro-grupos.png");
  await filter.getByRole("button", { name: "Threads" }).click();
  check(
    (await groupRows.count()) === 0 && (await threadRow.count()) === 1,
    "Threads lists the thread and no group",
  );
  await shotSmall("34c-filtro-threads-janela-pequena.png");
  await filter.getByRole("button", { name: "All" }).click();
  check(
    (await groupRows.count()) === 3 && (await threadRow.count()) === 1,
    "All lists threads and groups together",
  );

  // --- 9: relaunch: the groups, the versions and the notice not reviewed come back. ---
  const groupsBefore = await Promise.all(
    [piloto, only, promoted.id].map((id) => api.group(page, id)),
  );
  const voicesBefore = voiceThreadStarts();
  await quit();
  launched = await launch();
  app = launched.app;
  page = launched.page;
  const after = await Promise.all([piloto, only, promoted.id].map((id) => api.group(page, id)));
  const summary = (groups: GroupView[]) =>
    JSON.stringify(
      groups.map((group) => ({
        title: group.title,
        participations: group.participations,
        excerpts: group.excerpts,
        utterances: group.utterances,
      })),
    );
  check(
    summary(after) === summary(groupsBefore),
    "after the relaunch the three groups have the same participants, versions and messages",
  );
  const reopened = await openGroup(page, "Só subthreads");
  const pending = reopened
    .getByRole("list", { name: "New results" })
    .getByRole("button", { name: /Capacidade do suporte.* · Review$/ });
  await pending.waitFor();
  check(
    voiceThreadStarts() === voicesBefore,
    "the notice comes back, and no voice spoke by itself",
  );
  await shot(page, "35-aviso-apos-reinicio.png");
  await pending.click();
  await reopened.getByRole("button", { name: "Use this result" }).click();
  await waitUntil(
    "version 2 in the second group",
    async () => sharedVersion(await api.group(page, only), "research") === 2,
  );
  await mention(page, "suporte", SUPPORT_QUESTION);
  replies = await repliesTo(page, only, SUPPORT_QUESTION);
  check(
    replies.length === 1 && replies[0]?.text.includes(RESEARCH_ANSWER),
    "accepted after the relaunch, it answers with the new number there too",
  );
  await showLatest(page);
  await shot(page, "36-apos-reinicio-numero-novo.png");

  // --- 10: the origins never received anything of the groups. ---
  check(
    originRecords(origins) + workRecords() === withThread,
    "the raw records of Bia, Caio, the thread, the research and the step are byte-identical",
  );
  const asked = [SUPPORT_QUESTION, SUPPORT_AGAIN, HOURS_QUESTION];
  check(
    codexMessages().every((message) => {
      if (message.method !== "turn/start") return true;
      const text = JSON.stringify(message.params?.input ?? "");
      return !asked.some((question) => text.includes(question)) || text.includes("Open question:");
    }),
    "the groups' questions reached only their own voices, never a session of the origins",
  );
  await openAgent(page, "Bia");
  subagents = await openSubagents(page);
  await subagents.getByRole("button", { name: `Open subagent ${RESEARCH_QUESTION}` }).click();
  await subagents.getByRole("button", { name: "Back to subagents" }).waitFor();
  const researchScreen = await page.evaluate(() => document.body.innerText);
  check(
    asked.every((question) => !researchScreen.includes(question)),
    "nothing of the groups shows in the research or in Bia's conversation",
  );
  await shot(page, "37-pesquisa-intacta.png");
}

/** Late answers of voices that ignored the interrupt. */
function lateVoices(): number {
  return codexMessages().filter((message) => message.method === "fake/lateVoiceAnswer").length;
}

const onlyPhase = process.env.OPENBOT_E2E_PHASE;
try {
  if (onlyPhase !== "2") await agentsInAGroup();
  await quit();
  if (onlyPhase !== "1") await subthreadsAndNews();
} catch (error) {
  failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
  const failed = app as ElectronApplication | null;
  await failed
    ?.windows()[0]
    ?.screenshot({ path: join(screenshotDir, "failure.png") })
    .catch(() => undefined);
} finally {
  await quit();
}

fixtureServer.close();
gmail.close();
if (failures.length) {
  process.stderr.write(`\n${failures.join("\n")}\n`);
  process.stderr.write(`Temporary files kept in ${root}\n`);
  process.exit(1);
}
process.stdout.write(
  `\n${results.length} checks passed. Screenshots in ${screenshotDir}: ${readdirSync(screenshotDir)
    .filter((name) => /^\d\d[a-z]?-.*\.png$/.test(name))
    .join(", ")}\n`,
);
rmSync(root, { recursive: true, force: true });
