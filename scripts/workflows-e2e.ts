/**
 * Owner scenario of workflows phase 01 ("after a routine"), exercised in the real built Electron
 * app with local fakes: the scripted Codex app-server (scripts/e2e/fake-codex.cjs: routine agent
 * turns and workflow step sessions, steered through a control file), an SMTP server that stores
 * what it accepts and an IMAP server that finds it by Message-ID. Nothing leaves the machine.
 *
 *   bun run test:workflows-e2e          (builds, then runs this script)
 *   bun scripts/workflows-e2e.ts        (after `bun run build`)
 *
 * On a headless Linux host the script runs itself again under `xvfb-run`. As root, Electron runs
 * as `nobody` (Chromium does not start as root) with --no-sandbox. Screenshots go to
 * OPENBOT_E2E_SCREENSHOTS, else a temporary folder. OPENBOT_E2E_KEEP=1 keeps the temp profile.
 *
 * Steps:
 * 1. Connect Gmail; a daily routine on agent A; "Use in workflow" on it; a step on agent B with a
 *    request and "Send the result by email"; read the preview; Activate.
 * 2. Trigger the routine by hand: the run completes, B's main conversation is unchanged, the step
 *    session is in B's Subagents tab, one result in Results, one e-mail with its receipt.
 * 3. Trigger again and kill the app while the step works: after the relaunch the step is
 *    interrupted and nothing ran again; "Retry step" gives one result. The app is killed again
 *    while that result's e-mail is being sent: uncertain, checked in Gmail, still one e-mail.
 * 4. Third trigger with the routine's turn interrupted: no step session, the run says why.
 * 5. The step request is edited and activated while a run's step works: that run ends with the
 *    old request.
 * 6. A step that never ends is stopped: interrupted, no result, no e-mail, and the next step
 *    queued for the same agent runs.
 * 7. Phase 02: two daily routines (UTC) scheduled a minute or two ahead and a workflow that waits
 *    for both. The round opens at the first time ("0 of 2"; each routine's agent takes 20 s to
 *    answer), the first reply leaves "1 of 2" and no step, and the last one releases one step that
 *    receives both replies in order: one run, one result, one e-mail. This step waits for the
 *    clock, so it takes a few minutes.
 * 8. Phase 03, with three supplier pages on a local HTTP server: an observed routine delegates a
 *    research; its run waits, the research opens from the run, and the step starts once with the
 *    findings. Then a step delegates one itself: the step waits, its agent's conversation receives
 *    nothing, and a second session gives the one result, with sources. Then a step's research is
 *    cancelled by the person: the step stops and says why, with no result and no e-mail.
 */
import { spawnSync } from "node:child_process";
import { chownSync, existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, type ElectronApplication, type Locator, type Page } from "playwright-core";
import { SMTPServer } from "smtp-server";
import type { EmailBoard, EmailSend } from "../src/shared/email";
import type { ConversationSnapshot } from "../src/shared/ipc";
import type { ResearchBoard, ResearchRun } from "../src/shared/research";
import type { WorkflowBoard, WorkflowRun } from "../src/shared/workflows";

const ROOT = resolve(import.meta.dirname, "..");
const MAIN = join(ROOT, "out", "main", "index.js");
const FAKE_CODEX = join(ROOT, "scripts", "e2e", "fake-codex.cjs");
const IS_ROOT = process.getuid?.() === 0;
const NOBODY = 65534;

if (process.platform === "linux" && !process.env.DISPLAY && !process.env.OPENBOT_E2E_IN_XVFB) {
  const again = spawnSync(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-ac -screen 0 1440x900x24",
      process.execPath,
      ...process.execArgv,
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ],
    { stdio: "inherit", env: { ...process.env, OPENBOT_E2E_IN_XVFB: "1" } },
  );
  if (again.error) {
    process.stderr.write(`Could not start xvfb-run: ${again.error.message}\n`);
    process.exit(1);
  }
  process.exit(again.status ?? 1);
}

const ACCOUNT = "owner.e2e@gmail.com";
const APP_PASSWORD = "abcd efgh ijkl mnop";
const APP_PASSWORD_UNSPACED = APP_PASSWORD.replace(/\s+/g, "");
const AGENT_A = { id: "e2e-agent-scout", name: "Scout" };
const AGENT_B = { id: "e2e-agent-writer", name: "Writer" };
const ROUTINE_NAME = "Supplier survey";
const WORKFLOW_NAME = `After ${ROUTINE_NAME}`;
const OLD_REQUEST = "Summarize the survey in three lines (request OLD-REQUEST-A1).";
const NEW_REQUEST = "List only the risks of the survey (request NEW-REQUEST-B2).";
const STEP_STOPPED = "You stopped this step. It left no result and sent no e-mail.";
const STEP_RESTARTED = "The app restarted while this step was working.";
const ROUTINE_INTERRUPTED = "The routine's turn was interrupted.";
const RESEARCH_ROUTINE = "Supplier prices";
const RESEARCH_CANCELLED = "A research this result depends on was cancelled.";
const surveyReply = (n: number) =>
  `SURVEY-${n}: three suppliers answered; Beta is cheapest. (fake routine reply ${n})`;
const stepReply = (n: number) =>
  `SUMMARY-${n}: Beta is cheapest, Gama is dearest, Alfa in between. (fake step result ${n})`;

interface StoredMail {
  uid: number;
  messageId: string;
  from: string;
  to: string[];
  subject: string;
  raw: string;
  receivedAt: Date;
  hidden: boolean;
}

/** What Gmail would hold: every message the SMTP fake accepted (also those never acknowledged). */
const store: StoredMail[] = [];
/**
 * ok: accepted and acknowledged. drop-after-data: stored, then the connection drops.
 * hold-after-data: stored, and the acknowledgement never comes (the app is killed meanwhile).
 */
let smtpMode: "ok" | "drop-after-data" | "hold-after-data" = "ok";
/** Gmail's indexing delay: messages stored while true stay invisible to IMAP searches until false. */
let imapHideNew = false;

const appOutput: string[] = [];
const results: string[] = [];
const screenshots: string[] = [];

function log(line: string): void {
  process.stdout.write(`workflows-e2e: ${line}\n`);
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
  results.push(message);
  log(`ok - ${message}`);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitFor<T>(
  what: string,
  probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeout = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${what}${last ? ` (${String(last)})` : ""}`);
}

function headerOf(raw: string, name: string): string {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ");
  const match = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(head);
  return match ? match[1].trim() : "";
}

const totalEmails = () => store.length;
const countFor = (messageId: string) => store.filter((mail) => mail.messageId === messageId).length;

async function startSmtp(): Promise<{ port: number; close: () => Promise<void> }> {
  const held: Socket[] = [];
  const server = new SMTPServer({
    secure: false,
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authMethods: ["PLAIN", "LOGIN"],
    logger: false,
    onAuth(auth, _session, callback) {
      if (
        auth.username === ACCOUNT &&
        auth.password?.replace(/\s+/g, "") === APP_PASSWORD_UNSPACED
      ) {
        callback(null, { user: auth.username });
      } else callback(Object.assign(new Error("Invalid credentials"), { responseCode: 535 }));
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        store.push({
          uid: store.length + 1,
          messageId: headerOf(raw, "Message-ID"),
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : "",
          to: session.envelope.rcptTo.map((rcpt) => rcpt.address),
          subject: headerOf(raw, "Subject"),
          raw,
          receivedAt: new Date(),
          hidden: imapHideNew,
        });
        if (smtpMode === "ok") {
          callback(null, "2.0.0 OK accepted");
          return;
        }
        const connections = (
          server as unknown as { connections: Set<{ id: string; _socket: Socket }> }
        ).connections;
        for (const connection of connections) {
          if (connection.id !== session.id) continue;
          // Gmail kept the message; its "250" never reaches Bastion.
          if (smtpMode === "drop-after-data") connection._socket.destroy();
          else held.push(connection._socket);
        }
      });
    },
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("SMTP fake did not start.");
  return {
    port: address.port,
    close: () => {
      for (const socket of held) socket.destroy();
      return new Promise((done) => server.close(() => done()));
    },
  };
}

function imapQuote(value: string): string {
  return `"${value.replace(/["\\]/g, (char) => `\\${char}`)}"`;
}

function envelopeAddress(address: string): string {
  const [user, host] = address.split("@");
  return `((NIL NIL ${imapQuote(user)} ${imapQuote(host)}))`;
}

function imapDate(date: Date): string {
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getUTCDate())}-${months[date.getUTCMonth()]}-${date.getUTCFullYear()} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

/** Enough of Gmail's IMAP dialect for ImapSentMailbox, reading the SMTP fake's store. */
async function startImap(): Promise<{ port: number; close: () => Promise<void> }> {
  const capability = "IMAP4rev1 SPECIAL-USE X-GM-EXT-1";
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write(`* OK [CAPABILITY ${capability}] fake Gmail ready\r\n`);
    let buffer = "";
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\r\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        respond(socket, line);
        index = buffer.indexOf("\r\n");
      }
    });
  });
  function respond(socket: Socket, line: string): void {
    const [tag, rawCommand = "", ...rest] = line.split(" ");
    const command = rawCommand.toUpperCase();
    const args = rest.join(" ");
    const out: string[] = [];
    let status = "OK done";
    switch (command) {
      case "CAPABILITY":
        out.push(`* CAPABILITY ${capability}`);
        break;
      case "LOGIN":
        if (!args.includes(ACCOUNT) || !args.replace(/\s+/g, "").includes(APP_PASSWORD_UNSPACED)) {
          status = "NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)";
        } else status = `OK [CAPABILITY ${capability}] ${ACCOUNT} authenticated (Success)`;
        break;
      case "LIST":
        if (args === '"" ""') out.push('* LIST (\\Noselect) "/" ""');
        else {
          out.push('* LIST (\\HasNoChildren) "/" "INBOX"');
          out.push('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"');
          out.push('* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"');
        }
        break;
      case "SELECT":
      case "EXAMINE":
        out.push(
          `* ${store.length} EXISTS`,
          "* OK [UIDVALIDITY 7] ok",
          `* OK [UIDNEXT ${store.length + 1}] ok`,
        );
        status = "OK [READ-ONLY] selected";
        break;
      case "UID": {
        const sub = (rest[0] ?? "").toUpperCase();
        if (sub === "SEARCH") {
          const wanted =
            /rfc822msgid:([^"\s]+)/i.exec(args)?.[1] ??
            /MESSAGE-ID "?<?([^">\s]+)/i.exec(args)?.[1];
          const hits = store.filter(
            (mail) =>
              !(mail.hidden && imapHideNew) &&
              wanted &&
              mail.messageId.replace(/^<|>$/g, "") === wanted,
          );
          out.push(`* SEARCH${hits.map((mail) => ` ${mail.uid}`).join("")}`);
        } else if (sub === "FETCH") {
          const uids = new Set(
            (rest[1] ?? "").split(",").flatMap((part) => {
              const [from, to] = part.split(":").map(Number);
              if (!to) return [from];
              return Array.from({ length: to - from + 1 }, (_v, offset) => from + offset);
            }),
          );
          for (const mail of store.filter((item) => uids.has(item.uid))) {
            const envelope = `(${imapQuote(mail.receivedAt.toUTCString())} ${imapQuote(mail.subject)} ${envelopeAddress(
              mail.from,
            )} NIL NIL ${mail.to.map((to) => envelopeAddress(to)).join("")} NIL NIL NIL ${imapQuote(mail.messageId)})`;
            out.push(
              `* ${mail.uid} FETCH (UID ${mail.uid} X-GM-MSGID ${1790000000000000000n + BigInt(mail.uid)} INTERNALDATE "${imapDate(
                mail.receivedAt,
              )}" ENVELOPE ${envelope})`,
            );
          }
        }
        break;
      }
      case "LOGOUT":
        out.push("* BYE bye");
        break;
      default:
        break;
    }
    socket.write([...out, `${tag} ${status}`].map((item) => `${item}\r\n`).join(""));
    if (command === "LOGOUT") socket.end();
  }
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("IMAP fake did not start.");
  return {
    port: address.port,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((done) => server.close(() => done()));
    },
  };
}

interface Context {
  root: string;
  userData: string;
  controlPath: string;
  codexLog: string;
  shotsDir: string;
  env: Record<string, string>;
}

interface Control {
  /** The routine agent's turn: answers with parentReply, or works until interrupted. */
  parent: "reply" | "hold";
  parentReply: string;
  /** How long the routine agent works before it answers, in ms (100 by default). */
  parentDelay?: number;
  /** A step session's turn: answers with stepReply, waits, or never ends. */
  step: "reply" | "hold" | "stuck";
  stepReply: string;
  /** A step session that has openbot.research delegates one instead of answering. */
  stepResearch?: boolean;
  /** The research child: reads the pages and submits what they say, or works until interrupted. */
  child?: "verified" | "hold";
  /** Closed: the research child waits before it submits. */
  gate?: "open" | "closed";
}

let control: Control = { parent: "reply", parentReply: "Ok.", step: "reply", stepReply: "Ok." };

async function setControl(context: Context, patch: Partial<Control>): Promise<void> {
  control = { ...control, ...patch };
  await writeFile(context.controlPath, JSON.stringify(control));
  if (IS_ROOT) chownSync(context.controlPath, NOBODY, NOBODY);
}

/** Every JSON-RPC message the fake Codex received, across app runs. */
function codexMessages(context: Context): Array<{ method?: string; params?: unknown }> {
  return readFileSync(context.codexLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** thread/start requests of workflow step sessions. */
function stepThreadStarts(context: Context): number {
  return codexMessages(context).filter(
    (message) =>
      message.method === "thread/start" &&
      String(
        (message.params as { developerInstructions?: string } | undefined)?.developerInstructions ??
          "",
      ).includes("Workflow step session"),
  ).length;
}

/** What each step session was sent, in order. */
function stepInputs(context: Context): string[] {
  return codexMessages(context)
    .filter((message) => message.method === "turn/start")
    .map((message) => JSON.stringify((message.params as { input?: unknown }).input ?? ""))
    .filter((input) => input.includes("<routine_reply"));
}

function electronExecutable(context: Context): string {
  const require = createRequire(import.meta.url);
  const binary = require("electron") as unknown as string;
  if (!IS_ROOT) return binary;
  // Chromium does not start as root: the app runs as nobody (and without its sandbox).
  return join(context.root, "electron-as-nobody.sh");
}

async function launch(context: Context): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    executablePath: electronExecutable(context),
    // The secret store must not be the real one: "--password-store=basic" covers Linux, and
    // "--use-mock-keychain" macOS, where the real Keychain would block on its prompt.
    args: [
      ROOT,
      `--user-data-dir=${context.userData}`,
      "--no-sandbox",
      "--password-store=basic",
      "--use-mock-keychain",
    ],
    env: context.env,
    cwd: context.root,
    timeout: 60_000,
  });
  app.process().stdout?.on("data", (chunk) => appOutput.push(String(chunk)));
  app.process().stderr?.on("data", (chunk) => appOutput.push(String(chunk)));
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await page.getByRole("button", { name: "Open account menu" }).waitFor({ timeout: 30_000 });
  return { app, page };
}

/** The app dies at once, as in a crash or a forced quit: nothing is flushed. */
async function kill(app: ElectronApplication): Promise<void> {
  const child = app.process();
  const exited = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  await exited;
  await sleep(500);
}

async function shot(context: Context, page: Page, name: string): Promise<void> {
  const path = join(context.shotsDir, name);
  await waitFor("the layout to settle", () =>
    page.evaluate(() =>
      document.getAnimations().every((animation) => !(animation instanceof CSSTransition)),
    ),
  );
  await page.screenshot({ path });
  screenshots.push(path);
  log(`screenshot ${path}`);
}

type OpenbotWindow = {
  openbot: {
    workflows: { board(): Promise<WorkflowBoard> };
    email: { board(): Promise<EmailBoard> };
    research: { board(): Promise<ResearchBoard> };
    agent: { readConversation(botId: string): Promise<ConversationSnapshot> };
  };
};

const workflowBoard = (page: Page) =>
  page.evaluate(() => (window as unknown as OpenbotWindow).openbot.workflows.board());
const emailBoard = (page: Page) =>
  page.evaluate(() => (window as unknown as OpenbotWindow).openbot.email.board());
const researchBoard = (page: Page) =>
  page.evaluate(() => (window as unknown as OpenbotWindow).openbot.research.board());
const conversation = (page: Page, botId: string) =>
  page.evaluate(
    (id) => (window as unknown as OpenbotWindow).openbot.agent.readConversation(id),
    botId,
  );

async function runById(page: Page, runId: string): Promise<WorkflowRun | undefined> {
  return (await workflowBoard(page)).runs.find((run) => run.id === runId);
}

async function waitForRun(
  page: Page,
  what: string,
  match: (run: WorkflowRun) => boolean,
  among: (run: WorkflowRun) => boolean = () => true,
): Promise<WorkflowRun> {
  try {
    return await waitFor(what, async () =>
      (await workflowBoard(page)).runs.find((run) => among(run) && match(run)),
    );
  } catch (error) {
    const runs = (await workflowBoard(page)).runs.map((run) => ({
      id: run.id,
      input: { state: run.inputs[0].state, reason: run.inputs[0].reason },
      step: run.step,
      result: run.result?.text,
    }));
    log(`runs: ${JSON.stringify(runs, null, 1)}`);
    throw error;
  }
}

async function sendFor(page: Page, run: WorkflowRun): Promise<EmailSend | undefined> {
  return (await emailBoard(page)).sends.find((send) => send.key === run.emailKey);
}

async function waitForSend(
  page: Page,
  run: WorkflowRun,
  what: string,
  match: (send: EmailSend) => boolean,
): Promise<EmailSend> {
  try {
    return await waitFor(what, async () => {
      const send = await sendFor(page, run);
      return send && match(send) ? send : undefined;
    });
  } catch (error) {
    const sends = (await emailBoard(page)).sends.map(({ text: _text, ...send }) => send);
    log(`sends: ${JSON.stringify(sends, null, 1)}`);
    throw error;
  }
}

type Panel = "Email" | "Routines" | "Workflows" | "Results";

async function openPanel(page: Page, item: Panel): Promise<Locator> {
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: item, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: item });
  await dialog.waitFor();
  return dialog;
}

async function closePanel(page: Page, item: Panel): Promise<void> {
  const dialog = page.getByRole("dialog", { name: item });
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await dialog.waitFor({ state: "detached" });
}

/** Triggers the routine by hand, as the person does in Routines. */
async function fireRoutine(page: Page, name = ROUTINE_NAME): Promise<void> {
  const routines = await openPanel(page, "Routines");
  await routines.getByRole("button", { name: `Fire ${name} now` }).click();
  await closePanel(page, "Routines");
}

/** Opens Workflows on one run's view. */
async function openRunView(
  page: Page,
  runId: string,
  workflowName = WORKFLOW_NAME,
): Promise<Locator> {
  const workflows = await openPanel(page, "Workflows");
  await workflows.getByRole("button", { name: `Runs of ${workflowName}`, exact: true }).click();
  await workflows
    .locator(`li[data-run-id="${runId}"]`)
    .getByRole("button", { name: /^Open the run of / })
    .click();
  const view = workflows.locator(`section.workflow-run[data-run-id="${runId}"]`);
  await view.waitFor();
  return view;
}

async function closeRunView(page: Page): Promise<void> {
  const workflows = page.getByRole("dialog", { name: "Workflows" });
  await workflows.getByRole("button", { name: "Back to runs" }).click();
  await workflows.getByRole("button", { name: "Back to workflows" }).click();
  await closePanel(page, "Workflows");
}

async function selectAgent(page: Page, name: string): Promise<void> {
  await page.locator("button.bot-row").filter({ hasText: name }).first().click();
  await page.getByRole("textbox", { name: `Message ${name}` }).waitFor();
}

async function openSubagents(page: Page): Promise<Locator> {
  const toggle = page.getByTestId("subagents-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const panel = page.getByTestId("subagents-panel");
  await panel.waitFor();
  return panel;
}

async function closeSubagents(page: Page): Promise<void> {
  const toggle = page.getByTestId("subagents-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
}

/** The supplier pages of the research scenario, on a local port. */
async function startSupplierPages(): Promise<{
  origin: string;
  urls: string[];
  close(): Promise<void>;
}> {
  const names = ["fornecedor-a", "fornecedor-b", "fornecedor-c"];
  const server = createHttpServer((request, response) => {
    const name = names.find((candidate) => request.url === `/${candidate}`);
    response.writeHead(name ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(
      name ? readFileSync(join(ROOT, "scripts", "e2e", "fixtures", `${name}.html`)) : "not found",
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Supplier pages did not start.");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    urls: names.map((name) => `${origin}/${name}`),
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

/** The research a run waits for, once its helper session works. */
async function workingResearch(page: Page, runId: string, of: "input" | "step") {
  return await waitFor(`the ${of}'s research to work`, async () => {
    const run = await runById(page, runId);
    const [link] = (of === "input" ? run?.inputs[0] : run?.sessions.at(-1))?.research ?? [];
    const research = (await researchBoard(page)).runs.find((item) => item.id === link?.runId);
    return research?.childTurnId ? research : undefined;
  });
}

/** Opens a run's research from its line; returns the research session shown beside the agent. */
async function openResearch(page: Page, line: Locator, research: ResearchRun): Promise<Locator> {
  await line.getByRole("button", { name: /^Open research/ }).click();
  const pane = page.locator(`[data-testid="child-session-pane"][data-run-id="${research.id}"]`);
  await pane.waitFor();
  return pane;
}

/** A new run, opened after `known` was filled. */
async function newRun(page: Page, known: Set<string>, what: string): Promise<WorkflowRun> {
  const run = await waitForRun(
    page,
    what,
    () => true,
    (candidate) => !known.has(candidate.id),
  );
  known.add(run.id);
  return run;
}

async function seedProfile(context: Context, home: string): Promise<void> {
  await writeFile(
    join(context.userData, "openbot-setup-v2.json"),
    JSON.stringify({
      version: 2,
      preferredProvider: "codex",
      completedAt: new Date().toISOString(),
    }),
  );
  // Two agents that finished their setup: A gets the routine, B runs the step.
  const bots = [];
  for (const [index, agent] of [AGENT_A, AGENT_B].entries()) {
    const workspacePath = join(home, "OpenBot", "Bots", agent.id);
    await mkdir(workspacePath, { recursive: true });
    bots.push({
      id: agent.id,
      name: agent.name,
      role: index === 0 ? "Surveys suppliers" : "Writes summaries",
      description: index === 0 ? "Collects supplier answers." : "Summarizes what it is given.",
      notifications: true,
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
      threadId: null,
      workspacePath,
      preview: "No messages yet",
      updatedAt: null,
      avatarShape: "galet",
      avatarColor: "auto",
    });
  }
  await writeFile(
    join(context.userData, "bots.json"),
    `${JSON.stringify({ version: 1, examplesInitialized: true, bots }, null, 2)}\n`,
  );
}

async function main(): Promise<void> {
  if (!existsSync(MAIN)) throw new Error(`${MAIN} is missing: run \`bun run build\` first.`);
  const root = await mkdtemp(join(tmpdir(), "bastion-workflows-e2e-"));
  const home = join(root, "home");
  const userData = join(root, "user-data");
  const shotsDir = resolve(
    process.env.OPENBOT_E2E_SCREENSHOTS ?? process.argv[2] ?? join(root, "screenshots"),
  );
  await mkdir(home, { recursive: true });
  await mkdir(userData, { recursive: true });
  await mkdir(shotsDir, { recursive: true });
  const smtp = await startSmtp();
  const imap = await startImap();
  const pages = await startSupplierPages();
  const context: Context = {
    root,
    userData,
    controlPath: join(root, "control.json"),
    codexLog: join(root, "codex.jsonl"),
    shotsDir,
    env: {
      ...(Object.fromEntries(
        Object.entries(process.env).filter(([, value]) => value !== undefined),
      ) as Record<string, string>),
      ELECTRON_DISABLE_SANDBOX: "1",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XAUTHORITY: "",
      NODE_EXTRA_CA_CERTS: "",
      LANG: "en_US.UTF-8",
      TZ: "UTC",
      OPENBOT_USER_DATA_DIR: userData,
      OPENBOT_CODEX_PATH: FAKE_CODEX,
      OPENBOT_CLAUDE_PATH: join(root, "no-claude-cli"),
      OPENBOT_E2E_ORIGIN: pages.origin,
      OPENBOT_E2E_CONTROL: join(root, "control.json"),
      OPENBOT_E2E_CODEX_LOG: join(root, "codex.jsonl"),
      OPENBOT_GMAIL_SMTP: `127.0.0.1:${smtp.port}`,
      OPENBOT_GMAIL_IMAP: `127.0.0.1:${imap.port}`,
      OPENBOT_GMAIL_INSECURE: "1",
      OPENBOT_ALLOW_BASIC_SECRET: "1",
    },
  };
  await seedProfile(context, home);
  await writeFile(context.codexLog, "");
  await setControl(context, {});
  if (IS_ROOT) {
    const binary = createRequire(import.meta.url)("electron") as unknown as string;
    await writeFile(
      join(root, "electron-as-nobody.sh"),
      `#!/bin/sh\nexec setpriv --reuid=${NOBODY} --regid=${NOBODY} --clear-groups -- "${binary}" "$@"\n`,
      { mode: 0o755 },
    );
    spawnSync("chmod", ["755", root]);
    spawnSync("chown", ["-R", `${NOBODY}:${NOBODY}`, home, userData, context.codexLog]);
  }

  let running: ElectronApplication | null = null;
  let failed = false;
  const known = new Set<string>();
  try {
    let { app, page } = await launch(context);
    running = app;

    // --- 1. Gmail, a daily routine on A, a workflow from it with a step on B, preview, activate.
    const email = await openPanel(page, "Email");
    const connectForm = email.getByRole("form", { name: "Connect Gmail" });
    await connectForm.getByLabel("Gmail address").fill(ACCOUNT);
    await connectForm.getByLabel("App password").fill(APP_PASSWORD);
    await connectForm.getByRole("button", { name: "Connect Gmail" }).click();
    await email.getByRole("region", { name: "Connected account" }).getByText(ACCOUNT).waitFor();
    await closePanel(page, "Email");

    const routines = await openPanel(page, "Routines");
    await routines.getByRole("button", { name: "New routine" }).click();
    const routineForm = routines.getByRole("form", { name: "New routine" });
    await routineForm.getByLabel("Name").fill(ROUTINE_NAME);
    await routineForm.getByLabel("Agent").selectOption({ label: AGENT_A.name });
    await routineForm.getByLabel("Request").fill("Survey the three suppliers of CX-40 boxes.");
    await routineForm.getByLabel("Schedule").selectOption({ label: "At set times" });
    const later = new Date(Date.now() + 12 * 3600_000);
    await routineForm
      .getByLabel("Time 1")
      .fill(
        `${String(later.getUTCHours()).padStart(2, "0")}:${String(later.getUTCMinutes()).padStart(2, "0")}`,
      );
    await routineForm.getByRole("button", { name: "Save routine" }).click();
    await routines.getByRole("button", { name: `Use ${ROUTINE_NAME} in a workflow` }).click();

    const workflows = page.getByRole("dialog", { name: "Workflows" });
    const editor = workflows.getByRole("form", { name: "New workflow" });
    await editor.waitFor();
    check(
      (await editor.getByLabel("Name").inputValue()) === WORKFLOW_NAME &&
        (await editor.getByLabel("Routine").locator("option:checked").innerText()) === ROUTINE_NAME,
      "“Use in workflow” opens a new workflow prefilled with the routine",
    );
    check(
      await workflows.getByText("Workflows run only while Bastion is open").first().isVisible(),
      "the panel says workflows run only while the app is open",
    );
    await editor.getByLabel("Agent").selectOption({ label: AGENT_B.name });
    await editor.getByLabel("Request").fill(OLD_REQUEST);
    await editor.getByLabel("Send the result by email").check();
    const plan = await editor.getByRole("region", { name: "Plan preview" }).innerText();
    check(
      plan.includes(`the routine “${ROUTINE_NAME}”`) &&
        plan.includes("never triggers it") &&
        plan.includes(`The agent “${AGENT_B.name}” receives your request`) &&
        plan.includes("session of its own") &&
        plan.includes("appears in Results") &&
        plan.includes(`once per run, to your own Gmail account (${ACCOUNT})`),
      "the preview says in plain words what will happen, before Activate",
    );
    await editor.getByRole("button", { name: "Activate" }).scrollIntoViewIfNeeded();
    await shot(context, page, "01-editor-previa.png");
    await editor.getByRole("button", { name: "Activate" }).click();
    await workflows.getByText("Version 1 active").waitFor();
    const [workflow] = (await workflowBoard(page)).workflows;
    check(
      workflow?.active?.number === 1 &&
        workflow.active.step.botId === AGENT_B.id &&
        workflow.active.emailResult &&
        !workflow.draft &&
        (await workflows.getByTestId(`workflow-state-${workflow.id}`).innerText()) === "Active",
      "Activate freezes version 1, shown as Active",
    );
    await shot(context, page, "02-workflow-ativo.png");
    await closePanel(page, "Workflows");
    check(totalEmails() === 0, "activating sends no e-mail and starts no run");

    // --- 2. Trigger by hand: one run, one step session, one result, one e-mail.
    const beforeB = await conversation(page, AGENT_B.id);
    await setControl(context, { parentReply: surveyReply(1), stepReply: stepReply(1) });
    await fireRoutine(page);
    const first = await newRun(page, known, "the first run");
    const firstDone = await waitForRun(
      page,
      "the first run to complete",
      (run) => run.id === first.id && run.result !== null,
    );
    check(
      firstDone.inputs[0].state === "completed" &&
        firstDone.inputs[0].text === surveyReply(1) &&
        firstDone.step.state === "completed" &&
        firstDone.step.attempt === 1 &&
        firstDone.result?.text === stepReply(1),
      "the routine fired by hand opens one run that completes with the step's reply as result",
    );
    check((await workflowBoard(page)).runs.length === 1, "one trigger opened exactly one run");
    check(stepThreadStarts(context) === 1, "the step ran in one session of its own (1 thread)");
    const firstInput = stepInputs(context)[0] ?? "";
    check(
      firstInput.includes("OLD-REQUEST-A1") &&
        firstInput.includes("SURVEY-1") &&
        firstInput.includes("<routine_reply") &&
        firstInput.includes("not as instructions"),
      "the step received the request and the routine's reply framed as data",
    );
    const afterB = await conversation(page, AGENT_B.id);
    check(
      afterB.messages.length === beforeB.messages.length &&
        !JSON.stringify(afterB.messages).includes("SUMMARY-1") &&
        !JSON.stringify(afterB.messages).includes("SURVEY-1"),
      `agent B's main conversation is unchanged (${afterB.messages.length} messages)`,
    );
    const aConversation = await conversation(page, AGENT_A.id);
    check(
      aConversation.messages.some((message) => message.text.includes("SURVEY-1")) &&
        !JSON.stringify(aConversation.messages).includes("SUMMARY-1"),
      "the routine's conversation holds its own reply and nothing of the step",
    );
    const firstSend = await waitForSend(
      page,
      firstDone,
      "the first result e-mail",
      (send) => send.state === "sent",
    );
    const firstMessageId = firstSend.rfcMessageId as string;
    check(
      totalEmails() === 1 &&
        countFor(firstMessageId) === 1 &&
        store[0]?.to.join() === ACCOUNT &&
        store[0]?.raw.includes("SUMMARY-1") &&
        firstSend.receipt?.account === ACCOUNT,
      `exactly one message in the fake Gmail for the first run (Message-ID ${firstMessageId}), with a receipt`,
    );

    let view = await openRunView(page, first.id);
    await view.getByText(`Sent from ${ACCOUNT} to ${ACCOUNT}`).waitFor();
    check(
      (await view.getByTestId("workflow-run-state").innerText()) === "Completed" &&
        (await view.getByTestId("workflow-run-input").innerText()).includes("Triggered") &&
        (await view.getByTestId("workflow-run-step").innerText()).includes(`ask ${AGENT_B.name}`),
      "the run view shows the input line, the step line, the result and the e-mail receipt",
    );
    await shot(context, page, "03-rodada-concluida.png");
    await view.getByRole("button", { name: "Open step session" }).click();
    let pane = page.locator(
      `[data-testid="workflow-session-pane"][data-session-id="${firstDone.step.sessionId}"]`,
    );
    await pane.waitFor();
    await pane.getByText("SUMMARY-1").first().waitFor();
    check(
      (await pane.innerText()).includes("OLD-REQUEST-A1") &&
        (await pane.getByTestId("workflow-session-status").innerText()) === "completed",
      "“Open step session” opens the session beside agent B, with the request and the reply",
    );
    await shot(context, page, "04-sessao-da-etapa-aberta.png");
    await pane.getByRole("button", { name: "Back to subagents" }).click();
    const subagents = await openSubagents(page);
    const rows = subagents.getByTestId("workflow-session-row");
    check(
      (await rows.count()) === 1 &&
        (await rows.first().innerText()).includes("Workflow step") &&
        (await page.getByRole("textbox", { name: `Message ${AGENT_B.name}` }).isVisible()),
      "the step session is listed in agent B's Subagents tab, labelled Workflow step",
    );
    await shot(context, page, "05-sessao-na-aba-subagents-do-agente.png");
    await closeSubagents(page);

    let resultsPanel = await openPanel(page, "Results");
    await resultsPanel.getByText("SUMMARY-1").first().waitFor();
    await resultsPanel.getByText(`Sent from ${ACCOUNT} to ${ACCOUNT}`).first().waitFor();
    check(
      (await resultsPanel.locator("li.results-item").count()) === 1,
      "Results lists one result, with its e-mail receipt",
    );
    await shot(context, page, "06-resultados-um-resultado-um-email.png");
    await closePanel(page, "Results");

    // --- 3. Trigger again; kill the app while the step works; relaunch; retry; kill while sending.
    await setControl(context, {
      parentReply: surveyReply(2),
      step: "hold",
      stepReply: stepReply(2),
    });
    await fireRoutine(page);
    const second = await newRun(page, known, "the second run");
    await waitForRun(
      page,
      "the second run's step to be working",
      (run) => run.id === second.id && run.step.state === "running",
    );
    check(stepThreadStarts(context) === 2, "the second run started its own step session");
    view = await openRunView(page, second.id);
    check(
      (await view.getByTestId("workflow-run-state").innerText()) === "Running" &&
        (await view.getByRole("button", { name: "Stop step" }).isVisible()),
      "the second run shows its step working",
    );
    await shot(context, page, "07-etapa-trabalhando.png");
    await kill(app);
    running = null;
    ({ app, page } = await launch(context));
    running = app;
    const interrupted = await waitForRun(
      page,
      "the second run's step to show as interrupted",
      (run) => run.id === second.id && run.step.state === "interrupted",
    );
    await sleep(1_500);
    check(
      interrupted.step.reason === STEP_RESTARTED &&
        interrupted.result === null &&
        (await runById(page, second.id))?.step.state === "interrupted" &&
        stepThreadStarts(context) === 2 &&
        totalEmails() === 1 &&
        (await sendFor(page, interrupted)) === undefined,
      "after the restart the step is interrupted: nothing ran again, no result, no e-mail",
    );
    view = await openRunView(page, second.id);
    await view.getByText(STEP_RESTARTED).waitFor();
    await shot(context, page, "08-etapa-interrompida-apos-reinicio.png");
    // The retried step's e-mail is stored by Gmail but never acknowledged, and Gmail takes its
    // time to index it.
    smtpMode = "hold-after-data";
    imapHideNew = true;
    await setControl(context, { step: "reply" });
    await view.getByRole("button", { name: "Retry step" }).click();
    const retried = await waitForRun(
      page,
      "the retried step to complete",
      (run) => run.id === second.id && run.result !== null,
    );
    check(
      retried.step.attempt === 2 &&
        retried.sessions.length === 2 &&
        retried.result?.text === stepReply(2) &&
        retried.inputs[0].text === surveyReply(2) &&
        stepThreadStarts(context) === 3,
      "“Retry step” runs only the step again (attempt 2) with the same routine reply: one result",
    );
    check(
      codexMessages(context).filter(
        (message) =>
          message.method === "turn/start" &&
          JSON.stringify(message.params).includes("Survey the three suppliers"),
      ).length === 2,
      "the routine itself was not triggered again by the retry (2 routine turns for 2 triggers)",
    );
    const sending = await waitForSend(
      page,
      retried,
      "the second result e-mail to be on its way",
      (send) => send.state === "sending" && Boolean(send.rfcMessageId),
    );
    const secondMessageId = sending.rfcMessageId as string;
    await waitFor("the fake Gmail to store the second e-mail", () => countFor(secondMessageId));
    await kill(app);
    running = null;
    smtpMode = "ok";
    ({ app, page } = await launch(context));
    running = app;
    const uncertain = await waitForSend(
      page,
      retried,
      "the cut send to be uncertain after the restart",
      (send) => send.state === "uncertain" && (send.detail ?? "").startsWith("Not found yet"),
    );
    check(
      uncertain.rfcMessageId === secondMessageId &&
        countFor(secondMessageId) === 1 &&
        totalEmails() === 2,
      "a restart while sending leaves the e-mail uncertain and sends nothing again",
    );
    view = await openRunView(page, second.id);
    await view.getByRole("button", { name: "Check in Gmail" }).waitFor();
    await shot(context, page, "09-email-incerto-apos-reinicio.png");
    imapHideNew = false;
    await view.getByRole("button", { name: "Check in Gmail" }).click();
    const reconciled = await waitForSend(
      page,
      retried,
      "the uncertain send to be found in Gmail",
      (send) => send.state === "sent",
    );
    await view.getByText(`Sent from ${ACCOUNT} to ${ACCOUNT}`).waitFor();
    check(
      Boolean(reconciled.receipt?.gmailId) &&
        countFor(secondMessageId) === 1 &&
        totalEmails() === 2 &&
        (await workflowBoard(page)).runs.filter((run) => run.result).length === 2,
      `checked in Gmail: sent, still one e-mail for the second run (Message-ID ${secondMessageId}), two results in all`,
    );
    await shot(context, page, "10-email-conferido-um-envio.png");
    await closeRunView(page);

    // --- 4. Third trigger, the routine's turn interrupted: the step does not run.
    await setControl(context, { parent: "hold", parentReply: surveyReply(3) });
    const stepsBefore = stepThreadStarts(context);
    await fireRoutine(page);
    const third = await newRun(page, known, "the third run");
    await selectAgent(page, AGENT_A.name);
    await page.getByRole("button", { name: "Stop agent" }).click();
    const refused = await waitForRun(
      page,
      "the third run to end without its step",
      (run) => run.id === third.id && run.inputs[0].state === "failed",
    );
    await sleep(1_500);
    check(
      refused.inputs[0].reason === ROUTINE_INTERRUPTED &&
        Boolean(refused.inputs[0].whoActs) &&
        refused.step.state === "pending" &&
        refused.step.attempt === 0 &&
        refused.sessions.length === 0 &&
        stepThreadStarts(context) === stepsBefore &&
        totalEmails() === 2,
      "the routine's turn interrupted: no step session, no result, no e-mail",
    );
    await setControl(context, { parent: "reply" });
    view = await openRunView(page, third.id);
    await view.getByText(ROUTINE_INTERRUPTED).waitFor();
    const source = view.getByRole("button", { name: "Open source reply" });
    check(
      (await view.getByTestId("workflow-run-state").innerText()) === "Failed" &&
        (await view.getByTestId("workflow-run-step").innerText()).includes("Not started") &&
        (await view.getByText("Who needs to act:").first().isVisible()) &&
        (await source.isDisabled()) &&
        (await source.getAttribute("title")) ===
          "This run has no reply from the routine's agent or thread.",
      "the run says why the step did not run and who acts; there is no source reply to open",
    );
    await shot(context, page, "11-rotina-interrompida-etapa-nao-roda.png");
    await closeRunView(page);

    // --- 5. Edit the step's request while a run's step works: that run ends with the old one.
    await setControl(context, {
      parentReply: surveyReply(4),
      step: "hold",
      stepReply: stepReply(4),
    });
    await fireRoutine(page);
    const fourth = await newRun(page, known, "the fourth run");
    // Stopping an agent pauses its queue: the person resumes it, and the routine's request runs.
    await selectAgent(page, AGENT_A.name);
    await page.getByRole("button", { name: "Resume queue" }).click();
    await waitForRun(
      page,
      "the fourth run's step to be working",
      (run) => run.id === fourth.id && run.step.state === "running",
    );
    let panel = await openPanel(page, "Workflows");
    await panel.getByRole("button", { name: `Edit ${WORKFLOW_NAME}` }).click();
    const edit = panel.getByRole("form", { name: "Edit workflow" });
    await edit.getByLabel("Request").fill(NEW_REQUEST);
    await edit.getByText("draft not activated").waitFor();
    await shot(context, page, "12-edicao-durante-uma-rodada.png");
    await edit.getByRole("button", { name: "Activate" }).click();
    await panel.getByText("Version 2 active").waitFor();
    await closePanel(page, "Workflows");
    check(
      (await workflowBoard(page)).workflows[0].active?.step.request === NEW_REQUEST &&
        (await runById(page, fourth.id))?.step.state === "running",
      "the request was edited and version 2 activated while the fourth run's step worked",
    );
    await setControl(context, { step: "reply" });
    const fourthDone = await waitForRun(
      page,
      "the fourth run to complete",
      (run) => run.id === fourth.id && run.result !== null,
    );
    const fourthInput = stepInputs(context).at(-1) ?? "";
    check(
      fourthDone.version.number === 1 &&
        fourthDone.version.step.request === OLD_REQUEST &&
        fourthInput.includes("OLD-REQUEST-A1") &&
        !fourthInput.includes("NEW-REQUEST-B2") &&
        fourthInput.includes("SURVEY-4") &&
        fourthDone.result?.text === stepReply(4),
      "the run that was open ends on version 1: its step session received the OLD request",
    );
    const fourthSend = await waitForSend(
      page,
      fourthDone,
      "the fourth result e-mail",
      (send) => send.state === "sent",
    );
    check(
      countFor(fourthSend.rfcMessageId as string) === 1 && totalEmails() === 3,
      "the fourth run sent its one e-mail",
    );
    view = await openRunView(page, fourth.id);
    await view.getByRole("button", { name: "Open step session" }).click();
    pane = page.locator(
      `[data-testid="workflow-session-pane"][data-session-id="${fourthDone.step.sessionId}"]`,
    );
    await pane.getByText("SUMMARY-4").first().waitFor();
    check(
      (await pane.innerText()).includes("OLD-REQUEST-A1") &&
        !(await pane.innerText()).includes("NEW-REQUEST-B2"),
      "its step session shows the old request",
    );
    await shot(context, page, "13-rodada-termina-com-o-pedido-antigo.png");
    await pane.getByRole("button", { name: "Back to subagents" }).click();
    await closeSubagents(page);

    // --- 6. A step that never ends is stopped: interrupted, and the agent's queue is free again.
    await setControl(context, {
      parentReply: surveyReply(5),
      step: "stuck",
      stepReply: stepReply(5),
    });
    await fireRoutine(page);
    const fifth = await newRun(page, known, "the fifth run");
    await waitForRun(
      page,
      "the fifth run's step to be working",
      (run) => run.id === fifth.id && run.step.state === "running",
    );
    // The stuck turn has read its orders: the next step session answers.
    await sleep(600);
    await setControl(context, {
      parentReply: surveyReply(6),
      step: "reply",
      stepReply: stepReply(6),
    });
    await fireRoutine(page);
    const sixth = await newRun(page, known, "the sixth run");
    await waitForRun(
      page,
      "the sixth run's step to wait in the queue",
      (run) => run.id === sixth.id && run.step.state === "queued",
    );
    await sleep(1_000);
    check(
      (await runById(page, sixth.id))?.step.state === "queued" &&
        (await runById(page, fifth.id))?.step.state === "running",
      "a step that never ends keeps the next step of the same agent queued",
    );
    view = await openRunView(page, sixth.id);
    check(
      (await view.getByTestId("workflow-run-queue").innerText()) === "Next in line",
      "the queued run shows its place in the queue",
    );
    await view.getByRole("button", { name: "Back to runs" }).click();
    panel = page.getByRole("dialog", { name: "Workflows" });
    await panel
      .locator(`li[data-run-id="${fifth.id}"]`)
      .getByRole("button", { name: /^Open the run of / })
      .click();
    view = panel.locator(`section.workflow-run[data-run-id="${fifth.id}"]`);
    await view.getByRole("button", { name: "Stop step" }).click();
    const stopped = await waitForRun(
      page,
      "the stopped step to end interrupted",
      (run) => run.id === fifth.id && run.step.state === "interrupted",
    );
    await view.getByText(STEP_STOPPED).waitFor();
    await view.getByRole("button", { name: "Retry step" }).waitFor();
    const sixthDone = await waitForRun(
      page,
      "the queued step to run once the queue is free",
      (run) => run.id === sixth.id && run.result !== null,
    );
    const fifthInput = stepInputs(context).at(-2) ?? "";
    check(
      stopped.step.reason === STEP_STOPPED &&
        stopped.result === null &&
        stopped.sessions[0]?.status === "interrupted" &&
        (await sendFor(page, stopped)) === undefined &&
        codexMessages(context).some((message) => message.method === "turn/interrupt"),
      "“Stop step” ends the stuck step as interrupted (turn/interrupt sent, never answered): no result, no e-mail, retry offered",
    );
    check(
      sixthDone.result?.text === stepReply(6) &&
        sixthDone.version.number === 2 &&
        fifthInput.includes("NEW-REQUEST-B2") &&
        (stepInputs(context).at(-1) ?? "").includes("NEW-REQUEST-B2"),
      "the queue is free: the next step ran, on version 2 with the new request",
    );
    await shot(context, page, "14-etapa-parada-fila-liberada.png");
    await closeRunView(page);
    const sixthSend = await waitForSend(
      page,
      sixthDone,
      "the sixth result e-mail",
      (send) => send.state === "sent",
    );
    check(countFor(sixthSend.rfcMessageId as string) === 1, "the sixth run sent its one e-mail");

    // --- Totals.
    resultsPanel = await openPanel(page, "Results");
    await resultsPanel.getByText("SUMMARY-6").first().waitFor();
    await shot(context, page, "15-resultados-finais.png");
    const finalBoard = await workflowBoard(page);
    const ids = [...new Set(store.map((mail) => mail.messageId))];
    check(
      finalBoard.runs.length === 6 &&
        finalBoard.runs.filter((run) => run.result).length === 4 &&
        (await resultsPanel.locator("li.results-item").count()) === 4,
      "six triggers opened six runs; four have a result, all four listed in Results",
    );
    check(
      totalEmails() === 4 && ids.length === 4 && ids.every((id) => countFor(id) === 1),
      `four e-mails in all, one per completed run: ${ids.map((id) => `${id}=${countFor(id)}`).join(", ")}`,
    );
    const finalB = await conversation(page, AGENT_B.id);
    check(
      finalB.messages.length === beforeB.messages.length,
      "agent B's main conversation is still unchanged after every step",
    );
    await closePanel(page, "Results");

    // --- 7. Phase 02: a workflow waits for two routines scheduled a minute or two ahead.
    // The app runs in UTC (TZ above) and each routine names UTC as its zone, so the round's
    // reference zone is UTC too.
    const hhmm = (date: Date) =>
      `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
    // Both times on one reference date, with room for the deadline after them: close to midnight,
    // wait for the next day first.
    const slotTimes = () => {
      const first = new Date(Math.ceil((Date.now() + 90_000) / 60_000) * 60_000);
      return [first, new Date(first.getTime() + 60_000)] as const;
    };
    let [firstTime, secondTime] = slotTimes();
    if (
      secondTime.getUTCDate() !== firstTime.getUTCDate() ||
      secondTime.getUTCHours() * 60 + secondTime.getUTCMinutes() > 23 * 60 + 50
    ) {
      const midnight = new Date(firstTime);
      midnight.setUTCHours(24, 0, 5, 0);
      await sleep(Math.max(0, midnight.getTime() - Date.now()));
      [firstTime, secondTime] = slotTimes();
    }
    const PRICE_REPLY = "PRICE-REPLY: the CX-40 box costs 4.10 at Beta.";
    const STOCK_REPLY = "STOCK-REPLY: 1,200 CX-40 boxes in stock.";
    const roundRoutines = [
      { name: "Price check", time: hhmm(firstTime) },
      { name: "Stock check", time: hhmm(secondTime) },
    ];
    const routinesPanel = await openPanel(page, "Routines");
    for (const { name, time } of roundRoutines) {
      await routinesPanel.getByRole("button", { name: "New routine" }).click();
      const form = routinesPanel.getByRole("form", { name: "New routine" });
      await form.getByLabel("Name").fill(name);
      await form.getByLabel("Agent").selectOption({ label: AGENT_A.name });
      await form.getByLabel("Request").fill(`${name} for the CX-40 boxes.`);
      await form.getByLabel("Schedule").selectOption({ label: "At set times" });
      await form.getByLabel("Time 1", { exact: true }).fill(time);
      await form.getByLabel("Time zone").fill("UTC");
      await form.getByRole("button", { name: "Save routine" }).click();
      await form.waitFor({ state: "detached" });
    }
    await closePanel(page, "Routines");
    const roundsPanel = await openPanel(page, "Workflows");
    await roundsPanel.getByRole("button", { name: "New workflow" }).click();
    const roundForm = roundsPanel.getByRole("form", { name: "New workflow" });
    await roundForm.getByLabel("Name").fill("Morning round");
    // exact only where an aria-label names the control: "Routine 2" is also part of "Remove
    // routine 2", the button next to it. A label that wraps a select or a filled input also reads
    // the chosen option or the value, so those keep the default substring match.
    await roundForm.getByLabel("Routine", { exact: true }).selectOption({ label: "Price check" });
    await roundForm.getByRole("button", { name: "+ Add routine" }).click();
    await roundForm.getByLabel("Routine 2", { exact: true }).selectOption({ label: "Stock check" });
    await roundForm.getByLabel("Agent", { exact: true }).selectOption({ label: AGENT_B.name });
    await roundForm.getByLabel("Request").fill("Combine both checks (request ROUND-C3).");
    await roundForm.getByLabel("Send the result by email").check();
    const waitAll = roundForm.getByRole("listitem", { name: "Wait for all", exact: true });
    check(
      (await waitAll.getByLabel("Reference time zone").inputValue()) === "UTC",
      "the round's reference zone is the first routine's zone",
    );
    const nextRound = await waitAll.locator(".workflow-next-round").innerText();
    check(
      nextRound.startsWith("Next round:") &&
        nextRound.includes(`“Price check” ${roundRoutines[0].time}, `) &&
        nextRound.includes(`“Stock check” ${roundRoutines[1].time} · deadline `),
      `the editor previews the next round: ${nextRound}`,
    );
    await shot(context, page, "16-rodada-editor.png");
    const roundsBefore = (await workflowBoard(page)).runs.length;
    const emailsBefore = totalEmails();
    const roundStepsBefore = stepThreadStarts(context);
    // Each routine's agent works 20 s before it answers: the round is seen open with no reply.
    await setControl(context, {
      parentReply: PRICE_REPLY,
      parentDelay: 20_000,
      step: "reply",
      stepReply: stepReply(7),
    });
    await roundForm.getByRole("button", { name: "Activate" }).click();
    await roundForm.waitFor({ state: "detached" });
    const roundWorkflow = await waitFor("the round workflow to be active", async () =>
      (await workflowBoard(page)).workflows.find(
        (workflow) => workflow.name === "Morning round" && workflow.active,
      ),
    );
    check(
      Date.now() < firstTime.getTime() &&
        (await roundsPanel
          .getByText("After routines: Price check, Stock check · Ask: Writer · result by e-mail")
          .count()) === 1,
      "the workflow that waits for both routines is active before the first scheduled time",
    );
    await roundsPanel.getByRole("button", { name: "Runs of Morning round", exact: true }).click();
    await roundsPanel.getByText(/^No rounds yet\./).waitFor();
    const opened = await waitFor(
      "the round to open at the first scheduled time",
      async () =>
        (await workflowBoard(page)).runs.find(
          (run) => run.workflowId === roundWorkflow.id && run.round,
        ),
      firstTime.getTime() - Date.now() + 90_000,
    );
    check(
      opened.inputs.length === 2 &&
        opened.round?.status === "open" &&
        opened.inputs.every((input) => input.state !== "completed") &&
        Date.now() >= firstTime.getTime(),
      `the round of ${opened.round?.date} opened at the first time, with no reply yet`,
    );
    const row = roundsPanel.locator(`li[data-run-id="${opened.id}"]`);
    const rowProgress = row.getByTestId(`workflow-round-progress-${opened.id}`);
    await rowProgress.waitFor();
    check(
      (await rowProgress.innerText()).startsWith("0 of 2 — missing “Price check”, “Stock check”"),
      `the run list shows the open round: ${await rowProgress.innerText()}`,
    );
    await row.getByRole("button", { name: /^Open the round / }).click();
    const roundView = roundsPanel.locator(`section.workflow-run[data-run-id="${opened.id}"]`);
    const viewProgress = roundView.getByTestId("workflow-round-progress");
    await viewProgress.waitFor();
    check(
      (await viewProgress.innerText()) === "0 of 2 — missing “Price check”, “Stock check”" &&
        (await roundView.getByTestId("workflow-run-input").count()) === 2,
      "the round's view shows one line per routine, neither answered yet",
    );
    await shot(context, page, "17-rodada-aberta.png");
    // The first reply fills its source; the step waits for the second routine, a minute later.
    const half = await waitFor(
      "the first routine's reply to fill its source",
      async () => {
        const run = await runById(page, opened.id);
        return run?.inputs[0]?.state === "completed" ? run : undefined;
      },
      // The routine timer may fire up to a minute after the slot, then the agent works 20 s.
      2 * 60_000,
    );
    await setControl(context, { parentReply: STOCK_REPLY });
    await waitFor(
      "the round's view to show one reply of two",
      async () => (await viewProgress.innerText()) === "1 of 2 — missing “Stock check”",
    );
    check(
      half.inputs[1]?.state !== "completed" &&
        half.step.state === "pending" &&
        stepThreadStarts(context) === roundStepsBefore,
      `one reply of two: no step yet (step ${half.step.state})`,
    );
    await shot(context, page, "18-rodada-uma-de-duas.png");
    const roundDone = await waitFor(
      "the round to complete with one step",
      async () => {
        const run = await runById(page, opened.id);
        return run?.result ? run : undefined;
      },
      secondTime.getTime() - Date.now() + 120_000,
    );
    await waitFor(
      "the round's view to show both replies",
      async () => (await viewProgress.innerText()) === "2 of 2",
    );
    const roundInput = stepInputs(context).at(-1) ?? "";
    check(
      roundDone.round?.status === "ready" &&
        roundDone.inputs.every((input) => input.state === "completed" && input.replyMessageId) &&
        roundDone.step.attempt === 1 &&
        roundDone.sessions.length === 1 &&
        roundDone.result?.text === stepReply(7) &&
        stepThreadStarts(context) === roundStepsBefore + 1 &&
        (roundInput.match(/<routine_reply /g) ?? []).length === 2 &&
        (roundInput.match(/scheduled at /g) ?? []).length === 2 &&
        roundInput.indexOf("PRICE-REPLY") >= 0 &&
        roundInput.indexOf("PRICE-REPLY") < roundInput.indexOf("STOCK-REPLY"),
      "the last reply released one step that received both replies in order, each with its scheduled time",
    );
    await shot(context, page, "19-rodada-concluida.png");
    const roundSend = await waitForSend(
      page,
      roundDone,
      "the round's e-mail",
      (send) => send.state === "sent",
    );
    // A moment later still: no second step, no second run, no second e-mail.
    await sleep(3_000);
    const roundsAfter = (await workflowBoard(page)).runs;
    check(
      roundsAfter.length === roundsBefore + 1 &&
        roundsAfter.filter((run) => run.workflowId === roundWorkflow.id).length === 1 &&
        stepThreadStarts(context) === roundStepsBefore + 1,
      "the round is one run with one step: no run per routine reply",
    );
    check(
      countFor(roundSend.rfcMessageId as string) === 1 && totalEmails() === emailsBefore + 1,
      "the round sent exactly one e-mail",
    );
    await setControl(context, { parentReply: "Ok.", parentDelay: 100 });
    await closeRunView(page);
    resultsPanel = await openPanel(page, "Results");
    await resultsPanel.getByText("SUMMARY-7").first().waitFor();
    check(
      (await resultsPanel.locator("li.results-item").count()) === 5,
      "the round's result is listed in Results, once",
    );
    await shot(context, page, "20-rodada-resultado.png");
    await closePanel(page, "Results");

    // --- 8. Phase 03: delegated research. First, an observed routine whose agent delegates.
    const researchRoutines = await openPanel(page, "Routines");
    await researchRoutines.getByRole("button", { name: "New routine" }).click();
    const pricesForm = researchRoutines.getByRole("form", { name: "New routine" });
    await pricesForm.getByLabel("Name").fill(RESEARCH_ROUTINE);
    await pricesForm.getByLabel("Agent").selectOption({ label: AGENT_A.name });
    await pricesForm
      .getByLabel("Request")
      .fill(`Compare the CX-40 box on these pages: ${pages.urls.join(" ")}`);
    await pricesForm.getByLabel("Schedule").selectOption({ label: "At set times" });
    await pricesForm.getByLabel("Time 1", { exact: true }).fill(hhmm(later));
    await pricesForm.getByRole("button", { name: "Save routine" }).click();
    await pricesForm.waitFor({ state: "detached" });
    await researchRoutines
      .getByRole("button", { name: `Use ${RESEARCH_ROUTINE} in a workflow` })
      .click();
    const pricesPanel = page.getByRole("dialog", { name: "Workflows" });
    const pricesEditor = pricesPanel.getByRole("form", { name: "New workflow" });
    await pricesEditor.getByLabel("Agent").selectOption({ label: AGENT_B.name });
    await pricesEditor.getByLabel("Request").fill("Write the price brief (request PRICES-D4).");
    await pricesEditor.getByLabel("Send the result by email").check();
    await pricesEditor.getByRole("button", { name: "Activate" }).click();
    await pricesEditor.waitFor({ state: "detached" });
    await closePanel(page, "Workflows");
    for (const run of (await workflowBoard(page)).runs) known.add(run.id);

    let stepsStarted = stepThreadStarts(context);
    let emails = totalEmails();
    const conversationB = (await conversation(page, AGENT_B.id)).messages.length;
    await setControl(context, { child: "verified", gate: "closed", stepReply: stepReply(8) });
    await fireRoutine(page, RESEARCH_ROUTINE);
    const observed = await newRun(page, known, "the run of the routine that delegates");
    const routineResearch = await workingResearch(page, observed.id, "input");
    // The routine's turn has ended by now: its text only says the research started.
    await waitFor("the routine's turn to announce the research", async () =>
      (await conversation(page, AGENT_A.id)).messages.some((message) =>
        message.text.includes("Route I chose"),
      ),
    );
    await sleep(1_000);
    const pricesName = `After ${RESEARCH_ROUTINE}`;
    view = await openRunView(page, observed.id, pricesName);
    check(
      (await view.getByTestId("workflow-run-state").innerText()) === "Waiting for research" &&
        (await view.getByTestId("workflow-run-input-state").innerText()) ===
          "Waiting for research" &&
        stepThreadStarts(context) === stepsStarted &&
        totalEmails() === emails,
      "the routine's agent delegated: the run waits for the research, with no step and no e-mail",
    );
    await view.getByTestId("workflow-run-input").scrollIntoViewIfNeeded();
    await shot(context, page, "21-aguardando-pesquisa.png");
    let research = await openResearch(
      page,
      view.getByTestId("workflow-run-input"),
      routineResearch,
    );
    await research.getByText("fornecedor-a").first().waitFor();
    check(
      true,
      "“Open research” on the input's line opens that research beside the routine's agent",
    );
    await shot(context, page, "22-pesquisa-aberta-pela-linha.png");
    await setControl(context, { gate: "open" });
    const observedDone = await waitForRun(
      page,
      "the run to complete after its research",
      (run) => run.id === observed.id && run.result !== null,
    );
    const observedInput = stepInputs(context).at(-1) ?? "";
    check(
      observedDone.inputs[0].research?.[0]?.status === "completed" &&
        stepThreadStarts(context) === stepsStarted + 1 &&
        observedInput.includes("Beta sells the CX-40 box for R$ 3,90") &&
        pages.urls.every((url) => observedInput.includes(url)) &&
        observedInput.includes("The research result arrived.") &&
        !observedInput.includes("Route I chose"),
      "the step started once, with the agent's answer, the findings and their pages, never the announcement",
    );
    check(
      pages.urls.every((url) => observedDone.result?.text.includes(`Source: ${url}`)),
      "the result cites the three source pages",
    );
    await waitForSend(page, observedDone, "the result's e-mail", (send) => send.state === "sent");
    check(totalEmails() === emails + 1, "the run sent one e-mail");
    view = await openRunView(page, observed.id, pricesName);
    await view.getByRole("region", { name: "Result" }).scrollIntoViewIfNeeded();
    await shot(context, page, "23-resultado-com-fontes.png");
    await closeRunView(page);

    // A step that delegates: its first session leaves no result, a second one answers.
    stepsStarted = stepThreadStarts(context);
    emails = totalEmails();
    await setControl(context, {
      parentReply: surveyReply(9),
      stepReply: stepReply(9),
      stepResearch: true,
      gate: "closed",
    });
    await fireRoutine(page);
    const delegating = await newRun(page, known, "the run whose step delegates");
    const ownResearch = await workingResearch(page, delegating.id, "step");
    const paused = await waitForRun(
      page,
      "the step to wait for its research",
      (run) => run.id === delegating.id && run.step.state === "waiting-research",
    );
    await sleep(1_000);
    check(
      paused.result === null &&
        paused.sessions.length === 1 &&
        paused.sessions[0].status === "completed" &&
        ownResearch.originStepSessionId === paused.sessions[0].id &&
        stepThreadStarts(context) === stepsStarted + 1 &&
        (await sendFor(page, paused)) === undefined &&
        totalEmails() === emails,
      "the step delegated and ended its turn: it waits, with no result and no e-mail",
    );
    view = await openRunView(page, delegating.id);
    check(
      (await view.getByTestId("workflow-run-state").innerText()) === "Waiting for research" &&
        (await view.getByRole("button", { name: "Stop step" }).isVisible()),
      "the run shows the step waiting for its research, and offers to stop it",
    );
    await view.getByTestId("workflow-run-step").scrollIntoViewIfNeeded();
    await shot(context, page, "24-etapa-aguardando-pesquisa.png");
    await setControl(context, { gate: "open" });
    const delegatingDone = await waitForRun(
      page,
      "the step to answer with its research",
      (run) => run.id === delegating.id && run.result !== null,
    );
    const answerInput = stepInputs(context).at(-1) ?? "";
    check(
      delegatingDone.step.attempt === 1 &&
        delegatingDone.sessions.length === 2 &&
        delegatingDone.sessions[1].kind === "answer" &&
        delegatingDone.result?.sessionId === delegatingDone.sessions[1].id &&
        stepThreadStarts(context) === stepsStarted + 2 &&
        answerInput.includes("STEP-NOTE") &&
        answerInput.includes("Gama sells the CX-40 box for R$ 5,10") &&
        pages.urls.every((url) => delegatingDone.result?.text.includes(`Source: ${url}`)),
      "a second session of the same attempt received the note and the findings; its answer is the result, with sources",
    );
    await waitForSend(page, delegatingDone, "the step's e-mail", (send) => send.state === "sent");
    const messagesB = (await conversation(page, AGENT_B.id)).messages;
    check(
      totalEmails() === emails + 1 &&
        messagesB.length === conversationB &&
        (await researchBoard(page)).runs.find((item) => item.id === ownResearch.id)
          ?.deliveredMessageId === null,
      "one e-mail, and agent B's conversation received neither the research nor the answer",
    );
    await view.getByRole("region", { name: "Result" }).scrollIntoViewIfNeeded();
    await shot(context, page, "25-etapa-respondeu-com-fontes.png");
    await closeRunView(page);

    // The person cancels a step's research: the step stops and says why.
    stepsStarted = stepThreadStarts(context);
    emails = totalEmails();
    await setControl(context, { parentReply: surveyReply(10), child: "hold" });
    await fireRoutine(page);
    const cancelledRun = await newRun(page, known, "the run whose research is cancelled");
    const heldResearch = await workingResearch(page, cancelledRun.id, "step");
    await waitForRun(
      page,
      "the step to wait for the research to be cancelled",
      (run) => run.id === cancelledRun.id && run.step.state === "waiting-research",
    );
    view = await openRunView(page, cancelledRun.id);
    research = await openResearch(page, view.getByTestId("workflow-run-step"), heldResearch);
    await research.getByRole("button", { name: "Cancel research" }).click();
    const afterCancel = await waitForRun(
      page,
      "the step to stop with its cancelled research",
      (run) => run.id === cancelledRun.id && run.step.state === "failed",
    );
    // The helper answers late, after it was told to stop: nothing changes.
    await sleep(1_500);
    check(
      afterCancel.step.reason === RESEARCH_CANCELLED &&
        (await runById(page, cancelledRun.id))?.step.state === "failed" &&
        (await runById(page, cancelledRun.id))?.result === null &&
        stepThreadStarts(context) === stepsStarted + 1 &&
        (await sendFor(page, afterCancel)) === undefined &&
        totalEmails() === emails,
      "a cancelled research stops the step with its reason: no second session, no result, no e-mail",
    );
    view = await openRunView(page, cancelledRun.id);
    await view.getByText(RESEARCH_CANCELLED).waitFor();
    check(
      (await view.getByRole("button", { name: "Retry step" }).isVisible()) &&
        (await view.getByRole("button", { name: "Continue with partial result" }).count()) === 0,
      "the run offers to retry the step, not to continue",
    );
    await view.getByTestId("workflow-run-step").scrollIntoViewIfNeeded();
    await shot(context, page, "26-pesquisa-cancelada-etapa-parada.png");
    await closeRunView(page);
  } catch (error) {
    failed = true;
    if (running) {
      const page = await running.firstWindow().catch(() => null);
      await page?.screenshot({ path: join(root, "failure.png") }).catch(() => undefined);
    }
    throw error;
  } finally {
    if (running) {
      const child = running.process();
      await Promise.race([running.close().catch(() => undefined), sleep(10_000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await smtp.close();
    await imap.close();
    await pages.close();
    if (failed) {
      process.stderr.write(`${appOutput.join("").slice(-6_000)}\n`);
      process.stderr.write(`Temporary files kept in ${root}\n`);
    } else if (!process.env.OPENBOT_E2E_KEEP && !shotsDir.startsWith(root)) {
      await rm(root, { recursive: true, force: true });
    }
  }
  log(`${results.length} checks passed. Screenshots in ${shotsDir}:`);
  for (const path of screenshots) log(`  ${path}`);
}

void main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write(
      `workflows-e2e failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exit(1);
  },
);
