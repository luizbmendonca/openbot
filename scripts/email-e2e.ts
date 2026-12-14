/**
 * Owner scenario of phase 04 (routine result in Gmail, never sent twice), exercised in the real
 * built Electron app with local fakes: a Codex app-server that answers with a known text, an SMTP
 * server that stores what it accepts and an IMAP server that finds it by Message-ID, like Gmail's
 * Sent/All Mail. Nothing leaves the machine.
 *
 *   bun run test:email-e2e [screenshot-dir]        (builds, then runs this script)
 *   xvfb-run -a bun scripts/email-e2e.ts [dir]     (headless Linux, after `bun run build`)
 *
 * Screenshots go to out/email-e2e unless a directory is given. Run it as a regular user: the app
 * enables Chromium's sandbox, which refuses root. Set OPENBOT_E2E_KEEP=1 to keep the temp profile.
 *
 * Steps: connect Gmail; a daily routine with "Send the result by e-mail" fired by hand sends one
 * email; a second fire whose SMTP connection drops after DATA (message stored) is uncertain after
 * a restart (Gmail not indexed yet: "not found yet", no resend offered) and reconciles to sent
 * without a second email; the routine's reply cannot be emailed again by hand; a new conversation
 * reply is sent by email from the More menu, through the confirmation dialog.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { SMTPServer } from "smtp-server";
import type { EmailBoard, EmailSend } from "../src/shared/email";

const ROOT = resolve(import.meta.dirname, "..");
const MAIN = join(ROOT, "out", "main", "index.js");
const ACCOUNT = "owner.e2e@gmail.com";
/** Google shows app passwords in groups of four; Gmail accepts it with or without the spaces. */
const APP_PASSWORD = "abcd efgh ijkl mnop";
const APP_PASSWORD_UNSPACED = APP_PASSWORD.replace(/\s+/g, "");
const REPLY_TEXT = "Daily summary: 3 leads replied, 1 meeting booked. (fake Codex reply)";
const ROUTINE_NAME = "Daily summary";
const shotsDir = resolve(process.argv[2] ?? join(ROOT, "out", "email-e2e"));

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

/** What Gmail would hold: every message the SMTP fake accepted (also those whose reply was lost). */
const store: StoredMail[] = [];
let smtpMode: "ok" | "drop-after-data" = "ok";
/** Gmail's indexing delay: messages stored while true stay invisible to IMAP searches until false. */
let imapHideNew = false;

/** The app's own output, shown only when the run fails. */
const appOutput: string[] = [];

function log(line: string): void {
  process.stdout.write(`email-e2e: ${line}\n`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function totalEmails(): number {
  return store.length;
}

function countFor(messageId: string): number {
  return store.filter((mail) => mail.messageId === messageId).length;
}

function headerOf(raw: string, name: string): string {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ");
  const match = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(head);
  return match ? match[1].trim() : "";
}

async function startSmtp(): Promise<{ port: number; close: () => Promise<void> }> {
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
        if (smtpMode === "drop-after-data") {
          // Gmail kept it, but the 250 reply never reaches Bastion.
          const connections = (
            server as unknown as { connections: Set<{ id: string; _socket: Socket }> }
          ).connections;
          for (const connection of connections) {
            if (connection.id === session.id) connection._socket.destroy();
          }
          return;
        }
        callback(null, "2.0.0 OK accepted");
      });
    },
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("SMTP fake did not start.");
  return { port: address.port, close: () => new Promise((done) => server.close(() => done())) };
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
async function startImap(): Promise<{
  port: number;
  searches: string[];
  close: () => Promise<void>;
}> {
  const searches: string[] = [];
  const capability = "IMAP4rev1 SPECIAL-USE X-GM-EXT-1";
  const server: Server = createServer((socket) => {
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
          searches.push(args);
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
    searches,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

/** A Codex app-server that answers every turn with REPLY_TEXT. */
async function writeFakeCodex(directory: string): Promise<string> {
  const executable = join(directory, "codex");
  await writeFile(
    executable,
    `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.144.1\\n");
  process.exit(0);
}
const fs = require("node:fs");
const reply = process.env.OPENBOT_E2E_REPLY || "ok";
// Real Codex keeps threads on disk; keep turns across app restarts the same way.
const statePath = process.env.OPENBOT_E2E_CODEX_STATE;
let buffer = "";
let threads = 0;
let turnsCounter = 0;
const turns = new Map(fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : []);
const save = () => fs.writeFileSync(statePath, JSON.stringify([...turns]));
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (!message.method || message.id === undefined) continue;
    const params = message.params || {};
    switch (message.method) {
      case "account/read":
        write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
        break;
      case "account/rateLimits/read":
        write({ id: message.id, result: { rateLimits: null, rateLimitsByLimitId: null } });
        break;
      case "model/list":
        write({ id: message.id, result: { data: [{ model: "gpt-fake", displayName: "Fake model", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] }] } });
        break;
      case "plugin/list":
        write({ id: message.id, result: { marketplaces: [] } });
        break;
      case "config/read":
        write({ id: message.id, result: { config: {} } });
        break;
      case "mcpServerStatus/list":
        write({ id: message.id, result: { data: [], nextCursor: null } });
        break;
      case "thread/start":
        write({ id: message.id, result: { thread: { id: "thread-" + Date.now() + "-" + (++threads), turns: [] } } });
        break;
      case "thread/resume":
      case "thread/unarchive":
        write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
        break;
      case "thread/read":
        write({ id: message.id, result: { thread: { id: params.threadId, turns: [...turns.values()].filter((turn) => turn.threadId === params.threadId).map(({ threadId, ...turn }) => turn) } } });
        break;
      case "turn/start": {
        const threadId = params.threadId;
        const turnId = "turn-" + Date.now() + "-" + (++turnsCounter);
        turns.set(turnId, { threadId, id: turnId, status: "inProgress", items: [] });
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        setTimeout(() => {
          const item = { type: "agentMessage", id: "message-" + turnId, text: reply, phase: "final_answer" };
          write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: reply } });
          const turn = turns.get(turnId);
          turn.status = "completed";
          turn.items = [item];
          save();
          write({ method: "item/completed", params: { threadId, turnId, item } });
          write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
        }, 300);
        break;
      }
      case "turn/interrupt":
        write({ id: message.id, result: {} });
        break;
      default:
        write({ id: message.id, result: {} });
    }
  }
});
`,
  );
  await chmod(executable, 0o755);
  return executable;
}

interface Env {
  root: string;
  env: Record<string, string>;
}

async function launch(context: Env): Promise<{ app: ElectronApplication; page: Page }> {
  const require = createRequire(import.meta.url);
  const electron = require("electron") as unknown as string;
  const app = await _electron.launch({
    executablePath: electron,
    args: ["--no-sandbox", "--password-store=basic", ROOT],
    env: context.env,
    cwd: context.root,
    timeout: 60_000,
  });
  app.process().stdout?.on("data", (chunk) => appOutput.push(String(chunk)));
  app.process().stderr?.on("data", (chunk) => appOutput.push(String(chunk)));
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  return { app, page };
}

async function shot(page: Page, name: string): Promise<string> {
  const path = join(shotsDir, name);
  await page.screenshot({ path });
  log(`screenshot ${path}`);
  return path;
}

async function main(): Promise<void> {
  assert(existsSync(MAIN), `${MAIN} is missing: run \`bun run build\` first.`);
  // Bastion calls app.enableSandbox(); Chromium refuses a sandbox for root.
  assert(process.getuid?.() !== 0, "run as a regular user: Chromium's sandbox refuses root.");
  await mkdir(shotsDir, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "bastion-email-e2e-"));
  const home = join(root, "home");
  const config = join(root, "config");
  const userData = join(config, "OpenBot Dev");
  await mkdir(home, { recursive: true });
  await mkdir(userData, { recursive: true });
  await writeFile(
    join(userData, "openbot-setup-v2.json"),
    JSON.stringify({
      version: 2,
      preferredProvider: "codex",
      completedAt: new Date().toISOString(),
    }),
  );
  const smtp = await startSmtp();
  const imap = await startImap();
  const codex = await writeFakeCodex(root);
  const context: Env = {
    root,
    env: {
      ...(Object.fromEntries(
        Object.entries(process.env).filter(([, value]) => value !== undefined),
      ) as Record<string, string>),
      ELECTRON_DISABLE_SANDBOX: "1",
      HOME: home,
      XDG_CONFIG_HOME: config,
      LANG: "en_US.UTF-8",
      TZ: "UTC",
      OPENBOT_CODEX_PATH: codex,
      OPENBOT_E2E_REPLY: REPLY_TEXT,
      OPENBOT_E2E_CODEX_STATE: join(root, "codex-state.json"),
      OPENBOT_GMAIL_SMTP: `127.0.0.1:${smtp.port}`,
      OPENBOT_GMAIL_IMAP: `127.0.0.1:${imap.port}`,
      OPENBOT_GMAIL_INSECURE: "1",
      OPENBOT_ALLOW_BASIC_SECRET: "1",
    },
  };
  let running: ElectronApplication | null = null;
  const results: string[] = [];
  try {
    // Setup (not part of the owner scenario): one agent for the routine to talk to.
    let { app, page } = await launch(context);
    running = app;
    await page.getByRole("option", { name: "Create new agent" }).click();
    await page.getByText("New agent").first().waitFor();

    // 1. Connect Gmail with an app password.
    await openFromAccountMenu(page, "Email");
    const connectForm = page.getByRole("form", { name: "Connect Gmail" });
    await connectForm.getByLabel("Gmail address").fill(ACCOUNT);
    await connectForm.getByLabel("App password").fill(APP_PASSWORD);
    await connectForm.getByRole("button", { name: "Connect Gmail" }).click();
    const connected = page.getByRole("region", { name: "Connected account" });
    await connected.getByText(ACCOUNT).waitFor();
    await shot(page, "01-gmail-connected.png");
    const afterConnect = await board(page);
    assert(afterConnect.connector?.account === ACCOUNT, "connector saved for the account");
    assert(totalEmails() === 0, "connecting sends nothing");
    await page
      .getByRole("dialog", { name: "Email" })
      .getByRole("button", { name: "Close" })
      .click();
    results.push("1 connect Gmail: passed");

    // 2. A daily routine with "Send the result by e-mail", fired by hand: one email.
    await openFromAccountMenu(page, "Routines");
    const routines = page.getByRole("dialog", { name: "Routines" });
    await routines.getByRole("button", { name: "New routine" }).click();
    const form = routines.getByRole("form", { name: "New routine" });
    await form.getByLabel("Name").fill(ROUTINE_NAME);
    await form.getByLabel("Agent").selectOption({ label: "New agent" });
    await form.getByLabel("Request").fill("Summarize today's leads in two lines.");
    await form.getByLabel("Run daily").check();
    const later = new Date(Date.now() + 12 * 3600_000);
    await form
      .getByLabel("Time", { exact: true })
      .fill(
        `${String(later.getUTCHours()).padStart(2, "0")}:${String(later.getUTCMinutes()).padStart(2, "0")}`,
      );
    await form.getByLabel("Time zone").fill("UTC");
    await form.getByLabel("Send the result by e-mail").check();
    await form.getByRole("button", { name: "Save routine" }).click();
    await routines.getByRole("button", { name: `Fire ${ROUTINE_NAME} now` }).click();
    const first = await waitForSend(
      page,
      (send) => send.kind === "routine" && send.state === "sent",
      "first routine send",
    );
    assert(first.rfcMessageId, "routine send has a Message-ID");
    await waitFor(() => countFor(first.rfcMessageId as string) === 1, "first email captured");
    await routines.getByRole("button", { name: "Email: Sent" }).first().click();
    await routines.getByText(`Sent from ${ACCOUNT} to ${ACCOUNT}`).first().waitFor();
    await shot(page, "02-routine-email-sent.png");
    await routines.getByRole("button", { name: "Close" }).last().click();
    await page.getByText(REPLY_TEXT).first().waitFor();
    await shot(page, "03-conversation-reply.png");
    const firstMail = store.find((mail) => mail.messageId === first.rfcMessageId);
    assert(firstMail !== undefined, "first email stored");
    assert(firstMail.raw.includes(REPLY_TEXT.slice(0, 30)), "email body carries the reply");
    assert(
      firstMail.to.length === 1 && firstMail.to[0] === ACCOUNT,
      "email goes only to the account",
    );
    await openFromAccountMenu(page, "Email");
    await page
      .getByRole("dialog", { name: "Email" })
      .getByText(`Sent from ${ACCOUNT}`)
      .first()
      .waitFor();
    await shot(page, "04-email-receipt.png");
    await page
      .getByRole("dialog", { name: "Email" })
      .getByRole("button", { name: "Close" })
      .click();
    results.push(
      `2 routine fire -> one email: passed (Message-ID ${first.rfcMessageId}: ${countFor(first.rfcMessageId)} email)`,
    );

    // 3. Second fire: Gmail stores the message but the SMTP reply is lost; Gmail hasn't indexed it yet.
    smtpMode = "drop-after-data";
    imapHideNew = true;
    await openFromAccountMenu(page, "Routines");
    await routines.getByRole("button", { name: `Fire ${ROUTINE_NAME} now` }).click();
    const second = await waitForSend(
      page,
      (send) => send.kind === "routine" && send.id !== first.id && send.state === "uncertain",
      "second routine send uncertain",
    );
    const secondId = second.rfcMessageId as string;
    assert(countFor(secondId) === 1, "the dropped send reached the fake Gmail once");
    smtpMode = "ok";
    await app.close();
    running = null;
    ({ app, page } = await launch(context));
    running = app;
    await page.getByText("New agent").first().waitFor();
    // At start Bastion looks the uncertain send up in Gmail; it is not indexed yet. So soon after
    // the attempt, "not found" does not count: no "send again" is offered.
    await waitForSend(
      page,
      (send) =>
        send.id === second.id &&
        send.state === "uncertain" &&
        send.notFoundAt === null &&
        (send.detail ?? "").startsWith("Not found yet"),
      "lookup after restart",
    );
    await openFromAccountMenu(page, "Email");
    const emailPanel = page.getByRole("dialog", { name: "Email" });
    await emailPanel.getByRole("button", { name: "Check in Gmail" }).waitFor();
    await shot(page, "05-uncertain-after-restart.png");
    assert(countFor(secondId) === 1, "restart did not resend");
    // Gmail indexes it; "Check in Gmail" finds it and records the send as sent, without resending.
    imapHideNew = false;
    await emailPanel.getByRole("button", { name: "Check in Gmail" }).click();
    const reconciled = await waitForSend(
      page,
      (send) => send.id === second.id && send.state === "sent",
      "reconciled",
    );
    assert(reconciled.receipt?.gmailId, "receipt has the Gmail id found by the lookup");
    await shot(page, "06-reconciled-sent.png");
    assert(countFor(secondId) === 1, "still exactly one email for the second trigger");
    assert(countFor(first.rfcMessageId) === 1, "still exactly one email for the first trigger");
    await emailPanel.getByRole("button", { name: "Close" }).click();
    results.push(
      `3 lost SMTP reply + restart -> uncertain -> Check in Gmail -> sent: passed (Message-ID ${secondId}: ${countFor(secondId)} email)`,
    );

    // 4. Send a conversation reply by email from the More menu. A reply the routine already
    // emailed is not sent again by hand.
    const replies = page.locator("article.message-entry-bot").filter({ hasText: REPLY_TEXT });
    const routineReply = replies.first();
    await routineReply.hover();
    await routineReply.getByRole("button", { name: "More message actions" }).click();
    await page.getByRole("menuitem", { name: "Send by email" }).click();
    const already = page.getByRole("dialog", { name: "Send by email" });
    await already.getByText("A routine already emails this reply").waitFor();
    assert(
      (await already.getByRole("button", { name: "Send email" }).count()) === 0,
      "no manual send of a reply the routine emailed",
    );
    await already.getByRole("button", { name: "Close" }).click();
    // A new question in the conversation gets a reply of its own, which is emailed by hand.
    const before = await replies.count();
    const composer = page.getByRole("textbox", { name: /^Message / });
    await composer.click();
    await page.keyboard.type("Anything else for today?");
    await page.getByRole("button", { name: "Send message" }).click();
    await waitFor(async () => (await replies.count()) > before, "a new conversation reply");
    const message = replies.last();
    await message.hover();
    await message.getByRole("button", { name: "More message actions" }).click();
    await page.getByRole("menuitem", { name: "Send by email" }).click();
    const dialog = page.getByRole("dialog", { name: "Send by email" });
    await dialog.getByText(`To: ${ACCOUNT}`).waitFor();
    await dialog.getByText(REPLY_TEXT).waitFor();
    await shot(page, "07-send-by-email-dialog.png");
    await dialog.getByRole("button", { name: "Send email" }).click();
    const manual = await waitForSend(
      page,
      (send) => send.kind === "conversation" && send.state === "sent",
      "conversation send",
    );
    await dialog.getByText(`Sent from ${ACCOUNT} to ${ACCOUNT}`).waitFor();
    await shot(page, "08-send-by-email-receipt.png");
    const manualId = manual.rfcMessageId as string;
    assert(countFor(manualId) === 1, "one email for the conversation reply");
    await dialog.getByRole("button", { name: "Close" }).click();
    results.push(
      `4 conversation reply by email: passed (Message-ID ${manualId}: ${countFor(manualId)} email)`,
    );

    const counts = [...new Set(store.map((mail) => mail.messageId))].map(
      (id) => `${id}=${countFor(id)}`,
    );
    assert(totalEmails() === 3, `three emails in total, got ${totalEmails()}`);
    for (const line of results) log(line);
    log(`emails per Message-ID: ${counts.join(", ")}`);
    log(`IMAP searches: ${imap.searches.length}`);
  } finally {
    await running?.close().catch(() => undefined);
    await smtp.close();
    await imap.close();
    if (!process.env.OPENBOT_E2E_KEEP) await rm(root, { recursive: true, force: true });
  }
}

async function openFromAccountMenu(page: Page, item: "Email" | "Routines"): Promise<void> {
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: item }).click();
  await page.getByRole("dialog", { name: item }).waitFor();
}

async function board(page: Page): Promise<EmailBoard> {
  return (await page.evaluate(() =>
    (
      window as unknown as { openbot: { email: { board: () => Promise<unknown> } } }
    ).openbot.email.board(),
  )) as EmailBoard;
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeout = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

async function waitForSend(
  page: Page,
  match: (send: EmailSend) => boolean,
  what: string,
): Promise<EmailSend> {
  let found: EmailSend | undefined;
  try {
    await waitFor(async () => {
      found = (await board(page)).sends.find(match);
      return found !== undefined;
    }, what);
  } catch (error) {
    log(
      `board: ${JSON.stringify(
        (await board(page)).sends.map(({ text, ...send }) => send),
        null,
        1,
      )}`,
    );
    throw error;
  }
  return found as EmailSend;
}

void main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write(
      `email-e2e failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exit(1);
  },
);
