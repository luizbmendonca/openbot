import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleFromPurpose, templatePrompt } from "../../shared/agent-setup";
import {
  GROUPS_QUARANTINE_NOTICE,
  type Group,
  type GroupPreview,
  type InviteInput,
  type StartRoundInput,
  summarizeGroup,
  type Utterance,
} from "../../shared/groups";
import type {
  AgentEvent,
  AgentPromptQuestion,
  AgentProviderState,
  AgentStatus,
  AttachmentImportEvent,
  BotSummary,
  ConversationSnapshot,
  FallbackOffer,
  UpdateStatus,
} from "../../shared/ipc";
import { App } from "./App";

function railButton(name: string): HTMLElement {
  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  return within(nav).getByRole("button", { name });
}

let emitAgentEvent: ((event: AgentEvent) => void) | undefined;
let emitAttachmentImport: ((event: AttachmentImportEvent) => void) | undefined;
let emitUpdateStatus: ((status: UpdateStatus) => void) | undefined;

const BOTS: BotSummary[] = [
  {
    id: "chief",
    name: "Chief",
    role: "Chief of staff",
    description: "Coordinates work",
    notifications: true,
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    avatarShape: "cercle",
    avatarColor: "orange",
    acceptsResearch: false,
    threadId: "thread-chief",
    workspacePath: "/tmp/OpenBot/Bots/chief",
    preview: "No messages yet",
    updatedAt: null,
  },
  {
    id: "sales-outbound",
    name: "Sales Outbound",
    role: "Outbound specialist",
    description: "",
    notifications: true,
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    avatarShape: "nuage",
    avatarColor: "violet",
    acceptsResearch: false,
    threadId: null,
    workspacePath: "/tmp/OpenBot/Bots/sales-outbound",
    preview: "No messages yet",
    updatedAt: null,
  },
];

async function waitForComposerReady(name = "Chief"): Promise<void> {
  await waitFor(() =>
    expect(screen.getByLabelText(`Message ${name}`)).toHaveAttribute("contenteditable", "true"),
  );
}

const SETUP_QUESTIONS: AgentPromptQuestion[] = [
  {
    id: "scope",
    header: "Which contracts",
    question: "Which contracts does it review?",
    isSecret: false,
    options: [
      { label: "Supplier contracts", description: "" },
      { label: "Customer contracts", description: "" },
    ],
  },
  {
    id: "tone",
    header: "Tone",
    question: "What tone should it use?",
    isSecret: false,
    options: null,
  },
  {
    id: "format",
    header: "Format",
    question: "How should it format its review?",
    isSecret: false,
    options: null,
  },
];

const NEW_AGENT: BotSummary = {
  ...BOTS[1],
  id: "bot-new",
  name: "New agent",
  role: "New teammate",
  description: "",
  threadId: null,
  workspacePath: "/tmp/OpenBot/Bots/bot-new",
  setup: { stage: "model", updatedAt: "2026-12-14T10:00:00.000Z" },
};

/** Standalone threads (Threads): stored with the agents, never listed as agents. */
const THREADS: BotSummary[] = [
  {
    ...BOTS[1],
    id: "thread-old",
    name: "Supplier comparison",
    role: "",
    description: "",
    avatarShape: "cercle",
    avatarColor: "auto",
    threadId: null,
    workspacePath: "/tmp/OpenBot/Threads/thread-old",
    preview: "The second supplier is cheaper",
    updatedAt: "2026-12-18T10:00:00.000Z",
    kind: "thread",
  },
  {
    ...BOTS[1],
    id: "thread-recent",
    name: "Trip plan",
    role: "",
    description: "Answer in bullet points",
    avatarShape: "cercle",
    avatarColor: "auto",
    threadId: null,
    workspacePath: "/tmp/OpenBot/Threads/thread-recent",
    preview: "Day one: Lisbon",
    updatedAt: "2026-12-19T09:00:00.000Z",
    kind: "thread",
  },
];

const NEW_THREAD: BotSummary = {
  ...BOTS[1],
  id: "thread-new",
  name: "New thread",
  role: "",
  description: "",
  avatarShape: "cercle",
  avatarColor: "auto",
  threadId: null,
  workspacePath: "/tmp/OpenBot/Threads/thread-new",
  preview: "No messages yet",
  updatedAt: "2026-12-19T12:00:00.000Z",
  kind: "thread",
  titlePending: true,
};

function listRows(name: "Bot list" | "Thread list"): string[] {
  const list = screen.getByRole("navigation", { name });
  return within(list)
    .getAllByRole("button")
    .map((row) => row.querySelector("strong")?.textContent ?? "");
}

/** A fake backend for the guided creation that keeps the new agent's saved setup. */
function useGuidedCreationBackend(
  initial: BotSummary = NEW_AGENT,
  draft: { questions?: AgentPromptQuestion[]; prompt?: string } = {},
) {
  let bot: BotSummary = structuredClone(initial);
  let created = initial.setup !== undefined && initial.setup.stage !== "model";
  const agent = window.openbot.agent;
  vi.mocked(agent.listBots).mockImplementation(async () => [
    ...(created ? [structuredClone(bot)] : []),
    ...BOTS,
  ]);
  vi.mocked(agent.createBot).mockImplementation(async () => {
    created = true;
    return structuredClone(bot);
  });
  vi.mocked(agent.updateBot).mockImplementation(async (input) => {
    if (input.botId !== bot.id) {
      return {
        ...(BOTS.find((item) => item.id === input.botId) as BotSummary),
        ...input,
      };
    }
    bot = { ...bot, ...input };
    return structuredClone(bot);
  });
  vi.mocked(agent.saveSetupStep).mockImplementation(async (input) => {
    const setup = { ...(bot.setup as NonNullable<BotSummary["setup"]>) };
    if (input.name !== undefined) setup.name = input.name;
    if (input.purpose !== undefined) setup.purpose = input.purpose;
    if (input.answers !== undefined) setup.answers = input.answers;
    if (input.useTemplate) {
      delete setup.questions;
      delete setup.answers;
      delete setup.proposal;
      delete setup.proposalFallback;
    }
    setup.stage = input.stage;
    if (input.stage === "review" && setup.proposal === undefined) {
      setup.proposal = templatePrompt({ name: setup.name ?? "", purpose: setup.purpose ?? "" });
    }
    bot = {
      ...bot,
      ...(setup.name ? { name: setup.name } : {}),
      ...(setup.purpose ? { role: roleFromPurpose(setup.purpose) } : {}),
      setup,
    };
    return structuredClone(bot);
  });
  vi.mocked(agent.draftSetup).mockImplementation(async ({ phase }) => {
    const setup = { ...(bot.setup as NonNullable<BotSummary["setup"]>) };
    if (phase === "questions") {
      setup.questions = draft.questions ?? [];
      bot = { ...bot, setup };
      return { phase, bot: structuredClone(bot), questions: setup.questions };
    }
    const fallback = draft.prompt === undefined;
    setup.proposal =
      draft.prompt ??
      templatePrompt({
        name: setup.name ?? "",
        purpose: setup.purpose ?? "",
        questions: setup.questions,
        answers: setup.answers,
      });
    if (fallback) setup.proposalFallback = true;
    setup.stage = "review";
    bot = { ...bot, setup };
    return { phase, bot: structuredClone(bot), prompt: setup.proposal, fallback };
  });
  vi.mocked(agent.confirmSetup).mockImplementation(async ({ prompt }) => {
    const { setup: _finished, ...rest } = bot;
    bot = {
      ...rest,
      description: prompt.trim(),
      instructionsUpdatedAt: "2026-12-14T10:05:00.000Z",
    };
    return structuredClone(bot);
  });
}

async function createAgentFromPicker(): Promise<void> {
  await screen.findByRole("heading", { name: "Chief" });
  await fireEvent.click(screen.getByRole("button", { name: "New agent" }));
  await fireEvent.click(screen.getByRole("option", { name: "Create new agent" }));
  await screen.findByRole("article", { name: "Create agent" });
}

describe("OpenBot connected desktop shell", () => {
  beforeEach(() => {
    emitAgentEvent = undefined;
    emitAttachmentImport = undefined;
    emitUpdateStatus = undefined;
    window.localStorage.clear();
    Object.defineProperty(window, "openbot", {
      configurable: true,
      value: {
        getAppInfo: vi.fn().mockResolvedValue({
          name: "OpenBot",
          version: "0.1.0",
          platform: "darwin",
          origin: null,
        }),
        getSetupState: vi.fn().mockResolvedValue({ completed: true, preferredProvider: "codex" }),
        saveSetup: vi.fn().mockImplementation(async ({ preferredProvider }) => ({
          completed: true,
          preferredProvider,
        })),
        getMacPermissions: vi.fn().mockResolvedValue({
          screenRecording: "granted",
          accessibility: "granted",
        }),
        requestMacPermission: vi.fn().mockResolvedValue({
          screenRecording: "granted",
          accessibility: "granted",
        }),
        openExternal: vi.fn().mockResolvedValue(undefined),
        openUrl: vi.fn().mockResolvedValue(undefined),
        agent: {
          getStatus: vi.fn().mockResolvedValue({
            phase: "ready",
            cliVersion: "0.144.1",
            auth: { kind: "chatgpt", email: "norbert@example.com" },
            providers: [
              {
                id: "codex",
                state: "available",
                version: "0.144.1",
                message: null,
                email: "norbert@example.com",
              },
              {
                id: "claude",
                state: "available",
                version: "2.1.231",
                message: null,
                email: "claude@example.com",
              },
            ],
            capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
            message: null,
            fullAccess: true,
          }),
          getUsage: vi.fn().mockResolvedValue({
            limits: [
              {
                id: "codex",
                primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: 1_786_563_600 },
                secondary: {
                  usedPercent: 41,
                  windowDurationMins: 10_080,
                  resetsAt: 1_787_040_000,
                },
              },
            ],
          }),
          listModels: vi.fn().mockResolvedValue([
            {
              id: "gpt-5.6-luna",
              name: "Luna",
              description: "Fast and efficient for everyday agent work.",
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: ["low", "medium", "high"],
            },
            {
              id: "gpt-5.6-terra",
              name: "Terra",
              description: "Balanced speed and capability for involved tasks.",
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: ["medium", "high"],
            },
            {
              id: "gpt-5.6-sol",
              name: "Sol",
              description: "Most capable for complex, long-running work.",
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: ["medium", "high", "xhigh"],
            },
            {
              id: "claude-opus-5",
              name: "Claude Opus 5",
              description: "Most capable Claude model for complex work.",
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: ["low", "medium", "high"],
            },
            {
              id: "claude-sonnet-5",
              name: "Claude Sonnet 5",
              description: "Balanced Claude model for general agent work.",
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: ["low", "medium", "high"],
            },
          ]),
          listBots: vi.fn().mockResolvedValue(BOTS),
          createBot: vi.fn().mockResolvedValue({ ...BOTS[0], id: "bot-new", name: "New agent" }),
          updateBot: vi.fn().mockImplementation(async (input) => ({
            ...[...BOTS, ...THREADS, NEW_THREAD].find((bot) => bot.id === input.botId),
            ...input,
          })),
          deleteBot: vi.fn().mockResolvedValue(undefined),
          createThread: vi.fn().mockResolvedValue(NEW_THREAD),
          setThreadAgent: vi.fn().mockImplementation(async ({ botId, agentId }) => ({
            ...[...THREADS, NEW_THREAD].find((bot) => bot.id === botId),
            agentId: agentId ?? undefined,
          })),
          convertThread: vi.fn().mockImplementation(async ({ botId, ...agent }) => ({
            ...[...THREADS, NEW_THREAD].find((bot) => bot.id === botId),
            ...agent,
            kind: undefined,
            titlePending: undefined,
            agentId: undefined,
          })),
          deleteThread: vi.fn().mockResolvedValue(undefined),
          saveSetupStep: vi.fn().mockRejectedValue(new Error("No setup in progress.")),
          confirmSetup: vi.fn().mockRejectedValue(new Error("No setup in progress.")),
          draftSetup: vi.fn().mockRejectedValue(new Error("No setup in progress.")),
          readConversation: vi.fn().mockImplementation(async (botId) => ({
            botId,
            threadId: null,
            activeTurnId: null,
            revision: 0,
            messages: [],
          })),
          chooseAttachments: vi.fn().mockResolvedValue([]),
          onAttachmentImport: vi.fn((listener) => {
            emitAttachmentImport = listener;
            return () => undefined;
          }),
          discardDraftAttachment: vi.fn().mockResolvedValue(undefined),
          openAttachment: vi.fn().mockResolvedValue(undefined),
          sendMessage: vi.fn().mockResolvedValue({
            messageId: "message-1",
            deliveries: [
              { id: "delivery-1", recipientBotId: "chief", status: "queued", position: 1 },
            ],
          }),
          setMessageReaction: vi.fn().mockResolvedValue(undefined),
          listQueue: vi
            .fn()
            .mockImplementation(async (botId) => ({ botId, paused: false, deliveries: [] })),
          cancelQueuedMessage: vi.fn().mockResolvedValue(undefined),
          setQueuePaused: vi.fn().mockResolvedValue(undefined),
          interrupt: vi.fn().mockResolvedValue(undefined),
          respondToPrompt: vi.fn().mockResolvedValue(undefined),
          switchToFallback: vi.fn().mockImplementation(async (botId) => ({
            ...BOTS.find((bot) => bot.id === botId),
            model: "gpt-5.6-sol",
            fallbackModel: "copilot:gpt-5.4",
            threadId: null,
          })),
          resendAfterFallback: vi.fn().mockResolvedValue({ messageId: "m-2", deliveries: [] }),
          dismissFallbackOffer: vi.fn().mockResolvedValue(undefined),
          retryProvider: vi.fn().mockImplementation(async (id) => ({
            id,
            state: "available",
            version: "1.0.112",
            message: null,
          })),
          onEvent: vi.fn((listener) => {
            emitAgentEvent = listener;
            return () => undefined;
          }),
        },
        browser: {
          open: vi.fn().mockResolvedValue(undefined),
          activate: vi.fn().mockResolvedValue(undefined),
          close: vi.fn().mockResolvedValue(undefined),
          listTabs: vi.fn().mockResolvedValue([]),
          getControlState: vi.fn().mockResolvedValue({ sessions: [] }),
          setVisible: vi.fn().mockResolvedValue(undefined),
        },
        update: {
          getStatus: vi.fn().mockResolvedValue({
            phase: "idle",
            mode: "install",
            currentVersion: "0.1.0",
            availableVersion: null,
            progress: null,
            checkedAt: null,
            message: null,
            downloadUrl: null,
          }),
          check: vi.fn().mockResolvedValue({
            phase: "up-to-date",
            mode: "install",
            currentVersion: "0.1.0",
            availableVersion: null,
            progress: null,
            checkedAt: "2026-08-12T22:00:00.000Z",
            message: null,
            downloadUrl: null,
          }),
          download: vi.fn().mockResolvedValue({
            phase: "downloading",
            mode: "install",
            currentVersion: "0.1.0",
            availableVersion: "0.2.0",
            progress: 0,
            checkedAt: "2026-08-12T22:00:00.000Z",
            message: null,
            downloadUrl: null,
          }),
          install: vi.fn().mockResolvedValue(undefined),
          openDownload: vi.fn().mockResolvedValue(undefined),
          onEvent: vi.fn((listener) => {
            emitUpdateStatus = listener;
            return () => undefined;
          }),
        },
        connections: {
          list: vi.fn().mockResolvedValue([]),
          test: vi.fn(),
          startSetup: vi.fn().mockResolvedValue({
            open: true,
            busy: false,
            messages: [],
            preview: null,
            error: null,
          }),
          sendSetupMessage: vi.fn(),
          confirmProposal: vi.fn(),
          closeSetup: vi.fn().mockResolvedValue(undefined),
        },
        maintenance: {
          exportData: vi.fn().mockResolvedValue({ saved: true }),
          exportDiagnostics: vi.fn().mockResolvedValue({ saved: true }),
          restoreData: vi.fn().mockResolvedValue({ started: false }),
        },
      },
    });
  });

  it("requires one connected provider before starting agents and lets the person add several", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    render(() => <App />);

    const setup = await screen.findByRole("dialog", { name: "Add your providers" });
    expect(setup).toHaveAccessibleDescription(
      /Connect at least one to start\. You can add as many/,
    );
    expect(screen.queryByRole("heading", { name: "Chief" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();

    const connected = within(setup).getByRole("region", { name: "Connected" });
    expect(
      within(connected)
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("aria-labelledby")),
    ).toEqual(["provider-codex-name", "provider-claude-name"]);
    expect(within(setup).getByRole("region", { name: "Add more providers" })).toBeInTheDocument();
    expect(
      within(within(connected).getByRole("listitem", { name: "Codex" })).getByText(
        "Default for new agents",
      ),
    ).toBeInTheDocument();
    expect(
      within(setup).getByText("2 providers connected. New agents start with Codex."),
    ).toBeInTheDocument();

    await fireEvent.click(
      within(setup).getByRole("button", { name: "Make Claude the default for new agents" }),
    );
    expect(window.openbot.saveSetup).not.toHaveBeenCalled();
    expect(
      within(setup).getByText("2 providers connected. New agents start with Claude."),
    ).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(window.openbot.saveSetup).toHaveBeenCalledWith({ preferredProvider: "claude" });
    expect(await screen.findByRole("heading", { name: "Chief" })).toBeInTheDocument();
  });

  it("waits for a connected provider while provider checks are running", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce({
      phase: "starting",
      cliVersion: null,
      auth: { kind: "unknown" },
      providers: [
        { id: "codex", state: "checking", version: null, message: null, email: null },
        { id: "claude", state: "checking", version: null, message: null, email: null },
      ],
      capabilities: { chat: "unavailable", browser: "ready", computerUse: "unavailable" },
      message: null,
      fullAccess: true,
    });
    render(() => <App />);

    const setup = await screen.findByRole("dialog", { name: "Add your providers" });
    expect(within(setup).getByRole("region", { name: "Add a provider" })).toBeInTheDocument();
    expect(
      within(setup).getByText(
        "No provider is connected yet. Connect at least one below to continue.",
      ),
    ).toBeInTheDocument();
    expect(
      within(setup).getByText("Connect at least one provider to continue."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    emitAgentEvent?.({
      type: "status",
      status: {
        phase: "ready",
        cliVersion: null,
        auth: { kind: "unknown" },
        providers: [
          {
            id: "codex",
            state: "not-installed",
            version: null,
            message: "Codex CLI is not installed.",
            email: null,
          },
          { id: "claude", state: "available", version: "2.1.231", message: null, email: null },
        ],
        capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
        message: null,
        fullAccess: true,
      },
    });

    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    expect(
      within(setup).getByText("1 provider connected. New agents start with Claude."),
    ).toBeInTheDocument();
    const add = within(setup).getByRole("region", { name: "Add more providers" });
    expect(within(add).getByRole("listitem", { name: "Codex" })).toHaveTextContent("Not installed");
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(window.openbot.saveSetup).toHaveBeenCalledWith({ preferredProvider: "claude" });
  });

  it("opens Providers from the navigation rail and changes the default for new agents", async () => {
    vi.mocked(window.openbot.saveSetup).mockResolvedValue({
      completed: true,
      preferredProvider: "claude",
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(railButton("Providers"));

    const dialog = screen.getByRole("dialog", { name: "Providers" });
    const connected = within(dialog).getByRole("region", { name: "Connected" });
    const codex = within(connected).getByRole("listitem", { name: "Codex" });
    expect(within(codex).getByText("Default for new agents")).toBeInTheDocument();
    expect(within(codex).getByText("norbert@example.com")).toBeInTheDocument();
    const claude = within(connected).getByRole("listitem", { name: "Claude" });
    expect(within(claude).getByText("claude@example.com")).toBeInTheDocument();
    await fireEvent.click(
      within(claude).getByRole("button", { name: "Make Claude the default for new agents" }),
    );
    expect(window.openbot.saveSetup).toHaveBeenLastCalledWith({ preferredProvider: "claude" });
    // The screen stays open and shows the new default.
    await waitFor(() =>
      expect(within(claude).getByText("Default for new agents")).toBeInTheDocument(),
    );
    expect(
      within(codex).getByRole("button", { name: "Make Codex the default for new agents" }),
    ).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Providers" })).not.toBeInTheDocument();
  });

  it("shows missed routine runs reported after the Routines panel opened", async () => {
    const routine = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Supplier summary",
      botId: "chief",
      text: "Summarize",
      schedule: {
        kind: "interval" as const,
        everyMinutes: 30,
        zone: "UTC",
        missed: "ask" as const,
      },
      requiresApproval: false,
      emailResult: false,
      endsAt: null,
      version: 1,
      checkedAt: 0,
      webhookKey: null,
      createdAt: "2026-12-14T12:00:00.000Z",
      updatedAt: "2026-12-14T12:00:00.000Z",
    };
    const empty = {
      routines: [routine],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 0,
    };
    // The panel's own read is answered only after the service pushed the missed runs.
    let answer: (board: typeof empty) => void = () => undefined;
    const board = vi
      .fn()
      .mockResolvedValueOnce(empty)
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue(empty);
    Object.assign(window.openbot, { routines: { board } });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Routines"));
    await screen.findByRole("dialog", { name: "Routines" });
    expect(screen.queryByRole("region", { name: "Missed runs" })).not.toBeInTheDocument();

    const missed = { count: 2, from: 0, to: 0, identity: "interval.UTC.2026-12-14 14:00" };
    emitAgentEvent?.({
      type: "routines-changed",
      board: { ...empty, routines: [{ ...routine, missed }], revision: 1 },
    });
    expect(await screen.findByRole("region", { name: "Missed runs" })).toBeInTheDocument();
    // The older read does not hide them again.
    answer(empty);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole("region", { name: "Missed runs" })).toBeInTheDocument();
  });

  it("shows only this agent's routines in the Routines tab, opened from Settings", async () => {
    const routine = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Supplier summary",
      botId: "chief",
      text: "Summarize",
      schedule: null,
      requiresApproval: false,
      emailResult: false,
      endsAt: null,
      version: 1,
      checkedAt: 0,
      webhookKey: null,
      createdAt: "2026-12-14T12:00:00.000Z",
      updatedAt: "2026-12-14T12:00:00.000Z",
    };
    const board = {
      routines: [
        routine,
        {
          ...routine,
          id: "44444444-4444-4444-8444-444444444444",
          name: "Sales digest",
          botId: "sales",
        },
      ],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 0,
    };
    Object.assign(window.openbot, { routines: { board: vi.fn().mockResolvedValue(board) } });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    const section = screen.getByRole("region", { name: "Routines" });
    expect(within(section).getByText("1 routine")).toBeInTheDocument();
    await fireEvent.click(within(section).getByRole("button", { name: "Manage routines" }));

    const panel = screen.getByRole("complementary", { name: "Subagents" });
    const tab = within(panel).getByRole("tab", { name: "Routines (1)" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(within(panel).getByTestId("agent-panel-tab-badge-routines")).toHaveTextContent("1");
    expect(await within(panel).findByText("Supplier summary")).toBeInTheDocument();
    expect(within(panel).queryByText("Sales digest")).not.toBeInTheDocument();

    // A missed run of this agent's routine, pushed live, highlights the tab and asks.
    const missed = { count: 1, from: 0, to: 0, identity: "daily.UTC.2026-12-14 08:00" };
    emitAgentEvent?.({
      type: "routines-changed",
      board: { ...board, routines: [{ ...routine, missed }, board.routines[1]], revision: 1 },
    });
    expect(await within(panel).findByRole("region", { name: "Missed runs" })).toBeInTheDocument();
    expect(within(panel).getByTestId("agent-panel-tab-badge-routines")).toHaveClass(
      "agent-panel-tab-badge-attention",
    );
    expect(tab).toHaveAccessibleName("Routines (1, 1 with missed runs)");

    // A live board change keeps an open form: the tab's content is not rebuilt.
    await fireEvent.click(within(panel).getByRole("button", { name: "New routine" }));
    const form = within(panel).getByRole("form", { name: "New routine" });
    expect(within(form).getByLabelText("Agent")).toHaveValue("Chief");
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Kept" } });
    emitAgentEvent?.({ type: "routines-changed", board: { ...board, revision: 2 } });
    await waitFor(() =>
      expect(within(panel).getByTestId("agent-panel-tab-badge-routines")).not.toHaveClass(
        "agent-panel-tab-badge-attention",
      ),
    );
    expect(within(panel).getByRole("form", { name: "New routine" })).toBe(form);
    expect(within(form).getByLabelText("Name")).toHaveValue("Kept");
  });

  it("shows a notice in the main window for missed routine runs", async () => {
    const routine = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Supplier summary",
      botId: "chief",
      text: "Summarize",
      schedule: {
        kind: "interval" as const,
        everyMinutes: 30,
        zone: "UTC",
        missed: "ask" as const,
      },
      requiresApproval: false,
      emailResult: false,
      endsAt: null,
      version: 1,
      checkedAt: 0,
      webhookKey: null,
      createdAt: "2026-12-14T12:00:00.000Z",
      updatedAt: "2026-12-14T12:00:00.000Z",
    };
    const empty = {
      routines: [routine],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 0,
    };
    Object.assign(window.openbot, { routines: { board: vi.fn().mockResolvedValue(empty) } });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(screen.queryByRole("status", { name: "Missed routine runs" })).not.toBeInTheDocument();

    const missed = { count: 2, from: 0, to: 0, identity: "interval.UTC.2026-12-14 14:00" };
    const withMissed = { ...empty, routines: [{ ...routine, missed }], revision: 1 };
    emitAgentEvent?.({ type: "routines-changed", board: withMissed });
    const notice = await screen.findByRole("status", { name: "Missed routine runs" });
    expect(notice).toHaveTextContent(
      "2 routine runs didn't run while Bastion was closed or asleep.",
    );

    await fireEvent.click(within(notice).getByRole("button", { name: "Review" }));
    expect(await screen.findByRole("dialog", { name: "Routines" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Missed routine runs" })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await fireEvent.click(
      within(await screen.findByRole("status", { name: "Missed routine runs" })).getByRole(
        "button",
        { name: "Dismiss the missed runs notice" },
      ),
    );
    expect(screen.queryByRole("status", { name: "Missed routine runs" })).not.toBeInTheDocument();

    // Opening and closing the Routines panel does not bring the dismissed notice back.
    await fireEvent.click(railButton("Routines"));
    await screen.findByRole("dialog", { name: "Routines" });
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Routines" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("status", { name: "Missed routine runs" })).not.toBeInTheDocument();

    // Runs missed later show it again.
    emitAgentEvent?.({
      type: "routines-changed",
      board: {
        ...withMissed,
        routines: [{ ...routine, missed: { ...missed, count: 3 } }],
        revision: 2,
      },
    });
    expect(await screen.findByRole("status", { name: "Missed routine runs" })).toHaveTextContent(
      "3 routine runs didn't run",
    );
  });

  it("opens Workflows from the navigation rail, and from a routine's Use in workflow", async () => {
    const routine = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Daily survey",
      botId: "chief",
      text: "Survey",
      schedule: null,
      requiresApproval: false,
      emailResult: false,
      endsAt: null,
      version: 1,
      checkedAt: 0,
      webhookKey: null,
      createdAt: "2026-12-14T12:00:00.000Z",
      updatedAt: "2026-12-14T12:00:00.000Z",
    };
    const routineBoard = {
      routines: [routine],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 0,
    };
    const definition = {
      inputs: [{ kind: "routine-result" as const, routineId: routine.id }],
      step: { kind: "ask-agent" as const, botId: "missing", request: "Summarize" },
      emailResult: false,
    };
    const workflowBoard = {
      workflows: [
        {
          id: "w1",
          name: "After the survey",
          revision: 2,
          draft: null,
          active: { ...definition, number: 1, activatedAt: "2026-12-14T12:00:00.000Z" },
          paused: false,
          review: null,
          createdAt: "2026-12-14T12:00:00.000Z",
          updatedAt: "2026-12-14T12:00:00.000Z",
        },
      ],
      runs: [],
    };
    Object.assign(window.openbot, {
      routines: { board: vi.fn().mockResolvedValue(routineBoard) },
      workflows: { board: vi.fn().mockResolvedValue(workflowBoard) },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Workflows"));
    const panel = await screen.findByRole("dialog", { name: "Workflows" });
    expect(await within(panel).findByText("After the survey")).toBeInTheDocument();
    expect(within(panel).getByTestId("workflow-state-w1")).toHaveTextContent("Active");

    // The service found the step agent deleted: the list and the rail entry show it.
    emitAgentEvent?.({
      type: "workflows-changed",
      board: {
        ...workflowBoard,
        workflows: [
          {
            ...workflowBoard.workflows[0],
            review: { reason: "agent-deleted", at: "2026-12-14T12:05:00.000Z" },
          },
        ],
      },
    });
    await waitFor(() =>
      expect(within(panel).getByTestId("workflow-state-w1")).toHaveTextContent("Needs review"),
    );
    await fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    expect(railButton("Workflows")).toHaveTextContent("1");
    expect(railButton("Workflows")).toHaveAccessibleDescription("1 workflows need you");

    await fireEvent.click(railButton("Routines"));
    const routines = await screen.findByRole("dialog", { name: "Routines" });
    await fireEvent.click(
      await within(routines).findByRole("button", { name: "Use Daily survey in a workflow" }),
    );
    expect(screen.queryByRole("dialog", { name: "Routines" })).not.toBeInTheDocument();
    const editor = await screen.findByRole("form", { name: "New workflow" });
    expect(within(editor).getByLabelText("Routine")).toHaveValue(routine.id);
    expect(within(editor).getByLabelText("Name")).toHaveValue("After Daily survey");
  });

  it("opens a workflow run's source reply and its step session beside the agent, live", async () => {
    const stamp = "2026-12-14T12:00:00.000Z";
    const definition = {
      inputs: [{ kind: "routine-result" as const, routineId: "routine-1" }],
      step: { kind: "ask-agent" as const, botId: "chief", request: "Summarize" },
      emailResult: false,
    };
    const version = { ...definition, number: 1, activatedAt: stamp };
    const stepSession = {
      id: "run-1-step-1",
      runId: "run-1",
      workflowId: "w1",
      botId: "chief",
      attempt: 1,
      title: "After the survey",
      status: "running" as const,
      createdAt: stamp,
    };
    const workflowBoard = {
      workflows: [
        {
          id: "w1",
          name: "After the survey",
          revision: 2,
          draft: null,
          active: version,
          paused: false,
          review: null,
          createdAt: stamp,
          updatedAt: stamp,
        },
      ],
      runs: [
        {
          id: "run-1",
          workflowId: "w1",
          workflowName: "After the survey",
          version,
          sourceKey: "routine.routine-1.occurrence-1",
          inputs: [
            {
              routineId: "routine-1",
              routineName: "Daily survey",
              occurrenceId: "occurrence-1",
              trigger: "manual",
              botId: "chief",
              state: "completed" as const,
              openedAt: stamp,
              endedAt: stamp,
              replyMessageId: "reply-1",
              text: "The survey.",
            },
          ],
          step: {
            botId: "chief",
            state: "running" as const,
            attempt: 1,
            sessionId: stepSession.id,
            threadId: "step-thread",
            startedAt: stamp,
          },
          sessions: [stepSession],
          result: null,
          emailKey: null,
          createdAt: stamp,
        },
      ],
    };
    const session = vi.fn().mockResolvedValue({
      botId: "chief",
      threadId: "step-thread",
      activeTurnId: "turn-1",
      revision: 1,
      messages: [
        {
          id: "run-1-step-1:request",
          author: "user",
          text: "Summarize STEP-PROMPT",
          createdAt: stamp,
          status: "completed",
        },
      ],
    });
    Object.assign(window.openbot, {
      workflows: { board: vi.fn().mockResolvedValue(workflowBoard), session },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const openRun = async () => {
      await fireEvent.click(railButton("Workflows"));
      const panel = await screen.findByRole("dialog", { name: "Workflows" });
      await fireEvent.click(
        await within(panel).findByRole("button", { name: "Runs of After the survey" }),
      );
      await fireEvent.click(within(panel).getByRole("button", { name: /^Open the run of / }));
      return within(panel).findByRole("region", { name: "Run of After the survey" });
    };

    // The step session opens in the step agent's Subagents tab, and the Workflows panel closes.
    const view = await openRun();
    await fireEvent.click(within(view).getByRole("button", { name: "Open step session" }));
    expect(screen.queryByRole("dialog", { name: "Workflows" })).not.toBeInTheDocument();
    const pane = await screen.findByTestId("workflow-session-pane");
    expect(session).toHaveBeenCalledWith("run-1-step-1");
    expect(await within(pane).findByText("Summarize STEP-PROMPT")).toBeInTheDocument();

    // Its text streams in from the step's own events.
    emitAgentEvent?.({
      type: "workflow-session-delta",
      sessionId: "run-1-step-1",
      messageId: "step-message",
      delta: "STEP-LIVE-TEXT",
      createdAt: stamp,
      revision: 2,
    });
    expect(await within(pane).findByText("STEP-LIVE-TEXT")).toBeInTheDocument();
    emitAgentEvent?.({
      type: "workflow-session-changed",
      sessionId: "run-1-step-1",
      snapshot: {
        botId: "chief",
        threadId: "step-thread",
        activeTurnId: null,
        revision: 3,
        messages: [
          {
            id: "step-message",
            author: "assistant",
            text: "STEP-FINAL-TEXT",
            createdAt: stamp,
            status: "completed",
            itemType: "agentMessage",
          },
        ],
      },
    });
    expect(await within(pane).findByText("STEP-FINAL-TEXT")).toBeInTheDocument();

    // The source reply opens the routine agent's conversation.
    const again = await openRun();
    await fireEvent.click(within(again).getByRole("button", { name: "Open source reply" }));
    expect(screen.queryByRole("dialog", { name: "Workflows" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Chief" })).toBeInTheDocument();
  });

  it("opens Results from the navigation rail, with the e-mail of a result, and goes to its run", async () => {
    const stamp = "2026-12-14T12:00:00.000Z";
    const version = {
      inputs: [{ kind: "routine-result" as const, routineId: "routine-1" }],
      step: { kind: "ask-agent" as const, botId: "chief", request: "Summarize" },
      emailResult: true,
      number: 1,
      activatedAt: stamp,
    };
    const session = {
      id: "run-1-step-1",
      runId: "run-1",
      workflowId: "w1",
      botId: "chief",
      attempt: 1,
      title: "After the survey",
      status: "completed" as const,
      createdAt: stamp,
      finishedAt: stamp,
    };
    const workflowBoard = {
      // The workflow was removed; its result stays.
      workflows: [],
      runs: [
        {
          id: "run-1",
          workflowId: "w1",
          workflowName: "After the survey",
          version,
          sourceKey: "routine.routine-1.occurrence-1",
          inputs: [
            {
              routineId: "routine-1",
              routineName: "Daily survey",
              occurrenceId: "occurrence-1",
              trigger: "manual",
              botId: "chief",
              state: "completed" as const,
              openedAt: stamp,
              endedAt: stamp,
              replyMessageId: "reply-1",
              text: "The survey.",
            },
          ],
          step: {
            botId: "chief",
            state: "completed" as const,
            attempt: 1,
            sessionId: session.id,
            threadId: "step-thread",
            startedAt: stamp,
            endedAt: stamp,
          },
          sessions: [session],
          result: { text: "RESULT-SYNTH-77", at: stamp, sessionId: session.id },
          emailKey: "workflow.w1.run-1",
          createdAt: stamp,
        },
      ],
    };
    Object.assign(window.openbot, {
      workflows: { board: vi.fn().mockResolvedValue(workflowBoard), session: vi.fn() },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(railButton("Results"));
    const panel = await screen.findByRole("dialog", { name: "Results" });
    expect(await within(panel).findByText("RESULT-SYNTH-77")).toBeInTheDocument();
    expect(within(panel).getByTestId("result-email")).toHaveTextContent("Email: being prepared");

    // The send of this result arrives with the e-mail board.
    emitAgentEvent?.({
      type: "email-changed",
      board: {
        connector: { account: "owner@gmail.com", vaultKind: "os", verifiedAt: stamp },
        sends: [
          {
            id: "send-1",
            key: "workflow.w1.run-1",
            kind: "workflow",
            source: {
              kind: "workflow",
              workflowId: "w1",
              workflowName: "After the survey",
              runId: "run-1",
            },
            botId: "chief",
            mailboxMessageId: null,
            replyMessageId: null,
            text: "RESULT-SYNTH-77",
            textSha256: "digest",
            account: "owner@gmail.com",
            to: "owner@gmail.com",
            proposedTo: null,
            rfcMessageId: "<bastion.1@gmail.com>",
            state: "sent",
            waitingFor: null,
            detail: null,
            attempts: 1,
            lastAttemptAt: stamp,
            notFoundAt: null,
            receipt: {
              account: "owner@gmail.com",
              to: "owner@gmail.com",
              acceptedAt: stamp,
              gmailId: "4242",
            },
            createdAt: stamp,
            updatedAt: stamp,
          },
        ],
      },
    });
    await waitFor(() =>
      expect(within(panel).getByTestId("result-email")).toHaveTextContent("Gmail id 4242"),
    );

    // "Open run" leaves Results for the run in Workflows, where the same receipt shows.
    await fireEvent.click(within(panel).getByRole("button", { name: "Open run" }));
    expect(screen.queryByRole("dialog", { name: "Results" })).not.toBeInTheDocument();
    const view = await screen.findByRole("region", { name: "Run of After the survey" });
    expect(within(view).getByTestId("workflow-run-email")).toHaveTextContent("Gmail id 4242");
  });

  it("opens a deleted agent's saved step session beside the rail and goes back to Results", async () => {
    const backend = useGroupsBackend();
    const stamp = "2026-12-14T12:00:00.000Z";
    const session = {
      id: "run-1-step-1",
      runId: "run-1",
      workflowId: "w1",
      botId: "gone",
      attempt: 1,
      title: "After the survey",
      status: "completed" as const,
      createdAt: stamp,
      finishedAt: stamp,
    };
    const workflowBoard = {
      workflows: [],
      runs: [
        {
          id: "run-1",
          workflowId: "w1",
          workflowName: "After the survey",
          version: {
            inputs: [{ kind: "routine-result" as const, routineId: "routine-1" }],
            step: { kind: "ask-agent" as const, botId: "gone", request: "Summarize" },
            emailResult: false,
            number: 1,
            activatedAt: stamp,
          },
          sourceKey: "routine.routine-1.occurrence-1",
          inputs: [
            {
              routineId: "routine-1",
              routineName: "Daily survey",
              occurrenceId: "occurrence-1",
              trigger: "manual",
              botId: "chief",
              state: "completed" as const,
              openedAt: stamp,
              endedAt: stamp,
              replyMessageId: "reply-1",
              text: "The survey.",
            },
          ],
          step: {
            botId: "gone",
            state: "completed" as const,
            attempt: 1,
            sessionId: session.id,
            threadId: "step-thread",
            startedAt: stamp,
            endedAt: stamp,
          },
          sessions: [session],
          result: { text: "RESULT-SAVED-11", at: stamp, sessionId: session.id },
          emailKey: null,
          createdAt: stamp,
        },
      ],
    };
    Object.assign(window.openbot, {
      workflows: {
        board: vi.fn().mockResolvedValue(workflowBoard),
        session: vi.fn().mockResolvedValue({
          botId: "gone",
          threadId: "step-thread",
          title: "After the survey",
          messages: [],
        }),
      },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(railButton("Results"));
    const results = await screen.findByRole("dialog", { name: "Results" });
    await fireEvent.click(
      await within(results).findByRole("button", { name: "Open step session" }),
    );
    expect(await screen.findByRole("dialog", { name: "Saved step session" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Results" })).not.toBeInTheDocument();
    expect(railButton("Results")).toHaveAttribute("aria-current", "page");

    await fireEvent.click(screen.getByRole("button", { name: "Back to the run" }));
    const back = await screen.findByRole("dialog", { name: "Results" });
    expect(screen.queryByRole("dialog", { name: "Saved step session" })).not.toBeInTheDocument();

    // Another section from the rail closes the saved session too.
    await fireEvent.click(await within(back).findByRole("button", { name: "Open step session" }));
    await screen.findByRole("dialog", { name: "Saved step session" });
    await fireEvent.click(railButton("Workflows"));
    expect(await screen.findByRole("dialog", { name: "Workflows" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Saved step session" })).not.toBeInTheDocument();

    // It can still join a group, which then opens in its place.
    await fireEvent.click(railButton("Results"));
    await fireEvent.click(await screen.findByRole("button", { name: "Open step session" }));
    const saved = await screen.findByRole("dialog", { name: "Saved step session" });
    await fireEvent.click(within(saved).getByRole("button", { name: "Add to group…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Add After the survey · attempt 1 to a group",
    });
    expect(within(dialog).queryByText("Bring")).toBeNull();
    expect(within(dialog).getByText(/The step is not run again/)).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole("button", { name: "Add to group" }));
    expect(backend.api.invite).toHaveBeenCalledWith({
      target: { newGroupTitle: "After the survey · attempt 1" },
      origin: { kind: "step", id: "run-1-step-1" },
    });
    expect(await screen.findByRole("region", { name: "Group" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Saved step session" })).toBeNull();
  });

  it("opens Connections from the navigation rail next to Providers", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const items = within(nav)
      .getAllByRole("button")
      .map((item) => item.getAttribute("aria-label"));
    expect(items.indexOf("Providers")).toBe(items.indexOf("Connections") + 1);
    await fireEvent.click(railButton("Connections"));

    expect(await screen.findByRole("dialog", { name: "Connections" })).toBeInTheDocument();
    expect(screen.getByText("No connections yet.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Configure" }));
    expect(
      await screen.findByRole("textbox", { name: "Message the setup assistant" }),
    ).toBeInTheDocument();
    emitAgentEvent?.({
      type: "connection-setup",
      session: {
        open: true,
        busy: false,
        messages: [{ id: "m1", role: "assistant", text: "Which MCP?", status: "completed" }],
        preview: null,
        error: null,
      },
    });
    expect(await screen.findByText("Which MCP?")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Back to connections" }));
    expect(window.openbot.connections.closeSetup).toHaveBeenCalledOnce();
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Connections" })).not.toBeInTheDocument();
  });

  it("shows the current connection preview again after the window reloads", async () => {
    const preview = {
      proposalId: "proposal_after_reload",
      origin: "codex" as const,
      via: "Through origin: Codex App Server",
      items: [
        {
          itemId: "item_docs",
          name: "Docs after reload",
          server: "docs",
          app: null,
          tools: [],
          testRead: { tool: "read_document", arguments: {} },
          testCandidates: [],
          testReadSource: "bastion" as const,
          needsSignIn: false,
          defaultSelected: true,
        },
      ],
      rejected: [],
    };
    Object.assign(window.openbot.connections, {
      currentProposal: vi.fn().mockResolvedValue(preview),
      listOrigins: vi.fn().mockResolvedValue({ origins: [] }),
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(window.openbot.connections.currentProposal).toHaveBeenCalled();

    await fireEvent.click(railButton("Connections"));

    const card = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(card).getByRole("heading", { name: "Docs after reload" })).toBeInTheDocument();
  });

  it("switches sections from the navigation rail and keeps them out of the account menu", async () => {
    const board = {
      routines: [],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 0,
    };
    Object.assign(window.openbot, {
      routines: { board: vi.fn().mockResolvedValue(board) },
      workflows: {
        board: vi.fn().mockResolvedValue({ workflows: [], runs: [] }),
        session: vi.fn(),
      },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    expect(railButton("Agents")).toHaveAttribute("aria-current", "page");
    await fireEvent.click(railButton("Connections"));
    expect(await screen.findByRole("dialog", { name: "Connections" })).toBeInTheDocument();
    expect(railButton("Connections")).toHaveAttribute("aria-current", "page");
    expect(railButton("Agents")).not.toHaveAttribute("aria-current");

    await fireEvent.click(railButton("Routines"));
    expect(await screen.findByRole("dialog", { name: "Routines" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connections" })).not.toBeInTheDocument();
    expect(railButton("Routines")).toHaveAttribute("aria-current", "page");
    expect(railButton("Connections")).not.toHaveAttribute("aria-current");

    await fireEvent.click(railButton("Workflows"));
    expect(await screen.findByRole("dialog", { name: "Workflows" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Routines" })).not.toBeInTheDocument();
    expect(railButton("Workflows")).toHaveAttribute("aria-current", "page");

    await fireEvent.click(railButton("Results"));
    expect(await screen.findByRole("dialog", { name: "Results" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Workflows" })).not.toBeInTheDocument();
    expect(railButton("Results")).toHaveAttribute("aria-current", "page");
    expect(railButton("Workflows")).not.toHaveAttribute("aria-current");

    // Agents closes the open panel, then hides and shows the agent sidebar.
    await fireEvent.click(railButton("Agents"));
    expect(screen.queryByRole("dialog", { name: "Results" })).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Bot navigation" })).toBeInTheDocument();
    expect(railButton("Agents")).toHaveAttribute("aria-current", "page");
    expect(railButton("Agents")).toHaveAttribute("aria-expanded", "true");
    await fireEvent.click(railButton("Agents"));
    expect(screen.queryByRole("complementary", { name: "Bot navigation" })).not.toBeInTheDocument();
    expect(railButton("Agents")).not.toHaveAttribute("aria-current");
    expect(railButton("Agents")).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(railButton("Agents"));
    expect(screen.getByRole("complementary", { name: "Bot navigation" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    const menu = screen.getByRole("menu", { name: "Account menu" });
    for (const name of ["Providers", "Connections", "Routines", "Email", "Workflows", "Results"]) {
      expect(within(menu).queryByRole("menuitem", { name })).not.toBeInTheDocument();
    }
    expect(within(menu).getByRole("menuitem", { name: "Send feedback" })).toBeInTheDocument();
  });

  it("opens the create-agent picker for a new user with no agents", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValueOnce([]);
    render(() => <App />);

    expect(await screen.findByRole("option", { name: "Create new agent" })).toBeInTheDocument();
    expect(screen.getByText("No agents yet")).toBeInTheDocument();
  });

  it("keeps agents disabled when setup persistence fails", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    vi.mocked(window.openbot.saveSetup).mockRejectedValueOnce(new Error("Could not save setup."));
    render(() => <App />);

    await screen.findByRole("dialog", { name: "Add your providers" });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(window.openbot.saveSetup).toHaveBeenCalledWith({ preferredProvider: "codex" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save setup.");
    expect(screen.queryByRole("heading", { name: "Chief" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("requests optional macOS permissions and shows the new state", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    vi.mocked(window.openbot.getMacPermissions).mockResolvedValueOnce({
      screenRecording: "not-determined",
      accessibility: "not-determined",
    });
    vi.mocked(window.openbot.requestMacPermission).mockResolvedValueOnce({
      screenRecording: "granted",
      accessibility: "not-determined",
    });
    render(() => <App />);

    const row = (await screen.findByText("Screen Recording")).closest(".mac-permission-row");
    const action = row?.querySelector("button");
    expect(action).not.toBeNull();
    await fireEvent.click(action as HTMLButtonElement);
    expect(window.openbot.requestMacPermission).toHaveBeenCalledWith("screen-recording");
    expect(action).toHaveTextContent("Allowed");

    vi.mocked(window.openbot.getMacPermissions).mockResolvedValueOnce({
      screenRecording: "granted",
      accessibility: "granted",
    });
    window.dispatchEvent(new Event("focus"));
    const accessibilityRow = screen.getByText("Accessibility").closest(".mac-permission-row");
    await waitFor(() =>
      expect(accessibilityRow?.querySelector("button")).toHaveTextContent("Allowed"),
    );
  });

  it("hides macOS permissions on other platforms", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    vi.mocked(window.openbot.getAppInfo).mockResolvedValueOnce({
      name: "OpenBot",
      version: "0.1.0",
      platform: "win32",
      origin: null,
    });
    render(() => <App />);

    expect(await screen.findByRole("dialog", { name: "Add your providers" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Mac permissions")).not.toBeInTheDocument());
    expect(window.openbot.getMacPermissions).not.toHaveBeenCalled();
  });

  it("never shows the guided creation to an existing agent with an empty conversation", async () => {
    render(() => <App />);
    expect(await screen.findByRole("heading", { name: "Chief" })).toBeInTheDocument();
    expect(
      await screen.findByText("Chief is ready. Send a message to get started."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Choose a model to get started.")).not.toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Create agent" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Message Chief")).toHaveAttribute("contenteditable", "true");
    expect(screen.getByRole("button", { name: "Attach a file" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    expect(window.openbot.agent.saveSetupStep).not.toHaveBeenCalled();
    expect(screen.queryByText(/Salesforce account queue/i)).not.toBeInTheDocument();
  });

  it("guides signed-out users before enabling chat", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce({
      phase: "blocked",
      cliVersion: "0.144.1",
      auth: { kind: "signed-out" },
      capabilities: { chat: "unavailable", browser: "ready", computerUse: "unavailable" },
      message: "Run `codex login`, then restart OpenBot.",
      fullAccess: true,
    });
    render(() => <App />);

    expect(await screen.findByText("Agent CLI setup required")).toBeInTheDocument();
    expect(
      screen.queryByText("Chief is ready. Send a message to get started."),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Message Chief")).toHaveAttribute("contenteditable", "false");
    fireEvent.click(screen.getByRole("button", { name: "Setup guide" }));
    await waitFor(() => expect(window.openbot.openExternal).toHaveBeenCalledWith("agent-setup"));
  });

  it("backs up and restores data from the account menu", async () => {
    render(() => <App />);
    const accountButton = await screen.findByRole("button", { name: "Open account menu" });

    fireEvent.click(accountButton);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Back up data…" }));
    await waitFor(() => expect(window.openbot.maintenance.exportData).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("menu", { name: "Account menu" })).not.toBeInTheDocument();

    fireEvent.click(accountButton);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Restore from backup…" }));
    await waitFor(() => expect(window.openbot.maintenance.restoreData).toHaveBeenCalledTimes(1));

    vi.mocked(window.openbot.maintenance.exportData).mockRejectedValueOnce(
      new Error("Your Bastion data is 5.0 GB, more than a backup can hold (3.5 GB)."),
    );
    fireEvent.click(accountButton);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Back up data…" }));
    expect(await screen.findByText(/more than a backup can hold/)).toBeInTheDocument();
  });

  it("shows a compact account menu with weekly usage and contact actions", async () => {
    render(() => <App />);
    const accountButton = await screen.findByRole("button", { name: "Open account menu" });
    expect(accountButton).toHaveTextContent("norbert@example.com");

    fireEvent.click(accountButton);
    await waitFor(() => expect(window.openbot.agent.getUsage).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Weekly usage")).toBeInTheDocument();
    expect(screen.getByText("59%")).toBeInTheDocument();
    expect(screen.queryByText(/ChatGPT Pro/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Developer preview/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Lifetime/i)).not.toBeInTheDocument();

    expect(screen.queryByRole("menuitem", { name: "Export diagnostics" })).not.toBeInTheDocument();

    await screen.findByRole("menuitem", { name: "Send feedback" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Send feedback" }));
    await waitFor(() => expect(window.openbot.openExternal).toHaveBeenCalledWith("feedback"));

    fireEvent.click(accountButton);
    fireEvent.click(screen.getByRole("menuitem", { name: "Message" }));
    await waitFor(() => expect(window.openbot.openExternal).toHaveBeenCalledWith("message"));
  });

  it("shows an available update, downloads it, and exposes restart to install", async () => {
    vi.mocked(window.openbot.update.getStatus).mockResolvedValueOnce({
      phase: "available",
      mode: "install",
      currentVersion: "0.1.0",
      availableVersion: "0.2.0",
      progress: null,
      checkedAt: "2026-08-12T22:00:00.000Z",
      message: null,
      downloadUrl: null,
    });
    render(() => <App />);

    expect(await screen.findByText("Update")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Download update/ }));
    await waitFor(() => expect(window.openbot.update.download).toHaveBeenCalledOnce());
    expect(
      await screen.findByRole("menuitem", { name: /Downloading Bastion 0\.2\.0…/ }),
    ).toBeDisabled();

    emitUpdateStatus?.({
      phase: "ready",
      mode: "install",
      currentVersion: "0.1.0",
      availableVersion: "0.2.0",
      progress: 100,
      checkedAt: "2026-08-12T22:00:00.000Z",
      message: null,
      downloadUrl: null,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Restart to update to 0\.2\.0/ }));
    await waitFor(() => expect(window.openbot.update.install).toHaveBeenCalledOnce());
  });

  it("on macOS only announces a new version and opens its download page", async () => {
    vi.mocked(window.openbot.update.getStatus).mockResolvedValueOnce({
      phase: "available",
      mode: "notify",
      currentVersion: "0.1.0",
      availableVersion: "0.2.0",
      progress: null,
      checkedAt: "2026-08-12T22:00:00.000Z",
      message: null,
      downloadUrl: "https://github.com/luizbmendonca/openbot/releases/tag/v0.2.0",
    });
    render(() => <App />);

    expect(await screen.findByText("Update")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    const row = await screen.findByRole("menuitem", { name: /Bastion 0\.2\.0 is available/ });
    expect(row).toHaveTextContent("Download");
    fireEvent.click(row);
    await waitFor(() => expect(window.openbot.update.openDownload).toHaveBeenCalledOnce());
    expect(window.openbot.update.download).not.toHaveBeenCalled();
    expect(window.openbot.update.install).not.toHaveBeenCalled();
  });

  it("says a failed check left the data unchanged", async () => {
    vi.mocked(window.openbot.update.getStatus).mockResolvedValueOnce({
      phase: "error",
      mode: "notify",
      currentVersion: "0.1.0",
      availableVersion: null,
      progress: null,
      checkedAt: "2026-08-12T22:00:00.000Z",
      message: "Couldn’t check for updates. Your data is unchanged.",
      downloadUrl: null,
    });
    render(() => <App />);

    fireEvent.click(await screen.findByRole("button", { name: "Open account menu" }));
    expect(
      await screen.findByText("Couldn’t check for updates. Your data is unchanged."),
    ).toBeInTheDocument();
  });

  it("shows where the build came from, or that it is a development build", async () => {
    vi.mocked(window.openbot.getAppInfo).mockResolvedValueOnce({
      name: "Bastion",
      version: "0.2.0",
      platform: "darwin",
      origin: { owner: "luizbmendonca", repo: "openbot", channel: "stable" },
    });
    const { unmount } = render(() => <App />);
    fireEvent.click(await screen.findByRole("button", { name: "Open account menu" }));
    expect(await screen.findByTestId("app-build")).toHaveTextContent(
      "Bastion 0.2.0 · luizbmendonca/openbot",
    );
    unmount();

    render(() => <App />);
    fireEvent.click(await screen.findByRole("button", { name: "Open account menu" }));
    expect(await screen.findByTestId("app-build")).toHaveTextContent(
      "Bastion 0.1.0 · Development build",
    );
  });

  it("renders loaded history without replaying entrance animations", async () => {
    vi.mocked(window.openbot.agent.readConversation).mockResolvedValueOnce({
      botId: "chief",
      threadId: "thread-chief",
      activeTurnId: null,
      revision: 1,
      messages: [
        {
          id: "stored-message",
          author: "assistant",
          text: "Already in history",
          createdAt: "2026-08-12T09:00:00.000Z",
          status: "completed",
        },
      ],
    });
    render(() => <App />);
    const stored = await screen.findByText("Already in history");
    expect(stored.closest(".message-entry")).not.toHaveClass("message-entry-animated");
  });

  it("renders message links and opens them in the embedded browser", async () => {
    vi.mocked(window.openbot.agent.readConversation).mockResolvedValueOnce({
      botId: "chief",
      threadId: "thread-chief",
      activeTurnId: null,
      revision: 1,
      messages: [
        {
          id: "linked-message",
          author: "assistant",
          text: "Read [Meta](https://about.fb.com/news/) or https://example.com/report.",
          createdAt: "2026-08-12T09:00:00.000Z",
          status: "completed",
        },
      ],
    });
    render(() => <App />);
    const metaLink = await screen.findByRole("link", { name: "Meta" });
    expect(metaLink).toHaveAttribute("href", "https://about.fb.com/news/");
    expect(metaLink.querySelector("img")).toHaveAttribute(
      "src",
      "https://about.fb.com/favicon.ico",
    );
    expect(screen.getByRole("link", { name: "https://example.com/report" })).toHaveAttribute(
      "href",
      "https://example.com/report",
    );
    expect(screen.queryByText("https://about.fb.com/news/")).not.toBeInTheDocument();

    await fireEvent.click(metaLink);
    expect(window.openbot.openUrl).toHaveBeenCalledWith("https://about.fb.com/news/");
    expect(window.openbot.browser.open).not.toHaveBeenCalled();
  });

  it("refreshes stored history when Codex becomes ready after the window opens", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue({
      phase: "starting",
      cliVersion: "0.144.1",
      auth: { kind: "unknown" },
      capabilities: { chat: "unavailable", browser: "ready", computerUse: "unavailable" },
      message: "Starting local Codex…",
      fullAccess: true,
    });
    vi.mocked(window.openbot.agent.readConversation)
      .mockResolvedValueOnce({
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 0,
        messages: [],
      })
      .mockResolvedValueOnce({
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "restored-answer",
            author: "assistant",
            text: "Restored after Codex became ready",
            createdAt: "2026-08-12T10:00:00.000Z",
            status: "completed",
          },
        ],
      });

    render(() => <App />);
    await screen.findByText("Connecting to agent CLIs…");
    emitAgentEvent?.({
      type: "status",
      status: {
        phase: "ready",
        cliVersion: "0.144.1",
        auth: { kind: "chatgpt", email: "norbert@example.com" },
        capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
        message: null,
        fullAccess: true,
      },
    });

    expect(await screen.findByText("Restored after Codex became ready")).toBeInTheDocument();
    expect(window.openbot.agent.readConversation).toHaveBeenCalledTimes(2);
  });

  it("filters and switches backend bots", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitForComposerReady();
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    await fireEvent.input(search, { target: { value: "Sales" } });
    await fireEvent.click(screen.getByRole("button", { name: /Sales Outbound/ }));
    expect(screen.getByRole("heading", { name: "Sales Outbound" })).toBeInTheDocument();
  });

  it("creates an agent with a prompt written by the person, saved only on Save", async () => {
    useGuidedCreationBackend();
    render(() => <App />);
    await createAgentFromPicker();

    expect(screen.getByRole("heading", { name: "New agent" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Agent settings" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Onboarding model: Luna" })).toBeInTheDocument();
    expect(screen.getByLabelText("Message New agent")).toHaveAttribute("contenteditable", "false");
    const proceed = screen.getByRole("button", { name: "Continue" });
    expect(proceed).toBeDisabled();

    await fireEvent.input(screen.getByRole("textbox", { name: "New agent name" }), {
      target: { value: "Contract reviewer" },
    });
    await fireEvent.input(screen.getByRole("textbox", { name: "What it's for" }), {
      target: { value: "Reviews supplier contracts before signing" },
    });
    await fireEvent.click(proceed);
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenCalledWith({
        botId: "bot-new",
        stage: "identity",
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
      }),
    );
    expect(await screen.findByRole("heading", { name: "Contract reviewer" })).toBeInTheDocument();
    expect(
      screen.getByText("How do you want to write the instructions for Contract reviewer?"),
    ).toBeInTheDocument();
    // Once named, the model is a compact line that can still be changed.
    expect(screen.queryByText("Choose a model to get started.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Onboarding model: Luna" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: /Write it myself/ }));
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenLastCalledWith({
        botId: "bot-new",
        stage: "review",
      }),
    );
    const editor = await screen.findByRole("textbox", { name: "Proposed prompt" });
    expect(editor).toHaveValue(
      templatePrompt({
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
      }),
    );
    expect(window.openbot.agent.confirmSetup).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(window.openbot.agent.updateBot)
        .mock.calls.some(([input]) => input.description !== undefined),
    ).toBe(false);
    expect(screen.getByLabelText("Message Contract reviewer")).toHaveAttribute(
      "contenteditable",
      "false",
    );

    await fireEvent.input(editor, { target: { value: "Always point out the penalty clause." } });
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(window.openbot.agent.confirmSetup).toHaveBeenCalledWith({
        botId: "bot-new",
        prompt: "Always point out the penalty clause.",
      }),
    );
    expect(
      await screen.findByText("Contract reviewer is ready. Send a message to get started."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Create agent" })).not.toBeInTheDocument();
    await waitForComposerReady("Contract reviewer");
    expect(window.openbot.agent.sendMessage).not.toHaveBeenCalled();
  });

  it("lets the person pick the new agent's character on the identity card", async () => {
    useGuidedCreationBackend();
    render(() => <App />);
    await createAgentFromPicker();

    const faces = screen.getByRole("group", { name: "Pick a face" });
    const characters = within(faces).getAllByRole("button");
    expect(characters).toHaveLength(13);
    expect(within(faces).getByRole("button", { name: "Nimbo character" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(characters.filter((item) => item.getAttribute("aria-pressed") === "true")).toHaveLength(
      1,
    );

    await fireEvent.click(within(faces).getByRole("button", { name: "Medusa character" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "bot-new",
        avatarShape: "meduse",
      }),
    );
    expect(within(faces).getByRole("button", { name: "Medusa character" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(faces).getByRole("button", { name: "Nimbo character" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // Only the character changes: the color and the identity fields are left alone.
    expect(
      vi
        .mocked(window.openbot.agent.updateBot)
        .mock.calls.some(([input]) => input.avatarColor !== undefined),
    ).toBe(false);
    expect(window.openbot.agent.saveSetupStep).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "New agent name" })).toBeInTheDocument();
  });

  it("asks the agent's questions, drafts the prompt and saves it only on Save", async () => {
    useGuidedCreationBackend(NEW_AGENT, {
      questions: SETUP_QUESTIONS,
      prompt: "You are Contract reviewer. Review supplier contracts before signing.",
    });
    render(() => <App />);
    await createAgentFromPicker();
    await fireEvent.input(screen.getByRole("textbox", { name: "New agent name" }), {
      target: { value: "Contract reviewer" },
    });
    await fireEvent.input(screen.getByRole("textbox", { name: "What it's for" }), {
      target: { value: "Reviews supplier contracts before signing" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await fireEvent.click(await screen.findByRole("button", { name: /Help me write it/ }));

    await waitFor(() =>
      expect(window.openbot.agent.draftSetup).toHaveBeenCalledWith({
        botId: "bot-new",
        phase: "questions",
      }),
    );
    expect(window.openbot.agent.saveSetupStep).toHaveBeenCalledWith({
      botId: "bot-new",
      stage: "questions",
    });
    await fireEvent.click(await screen.findByRole("button", { name: "Supplier contracts" }));
    await fireEvent.input(screen.getByRole("textbox", { name: "Tone" }), {
      target: { value: "Formal" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Skip Format" }));
    expect(screen.queryByRole("textbox", { name: "Format" })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenCalledWith({
        botId: "bot-new",
        stage: "questions",
        answers: { scope: ["Supplier contracts"], tone: ["Formal"], format: [] },
      }),
    );
    await waitFor(() =>
      expect(window.openbot.agent.draftSetup).toHaveBeenLastCalledWith({
        botId: "bot-new",
        phase: "prompt",
      }),
    );
    const editor = await screen.findByRole("textbox", { name: "Proposed prompt" });
    expect(editor).toHaveValue(
      "You are Contract reviewer. Review supplier contracts before signing.",
    );
    expect(screen.queryByText(/couldn't draft/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write it myself" })).toBeInTheDocument();
    expect(window.openbot.agent.confirmSetup).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(window.openbot.agent.updateBot)
        .mock.calls.some(([input]) => input.description !== undefined),
    ).toBe(false);

    await fireEvent.input(editor, {
      target: {
        value:
          "You are Contract reviewer. Review supplier contracts before signing. Always point out the penalty clause.",
      },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(window.openbot.agent.confirmSetup).toHaveBeenCalledWith({
        botId: "bot-new",
        prompt:
          "You are Contract reviewer. Review supplier contracts before signing. Always point out the penalty clause.",
      }),
    );
    await waitForComposerReady("Contract reviewer");
  });

  it("switches a drafted proposal to the template with Write it myself", async () => {
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "review",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          questions: SETUP_QUESTIONS,
          answers: { scope: ["Supplier contracts"] },
          proposal: "A drafted prompt.",
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      {},
    );
    render(() => <App />);
    expect(await screen.findByRole("textbox", { name: "Proposed prompt" })).toHaveValue(
      "A drafted prompt.",
    );
    await fireEvent.click(screen.getByRole("button", { name: "Write it myself" }));
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenLastCalledWith({
        botId: "bot-new",
        stage: "review",
        useTemplate: true,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Proposed prompt" })).toHaveValue(
        templatePrompt({
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
        }),
      ),
    );
  });

  it("offers Write it myself while the questions load, and drops the late draft", async () => {
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "identity",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      {},
    );
    let finishDraft: () => void = () => undefined;
    vi.mocked(window.openbot.agent.draftSetup).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          // The backend drops a draft that ends after the person moved on: it returns the agent
          // as it is now.
          finishDraft = () =>
            void window.openbot.agent.listBots().then((bots) =>
              resolve({
                phase: "questions",
                bot: bots.find((bot) => bot.id === "bot-new") as BotSummary,
                questions: SETUP_QUESTIONS,
              }),
            );
        }),
    );
    render(() => <App />);
    await fireEvent.click(await screen.findByRole("button", { name: /Help me write it/ }));
    expect(await screen.findByText("Thinking of a few questions…")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Write it myself" }));
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenLastCalledWith({
        botId: "bot-new",
        stage: "review",
        useTemplate: true,
      }),
    );
    const template = templatePrompt({
      name: "Contract reviewer",
      purpose: "Reviews supplier contracts before signing",
    });
    expect(await screen.findByRole("textbox", { name: "Proposed prompt" })).toHaveValue(template);

    finishDraft();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("textbox", { name: "Proposed prompt" })).toHaveValue(template);
    expect(screen.queryByRole("region", { name: "Agent question" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks to answer or skip each question, and offers Write it myself on the card", async () => {
    useGuidedCreationBackend({
      ...NEW_AGENT,
      name: "Contract reviewer",
      role: "Reviews supplier contracts before signing",
      setup: {
        stage: "questions",
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
        questions: SETUP_QUESTIONS,
        updatedAt: "2026-12-14T10:00:00.000Z",
      },
    });
    render(() => <App />);
    await screen.findByRole("textbox", { name: "Tone" });
    await fireEvent.click(screen.getByRole("button", { name: "Supplier contracts" }));
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getAllByText("Answer this question or skip it.")).toHaveLength(2);
    expect(screen.getByRole("textbox", { name: "Tone" })).toHaveAttribute("aria-invalid", "true");
    expect(window.openbot.agent.saveSetupStep).not.toHaveBeenCalled();
    expect(window.openbot.agent.draftSetup).not.toHaveBeenCalled();

    const skip = screen.getByRole("button", { name: "Skip Format" });
    expect(skip).toHaveAttribute("aria-pressed", "false");
    await fireEvent.click(skip);
    expect(screen.getByRole("button", { name: "Skip Format" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getAllByText("Answer this question or skip it.")).toHaveLength(1);
    await fireEvent.input(screen.getByRole("textbox", { name: "Tone" }), {
      target: { value: "Formal" },
    });
    expect(screen.queryByText("Answer this question or skip it.")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Write it myself" }));
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenLastCalledWith({
        botId: "bot-new",
        stage: "review",
        useTemplate: true,
      }),
    );
    expect(await screen.findByRole("textbox", { name: "Proposed prompt" })).toHaveValue(
      templatePrompt({
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
      }),
    );
    expect(window.openbot.agent.draftSetup).not.toHaveBeenCalled();
  });

  it("keeps the Context prompt read-only while the agent is being created", async () => {
    useGuidedCreationBackend({
      ...NEW_AGENT,
      name: "Contract reviewer",
      setup: {
        stage: "review",
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
        proposal: "A prompt.",
        updatedAt: "2026-12-14T10:00:00.000Z",
      },
    });
    render(() => <App />);
    await screen.findByRole("textbox", { name: "Proposed prompt" });
    const panel = await openContextTab();
    expect(within(panel).getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(
      within(panel).getByText("Finish creating this agent to edit its prompt."),
    ).toBeInTheDocument();
  });

  it("resumes the guided creation at the questions stage with the stored questions", async () => {
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "questions",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          questions: SETUP_QUESTIONS,
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      { prompt: "Drafted after resume." },
    );
    render(() => <App />);
    expect(await screen.findByRole("textbox", { name: "Tone" })).toBeInTheDocument();
    expect(screen.getByText("Which contracts does it review?")).toBeInTheDocument();
    expect(window.openbot.agent.draftSetup).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole("button", { name: "Skip Which contracts" }));
    await fireEvent.click(screen.getByRole("button", { name: "Skip Tone" }));
    await fireEvent.click(screen.getByRole("button", { name: "Skip Format" }));
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("textbox", { name: "Proposed prompt" })).toHaveValue(
      "Drafted after resume.",
    );
    expect(window.openbot.agent.draftSetup).toHaveBeenCalledTimes(1);
  });

  it("lets a multi-select question take several options and an answer of its own", async () => {
    const questions: AgentPromptQuestion[] = [
      {
        id: "checks",
        header: "Always check",
        question: "What should it always check?",
        isSecret: false,
        multiSelect: true,
        options: [
          { label: "Penalty clause", description: "" },
          { label: "Deadlines", description: "" },
          { label: "Renewal terms", description: "" },
        ],
      },
      SETUP_QUESTIONS[1] as AgentPromptQuestion,
    ];
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "questions",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          questions,
          // Resumed: one option was already picked, plus a typed answer.
          answers: { checks: ["Deadlines", "Signatures"] },
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      { prompt: "Drafted." },
    );
    render(() => <App />);
    const group = await screen.findByRole("group", { name: "Always check" });
    expect(group).toHaveAccessibleDescription("Pick all that apply, or add your own.");
    expect(group).not.toHaveAttribute("aria-invalid");
    const penalty = within(group).getByRole("button", { name: "Penalty clause" });
    const deadlines = within(group).getByRole("button", { name: "Deadlines" });
    expect(penalty).toHaveAttribute("aria-pressed", "false");
    expect(deadlines).toHaveAttribute("aria-pressed", "true");
    const own = screen.getByRole("textbox", { name: "Your own answer: Always check" });
    expect(own).toHaveValue("Signatures");

    await fireEvent.click(penalty);
    expect(penalty).toHaveAttribute("aria-pressed", "true");
    // Picking twice unpicks; a single-choice question still takes one answer.
    await fireEvent.click(within(group).getByRole("button", { name: "Renewal terms" }));
    await fireEvent.click(within(group).getByRole("button", { name: "Renewal terms" }));
    await fireEvent.input(screen.getByRole("textbox", { name: "Tone" }), {
      target: { value: "Formal" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenCalledWith({
        botId: "bot-new",
        stage: "questions",
        answers: { checks: ["Penalty clause", "Deadlines", "Signatures"], tone: ["Formal"] },
      }),
    );
    expect(await screen.findByRole("textbox", { name: "Proposed prompt" })).toHaveValue("Drafted.");
  });

  it("asks to answer or skip a multi-select question left empty", async () => {
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "questions",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          questions: [{ ...(SETUP_QUESTIONS[0] as AgentPromptQuestion), multiSelect: true }],
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      { prompt: "Drafted." },
    );
    render(() => <App />);
    const group = await screen.findByRole("group", { name: "Which contracts" });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Answer this question or skip it.")).toBeInTheDocument();
    expect(group).toHaveAttribute("aria-invalid", "true");
    expect(group).toHaveAccessibleDescription(
      "Pick all that apply, or add your own. Answer this question or skip it.",
    );
    expect(window.openbot.agent.draftSetup).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: "Skip Which contracts" }));
    expect(screen.queryByRole("group", { name: "Which contracts" })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenCalledWith({
        botId: "bot-new",
        stage: "questions",
        answers: { scope: [] },
      }),
    );
  });

  it("shows no pick-all hint on a multi-select question without options", async () => {
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "questions",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          questions: [
            { ...(SETUP_QUESTIONS[0] as AgentPromptQuestion), multiSelect: true, options: [] },
          ],
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      { prompt: "Drafted." },
    );
    render(() => <App />);
    await screen.findByRole("textbox", { name: "Your own answer: Which contracts" });
    expect(screen.queryByText("Pick all that apply, or add your own.")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Which contracts" })).not.toBeInTheDocument();
  });

  it("goes straight to the template with a quiet note when drafting fails", async () => {
    useGuidedCreationBackend(
      {
        ...NEW_AGENT,
        name: "Contract reviewer",
        role: "Reviews supplier contracts before signing",
        setup: {
          stage: "identity",
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
          updatedAt: "2026-12-14T10:00:00.000Z",
        },
      },
      {},
    );
    render(() => <App />);
    await fireEvent.click(await screen.findByRole("button", { name: /Help me write it/ }));
    const editor = await screen.findByRole("textbox", { name: "Proposed prompt" });
    expect(editor).toHaveValue(
      templatePrompt({
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
      }),
    );
    expect(screen.getByText(/couldn't draft this one/)).toHaveAttribute("role", "status");
    expect(
      vi.mocked(window.openbot.agent.draftSetup).mock.calls.map(([input]) => input.phase),
    ).toEqual(["questions", "prompt"]);
    expect(screen.queryByRole("region", { name: "Agent question" })).not.toBeInTheDocument();
    expect(window.openbot.agent.confirmSetup).not.toHaveBeenCalled();
  });

  it("shows a setup save error without the IPC prefix", async () => {
    useGuidedCreationBackend({
      ...NEW_AGENT,
      name: "Contract reviewer",
      setup: {
        stage: "review",
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
        proposal: "A prompt.",
        updatedAt: "2026-12-14T10:00:00.000Z",
      },
    });
    vi.mocked(window.openbot.agent.confirmSetup).mockRejectedValueOnce(
      new Error("Error invoking remote method 'agent:confirm-setup': Error: Disk is full."),
    );
    render(() => <App />);
    await screen.findByRole("textbox", { name: "Proposed prompt" });
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Disk is full\.$/);
  });

  it("fills the purpose line from a focus shortcut", async () => {
    useGuidedCreationBackend();
    render(() => <App />);
    await createAgentFromPicker();

    await fireEvent.click(screen.getByRole("button", { name: "Research & writing" }));
    const purpose = screen.getByRole("textbox", { name: "What it's for" });
    expect(purpose).toHaveValue("Researches topics and turns the findings into clear writing.");
    await fireEvent.input(screen.getByRole("textbox", { name: "New agent name" }), {
      target: { value: "Scout" },
    });
    await fireEvent.keyDown(purpose, { key: "Enter" });
    await waitFor(() =>
      expect(window.openbot.agent.saveSetupStep).toHaveBeenCalledWith({
        botId: "bot-new",
        stage: "identity",
        name: "Scout",
        purpose: "Researches topics and turns the findings into clear writing.",
      }),
    );
  });

  it("resumes the guided creation after a restart at the identity and review stages", async () => {
    useGuidedCreationBackend();
    const first = render(() => <App />);
    await createAgentFromPicker();
    await fireEvent.input(screen.getByRole("textbox", { name: "New agent name" }), {
      target: { value: "Contract reviewer" },
    });
    await fireEvent.input(screen.getByRole("textbox", { name: "What it's for" }), {
      target: { value: "Reviews supplier contracts before signing" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "Contract reviewer" });
    first.unmount();

    const second = render(() => <App />);
    expect(await screen.findByRole("heading", { name: "Contract reviewer" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "New agent" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "New agent name" })).not.toBeInTheDocument();
    await fireEvent.click(await screen.findByRole("button", { name: /Write it myself/ }));
    await screen.findByRole("textbox", { name: "Proposed prompt" });
    second.unmount();

    render(() => <App />);
    const editor = await screen.findByRole("textbox", { name: "Proposed prompt" });
    expect(editor).toHaveValue(
      templatePrompt({
        name: "Contract reviewer",
        purpose: "Reviews supplier contracts before signing",
      }),
    );
    expect(screen.getByLabelText("Message Contract reviewer")).toHaveAttribute(
      "contenteditable",
      "false",
    );
    expect(window.openbot.agent.confirmSetup).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(window.openbot.agent.confirmSetup).toHaveBeenCalledWith({
        botId: "bot-new",
        prompt: templatePrompt({
          name: "Contract reviewer",
          purpose: "Reviews supplier contracts before signing",
        }),
      }),
    );
    await waitForComposerReady("Contract reviewer");
  });

  it("resizes and persists the left and right side panels", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const leftResizer = screen.getByRole("separator", { name: "Resize left sidebar" });
    await fireEvent.keyDown(leftResizer, { key: "ArrowRight" });
    expect(leftResizer).toHaveAttribute("aria-valuenow", "287");
    expect(leftResizer.closest(".app-frame")).toHaveStyle("--left-panel-width: 287px");
    expect(window.localStorage.getItem("openbot:left-panel-width")).toBe("287");

    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    const rightResizer = screen.getByRole("separator", { name: "Resize right panel" });
    await fireEvent.keyDown(rightResizer, { key: "ArrowLeft" });
    expect(rightResizer).toHaveAttribute("aria-valuenow", "308");
    expect(screen.getByRole("main", { name: "Conversation" })).toHaveStyle(
      "--settings-panel-width: 308px",
    );
    expect(window.localStorage.getItem("openbot:settings-panel-width")).toBe("308");

    await fireEvent.dblClick(rightResizer);
    expect(rightResizer).toHaveAttribute("aria-valuenow", "296");

    await fireEvent.keyDown(rightResizer, { key: "Home" });
    expect(rightResizer).toHaveAttribute("aria-valuenow", "180");
    await fireEvent.keyDown(rightResizer, { key: "End" });
    expect(rightResizer).toHaveAttribute(
      "aria-valuenow",
      String(Math.min(1600, window.innerWidth - 96)),
    );
  });

  it("selects a provider and model from the conversation header", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const trigger = screen.getByRole("button", { name: "Agent model: Luna" });
    expect(trigger.querySelector(".provider-model-mark-codex")).toBeInTheDocument();
    await fireEvent.click(trigger);
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    expect(within(picker).getByText("0.144.1 (Codex CLI)")).toBeInTheDocument();
    expect(within(picker).getByRole("option", { name: "Luna, default" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await fireEvent.click(within(picker).getByRole("tab", { name: /^Claude:/ }));
    expect(window.openbot.agent.updateBot).not.toHaveBeenCalled();
    expect(within(picker).getByText("2.1.231 (Claude Code)")).toBeInTheDocument();
    await fireEvent.click(within(picker).getByRole("option", { name: "Claude Opus 5, default" }));

    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        model: "claude-opus-5",
        reasoningEffort: "medium",
      }),
    );
    expect(screen.queryByRole("dialog", { name: "Choose agent model" })).not.toBeInTheDocument();
    const claudeTrigger = await screen.findByRole("button", {
      name: "Agent model: Claude Opus 5",
    });
    expect(claudeTrigger).toBeEnabled();
    expect(claudeTrigger.querySelector(".provider-model-mark-claude")).toBeInTheDocument();
    expect(claudeTrigger.querySelector(".provider-model-mark-codex")).not.toBeInTheDocument();
  });

  it("shows unavailable providers without allowing their models", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce({
      phase: "ready",
      cliVersion: "0.144.1",
      auth: { kind: "chatgpt", email: "norbert@example.com" },
      providers: [
        { id: "codex", state: "available", version: "0.144.1", message: null },
        {
          id: "claude",
          state: "not-installed",
          version: null,
          message: "Claude CLI was not found.",
        },
      ],
      capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
      message: null,
      fullAccess: true,
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(
      within(picker).getByRole("tab", { name: /Claude: Claude CLI was not found/ }),
    );
    expect(within(picker).getByText("Claude CLI was not found.")).toBeInTheDocument();
    expect(within(picker).getByRole("option", { name: "Claude Opus 5, default" })).toBeDisabled();
    expect(window.openbot.agent.updateBot).not.toHaveBeenCalled();
  });

  it("names Bastion's own Copilot runtime in the model picker", async () => {
    const status = copilotStatus();
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot" ? { ...provider, runtime: "Bastion runtime" } : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    vi.mocked(window.openbot.agent.listModels).mockResolvedValueOnce([
      ...(await window.openbot.agent.listModels()),
      ...COPILOT_MODELS,
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^GitHub Copilot:/ }));
    expect(within(picker).getByText("Bastion runtime 1.0.112 · @octocat")).toBeInTheDocument();
    expect(within(picker).queryByText(/Copilot CLI/)).not.toBeInTheDocument();
  });

  it("offers GitHub Copilot models with their multiplier and warns before leaving the history", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(copilotStatus());
    vi.mocked(window.openbot.agent.listModels).mockResolvedValueOnce([
      ...(await window.openbot.agent.listModels()),
      ...COPILOT_MODELS,
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    expect(within(picker).queryByRole("note")).not.toBeInTheDocument();
    await fireEvent.click(within(picker).getByRole("tab", { name: /^GitHub Copilot:/ }));
    expect(within(picker).getByText("1.0.112 (Copilot CLI) · @octocat")).toBeInTheDocument();
    expect(within(picker).getByRole("note")).toHaveTextContent(
      "Switching to GitHub Copilot keeps this conversation; GitHub Copilot receives what it has not seen.",
    );
    expect(within(picker).getByRole("option", { name: "Auto, default" })).toBeEnabled();
    expect(within(picker).getByRole("option", { name: "GPT-4.1, included" })).toBeEnabled();
    await fireEvent.click(within(picker).getByRole("option", { name: "GPT-5.4, 1×" }));

    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        model: "copilot:gpt-5.4",
        reasoningEffort: "medium",
      }),
    );
    const trigger = await screen.findByRole("button", { name: "Agent model: GPT-5.4" });
    expect(trigger.querySelector(".provider-model-mark-copilot")).toBeInTheDocument();
  });

  it("offers Gemini in the model picker with the Google account that authorized it", async () => {
    const status = copilotStatus();
    status.providers = [
      ...(status.providers ?? []),
      {
        id: "gemini",
        state: "available",
        version: "1.5.28",
        message: null,
        email: "person@example.com",
        account: "person@example.com",
      },
    ];
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    vi.mocked(window.openbot.agent.listModels).mockResolvedValueOnce([
      ...(await window.openbot.agent.listModels()),
      {
        id: "gemini:auto",
        name: "Auto",
        description: "Antigravity CLI uses its default model.",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium"],
      },
      {
        id: "gemini:gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        description: "Gemini model.",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium"],
      },
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^Gemini:/ }));
    expect(
      within(picker).getByText("1.5.28 (Antigravity CLI) · person@example.com"),
    ).toBeInTheDocument();
    // Gemini ships untested with a real account: its rail and heading say Beta.
    expect(within(picker).getByRole("tab", { name: /^Gemini:/ })).toHaveAttribute(
      "title",
      expect.stringContaining("Beta: not yet tested with a real account."),
    );
    expect(
      within(picker).getByTitle("Beta: not yet tested with a real account."),
    ).toHaveTextContent("Beta");
    expect(within(picker).getByRole("option", { name: "Auto, default" })).toBeEnabled();
    await fireEvent.click(within(picker).getByRole("option", { name: "Gemini 2.5 Pro" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        model: "gemini:gemini-2.5-pro",
        reasoningEffort: "medium",
      }),
    );
    const trigger = await screen.findByRole("button", { name: "Agent model: Gemini 2.5 Pro" });
    expect(trigger.querySelector(".provider-model-mark-gemini")).toBeInTheDocument();
  });

  it("offers Grok, labelled Beta, in the model picker", async () => {
    const status = copilotStatus();
    status.providers = [
      ...(status.providers ?? []),
      {
        id: "grok",
        state: "available",
        version: "1.0.112",
        message: null,
        email: null,
        account: "Grok account",
      },
    ];
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    vi.mocked(window.openbot.agent.listModels).mockResolvedValueOnce([
      ...(await window.openbot.agent.listModels()),
      {
        id: "grok:auto",
        name: "Auto",
        description: "Grok Build uses its default model.",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium"],
      },
      {
        id: "grok:grok-4.6",
        name: "Grok 4.6",
        description: "Grok model.",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium"],
      },
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    const tab = within(picker).getByRole("tab", { name: /^Grok:/ });
    expect(tab).toHaveAttribute(
      "title",
      expect.stringContaining("Beta: not yet tested with a real account."),
    );
    await fireEvent.click(tab);
    expect(within(picker).getByText("1.0.112 (Grok Build) · Grok account")).toBeInTheDocument();
    await fireEvent.click(within(picker).getByRole("option", { name: "Grok 4.6" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        model: "grok:grok-4.6",
        reasoningEffort: "medium",
      }),
    );
    const trigger = await screen.findByRole("button", { name: "Agent model: Grok 4.6" });
    expect(trigger.querySelector(".provider-model-mark-grok")).toBeInTheDocument();
  });

  it("runs an existing Copilot Free agent on Auto without blocking its composer", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(copilotStatus());
    // Copilot Free lists no models: only automatic selection remains.
    vi.mocked(window.openbot.agent.listModels).mockResolvedValue([
      ...(await window.openbot.agent.listModels()),
      COPILOT_MODELS[0],
    ]);
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([
      { ...BOTS[0], model: "copilot:gpt-5.4", threadId: "copilot-session" },
      ...BOTS.slice(1),
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const trigger = await screen.findByRole("button", { name: "Agent model: Auto" });
    const composer = screen.getByLabelText("Message Chief");
    await waitFor(() => expect(composer).toHaveAttribute("contenteditable", "true"));
    expect(screen.queryByText("Choose a model to continue")).not.toBeInTheDocument();

    await fireEvent.click(trigger);
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    expect(within(picker).getByRole("note")).toHaveTextContent(
      "Your plan offers automatic model selection only.",
    );
    expect(within(picker).getByRole("option", { name: "Auto, default" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("sets and clears the agent's fallback model in the model picker", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    const fallback = within(picker).getByRole("combobox", { name: "Fallback model" });
    expect(fallback).toHaveValue("");
    // The agent's own model is never its fallback.
    expect(within(fallback).queryByRole("option", { name: "Codex · Luna" })).toBeNull();
    await fireEvent.change(fallback, { target: { value: "claude-opus-5" } });
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        fallbackModel: "claude-opus-5",
      }),
    );
    expect(window.openbot.agent.switchToFallback).not.toHaveBeenCalled();

    await fireEvent.change(fallback, { target: { value: "" } });
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        fallbackModel: null,
      }),
    );
  });

  it("switches to the fallback only after confirmation, then offers an explicit resend", async () => {
    const status = copilotStatus();
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot"
        ? { ...provider, state: "error", message: "The Copilot runtime could not start." }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(status);
    vi.mocked(window.openbot.agent.listModels).mockResolvedValue([
      ...(await window.openbot.agent.listModels()),
      ...COPILOT_MODELS,
    ]);
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([
      { ...BOTS[0], model: "copilot:gpt-5.4", fallbackModel: "gpt-5.6-sol" },
      ...BOTS.slice(1),
    ]);
    const uncertain = {
      deliveryId: "delivery-cut",
      text: "Send the weekly numbers",
      sent: true,
      resendable: true,
      toolCalls: [
        {
          namespace: "openbot",
          tool: "send_message",
          label: "Message to Sales Outbound",
          state: "confirmed" as const,
        },
      ],
    };
    vi.mocked(window.openbot.agent.listQueue).mockImplementation(async (botId) => ({
      botId,
      paused: false,
      deliveries: [],
      ...(botId === "chief"
        ? {
            fallbackOffer: {
              kind: "switch" as const,
              provider: "copilot" as const,
              reason: "The Copilot runtime could not start.",
              fallbackModel: "gpt-5.6-sol" as const,
              settling: false,
              uncertain,
            },
          }
        : {}),
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const offer = await screen.findByRole("region", { name: "Fallback model" });
    expect(offer).toHaveTextContent(
      "GitHub Copilot is unavailable. Switch this agent to Sol? It starts without this conversation's history.",
    );
    expect(offer).toHaveTextContent("may have partially run on GitHub Copilot");
    expect(
      within(within(offer).getByRole("list", { name: "Actions that may have run" })).getByText(
        "Message to Sales Outbound",
      ),
    ).toBeInTheDocument();
    expect(window.openbot.agent.switchToFallback).not.toHaveBeenCalled();
    expect(window.openbot.agent.updateBot).not.toHaveBeenCalled();

    await fireEvent.click(within(offer).getByRole("button", { name: "Switch to Sol" }));
    await waitFor(() =>
      expect(window.openbot.agent.switchToFallback).toHaveBeenCalledWith("chief"),
    );
    await screen.findByRole("button", { name: "Agent model: Sol" });

    emitAgentEvent?.({
      type: "queue-changed",
      snapshot: {
        botId: "chief",
        paused: false,
        deliveries: [],
        fallbackOffer: {
          kind: "resend",
          provider: "copilot",
          reason: "The Copilot runtime could not start.",
          fallbackModel: "gpt-5.6-sol",
          settling: false,
          uncertain,
        },
      },
    });
    const resend = await screen.findByRole("button", { name: "Send again on Sol" });
    expect(screen.getByRole("region", { name: "Fallback model" })).toHaveTextContent(
      "The interrupted message was not sent again.",
    );
    expect(window.openbot.agent.resendAfterFallback).not.toHaveBeenCalled();
    expect(window.openbot.agent.sendMessage).not.toHaveBeenCalled();
    await fireEvent.click(resend);
    await waitFor(() =>
      expect(window.openbot.agent.resendAfterFallback).toHaveBeenCalledWith({
        botId: "chief",
        deliveryId: "delivery-cut",
      }),
    );
  });

  it("does not re-read a failing conversation in a loop and shows its error once", async () => {
    const failure = new Error(
      "Error invoking remote method 'agent:read-conversation': Error: Could not download the Copilot runtime (Load failed).",
    );
    const status = (phase: AgentStatus["phase"]): AgentEvent => ({
      type: "status",
      status: {
        phase,
        cliVersion: null,
        auth: { kind: "unknown" },
        capabilities: {
          chat: phase === "ready" ? "ready" : "unavailable",
          browser: "ready",
          computerUse: "unavailable",
        },
        message: null,
        fullAccess: true,
      },
    });
    let reads = 0;
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => {
      reads += 1;
      if (reads === 1) {
        return { botId, threadId: "thread-chief", activeTurnId: null, revision: 0, messages: [] };
      }
      // As the backend did: every read restarted the provider, flipping the service's phase.
      setTimeout(() => emitAgentEvent?.(status("starting")));
      setTimeout(() => emitAgentEvent?.(status("ready")), 5);
      throw failure;
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitFor(() => expect(reads).toBe(1));
    emitAgentEvent?.(status("starting"));
    emitAgentEvent?.(status("ready"));
    await screen.findByText(/Could not download the Copilot runtime/);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(reads).toBeLessThanOrEqual(3);
    expect(screen.getAllByText(/Could not download the Copilot runtime/)).toHaveLength(1);

    // The same error reported again by the backend adds no second card.
    emitAgentEvent?.({ type: "error", botId: "chief", code: "x", message: failure.message });
    emitAgentEvent?.({ type: "error", botId: "chief", code: "x", message: failure.message });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getAllByText(/Could not download the Copilot runtime/)).toHaveLength(1);
  });

  it("shows why a message failed next to it, once", async () => {
    const reason = "Credit balance is too low";
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({ type: "error", botId: "chief", code: "agent_error", message: reason });
    expect(await screen.findByText(reason)).toBeInTheDocument();
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 50,
        messages: [
          {
            id: "delivery-refused",
            author: "user",
            text: "Write the report",
            createdAt: "2026-12-26T10:00:00.000Z",
            status: "failed",
            delivery: { id: "delivery-refused", status: "failed", position: null, error: reason },
          },
        ],
      },
    });
    expect(await screen.findByText(`Failed: ${reason}`)).toHaveClass("message-status");
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
  });

  it("shows a failed first load's error and reads the conversation again after the backoff", async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    try {
      let reads = 0;
      vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => {
        reads += 1;
        if (reads === 1) throw new Error("Could not read the stored conversation.");
        return {
          botId,
          threadId: "thread-chief",
          activeTurnId: null,
          revision: 1,
          messages: [
            {
              id: "restored-after-retry",
              author: "assistant",
              text: "Restored after the retry",
              createdAt: "2026-08-12T10:00:00.000Z",
              status: "completed",
            },
          ],
        };
      });
      render(() => <App />);
      // The error card shows even though no conversation ever loaded.
      expect(
        await screen.findByText("Could not read the stored conversation."),
      ).toBeInTheDocument();
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await screen.findByText("Restored after the retry")).toBeInTheDocument();
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads the conversation once when the active agent's provider becomes available", async () => {
    const withCodex = (state: AgentProviderState): AgentStatus => ({
      phase: "ready",
      cliVersion: "2.1.231",
      auth: { kind: "unknown" },
      providers: [
        { id: "codex", state, version: null, message: null },
        { id: "claude", state: "available", version: "2.1.231", message: null },
      ],
      capabilities: { chat: "ready", browser: "ready", computerUse: "unavailable" },
      message: null,
      fullAccess: true,
    });
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(withCodex("error"));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitFor(() => expect(window.openbot.agent.readConversation).toHaveBeenCalledTimes(1));

    // Codex flapping between checking and failed re-reads nothing.
    emitAgentEvent?.({ type: "status", status: withCodex("checking") });
    emitAgentEvent?.({ type: "status", status: withCodex("error") });
    emitAgentEvent?.({ type: "status", status: withCodex("checking") });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(window.openbot.agent.readConversation).toHaveBeenCalledTimes(1);

    // Chief runs on Codex: Codex connecting re-reads its history once.
    emitAgentEvent?.({ type: "status", status: withCodex("available") });
    emitAgentEvent?.({ type: "status", status: withCodex("available") });
    await waitFor(() => expect(window.openbot.agent.readConversation).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(window.openbot.agent.readConversation).toHaveBeenCalledTimes(2);
  });

  it("shows why a switch to the fallback was refused, and retries the failed provider from the offer", async () => {
    const offer = {
      kind: "switch" as const,
      provider: "copilot" as const,
      reason: "Could not download the Copilot runtime (EACCES).",
      fallbackModel: "gpt-5.6-sol" as const,
      settling: false,
      uncertain: null,
    };
    let offered = true;
    vi.mocked(window.openbot.agent.listQueue).mockImplementation(async (botId) => ({
      botId,
      paused: false,
      deliveries: [],
      ...(botId === "chief" && offered ? { fallbackOffer: offer } : {}),
    }));
    vi.mocked(window.openbot.agent.switchToFallback).mockImplementationOnce(async () => {
      offered = false;
      throw new Error(
        "Error invoking remote method 'agent:switch-to-fallback': Error: GitHub Copilot is working again, so this agent keeps its model; change its model instead if you still want to switch.",
      );
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    let banner = await screen.findByRole("region", { name: "Fallback model" });
    await fireEvent.click(within(banner).getByRole("button", { name: "Retry GitHub Copilot" }));
    await waitFor(() => expect(window.openbot.agent.retryProvider).toHaveBeenCalledWith("copilot"));
    expect(window.openbot.agent.switchToFallback).not.toHaveBeenCalled();

    banner = screen.getByRole("region", { name: "Fallback model" });
    await fireEvent.click(within(banner).getByRole("button", { name: "Switch to Sol" }));
    const alert = await screen.findByText(
      "GitHub Copilot is working again, so this agent keeps its model; change its model instead if you still want to switch.",
    );
    expect(alert).toBeVisible();
    // The refused offer is gone at once, not left for another click.
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Fallback model" })).not.toBeInTheDocument(),
    );
  });

  it("retries a failed Copilot from Providers and from the model picker", async () => {
    const failed = copilotStatus();
    failed.providers = failed.providers?.map((provider) =>
      provider.id === "copilot"
        ? {
            id: "copilot",
            state: "error",
            version: null,
            message: "Could not download the Copilot runtime (EACCES). Use Retry.",
          }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(failed);
    vi.mocked(window.openbot.agent.retryProvider).mockResolvedValueOnce({
      id: "copilot",
      state: "error",
      version: null,
      message: "Could not download the Copilot runtime (EACCES). Use Retry.",
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^GitHub Copilot:/ }));
    await fireEvent.click(within(picker).getByRole("button", { name: "Retry GitHub Copilot" }));
    await waitFor(() => expect(window.openbot.agent.retryProvider).toHaveBeenCalledTimes(1));
    expect(window.openbot.agent.retryProvider).toHaveBeenLastCalledWith("copilot");
    await fireEvent.keyDown(document, { key: "Escape" });

    await fireEvent.click(railButton("Providers"));
    const dialog = screen.getByRole("dialog", { name: "Providers" });
    const add = within(dialog).getByRole("region", { name: "Add more providers" });
    const copilot = within(add).getByRole("listitem", { name: "GitHub Copilot" });
    expect(copilot).toHaveTextContent("Unavailable");
    await fireEvent.click(
      within(copilot).getByRole("button", { name: "Check GitHub Copilot again" }),
    );
    await waitFor(() => expect(window.openbot.agent.retryProvider).toHaveBeenCalledTimes(2));
    // The retry connected Copilot: it moves to Connected and needs no check any more.
    const connected = within(dialog).getByRole("region", { name: "Connected" });
    await waitFor(() =>
      expect(
        within(connected).getByRole("listitem", { name: "GitHub Copilot" }),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).queryByRole("button", { name: "Check GitHub Copilot again" }),
    ).not.toBeInTheDocument();
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      "GitHub Copilot is connected.",
    );
  });

  it("suggests choosing a fallback when the provider fails and none is chosen", async () => {
    vi.mocked(window.openbot.agent.listQueue).mockImplementation(async (botId) => ({
      botId,
      paused: false,
      deliveries: [],
      fallbackOffer: {
        kind: "switch",
        provider: "codex",
        reason: "Codex requires a ChatGPT subscription login.",
        fallbackModel: null,
        settling: false,
        uncertain: null,
      },
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const offer = await screen.findByRole("region", { name: "Fallback model" });
    expect(offer).toHaveTextContent("Codex is unavailable.");
    expect(offer).toHaveTextContent("Choose a fallback model in the model picker");
    expect(within(offer).queryByRole("button", { name: /Switch to/ })).toBeNull();
    await fireEvent.click(within(offer).getByRole("button", { name: "Not now" }));
    expect(window.openbot.agent.dismissFallbackOffer).toHaveBeenCalledWith("chief");
  });

  it("shows the stored fallback model as selected when the picker opens", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([
      { ...BOTS[0], fallbackModel: "claude-opus-5" },
      ...BOTS.slice(1),
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    const fallback = within(picker).getByRole("combobox", { name: "Fallback model" });
    expect(fallback).toHaveValue("claude-opus-5");
    expect(
      (within(fallback).getByRole("option", { name: /Claude Opus 5$/ }) as HTMLOptionElement)
        .selected,
    ).toBe(true);
  });

  it("asks for a fallback on another provider when the chosen one is on the failed provider", async () => {
    vi.mocked(window.openbot.agent.listQueue).mockImplementation(async (botId) => ({
      botId,
      paused: false,
      deliveries: [],
      fallbackOffer: {
        kind: "switch",
        provider: "codex",
        reason: "You've hit your usage limit.",
        fallbackModel: null,
        fallbackOnFailedProvider: true,
        settling: false,
        uncertain: null,
      },
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const offer = await screen.findByRole("region", { name: "Fallback model" });
    expect(offer).toHaveTextContent("fallback model is also on Codex");
    expect(offer).toHaveTextContent("Choose a fallback on another provider");
    expect(within(offer).queryByRole("button", { name: /Switch to/ })).toBeNull();
  });

  it("warns about history only for another provider, and says a routine gets no result", async () => {
    let offer = {
      kind: "switch" as const,
      provider: "codex" as const,
      reason: "Codex is unavailable.",
      fallbackModel: "gpt-5.6-sol" as const,
      settling: false,
      uncertain: null,
    } as FallbackOffer;
    vi.mocked(window.openbot.agent.listQueue).mockImplementation(async (botId) => ({
      botId,
      paused: false,
      deliveries: [],
      fallbackOffer: offer,
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const region = await screen.findByRole("region", { name: "Fallback model" });
    expect(region).toHaveTextContent("Switch this agent to Sol?");
    expect(region).not.toHaveTextContent("without this conversation's history");

    offer = {
      kind: "resend",
      provider: "codex",
      reason: "Codex is unavailable.",
      fallbackModel: "claude-opus-5",
      settling: false,
      uncertain: {
        deliveryId: "delivery-routine",
        text: "Daily digest",
        sent: true,
        resendable: true,
        fromRoutine: true,
        toolCalls: [],
      },
    };
    emitAgentEvent?.({
      type: "queue-changed",
      snapshot: { botId: "chief", paused: false, deliveries: [], fallbackOffer: offer },
    });
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Fallback model" })).toHaveTextContent(
        "The routine will not send its result; run the routine again if you need it.",
      ),
    );
  });

  it("lets a not-yet-started Copilot be chosen so it connects on use", async () => {
    const status = copilotStatus();
    status.auth = { kind: "chatgpt", email: "norbert@example.com" };
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot"
        ? { id: "copilot", state: "not-started", version: "1.0.112", message: null }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    vi.mocked(window.openbot.agent.listModels).mockResolvedValueOnce([
      ...(await window.openbot.agent.listModels()),
      COPILOT_MODELS[0],
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^GitHub Copilot:/ }));
    expect(
      within(picker).getByText("Copilot CLI connects when you choose a model"),
    ).toBeInTheDocument();
    expect(within(picker).getByRole("option", { name: "Auto, default" })).toBeEnabled();
  });

  it("shows why a Copilot account without access has no usable models", async () => {
    const message =
      "Your GitHub account (@octocat) has no Copilot access. Turn on Copilot Free or a plan at github.com/settings/copilot.";
    const status = copilotStatus();
    status.auth = { kind: "chatgpt", email: "norbert@example.com" };
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot"
        ? { id: "copilot", state: "error", version: "1.0.112", message }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    vi.mocked(window.openbot.agent.listModels).mockResolvedValueOnce([
      ...(await window.openbot.agent.listModels()),
      COPILOT_MODELS[0],
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^GitHub Copilot:/ }));
    expect(within(picker).getByRole("note")).toHaveTextContent(message);
    expect(within(picker).queryByRole("option", { name: /Auto/ })).not.toBeInTheDocument();
  });

  it("checks a not-yet-connected Copilot during setup and keeps one without access out of Connected", async () => {
    const message =
      "Your GitHub account (@octocat) has no Copilot access. Turn on Copilot Free or a plan at github.com/settings/copilot.";
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    const status = copilotStatus();
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot"
        ? { id: "copilot", state: "not-started", version: "1.0.112", message: null }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    vi.mocked(window.openbot.agent.retryProvider).mockResolvedValueOnce({
      id: "copilot",
      state: "error",
      version: "1.0.112",
      message,
    });
    render(() => <App />);

    const setup = await screen.findByRole("dialog", { name: "Add your providers" });
    const notChecked = within(setup).getByRole("region", { name: "Not checked yet" });
    const copilot = within(notChecked).getByRole("listitem", { name: "GitHub Copilot" });
    expect(copilot).toHaveTextContent("Check GitHub Copilot now to add it.");
    await fireEvent.click(
      within(copilot).getByRole("button", { name: "Check GitHub Copilot now" }),
    );
    expect(window.openbot.agent.retryProvider).toHaveBeenCalledWith("copilot");

    const add = await within(setup).findByRole("region", { name: "Add more providers" });
    expect(within(add).getByRole("listitem", { name: "GitHub Copilot" })).toHaveTextContent(
      message,
    );
    const connected = within(setup).getByRole("region", { name: "Connected" });
    expect(
      within(connected).queryByRole("listitem", { name: "GitHub Copilot" }),
    ).not.toBeInTheDocument();
    expect(
      within(setup).getByText("2 providers connected. New agents start with Codex."),
    ).toBeInTheDocument();
  });

  it("adds a not-yet-connected Copilot during setup and can make it the default", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    const status = copilotStatus();
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot"
        ? { id: "copilot", state: "not-started", version: "1.0.112", message: null }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    render(() => <App />);

    const setup = await screen.findByRole("dialog", { name: "Add your providers" });
    await fireEvent.click(within(setup).getByRole("button", { name: "Check GitHub Copilot now" }));
    const connected = within(setup).getByRole("region", { name: "Connected" });
    await within(connected).findByRole("listitem", { name: "GitHub Copilot" });
    expect(
      within(setup).getByText("3 providers connected. New agents start with Codex."),
    ).toBeInTheDocument();
    await fireEvent.click(
      within(setup).getByRole("button", { name: "Make GitHub Copilot the default for new agents" }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(window.openbot.saveSetup).toHaveBeenCalledWith({ preferredProvider: "copilot" });
  });

  it("tells the person Copilot may download its runtime and shows the download progress", async () => {
    vi.mocked(window.openbot.getSetupState).mockResolvedValueOnce({
      completed: false,
      preferredProvider: null,
    });
    const status = copilotStatus();
    status.providers = status.providers?.map((provider) =>
      provider.id === "copilot"
        ? {
            id: "copilot",
            state: "not-started",
            version: null,
            message:
              "Bastion downloads the Copilot runtime (85 MB) the first time you use Copilot.",
          }
        : provider,
    );
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce(status);
    render(() => <App />);

    const setup = await screen.findByRole("dialog", { name: "Add your providers" });
    const notChecked = within(setup).getByRole("region", { name: "Not checked yet" });
    expect(within(notChecked).getByRole("listitem", { name: "GitHub Copilot" })).toHaveTextContent(
      "Bastion downloads the Copilot runtime (85 MB) the first time you use Copilot.",
    );

    const progress = structuredClone(status);
    progress.providers = progress.providers?.map((provider) =>
      provider.id === "copilot"
        ? {
            id: "copilot",
            state: "checking",
            version: null,
            message: "Downloading the Copilot runtime (85 MB)… 40%",
          }
        : provider,
    );
    emitAgentEvent?.({ type: "status", status: progress });
    await waitFor(() =>
      expect(
        within(within(setup).getByRole("region", { name: "Checking" })).getByRole("listitem", {
          name: "GitHub Copilot",
        }),
      ).toHaveTextContent("Downloading the Copilot runtime (85 MB)… 40%"),
    );
  });

  it("shows a stored Copilot model that is missing from the catalog by its id", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValueOnce([
      { ...BOTS[0], model: "copilot:gpt-9-preview" },
      ...BOTS.slice(1),
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const trigger = await screen.findByRole("button", { name: "Agent model: gpt-9-preview" });
    expect(trigger.querySelector(".provider-model-mark-copilot")).toBeInTheDocument();
  });

  it("shows the GitHub account, Copilot premium usage and providers that report no usage", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(copilotStatus());
    vi.mocked(window.openbot.getSetupState).mockResolvedValue({
      completed: true,
      preferredProvider: "copilot",
    });
    vi.mocked(window.openbot.agent.getUsage).mockResolvedValue({
      limits: [
        {
          id: "codex",
          provider: "codex",
          state: "reported",
          primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: 1_786_563_600 },
          secondary: { usedPercent: 41, windowDurationMins: 10_080, resetsAt: 1_787_040_000 },
        },
        { id: "claude", provider: "claude", state: "unavailable", primary: null, secondary: null },
        {
          id: "copilot-premium",
          provider: "copilot",
          state: "reported",
          unit: "requests",
          used: 120,
          entitled: 300,
          primary: { usedPercent: 40, windowDurationMins: null, resetsAt: null },
          secondary: null,
        },
      ],
    });
    render(() => <App />);
    const accountButton = await screen.findByRole("button", { name: "Open account menu" });
    expect(accountButton).toHaveTextContent("@octocat");

    fireEvent.click(accountButton);
    expect(await screen.findByText("GitHub Copilot premium requests")).toBeInTheDocument();
    expect(screen.getByText("60% left")).toBeInTheDocument();
    expect(screen.getByText("Usage not reported by Claude")).toBeInTheDocument();
    expect(screen.getByText("59%")).toBeInTheDocument();

    await fireEvent.click(railButton("Providers"));
    const connected = screen.getByRole("region", { name: "Connected" });
    const copilot = within(connected).getByRole("listitem", { name: "GitHub Copilot" });
    expect(within(copilot).getByText("Default for new agents")).toBeInTheDocument();
    expect(within(copilot).getByText("Authorized by @octocat")).toBeInTheDocument();
    expect(
      within(copilot).getByText("Files & commands · Bastion tools · Asks you · Usage reported"),
    ).toBeInTheDocument();
  });

  it("shows Copilot Free's chat quota instead of premium requests it does not have", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(copilotStatus());
    vi.mocked(window.openbot.agent.getUsage).mockResolvedValue({
      limits: [
        {
          id: "copilot-chat",
          provider: "copilot",
          state: "reported",
          unit: "requests",
          used: 8,
          entitled: 2_000,
          primary: { usedPercent: 4, windowDurationMins: null, resetsAt: 1_798_761_600 },
          secondary: null,
        },
      ],
    });
    render(() => <App />);
    fireEvent.click(await screen.findByRole("button", { name: "Open account menu" }));
    expect(await screen.findByText("GitHub Copilot chat")).toBeInTheDocument();
    expect(screen.getByText(/^96% left · resets /)).toBeInTheDocument();
    expect(screen.queryByText("GitHub Copilot premium requests")).not.toBeInTheDocument();
  });

  it("says a Copilot plan has no premium requests instead of 0% left", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValue(copilotStatus());
    vi.mocked(window.openbot.agent.getUsage).mockResolvedValue({
      limits: [
        {
          id: "copilot-premium",
          provider: "copilot",
          state: "reported",
          unit: "requests",
          used: 0,
          entitled: 0,
          primary: { usedPercent: 100, windowDurationMins: null, resetsAt: null },
          secondary: null,
        },
      ],
    });
    render(() => <App />);
    fireEvent.click(await screen.findByRole("button", { name: "Open account menu" }));
    expect(await screen.findByText("GitHub Copilot premium requests")).toBeInTheDocument();
    expect(screen.getByText("None on this plan")).toBeInTheDocument();
    expect(screen.queryByText("0% left")).not.toBeInTheDocument();
  });

  it("rolls back a failed header model change and reports the error", async () => {
    vi.mocked(window.openbot.agent.updateBot).mockRejectedValueOnce(new Error("Provider failed"));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitForComposerReady();

    await fireEvent.click(screen.getByRole("button", { name: "Agent model: Luna" }));
    await fireEvent.click(screen.getByRole("option", { name: "Sol" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not change model. Try again.",
    );
    expect(screen.getByRole("button", { name: "Agent model: Luna" })).toBeEnabled();
    expect(screen.getByLabelText("Message Chief")).toHaveAttribute("contenteditable", "true");
  });

  it("locks the header model picker during active work", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const trigger = screen.getByRole("button", { name: "Agent model: Luna" });

    emitAgentEvent?.({
      type: "turn-started",
      botId: "chief",
      threadId: "thread-chief",
      turnId: "turn-1",
    });
    await waitFor(() => expect(trigger).toBeDisabled());
    expect(trigger).toHaveAttribute(
      "title",
      "Wait for the current work to finish before changing models.",
    );

    emitAgentEvent?.({
      type: "turn-completed",
      botId: "chief",
      threadId: "thread-chief",
      turnId: "turn-1",
      status: "completed",
    });
    await waitFor(() => expect(trigger).toBeEnabled());
  });

  it("supports picker keyboard navigation and outside dismissal", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const trigger = screen.getByRole("button", { name: "Agent model: Luna" });

    await fireEvent.click(trigger);
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    const codex = within(picker).getByRole("tab", { name: /^Codex:/ });
    await fireEvent.keyDown(codex, { key: "ArrowUp" });
    const claude = within(picker).getByRole("tab", { name: /^Claude:/ });
    expect(claude).toHaveFocus();
    expect(claude).toHaveAttribute("aria-selected", "true");

    await fireEvent.keyDown(picker, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Choose agent model" })).not.toBeInTheDocument();
    await fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Choose agent model" })).toBeInTheDocument();
    await fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Choose agent model" })).not.toBeInTheDocument();
  });

  it("edits the persisted model and thinking level in agent settings", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));

    const settings = screen.getByRole("complementary", { name: "Agent settings" });
    const thinking = within(settings).getByRole("combobox", { name: "Agent reasoning level" });
    expect(within(settings).getByRole("button", { name: "Agent model: Luna" })).toBeEnabled();
    expect(thinking).toHaveValue("medium");

    await fireEvent.click(within(settings).getByRole("button", { name: "Agent model: Luna" }));
    let picker = within(settings).getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^Claude:/ }));
    await fireEvent.click(within(picker).getByRole("option", { name: "Claude Opus 5, default" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        model: "claude-opus-5",
        reasoningEffort: "medium",
      }),
    );
    expect(
      within(settings).getByRole("button", { name: "Agent model: Claude Opus 5" }),
    ).toBeEnabled();

    await fireEvent.click(
      within(settings).getByRole("button", { name: "Agent model: Claude Opus 5" }),
    );
    picker = within(settings).getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^Codex:/ }));
    await fireEvent.click(within(picker).getByRole("option", { name: "Sol" }));
    await fireEvent.change(thinking, { target: { value: "xhigh" } });
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenLastCalledWith({
        botId: "chief",
        reasoningEffort: "xhigh",
      }),
    );
  });

  it("keeps provider choices separate for each agent profile", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    let settings = screen.getByRole("complementary", { name: "Agent settings" });
    await fireEvent.click(within(settings).getByRole("button", { name: "Agent model: Luna" }));
    let picker = within(settings).getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^Claude:/ }));
    await fireEvent.click(within(picker).getByRole("option", { name: "Claude Opus 5, default" }));

    await fireEvent.click(screen.getByRole("button", { name: /Sales Outbound/ }));
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    settings = screen.getByRole("complementary", { name: "Agent settings" });
    expect(within(settings).getByRole("button", { name: "Agent model: Luna" })).toBeEnabled();

    await fireEvent.click(within(settings).getByRole("button", { name: "Agent model: Luna" }));
    picker = within(settings).getByRole("dialog", { name: "Choose agent model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^Claude:/ }));
    await fireEvent.click(within(picker).getByRole("option", { name: "Claude Opus 5, default" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "sales-outbound",
        model: "claude-opus-5",
        reasoningEffort: "medium",
      }),
    );
  });

  it("shows provider availability while creating an agent", async () => {
    vi.mocked(window.openbot.agent.getStatus).mockResolvedValueOnce({
      phase: "ready",
      cliVersion: "0.144.1",
      auth: { kind: "chatgpt", email: "norbert@example.com" },
      providers: [
        { id: "codex", state: "available", version: "0.144.1", message: null },
        {
          id: "claude",
          state: "not-installed",
          version: null,
          message: "Claude CLI was not found.",
        },
      ],
      capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
      message: null,
      fullAccess: true,
    });
    useGuidedCreationBackend();
    render(() => <App />);
    await createAgentFromPicker();

    const trigger = await screen.findByRole("button", { name: "Onboarding model: Luna" });
    await fireEvent.click(trigger);
    const picker = screen.getByRole("dialog", { name: "Choose agent model" });
    expect(within(picker).getByRole("tab", { name: /^Codex: 0.144.1/ })).toBeEnabled();
    const claude = within(picker).getByRole("tab", {
      name: "Claude: Claude CLI was not found.",
    });
    expect(claude).toBeEnabled();

    await fireEvent.click(claude);
    expect(within(picker).getByText("Claude CLI was not found.")).toBeInTheDocument();
    expect(within(picker).getByRole("option", { name: "Claude Opus 5, default" })).toBeDisabled();
  });

  it("does not remount settings or discard an in-progress edit on bot list refresh", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    const name = screen.getByRole("textbox", { name: "Agent name" });
    await fireEvent.input(name, { target: { value: "Draft coordinator name" } });

    emitAgentEvent?.({
      type: "bots-changed",
      bots: BOTS.map((bot) =>
        bot.id === "chief" ? { ...bot, preview: "A new backend preview" } : bot,
      ),
    });

    expect(screen.getByRole("textbox", { name: "Agent name" })).toHaveValue(
      "Draft coordinator name",
    );
  });

  it("fully hides and restores the left sidebar without losing its width", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const frame = screen.getByRole("main", { name: "Conversation" }).closest(".app-frame");
    const sidebarToggle = screen.getByRole("button", { name: "Hide sidebar" });
    expect(sidebarToggle).toHaveClass("sidebar-icon-button");
    expect(sidebarToggle).toHaveAttribute("aria-expanded", "true");
    await fireEvent.click(sidebarToggle);

    expect(screen.queryByRole("complementary", { name: "Bot navigation" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("separator", { name: "Resize left sidebar" }),
    ).not.toBeInTheDocument();
    expect(frame).toHaveClass("app-frame-sidebar-collapsed");
    expect(frame).toHaveStyle("--left-panel-width: 0px");
    expect(window.localStorage.getItem("openbot:left-panel-collapsed")).toBe("true");
    const restoreSidebar = screen.getByRole("button", { name: "Show sidebar" });
    expect(restoreSidebar).toHaveClass("sidebar-icon-button");
    expect(restoreSidebar).toHaveAttribute("aria-expanded", "false");

    await fireEvent.click(restoreSidebar);

    expect(screen.getByRole("complementary", { name: "Bot navigation" })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Resize left sidebar" })).toHaveAttribute(
      "aria-valuenow",
      "275",
    );
    expect(frame).not.toHaveClass("app-frame-sidebar-collapsed");
    expect(window.localStorage.getItem("openbot:left-panel-collapsed")).toBe("false");
    expect(screen.getByRole("button", { name: "Hide sidebar" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("shows a stable indicator while an agent controls the embedded browser", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "browser-changed",
      tabs: [
        {
          id: "tab-1",
          title: "Local smoke page",
          url: "http://127.0.0.1:4321",
          loading: false,
          ownerThreadId: "thread-chief",
          ownerBotId: "chief",
        },
        {
          id: "tab-2",
          title: "Second page",
          url: "https://example.com/second",
          loading: false,
          ownerThreadId: "thread-chief",
          ownerBotId: "chief",
        },
        {
          id: "tab-3",
          title: "Third page",
          url: "https://example.com/third",
          loading: false,
          ownerThreadId: "thread-chief",
          ownerBotId: "chief",
        },
      ],
      activeTabId: "tab-1",
    });
    emitAgentEvent?.({
      type: "browser-control-changed",
      state: {
        sessions: [
          {
            id: "thread-chief:turn-1",
            threadId: "thread-chief",
            turnId: "turn-1",
            callId: "call-1",
            tabId: null,
            action: "type",
            phase: "acting",
            startedAt: "2026-08-12T10:00:00.000Z",
          },
        ],
      },
    });

    const controlledTab = await screen.findByRole("tab", {
      name: "Local smoke page, controlled by Chief",
    });
    expect(controlledTab.closest(".browser-tab-wrap")).toHaveClass("browser-tab-controlled");
    expect(screen.getByRole("complementary", { name: "Browser" })).toHaveClass(
      "browser-panel-controlled",
    );
    const browserTabStrip = document.querySelector(".browser-tab-strip");
    expect(browserTabStrip?.querySelectorAll(".browser-tab-wrap")).toHaveLength(3);
    expect(browserTabStrip?.lastElementChild).toBe(
      screen.getByRole("button", { name: "New browser tab" }),
    );
    expect(screen.queryByRole("button", { name: "Hide browser panel" })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "New browser tab" }));
    expect(window.openbot.browser.open).toHaveBeenCalledWith({
      url: "https://www.google.com",
      ownerThreadId: "thread-chief",
      ownerBotId: "chief",
    });
    expect(screen.queryByText("Typing…")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Chief is controlling the browser" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Chief is controlling the browser" })).toHaveClass(
      "header-panel-toggle",
    );

    emitAgentEvent?.({
      type: "browser-control-changed",
      state: {
        sessions: [
          {
            id: "thread-chief:turn-1",
            threadId: "thread-chief",
            turnId: "turn-1",
            callId: "call-1",
            tabId: "tab-1",
            action: "type",
            phase: "waiting",
            startedAt: "2026-08-12T10:00:00.000Z",
          },
        ],
      },
    });
    expect(screen.getByRole("tab", { name: "Local smoke page, controlled by Chief" })).toBe(
      controlledTab,
    );

    emitAgentEvent?.({ type: "browser-control-changed", state: { sessions: [] } });
    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: "Local smoke page, controlled by Chief" }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("tab", { name: "Local smoke page" })).toBe(controlledTab);
    expect(controlledTab.closest(".browser-tab-wrap")).not.toHaveClass("browser-tab-controlled");
    expect(screen.getByRole("complementary", { name: "Browser" })).not.toHaveClass(
      "browser-panel-controlled",
    );
  });

  it("updates embedded browser bounds when the window moves browser surface", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "browser-changed",
      tabs: [
        {
          id: "tab-resize",
          title: "Resize test",
          url: "https://example.com",
          loading: false,
          ownerThreadId: "thread-chief",
          ownerBotId: "chief",
        },
      ],
      activeTabId: "tab-resize",
    });
    await fireEvent.click(screen.getByRole("button", { name: "Open computer" }));
    const surface = document.querySelector(".browser-surface");
    if (!(surface instanceof HTMLElement)) throw new Error("Browser surface was not rendered.");
    await waitFor(() =>
      expect(window.openbot.browser.setVisible).toHaveBeenCalledWith(
        expect.objectContaining({ visible: true }),
      ),
    );
    vi.mocked(window.openbot.browser.setVisible).mockClear();
    vi.spyOn(surface, "getBoundingClientRect").mockReturnValue({
      x: 640,
      y: 73,
      width: 380,
      height: 600,
      top: 73,
      right: 1020,
      bottom: 673,
      left: 640,
      toJSON: () => ({}),
    });

    window.dispatchEvent(new Event("resize"));

    await waitFor(() =>
      expect(window.openbot.browser.setVisible).toHaveBeenLastCalledWith({
        visible: true,
        bounds: { x: 640, y: 73, width: 380, height: 600 },
      }),
    );
  });

  it("closes settings on agent switch but restores browser panels", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    expect(screen.getByRole("complementary", { name: "Agent settings" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: /Sales Outbound/ }));
    expect(screen.queryByRole("complementary", { name: "Agent settings" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open computer" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Open computer" }));
    expect(screen.getByRole("complementary", { name: "Browser" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: /Chief/ }));
    expect(screen.queryByRole("complementary", { name: "Agent settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Browser" })).not.toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: /Sales Outbound/ }));
    expect(screen.getByRole("complementary", { name: "Browser" })).toBeInTheDocument();
  });

  it("queues from the composer and clears only after success", async () => {
    render(() => <App />);
    await waitForComposerReady();
    const composer = await screen.findByRole("textbox", { name: "Message Chief" });
    composer.textContent = "Run this Monday";
    await fireEvent.input(composer);
    await fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() =>
      expect(window.openbot.agent.sendMessage).toHaveBeenCalledWith({
        botId: "chief",
        text: "Run this Monday",
        attachmentDraftIds: [],
      }),
    );
    await waitFor(() => expect(composer).toHaveTextContent(""));
  });

  it("shows the first queued message and drops the ready note when the send event arrives", async () => {
    vi.mocked(window.openbot.agent.sendMessage).mockImplementationOnce(async (input) => {
      emitAgentEvent?.({
        type: "conversation",
        snapshot: {
          botId: input.botId,
          threadId: "thread-chief",
          activeTurnId: null,
          revision: 1,
          messages: [
            {
              id: "delivery-visible",
              author: "user",
              text: input.text,
              createdAt: "2026-08-14T12:00:00.000Z",
              status: "completed",
              delivery: { id: "delivery-visible", status: "queued", position: 1 },
            },
          ],
        },
      });
      return {
        messageId: "message-visible",
        deliveries: [
          { id: "delivery-visible", recipientBotId: input.botId, status: "queued", position: 1 },
        ],
      };
    });

    render(() => <App />);
    await waitForComposerReady();
    const composer = await screen.findByRole("textbox", { name: "Message Chief" });
    composer.textContent = "Show this message";
    await fireEvent.input(composer);
    await fireEvent.keyDown(composer, { key: "Enter" });

    expect(
      await screen.findByText("Show this message", { selector: ".message-copy" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByText("Chief is ready. Send a message to get started."),
      ).not.toBeInTheDocument(),
    );
  });

  it("keeps the conversation on screen, with a note, when the agent switches provider", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const history = [
      {
        id: "copilot-question",
        author: "user" as const,
        text: "Write the long essay",
        createdAt: "2026-12-14T10:00:00.000Z",
        status: "completed" as const,
      },
      {
        id: "copilot-essay",
        author: "assistant" as const,
        text: "The essay, as Copilot wrote it",
        createdAt: "2026-12-14T10:00:01.000Z",
        status: "completed" as const,
      },
    ];
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "copilot-thread",
        activeTurnId: null,
        revision: 5,
        messages: history,
      },
    });
    await screen.findByText("The essay, as Copilot wrote it");

    const note = {
      id: "conversation-break-2026-12-14T10:05:00.000Z",
      author: "system" as const,
      source: "system" as const,
      text: "Switched to Luna. The conversation continues; Codex receives what it has not seen. 3 earlier messages were left out.",
      createdAt: "2026-12-14T10:05:00.000Z",
      status: "completed" as const,
      itemType: "notice",
    };
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: null,
        activeTurnId: null,
        revision: 6,
        messages: [...history, note],
      },
    });
    await screen.findByText(note.text);
    expect(screen.getByText("The essay, as Copilot wrote it")).toBeInTheDocument();

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "codex-thread",
        activeTurnId: null,
        revision: 9,
        messages: [
          ...history,
          note,
          {
            id: "delivery-luna",
            author: "user",
            text: "Reply with exactly: LUNA AFTER SWITCH OK",
            createdAt: "2026-12-14T10:06:00.000Z",
            status: "completed",
          },
          {
            id: "luna-reply",
            author: "assistant",
            text: "LUNA AFTER SWITCH OK",
            createdAt: "2026-12-14T10:06:01.000Z",
            status: "completed",
          },
        ],
      },
    });
    expect(
      await screen.findByText("LUNA AFTER SWITCH OK", { selector: ".message-markdown p" }),
    ).toBeInTheDocument();
    expect(screen.getByText(note.text).closest(".message-entry")).toHaveClass(
      "message-entry-notice",
    );
    expect(screen.getByText("Write the long essay")).toBeInTheDocument();
  });

  it("replies to a message through the composer and keeps the reference in the queued input", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "assistant-1",
            author: "assistant",
            text: "Should I prepare the report?",
            createdAt: "2026-08-12T10:00:00.000Z",
            status: "completed",
          },
        ],
      },
    });

    await screen.findByText("Should I prepare the report?");
    await fireEvent.click(screen.getByRole("button", { name: "Reply to Agent message" }));
    expect(screen.getByText("Replying to Agent")).toBeInTheDocument();

    const composer = screen.getByRole("textbox", { name: "Message Chief" });
    composer.textContent = "Yes, today please";
    await fireEvent.input(composer);
    await fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() =>
      expect(window.openbot.agent.sendMessage).toHaveBeenCalledWith({
        botId: "chief",
        text: "Yes, today please",
        attachmentDraftIds: [],
        replyToMessageId: "assistant-1",
      }),
    );
    await waitFor(() => expect(screen.queryByText("Replying to Agent")).not.toBeInTheDocument());
  });

  it("reacts and copies from agent hover actions", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "assistant-actions",
            author: "assistant",
            text: "Ready to ship.",
            createdAt: "2026-08-12T10:00:00.000Z",
            status: "completed",
          },
        ],
      },
    });

    await screen.findByText("Ready to ship.");
    await fireEvent.click(screen.getByRole("button", { name: "Add reaction" }));
    await fireEvent.click(screen.getByRole("menuitemradio", { name: "React with ❤️" }));
    expect(window.openbot.agent.setMessageReaction).toHaveBeenCalledWith({
      botId: "chief",
      messageId: "assistant-actions",
      emoji: "❤️",
    });

    await fireEvent.click(screen.getByRole("button", { name: "More message actions" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Ready to ship."));
  });

  it("shows agent activity without replaying existing message entrances", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const createdAt = "2026-08-12T10:00:00.000Z";
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "delivery-live",
            author: "user",
            text: "Do the work",
            createdAt,
            status: "completed",
            delivery: { id: "delivery-live", status: "queued", position: 1 },
          },
        ],
      },
    });
    const firstMessage = await screen.findByText("Do the work");
    const firstMessageEntry = firstMessage.closest(".message-entry");
    expect(firstMessageEntry).not.toHaveClass("message-entry-animated");

    emitAgentEvent?.({
      type: "turn-started",
      botId: "chief",
      threadId: "thread-chief",
      turnId: "turn-live",
    });
    const workingIndicator = await screen.findByRole("status", { name: "Chief is working" });

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: "turn-live",
        revision: 2,
        messages: [
          {
            id: "delivery-live",
            author: "user",
            text: "Do the work",
            createdAt,
            status: "completed",
            delivery: { id: "delivery-live", status: "running", position: null },
          },
        ],
      },
    });
    expect(screen.getByText("Do the work").closest(".message-entry")).toBe(firstMessageEntry);
    expect(screen.getByText("Do the work").closest(".user-bubble")).not.toHaveTextContent(
      "Working",
    );

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: "turn-live",
        revision: 3,
        messages: [
          {
            id: "delivery-live",
            author: "user",
            text: "Do the work",
            createdAt,
            status: "completed",
            delivery: { id: "delivery-live", status: "running", position: null },
          },
          {
            id: "assistant-live",
            author: "assistant",
            text: "I am on it",
            createdAt: "2026-08-12T10:00:01.000Z",
            status: "streaming",
          },
        ],
      },
    });
    const streamingAnswer = await screen.findByText("I am on it");
    const streamingBubble = streamingAnswer.closest(".bot-bubble");
    expect(streamingAnswer.closest(".message-entry")).toHaveClass("message-entry-animated");
    expect(streamingBubble).toHaveClass("bot-bubble-streaming");
    expect(screen.queryByText("Typing…")).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Chief is working" })).toBe(workingIndicator);

    emitAgentEvent?.({
      type: "conversation-delta",
      botId: "chief",
      threadId: "thread-chief",
      turnId: "turn-live",
      messageId: "assistant-live",
      delta: " now",
      createdAt: "2026-08-12T10:00:01.000Z",
      revision: 4,
    });
    const updatedStreamingAnswer = await screen.findByText("I am on it now");
    expect(updatedStreamingAnswer.closest(".bot-bubble")).toBe(streamingBubble);
    expect(screen.getByText("Do the work").closest(".message-entry")).toBe(firstMessageEntry);
    expect(screen.getByRole("status", { name: "Chief is working" })).toBe(workingIndicator);

    for (const [revision, text] of [
      [5, "I am on it now, first buffered delta"],
      [6, "I am on it now, final buffered delta"],
    ] as const) {
      emitAgentEvent?.({
        type: "conversation",
        snapshot: {
          botId: "chief",
          threadId: "thread-chief",
          activeTurnId: "turn-live",
          revision,
          messages: [
            {
              id: "delivery-live",
              author: "user",
              text: "Do the work",
              createdAt,
              status: "completed",
              delivery: { id: "delivery-live", status: "running", position: null },
            },
            {
              id: "assistant-live",
              author: "assistant",
              text,
              createdAt: "2026-08-12T10:00:01.000Z",
              status: "streaming",
            },
          ],
        },
      });
    }
    const bufferedAnswer = await screen.findByText("I am on it now, final buffered delta");
    expect(bufferedAnswer.closest(".bot-bubble")).toBe(streamingBubble);
    expect(screen.queryByText("I am on it now, first buffered delta")).not.toBeInTheDocument();

    emitAgentEvent?.({
      type: "turn-completed",
      botId: "chief",
      threadId: "thread-chief",
      turnId: "turn-live",
      status: "completed",
    });
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "Chief is working" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector(".agent-activity-entry")).toBe(workingIndicator);
    expect(workingIndicator).toHaveAttribute("aria-hidden", "true");
  });

  it("groups commentary into a collapsed thinking disclosure", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "user-open",
            turnId: "turn-open",
            author: "user",
            text: "Open x.com",
            createdAt: "2026-08-12T10:00:00.000Z",
            status: "completed",
          },
          {
            id: "commentary-open",
            turnId: "turn-open",
            author: "assistant",
            text: "I’ll open x.com in the OpenBot browser.",
            createdAt: "2026-08-12T10:00:01.000Z",
            status: "completed",
            itemType: "commentary",
          },
          {
            id: "commentary-check",
            turnId: "turn-open",
            author: "assistant",
            text: "Checking that the page loaded.",
            createdAt: "2026-08-12T10:00:02.000Z",
            status: "completed",
            itemType: "commentary",
          },
          {
            id: "answer-open",
            turnId: "turn-open",
            author: "assistant",
            text: "Opened x.com.",
            createdAt: "2026-08-12T10:00:03.000Z",
            status: "completed",
            itemType: "final_answer",
          },
        ],
      },
    });

    const thinkingLabel = await screen.findByText("Thinking");
    const details = thinkingLabel.closest("details");
    expect(screen.getByText("I’ll open x.com in the OpenBot browser.")).not.toBeVisible();
    expect(screen.getByText("Checking that the page loaded.")).not.toBeVisible();
    expect(screen.getByText("Opened x.com.")).toBeVisible();
    expect(screen.getAllByText("Thinking")).toHaveLength(1);

    await fireEvent.click(thinkingLabel);
    expect(details).toHaveAttribute("open");
    expect(screen.getByText("I’ll open x.com in the OpenBot browser.")).toBeVisible();

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 2,
        messages: [
          {
            id: "user-open",
            turnId: "turn-open",
            author: "user",
            text: "Open x.com",
            createdAt: "2026-08-12T10:00:00.000Z",
            status: "completed",
          },
          {
            id: "answer-open",
            turnId: "turn-open",
            author: "assistant",
            text: "Opened x.com.",
            createdAt: "2026-08-12T10:00:03.000Z",
            status: "completed",
            itemType: "final_answer",
          },
        ],
      },
    });
    await waitFor(() => expect(screen.getByText("Thinking").closest("details")).toBe(details));
    expect(screen.getByText("I’ll open x.com in the OpenBot browser.")).toBeVisible();
  });

  it("keeps text and attachments when enqueue fails", async () => {
    vi.mocked(window.openbot.agent.sendMessage).mockRejectedValueOnce(
      new Error("Mailbox unavailable"),
    );
    render(() => <App />);
    await waitForComposerReady();
    const composer = await screen.findByRole("textbox", { name: "Message Chief" });
    composer.textContent = "Retry me";
    await fireEvent.input(composer);
    await fireEvent.keyDown(composer, { key: "Enter" });
    expect(await screen.findByText("Mailbox unavailable")).toBeInTheDocument();
    expect(composer).toHaveTextContent("Retry me");
  });

  it("supports picker and attachment-only messages", async () => {
    vi.mocked(window.openbot.agent.chooseAttachments).mockResolvedValueOnce([
      attachment("draft-1", "brief.pdf", "pdf"),
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitForComposerReady();
    await fireEvent.click(screen.getByRole("button", { name: "Attach a file" }));
    await fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    expect(await screen.findByText("brief.pdf")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(window.openbot.agent.sendMessage).toHaveBeenCalledWith({
        botId: "chief",
        text: "",
        attachmentDraftIds: ["draft-1"],
      }),
    );
  });

  it("adds pathless pasted images reported by preload", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAttachmentImport?.({ type: "started", requestId: "paste-1" });
    emitAttachmentImport?.({
      type: "completed",
      requestId: "paste-1",
      attachments: [attachment("pasted-1", "pasted.png", "image")],
    });
    expect(await screen.findByText("pasted.png")).toBeInTheDocument();
  });

  it("keeps an asynchronous pasted attachment with the bot that received the paste", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAttachmentImport?.({ type: "started", requestId: "paste-switch" });
    await fireEvent.click(screen.getByRole("button", { name: /Sales Outbound/ }));
    emitAttachmentImport?.({
      type: "completed",
      requestId: "paste-switch",
      attachments: [attachment("pasted-switch", "for-chief.png", "image")],
    });

    expect(screen.queryByText("for-chief.png")).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: /Chief/ }));
    expect(await screen.findByText("for-chief.png")).toBeInTheDocument();
  });

  it("shows and controls queued work", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "queue-changed",
      snapshot: {
        botId: "chief",
        paused: true,
        deliveries: [
          {
            id: "delivery-1",
            messageId: "message-1",
            recipientBotId: "chief",
            sender: { kind: "user" },
            text: "Later",
            attachments: [],
            replyToMessageId: null,
            status: "queued",
            position: 1,
            turnId: null,
            error: null,
            createdAt: new Date().toISOString(),
          },
        ],
      },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Resume queue" }));
    emitAgentEvent?.({
      type: "queue-changed",
      snapshot: {
        botId: "chief",
        paused: true,
        deliveries: [
          {
            id: "delivery-1",
            messageId: "message-1",
            recipientBotId: "chief",
            sender: { kind: "user" },
            text: "Later",
            attachments: [],
            replyToMessageId: null,
            status: "queued",
            position: 1,
            turnId: null,
            error: null,
            createdAt: new Date().toISOString(),
          },
        ],
      },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Cancel queued message 1" }));
    expect(window.openbot.agent.cancelQueuedMessage).toHaveBeenCalled();
    expect(window.openbot.agent.setQueuePaused).toHaveBeenCalledWith({
      botId: "chief",
      paused: false,
    });
  });

  it("offers Stop for a delivery awaiting recovery and stops it through interrupt", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
    emitAgentEvent?.({
      type: "queue-changed",
      snapshot: {
        botId: "chief",
        paused: false,
        deliveries: [
          {
            id: "delivery-1",
            messageId: "message-1",
            recipientBotId: "chief",
            sender: { kind: "user" },
            text: "Cut off",
            attachments: [],
            replyToMessageId: null,
            status: "running",
            position: null,
            turnId: "turn-gone",
            error: null,
            createdAt: new Date().toISOString(),
            awaitingRecovery: true,
          },
        ],
      },
    });
    await fireEvent.click(await screen.findByRole("button", { name: "Stop agent" }));
    expect(window.openbot.agent.interrupt).toHaveBeenCalledWith({
      botId: "chief",
      turnId: "turn-gone",
    });
  });

  it("answers model prompts from a separate card while composer remains a queue", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitForComposerReady();
    emitAgentEvent?.({
      type: "prompt",
      requestId: "prompt-1",
      botId: "chief",
      threadId: "thread-1",
      turnId: "turn-1",
      questions: [
        {
          id: "account",
          header: "Account",
          question: "Which account?",
          isSecret: false,
          options: null,
        },
      ],
    });
    const answer = await screen.findByRole("textbox", { name: "Account" });
    await fireEvent.input(answer, { target: { value: "Acme" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(window.openbot.agent.respondToPrompt).toHaveBeenCalledWith({
        requestId: "prompt-1",
        answers: { account: ["Acme"] },
      }),
    );
  });

  it("renders persistent outgoing and incoming agent exchanges", async () => {
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
      botId,
      threadId: "thread-1",
      activeTurnId: null,
      revision: 1,
      messages:
        botId === "chief"
          ? [
              {
                id: "outbox-message-1",
                author: "system",
                source: "system",
                text: "Prepare report",
                createdAt: new Date().toISOString(),
                status: "completed",
                exchange: {
                  direction: "outgoing",
                  messageId: "message-1",
                  senderBotId: "chief",
                  recipientBotIds: ["sales-outbound"],
                  replyToMessageId: null,
                  deliveries: [
                    {
                      id: "delivery-1",
                      recipientBotId: "sales-outbound",
                      status: "queued",
                      position: 1,
                      error: null,
                    },
                  ],
                },
              },
            ]
          : [],
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(await screen.findByText("Messaged")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open exchange with Sales Outbound" }),
    ).toBeInTheDocument();
  });

  it("shows an incoming agent marker without duplicating raw collaborator input", async () => {
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
      botId,
      threadId: "thread-chief",
      activeTurnId: null,
      revision: 1,
      messages:
        botId === "chief"
          ? [
              {
                id: "delivery-reply-1",
                author: "agent",
                source: "agent",
                senderBotId: "sales-outbound",
                text: "RAW_COLLABORATOR_RESULT",
                createdAt: "2026-08-12T10:00:00.000Z",
                status: "completed",
                exchange: {
                  direction: "incoming",
                  messageId: "reply-1",
                  senderBotId: "sales-outbound",
                  recipientBotIds: ["chief"],
                  replyToMessageId: "request-1",
                  deliveries: [
                    {
                      id: "delivery-reply-1",
                      recipientBotId: "chief",
                      status: "completed",
                      position: null,
                      error: null,
                    },
                  ],
                },
              },
              {
                id: "assistant-summary-1",
                author: "assistant",
                text: "Sales Outbound reports that the pipeline is ready.",
                createdAt: "2026-08-12T10:00:01.000Z",
                status: "completed",
              },
            ]
          : [],
    }));

    render(() => <App />);
    expect(
      await screen.findByRole("button", { name: "Open exchange with Sales Outbound" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("RAW_COLLABORATOR_RESULT")).not.toBeInTheDocument();
    expect(
      screen.getByText("Sales Outbound reports that the pipeline is ready."),
    ).toBeInTheDocument();
  });

  it("does not let a late history refresh overwrite a newer streamed snapshot", async () => {
    let resolveHistory: ((snapshot: ConversationSnapshot) => void) | undefined;
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(
      (botId) =>
        new Promise<ConversationSnapshot>((resolve) => {
          resolveHistory = resolve;
          expect(botId).toBe("chief");
        }),
    );

    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: "turn-live",
        revision: 2,
        messages: [
          {
            id: "live-message",
            author: "assistant",
            text: "Newest streamed answer",
            createdAt: "2026-08-12T10:00:01.000Z",
            status: "streaming",
          },
        ],
      },
    });
    expect(await screen.findByText("Newest streamed answer")).toBeInTheDocument();

    resolveHistory?.({
      botId: "chief",
      threadId: "thread-chief",
      activeTurnId: null,
      revision: 1,
      messages: [
        {
          id: "old-message",
          author: "assistant",
          text: "Stale history answer",
          createdAt: "2026-08-12T09:59:59.000Z",
          status: "completed",
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByText("Newest streamed answer")).toBeInTheDocument();
      expect(screen.queryByText("Stale history answer")).not.toBeInTheDocument();
    });
  });

  it("shows and edits the initial prompt in the Context tab of the agent panel", async () => {
    const updatedAt = "2026-12-14T09:30:00.000Z";
    vi.mocked(window.openbot.agent.updateBot).mockImplementation(async (input) => ({
      ...(BOTS.find((bot) => bot.id === input.botId) as BotSummary),
      ...input,
      ...(input.description !== undefined
        ? { instructionsUpdatedAt: updatedAt, instructionUpdates: [updatedAt] }
        : {}),
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    // The prompt left Settings.
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    expect(screen.queryByRole("textbox", { name: "Agent description" })).not.toBeInTheDocument();
    expect(screen.queryByText("Description")).not.toBeInTheDocument();

    // The Subagents button opens one panel with its tabs: Subagents first, then Context, Routines.
    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    const panel = screen.getByRole("complementary", { name: "Subagents" });
    expect(
      within(panel)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Subagents", "Context", "Routines"]);
    expect(within(panel).getByRole("tab", { name: "Subagents" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await fireEvent.click(within(panel).getByRole("tab", { name: "Context" }));
    expect(within(panel).getByRole("tab", { name: "Context" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // An existing agent's description is its initial prompt.
    expect(within(panel).getByText("Coordinates work")).toBeInTheDocument();
    expect(within(panel).queryByText(/Last changed/)).not.toBeInTheDocument();

    await fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const editor = within(panel).getByRole("textbox", { name: "Edit initial prompt" });
    expect(editor).toHaveValue("Coordinates work");
    await fireEvent.input(editor, {
      target: { value: "Coordinates work. Always point out the penalty clause." },
    });
    expect(within(panel).getByText("54 / 8,000")).toBeInTheDocument();
    await fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(within(panel).getByText("Coordinates work")).toBeInTheDocument();
    expect(window.openbot.agent.updateBot).not.toHaveBeenCalled();

    await fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    await fireEvent.input(within(panel).getByRole("textbox", { name: "Edit initial prompt" }), {
      target: { value: "Coordinates work. Always point out the penalty clause." },
    });
    await fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        description: "Coordinates work. Always point out the penalty clause.",
      }),
    );
    expect(
      await within(panel).findByText("Coordinates work. Always point out the penalty clause."),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/Last changed/)).toBeInTheDocument();

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "user-1",
            author: "user",
            text: "Review this contract",
            createdAt: "2026-12-14T09:00:00.000Z",
            status: "completed",
          },
          {
            id: `instructions-${updatedAt}`,
            author: "system",
            source: "system",
            itemType: "instructionsUpdated",
            text: "Instructions updated",
            createdAt: updatedAt,
            status: "completed",
          },
        ],
      },
    });
    const line = await screen.findByRole("note");
    expect(line).toHaveTextContent("Instructions updated");
    expect(line).toHaveClass("conversation-notice");
  });

  it("previews the instructions in Settings and opens them in Context", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([
      {
        ...(BOTS[0] as BotSummary),
        description:
          "## Role\nYou are Chief.\n\n## Always\n- Point out the penalty clause.\n- Check dates.",
      },
      ...BOTS.slice(1),
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    const settings = screen.getByRole("complementary", { name: "Agent settings" });
    const section = within(settings).getByRole("region", { name: "Instructions" });
    // The first three lines of the prompt, blank lines left out.
    expect(within(section).getByTestId("settings-instructions-preview").textContent).toBe(
      "## Role\nYou are Chief.\n## Always",
    );

    await fireEvent.click(within(section).getByRole("button", { name: "Edit in Context" }));
    expect(screen.queryByRole("complementary", { name: "Agent settings" })).not.toBeInTheDocument();
    const panel = screen.getByRole("complementary", { name: "Subagents" });
    expect(within(panel).getByRole("tab", { name: "Context" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(panel).getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("says when an agent has no instructions yet in Settings", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([
      { ...(BOTS[0] as BotSummary), description: "" },
      ...BOTS.slice(1),
    ]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    const section = within(screen.getByRole("complementary", { name: "Agent settings" })).getByRole(
      "region",
      { name: "Instructions" },
    );
    expect(within(section).getByText("No instructions yet.")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Edit in Context" })).toBeInTheDocument();
  });

  it("rejects a prompt save failure without leaving the editor", async () => {
    vi.mocked(window.openbot.agent.updateBot).mockRejectedValue(
      new Error("The instructions are too long (max 8,000 characters)."),
    );
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const panel = await openContextTab();
    await fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    await fireEvent.input(within(panel).getByRole("textbox", { name: "Edit initial prompt" }), {
      target: { value: "New prompt" },
    });
    await fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("max 8,000 characters");
    expect(within(panel).getByRole("textbox", { name: "Edit initial prompt" })).toHaveValue(
      "New prompt",
    );
  });

  it("reopens the agent panel from the header on the Subagents tab", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const panel = await openContextTab();
    expect(within(panel).getByRole("tab", { name: "Context" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Closing from the header and opening again lands on Subagents, not the last tab.
    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    expect(screen.queryByRole("complementary", { name: "Subagents" })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    const reopened = screen.getByRole("complementary", { name: "Subagents" });
    expect(within(reopened).getByRole("tab", { name: "Subagents" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The same holds after closing from the panel itself.
    await fireEvent.click(within(reopened).getByRole("tab", { name: "Context" }));
    await fireEvent.click(within(reopened).getByRole("button", { name: "Close subagents" }));
    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    expect(
      within(screen.getByRole("complementary", { name: "Subagents" })).getByRole("tab", {
        name: "Subagents",
      }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("persists settings and opens managed attachment actions", async () => {
    render(() => <App />);
    await fireEvent.click(await screen.findByRole("button", { name: "View agent settings" }));
    await waitForComposerReady();
    const name = screen.getByRole("textbox", { name: "Agent name" });
    await fireEvent.input(name, { target: { value: "Coordinator" } });
    await fireEvent.blur(name);
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        name: "Coordinator",
      }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Close details" }));

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: null,
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "file-message",
            author: "user",
            text: "",
            createdAt: new Date().toISOString(),
            status: "completed",
            attachments: [attachment("file-1", "brief.pdf", "pdf")],
          },
        ],
      },
    });
    await fireEvent.click(await screen.findByRole("button", { name: "Preview brief.pdf" }));
    expect(screen.getByRole("dialog", { name: "brief.pdf" })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Show in Finder" }));
    expect(window.openbot.agent.openAttachment).toHaveBeenCalledWith({
      attachmentId: "file-1",
      action: "reveal",
    });
  });

  it("opens bot actions on right click and edits the selected agent", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.contextMenu(screen.getByRole("button", { name: /Sales Outbound/ }), {
      clientX: 120,
      clientY: 90,
    });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Edit agent" }));
    expect(await screen.findByRole("heading", { name: "Sales Outbound" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Agent settings" })).toBeInTheDocument();
  });

  it("persists the accepts-research setting through the agent update path", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "View agent settings" }));
    const settings = screen.getByRole("complementary", { name: "Agent settings" });
    const toggle = within(settings).getByRole("switch", {
      name: "Accepts research from other agents",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await fireEvent.click(toggle);
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "chief",
        acceptsResearch: true,
      }),
    );
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("renders a research result from the live board and opens its subagent beside the chat", async () => {
    const page = "https://fornecedor-a.example/precos";
    const run = {
      id: "run-synth",
      botId: "chief",
      question: "Compare os fornecedores SYNTH",
      route: "ephemeral" as const,
      executorBotId: "chief",
      reason: "comparar páginas longas",
      provider: "codex",
      model: "gpt-5.6-luna",
      childThreadId: null,
      childTurnId: null,
      status: "completed" as const,
      pages: [{ url: page, state: "available" as const, origin: "request" as const }],
      findings: [{ claim: "A custa 10", url: page, quote: "10/mês", verified: true }],
      contradictions: [],
      pending: [],
      deliveredMessageId: "research-message",
      createdAt: "2026-12-14T12:00:00.000Z",
    };
    const research = {
      board: vi.fn().mockResolvedValue({ runs: [run], revocations: {} }),
      conversation: vi.fn().mockResolvedValue({
        botId: "chief",
        threadId: "child-thread",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "run-synth:request",
            author: "user",
            text: "Pergunta para o filho",
            createdAt: "2026-12-14T12:00:00.000Z",
            status: "completed",
          },
        ],
      }),
      revoke: vi.fn(),
      cancel: vi.fn(),
      openCapture: vi.fn(),
      openPage: vi.fn().mockResolvedValue(undefined),
    };
    Object.assign(window.openbot, { research });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await waitFor(() => expect(research.board).toHaveBeenCalled());

    emitAgentEvent?.({
      type: "conversation",
      snapshot: {
        botId: "chief",
        threadId: "thread-chief",
        activeTurnId: null,
        revision: 1,
        messages: [
          {
            id: "research-message",
            author: "system",
            source: "system",
            text: "<research_result>texto entregue</research_result>",
            createdAt: "2026-12-14T12:01:00.000Z",
            status: "completed",
            itemType: "research-result",
            researchRunId: "run-synth",
          },
        ],
      },
    });

    const card = await screen.findByTestId("research-result-card");
    expect(within(card).getByText("A custa 10")).toBeInTheDocument();
    expect(within(card).queryByText("not supported")).not.toBeInTheDocument();
    expect(screen.queryByText(/texto entregue/)).not.toBeInTheDocument();

    emitAgentEvent?.({
      type: "research-changed",
      board: { runs: [run], revocations: { chief: [page] } },
    });
    expect(await within(card).findByText("not supported")).toBeInTheDocument();

    // No subagent is running yet: no badge on the Subagents toggle.
    const toggle = screen.getByRole("button", { name: "Subagents" });
    expect(screen.queryByTestId("subagents-running-count")).not.toBeInTheDocument();

    await fireEvent.click(within(card).getByRole("button", { name: "Open research" }));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const panel = await screen.findByRole("complementary", { name: "Subagents" });
    const pane = within(panel).getByTestId("child-session-pane");
    expect(pane).toHaveAttribute("data-run-id", "run-synth");
    await waitFor(() => expect(research.conversation).toHaveBeenCalledWith("run-synth"));
    expect(await within(pane).findByText("Pergunta para o filho")).toBeInTheDocument();

    // The child chat follows the research conversation events the app receives.
    emitAgentEvent?.({
      type: "research-conversation-delta",
      runId: "run-synth",
      messageId: "child-agent",
      delta: "Resposta ao vivo",
      createdAt: "2026-12-14T12:00:02.000Z",
      revision: 2,
    });
    expect(await within(pane).findByText("Resposta ao vivo")).toBeInTheDocument();

    emitAgentEvent?.({
      type: "research-changed",
      board: {
        runs: [run, { ...run, id: "run-next", question: "Segunda pesquisa", status: "running" }],
        revocations: { chief: [page] },
      },
    });
    expect(await screen.findByTestId("subagents-running-count")).toHaveTextContent("1");

    await fireEvent.click(within(pane).getByRole("button", { name: "Back to subagents" }));
    const rows = within(panel).getAllByTestId("subagent-row");
    expect(rows.map((row) => row.getAttribute("data-run-id"))).toEqual(["run-next", "run-synth"]);
    expect(within(rows[0] as HTMLElement).getByTestId("subagent-status")).toHaveTextContent(
      "running",
    );

    await fireEvent.click(within(panel).getByRole("button", { name: "Close subagents" }));
    expect(screen.queryByRole("complementary", { name: "Subagents" })).not.toBeInTheDocument();
    await fireEvent.click(toggle);
    expect(await screen.findByRole("complementary", { name: "Subagents" })).toBeInTheDocument();

    // Research lives with the agent now: no Research dialog, menu item or approval UI.
    await fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    expect(screen.queryByRole("menuitem", { name: "Research" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Research" })).not.toBeInTheDocument();
    expect(screen.queryByText(/approv/i)).not.toBeInTheDocument();
  });

  it("confirms and persistently deletes a bot from its context menu", async () => {
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const sales = screen.getByRole("button", { name: /Sales Outbound/ });
    await fireEvent.contextMenu(sales, { clientX: 120, clientY: 90 });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Delete agent" }));
    expect(screen.getByRole("alertdialog", { name: "Delete Sales Outbound?" })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(window.openbot.agent.deleteBot).toHaveBeenCalledWith("sales-outbound"),
    );
    await waitFor(() => expect(sales).not.toBeInTheDocument());
  });

  it("shows Threads right below Agents and switches the sidebar between the two lists", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    const rail = within(screen.getByRole("navigation", { name: "Main navigation" }))
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(rail.slice(0, 2)).toEqual(["Agents", "Threads"]);
    // The agent list never shows a thread.
    expect(listRows("Bot list")).toEqual(["Chief", "Sales Outbound"]);
    expect(railButton("Threads")).toHaveAttribute("aria-controls", "bot-sidebar");
    expect(railButton("Threads")).toHaveAttribute("aria-expanded", "false");

    await fireEvent.click(railButton("Threads"));
    // Most recent first, with the last reply and its time; the most recent one opens.
    expect(listRows("Thread list")).toEqual(["Trip plan", "Supplier comparison"]);
    expect(screen.queryByRole("navigation", { name: "Bot list" })).not.toBeInTheDocument();
    expect(screen.getByText("Day one: Lisbon")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Trip plan" })).toBeInTheDocument();
    expect(railButton("Threads")).toHaveAttribute("aria-current", "page");
    expect(railButton("Threads")).toHaveAttribute("aria-expanded", "true");
    expect(railButton("Agents")).not.toHaveAttribute("aria-current");
    expect(railButton("Agents")).toHaveAttribute("aria-expanded", "false");

    // The same search filters the thread list.
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    await fireEvent.input(search, { target: { value: "supplier" } });
    expect(listRows("Thread list")).toEqual(["Supplier comparison"]);
    await fireEvent.click(screen.getByRole("button", { name: /Supplier comparison/ }));
    expect(screen.getByRole("heading", { name: "Supplier comparison" })).toBeInTheDocument();

    // Pressed again, Threads hides the sidebar, then shows it.
    await fireEvent.click(railButton("Threads"));
    expect(screen.queryByRole("complementary", { name: "Bot navigation" })).not.toBeInTheDocument();
    expect(railButton("Threads")).not.toHaveAttribute("aria-current");
    await fireEvent.click(railButton("Threads"));
    expect(screen.getByRole("navigation", { name: "Thread list" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search chats" })).toHaveValue("");

    // Agents goes back to the agent list and its last conversation.
    await fireEvent.click(railButton("Agents"));
    expect(listRows("Bot list")).toEqual(["Chief", "Sales Outbound"]);
    expect(screen.getByRole("heading", { name: "Chief" })).toBeInTheDocument();
    expect(railButton("Agents")).toHaveAttribute("aria-current", "page");
  });

  it("shows the thinking, replied and unread states on thread rows", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });

    emitAgentEvent?.({
      type: "turn-started",
      botId: "thread-old",
      threadId: "native-1",
      turnId: "turn-1",
    });
    const row = screen.getByRole("button", { name: /Supplier comparison/ });
    expect(await within(row).findByText("Thinking")).toBeInTheDocument();
    emitAgentEvent?.({
      type: "turn-completed",
      botId: "thread-old",
      threadId: "native-1",
      turnId: "turn-1",
      status: "completed",
    });
    expect(await within(row).findByText("1 new reply")).toBeInTheDocument();
    await fireEvent.click(row);
    expect(within(row).queryByText("1 new reply")).not.toBeInTheDocument();
  });

  it("opens an empty thread from + whose first message names it, and leaves the agents alone", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));

    await fireEvent.click(screen.getByRole("button", { name: "New thread or group" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "New thread" }));
    expect(window.openbot.agent.createThread).toHaveBeenCalledTimes(1);
    expect(window.openbot.agent.createBot).not.toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: "New thread" })).toBeInTheDocument();
    expect(listRows("Thread list")[0]).toBe("New thread");
    expect(screen.getByText(/Ask anything to start this thread/)).toBeInTheDocument();
    expect(screen.queryByText(/New thread is ready/)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("Message this thread")).toHaveAttribute(
        "contenteditable",
        "true",
      ),
    );
    // No agent settings: no avatar button, no agent picker.
    expect(screen.queryByRole("button", { name: "View agent settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "To:" })).not.toBeInTheDocument();

    // The model is changed before the first message, like an agent's.
    await fireEvent.click(screen.getByRole("button", { name: "Thread model: Luna" }));
    const picker = screen.getByRole("dialog", { name: "Choose thread model" });
    await fireEvent.click(within(picker).getByRole("tab", { name: /^Claude:/ }));
    await fireEvent.click(within(picker).getByRole("option", { name: "Claude Opus 5, default" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "thread-new",
        model: "claude-opus-5",
        reasoningEffort: "medium",
      }),
    );

    // The first message names it: the stored title arrives with bots-changed.
    emitAgentEvent?.({
      type: "bots-changed",
      bots: [
        ...BOTS,
        ...THREADS,
        {
          ...NEW_THREAD,
          name: "Compare three suppliers",
          titlePending: undefined,
          updatedAt: "2026-12-19T12:01:00.000Z",
        },
      ],
    });
    expect(await screen.findByRole("heading", { name: "Compare three suppliers" })).toBeVisible();
    expect(listRows("Thread list")).toEqual([
      "Compare three suppliers",
      "Trip plan",
      "Supplier comparison",
    ]);

    await fireEvent.click(railButton("Agents"));
    expect(listRows("Bot list")).toEqual(["Chief", "Sales Outbound"]);
  });

  it("renames a thread in place from its title and from the thread list", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });

    await fireEvent.click(screen.getByRole("button", { name: "Rename thread" }));
    const field = screen.getByRole("textbox", { name: "Thread title" });
    expect(field).toHaveValue("Trip plan");
    await fireEvent.input(field, { target: { value: "Lisbon trip" } });
    await fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "thread-recent",
        name: "Lisbon trip",
      }),
    );
    expect(await screen.findByRole("heading", { name: "Lisbon trip" })).toBeInTheDocument();

    // Escape leaves the title as it was.
    await fireEvent.click(screen.getByRole("button", { name: "Rename thread" }));
    const again = screen.getByRole("textbox", { name: "Thread title" });
    await fireEvent.input(again, { target: { value: "Discarded" } });
    await fireEvent.keyDown(again, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Lisbon trip" })).toBeInTheDocument();
    expect(window.openbot.agent.updateBot).toHaveBeenCalledTimes(1);

    // The row's menu renames the other thread in its header, without an agent settings panel.
    await fireEvent.contextMenu(screen.getByRole("button", { name: /Supplier comparison/ }), {
      clientX: 120,
      clientY: 90,
    });
    expect(screen.getByRole("menu", { name: "Thread actions" })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("menuitem", { name: "Rename thread" }));
    expect(await screen.findByRole("textbox", { name: "Thread title" })).toHaveValue(
      "Supplier comparison",
    );
    expect(screen.queryByRole("complementary", { name: "Agent settings" })).not.toBeInTheDocument();
  });

  it("deletes a thread only after confirmation", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });

    const row = screen.getByRole("button", { name: /Trip plan/ });
    await fireEvent.contextMenu(row, { clientX: 120, clientY: 90 });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Delete thread" }));
    const dialog = screen.getByRole("alertdialog", { name: "Delete Trip plan?" });
    expect(dialog).toHaveAccessibleDescription(/removes its conversation/);
    expect(dialog).not.toHaveTextContent(/agent/i);
    await fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(row).toBeInTheDocument();
    expect(window.openbot.agent.deleteThread).not.toHaveBeenCalled();

    await fireEvent.contextMenu(row, { clientX: 120, clientY: 90 });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Delete thread" }));
    await fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(window.openbot.agent.deleteThread).toHaveBeenCalledWith("thread-recent"),
    );
    expect(window.openbot.agent.deleteBot).not.toHaveBeenCalled();
    await waitFor(() => expect(row).not.toBeInTheDocument());
    // The next most recent thread opens in its place.
    expect(await screen.findByRole("heading", { name: "Supplier comparison" })).toBeVisible();
    expect(listRows("Thread list")).toEqual(["Supplier comparison"]);
  });

  it("opens the next thread when the backend announces the deletion before it returns", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    vi.mocked(window.openbot.agent.deleteThread).mockImplementation(async (botId) => {
      // The real backend emits bots-changed before the call resolves.
      emitAgentEvent?.({
        type: "bots-changed",
        bots: [...BOTS, ...THREADS.filter((thread) => thread.id !== botId)],
      });
      await Promise.resolve();
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });
    await waitFor(() =>
      expect(window.openbot.agent.readConversation).toHaveBeenCalledWith("thread-recent"),
    );
    vi.mocked(window.openbot.agent.readConversation).mockClear();
    vi.mocked(window.openbot.agent.listQueue).mockClear();

    await fireEvent.contextMenu(screen.getByRole("button", { name: /Trip plan/ }), {
      clientX: 120,
      clientY: 90,
    });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Delete thread" }));
    await fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(window.openbot.agent.deleteThread).toHaveBeenCalledWith("thread-recent"),
    );

    expect(await screen.findByRole("heading", { name: "Supplier comparison" })).toBeVisible();
    expect(listRows("Thread list")).toEqual(["Supplier comparison"]);
    expect(railButton("Threads")).toHaveAttribute("aria-current", "page");
    // The deleted thread is never read again: the backend would bring it back as an agent.
    await waitFor(() =>
      expect(window.openbot.agent.readConversation).toHaveBeenCalledWith("thread-old"),
    );
    expect(window.openbot.agent.readConversation).not.toHaveBeenCalledWith("thread-recent");
    expect(window.openbot.agent.listQueue).not.toHaveBeenCalledWith("thread-recent");
  });

  it("shows the agents again once the last thread is deleted", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, THREADS[1]]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });

    await fireEvent.contextMenu(screen.getByRole("button", { name: /Trip plan/ }), {
      clientX: 120,
      clientY: 90,
    });
    await fireEvent.click(screen.getByRole("menuitem", { name: "Delete thread" }));
    await fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    // The agent last open comes back with its own list, not beside "No threads yet".
    expect(await screen.findByRole("heading", { name: "Chief" })).toBeVisible();
    expect(listRows("Bot list")).toEqual(["Chief", "Sales Outbound"]);
    expect(screen.queryByText("No threads yet")).not.toBeInTheDocument();
    expect(railButton("Agents")).toHaveAttribute("aria-current", "page");
  });

  it("shows the list of what opens: an agent opened from a thread shows the agents", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
      botId,
      threadId: null,
      activeTurnId: null,
      revision: 1,
      messages:
        botId === "thread-recent"
          ? [
              {
                id: "thread-reply",
                author: "assistant",
                text: "Ask @Chief about the budget",
                createdAt: "2026-12-19T09:00:00.000Z",
                status: "completed",
              },
            ]
          : [],
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });

    await fireEvent.click(await screen.findByRole("button", { name: "Open agent Chief" }));
    expect(await screen.findByRole("heading", { name: "Chief" })).toBeVisible();
    expect(listRows("Bot list")).toEqual(["Chief", "Sales Outbound"]);
    expect(railButton("Agents")).toHaveAttribute("aria-current", "page");
    expect(railButton("Threads")).not.toHaveAttribute("aria-current");
  });

  it("does not turn a thread title mentioned in an agent message into an agent button", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
      botId,
      threadId: null,
      activeTurnId: null,
      revision: 1,
      messages:
        botId === "chief"
          ? [
              {
                id: "chief-reply",
                author: "assistant",
                text: "See @Trip plan and ask @Sales Outbound",
                createdAt: "2026-12-19T09:00:00.000Z",
                status: "completed",
              },
            ]
          : [],
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    expect(await screen.findByRole("button", { name: "Open agent Sales Outbound" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Open agent Trip plan" })).not.toBeInTheDocument();
    expect(screen.getByText(/@Trip plan/)).toBeInTheDocument();
  });

  it("names a thread's controls as the thread's, and keeps the agent's", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
      botId,
      threadId: null,
      activeTurnId: "turn-1",
      revision: 1,
      messages: [],
    }));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(await screen.findByRole("button", { name: "Stop agent" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Agent model:/ })).toBeInTheDocument();

    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });
    expect(await screen.findByRole("button", { name: "Stop thread" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop agent" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Thread model:/ })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Open computer" }));
    expect(screen.getByText("This thread can browse here while it works.")).toBeInTheDocument();
  });

  it("shows a failed New thread in the thread list when no thread is open", async () => {
    vi.mocked(window.openbot.agent.createThread).mockRejectedValueOnce(new Error("Disk is full"));
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    expect(screen.getByText("No threads yet")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "New thread or group" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "New thread" }));
    const list = screen.getByRole("navigation", { name: "Thread list" });
    expect(await within(list).findByRole("alert")).toHaveTextContent("Disk is full");
    // Never in the agent's conversation.
    await fireEvent.click(railButton("Agents"));
    expect(screen.queryByText("Disk is full")).not.toBeInTheDocument();
  });

  it("gives a thread a panel with Subagents and Context only, and a prompt of its own", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });

    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    const panel = screen.getByRole("complementary", { name: "Subagents" });
    expect(
      within(panel)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Subagents", "Context", "Routines"]);
    await fireEvent.click(within(panel).getByRole("tab", { name: "Context" }));
    expect(within(panel).getByText("Thread prompt")).toBeInTheDocument();
    expect(within(panel).getByText("Answer in bullet points")).toBeInTheDocument();
    expect(within(panel).queryByLabelText(/name|role/i)).not.toBeInTheDocument();
    await fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    await fireEvent.input(within(panel).getByLabelText("Edit thread prompt"), {
      target: { value: "Always answer in bullet points" },
    });
    await fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "thread-recent",
        description: "Always answer in bullet points",
      }),
    );

    // An agent has the same tabs.
    await fireEvent.click(railButton("Agents"));
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    const agentPanel = screen.getByRole("complementary", { name: "Subagents" });
    expect(
      within(agentPanel)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Subagents", "Context", "Routines"]);
  });

  describe("the agent of a thread", () => {
    const AGENTS: BotSummary[] = [
      ...BOTS,
      { ...NEW_AGENT, id: "agent-in-setup", name: "Half made" },
    ];
    /** A backend that keeps the threads' agent, as the real one does. */
    function useThreadAgentBackend(threads: BotSummary[] = THREADS): { bots: BotSummary[] } {
      const state = { bots: structuredClone([...AGENTS, ...threads]) };
      vi.mocked(window.openbot.agent.listBots).mockImplementation(async () =>
        structuredClone(state.bots),
      );
      vi.mocked(window.openbot.agent.setThreadAgent).mockImplementation(
        async ({ botId, agentId }) => {
          state.bots = state.bots.map((bot) =>
            bot.id === botId ? { ...bot, agentId: agentId ?? undefined } : bot,
          );
          emitAgentEvent?.({ type: "bots-changed", bots: structuredClone(state.bots) });
          return structuredClone(state.bots.find((bot) => bot.id === botId) as BotSummary);
        },
      );
      vi.mocked(window.openbot.agent.updateBot).mockImplementation(async (input) => {
        state.bots = state.bots.map((bot) =>
          bot.id === input.botId ? { ...bot, ...input, id: bot.id } : bot,
        );
        return structuredClone(state.bots.find((bot) => bot.id === input.botId) as BotSummary);
      });
      return state;
    }
    const following = (agentId: string) => [THREADS[0], { ...THREADS[1], agentId }];

    async function openThreads() {
      render(() => <App />);
      await screen.findByRole("heading", { name: "Chief" });
      await fireEvent.click(railButton("Threads"));
      await screen.findByRole("heading", { name: "Trip plan" });
    }
    async function choose(name: string) {
      await fireEvent.click(screen.getByRole("button", { name: /^Thread agent:/ }));
      const picker = screen.getByRole("dialog", { name: "Choose thread agent" });
      await fireEvent.click(within(picker).getByRole("option", { name }));
    }
    async function openContext() {
      await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
      const panel = screen.getByRole("complementary", { name: "Subagents" });
      await fireEvent.click(within(panel).getByRole("tab", { name: "Context" }));
      return within(panel).getByRole("region", { name: "Context" });
    }

    it("offers finished agents only, chooses one, changes it and removes it", async () => {
      useThreadAgentBackend();
      await openThreads();
      const row = screen.getByRole("button", { name: /Day one: Lisbon/ });
      expect(row.querySelector(".thread-mark")).not.toBeNull();

      const trigger = screen.getByRole("button", { name: "Thread agent: No agent" });
      expect(trigger).toHaveAttribute("title", "No agent. Applies from the next message");
      await fireEvent.click(trigger);
      const picker = screen.getByRole("dialog", { name: "Choose thread agent" });
      expect(
        within(picker)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["No agent", "Chief", "Sales Outbound"]);
      expect(within(picker).queryByRole("searchbox")).not.toBeInTheDocument();
      expect(within(picker).getByRole("option", { name: "No agent" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await fireEvent.click(within(picker).getByRole("option", { name: "Chief" }));
      expect(window.openbot.agent.setThreadAgent).toHaveBeenLastCalledWith({
        botId: "thread-recent",
        agentId: "chief",
      });
      const chosen = await screen.findByRole("button", { name: "Thread agent: Chief" });
      expect(chosen.querySelector(".bot-avatar-shape-cercle")).not.toBeNull();
      expect(chosen).toHaveAttribute("title", "Chief. Applies from the next message");
      // The thread keeps its title; its row shows the agent's avatar.
      expect(listRows("Thread list")).toEqual(["Trip plan", "Supplier comparison"]);
      expect(row.querySelector(".bot-avatar")).not.toBeNull();
      expect(row.querySelector(".thread-mark")).toBeNull();
      expect(within(row).getByText("Follows Chief")).toBeInTheDocument();

      await choose("Sales Outbound");
      expect(await screen.findByRole("button", { name: "Thread agent: Sales Outbound" })).toBe(
        chosen,
      );
      // The same choice again changes nothing.
      await choose("Sales Outbound");
      expect(window.openbot.agent.setThreadAgent).toHaveBeenCalledTimes(2);

      await choose("No agent");
      expect(window.openbot.agent.setThreadAgent).toHaveBeenLastCalledWith({
        botId: "thread-recent",
        agentId: null,
      });
      await screen.findByRole("button", { name: "Thread agent: No agent" });
      expect(row.querySelector(".thread-mark")).not.toBeNull();

      // An agent's own conversation has no such picker.
      await fireEvent.click(railButton("Agents"));
      expect(screen.queryByRole("button", { name: /^Thread agent:/ })).not.toBeInTheDocument();
    });

    it("works with the keyboard, and searches once there are more than eight agents", async () => {
      const state = useThreadAgentBackend();
      state.bots.push(
        ...Array.from({ length: 7 }, (_, index) => ({
          ...BOTS[1],
          id: `extra-${index}`,
          name: `Extra ${index}`,
          role: "Helper",
        })),
      );
      await openThreads();
      const trigger = screen.getByRole("button", { name: "Thread agent: No agent" });
      await fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const search = screen.getByRole("searchbox", { name: "Search agents" });
      await waitFor(() => expect(search).toHaveFocus());
      await fireEvent.keyDown(search, { key: "ArrowDown" });
      expect(screen.getByRole("option", { name: "No agent" })).toHaveFocus();
      await fireEvent.keyDown(document.activeElement as Element, { key: "End" });
      expect(screen.getByRole("option", { name: "Extra 6" })).toHaveFocus();
      await fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "Choose thread agent" })).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
      expect(window.openbot.agent.setThreadAgent).not.toHaveBeenCalled();

      await fireEvent.click(trigger);
      const again = screen.getByRole("searchbox", { name: "Search agents" });
      await fireEvent.input(again, { target: { value: "outbound" } });
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
        "Sales Outbound",
      ]);
      await fireEvent.keyDown(again, { key: "Enter" });
      expect(window.openbot.agent.setThreadAgent).toHaveBeenCalledWith({
        botId: "thread-recent",
        agentId: "sales-outbound",
      });
    });

    it("keeps the stored choice and shows why when a choice is refused", async () => {
      useThreadAgentBackend(following("chief"));
      vi.mocked(window.openbot.agent.setThreadAgent).mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'agent:set-thread-agent': Error: This agent is gone.",
        ),
      );
      await openThreads();
      await choose("Sales Outbound");
      expect(await screen.findByText("This agent is gone.")).toBeInTheDocument();
      expect(screen.getByText("Agent change failed")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Thread agent: Chief" })).toBeInTheDocument();
    });

    it("starts a thread with an agent from the threads +", async () => {
      useThreadAgentBackend();
      vi.mocked(window.openbot.agent.createThread).mockResolvedValue({
        ...NEW_THREAD,
        agentId: "chief",
      });
      await openThreads();
      const plus = screen.getByRole("button", { name: "New thread or group" });
      await fireEvent.click(plus);
      expect(
        within(screen.getByRole("menu", { name: "New" }))
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(["New thread", "New thread with an agent…", "New group"]);
      await fireEvent.click(screen.getByRole("menuitem", { name: "New thread with an agent…" }));
      const list = screen.getByRole("dialog", { name: "New thread with an agent" });
      expect(
        within(list)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["Chief", "Sales Outbound"]);
      await waitFor(() =>
        expect(within(list).getByRole("option", { name: "Chief" })).toHaveFocus(),
      );
      await fireEvent.click(within(list).getByRole("option", { name: "Chief" }));
      expect(window.openbot.agent.createThread).toHaveBeenCalledWith({ agentId: "chief" });
      expect(await screen.findByRole("heading", { name: "New thread" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Thread agent: Chief" })).toBeInTheDocument();
      expect(list).not.toBeInTheDocument();
    });

    it("disables starting with an agent while none is ready", async () => {
      vi.mocked(window.openbot.agent.listBots).mockResolvedValue([AGENTS[2], ...THREADS]);
      render(() => <App />);
      await waitFor(() => expect(listRows("Bot list")).toEqual(["Half made"]));
      await fireEvent.click(railButton("Threads"));
      await fireEvent.click(screen.getByRole("button", { name: "New thread or group" }));
      expect(screen.getByRole("menuitem", { name: "New thread with an agent…" })).toBeDisabled();
    });

    it("shows and edits the agent's prompt in Context, and keeps the thread's own", async () => {
      useThreadAgentBackend(following("chief"));
      await openThreads();
      const context = await openContext();
      expect(within(context).getByText("Chief's prompt")).toBeInTheDocument();
      expect(within(context).getByText("Coordinates work")).toBeInTheDocument();
      expect(within(context).getByRole("note")).toHaveTextContent(
        "This thread follows Chief. Editing here changes Chief everywhere.",
      );
      expect(within(context).getByRole("note")).toHaveTextContent(
        "This thread's own prompt is kept and returns when you remove the agent.",
      );
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.input(within(context).getByLabelText("Edit Chief's prompt"), {
        target: { value: "Be brief" },
      });
      await fireEvent.click(within(context).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
          botId: "chief",
          description: "Be brief",
        }),
      );
      expect(await within(context).findByText("Be brief")).toBeInTheDocument();

      await choose("No agent");
      expect(await within(context).findByText("Thread prompt")).toBeInTheDocument();
      expect(within(context).getByText("Answer in bullet points")).toBeInTheDocument();
      expect(within(context).queryByRole("note")).not.toBeInTheDocument();
    });

    it("drops a Context draft when the agent changes, and a save in progress stays its own", async () => {
      useThreadAgentBackend(following("chief"));
      await openThreads();
      const context = await openContext();
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.input(within(context).getByLabelText("Edit Chief's prompt"), {
        target: { value: "Draft for Chief" },
      });
      await choose("Sales Outbound");
      expect(await within(context).findByText("Sales Outbound's prompt")).toBeInTheDocument();
      expect(within(context).queryByRole("textbox")).not.toBeInTheDocument();
      expect(window.openbot.agent.updateBot).not.toHaveBeenCalled();

      // Saving one agent's prompt while moving to the next one's draft.
      let finish: ((bot: BotSummary) => void) | undefined;
      vi.mocked(window.openbot.agent.updateBot).mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve)),
      );
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.input(within(context).getByLabelText("Edit Sales Outbound's prompt"), {
        target: { value: "Sell more" },
      });
      await fireEvent.click(within(context).getByRole("button", { name: "Save" }));
      await choose("Chief");
      await within(context).findByText("Chief's prompt");
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.input(within(context).getByLabelText("Edit Chief's prompt"), {
        target: { value: "Second draft" },
      });
      finish?.({ ...BOTS[1], description: "Sell more" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(window.openbot.agent.updateBot).toHaveBeenCalledTimes(1);
      expect(window.openbot.agent.updateBot).toHaveBeenCalledWith({
        botId: "sales-outbound",
        description: "Sell more",
      });
      expect(within(context).getByLabelText("Edit Chief's prompt")).toHaveValue("Second draft");
      expect(within(context).getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("keeps a newer draft of the same agent when an older save ends", async () => {
      useThreadAgentBackend(following("chief"));
      await openThreads();
      const context = await openContext();
      let finish: ((bot: BotSummary) => void) | undefined;
      vi.mocked(window.openbot.agent.updateBot).mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve)),
      );
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.input(within(context).getByLabelText("Edit Chief's prompt"), {
        target: { value: "First" },
      });
      await fireEvent.click(within(context).getByRole("button", { name: "Save" }));
      await choose("Sales Outbound");
      await within(context).findByText("Sales Outbound's prompt");
      await choose("Chief");
      await within(context).findByText("Chief's prompt");
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.input(within(context).getByLabelText("Edit Chief's prompt"), {
        target: { value: "Second" },
      });
      finish?.({ ...BOTS[0], description: "First" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(within(context).getByLabelText("Edit Chief's prompt")).toHaveValue("Second");
      expect(within(context).getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("shows a failed save of the agent's prompt in the thread, not in the agent's conversation", async () => {
      useThreadAgentBackend(following("chief"));
      await openThreads();
      const context = await openContext();
      vi.mocked(window.openbot.agent.updateBot).mockRejectedValueOnce(new Error("Disk is full."));
      await fireEvent.click(within(context).getByRole("button", { name: "Edit" }));
      await fireEvent.click(within(context).getByRole("button", { name: "Save" }));
      expect(await within(context).findByRole("alert")).toHaveTextContent("Disk is full.");
      expect(await screen.findByText("Settings failed")).toBeInTheDocument();
      await fireEvent.click(railButton("Agents"));
      await screen.findByRole("heading", { name: "Chief" });
      expect(screen.queryByText("Settings failed")).not.toBeInTheDocument();
      expect(screen.queryByText("Disk is full.")).not.toBeInTheDocument();
    });

    it("remembers the agent of a running turn in a thread left and reopened", async () => {
      useThreadAgentBackend(following("chief"));
      vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
        botId,
        threadId: null,
        activeTurnId: botId === "thread-recent" ? "turn-1" : null,
        revision: 1,
        messages: [],
      }));
      await openThreads();
      const working = () => screen.findByRole("status", { name: "Trip plan is working" });
      expect((await working()).querySelector(".bot-avatar-shape-cercle")).not.toBeNull();
      await choose("Sales Outbound");
      await screen.findByRole("button", { name: "Thread agent: Sales Outbound" });
      // Another thread, then an agent, and back.
      await fireEvent.click(screen.getByRole("button", { name: /^Supplier comparison/ }));
      await screen.findByRole("heading", { name: "Supplier comparison" });
      await fireEvent.click(railButton("Agents"));
      await screen.findByRole("heading", { name: "Chief" });
      await fireEvent.click(railButton("Threads"));
      await fireEvent.click(await screen.findByRole("button", { name: /^Trip plan/ }));
      await screen.findByRole("heading", { name: "Trip plan" });
      const indicator = await working();
      expect(indicator.querySelector(".bot-avatar-shape-cercle")).not.toBeNull();
      expect(indicator.querySelector(".bot-avatar-shape-nuage")).toBeNull();
    });

    it("stays available during a turn, whose indicator keeps the agent it started with", async () => {
      useThreadAgentBackend(following("chief"));
      await openThreads();
      await screen.findByText(/Ask anything to start this thread/);
      emitAgentEvent?.({
        type: "turn-started",
        botId: "thread-recent",
        threadId: "native-1",
        turnId: "turn-1",
      });
      const indicator = await screen.findByRole("status", { name: "Trip plan is working" });
      expect(indicator.querySelector(".bot-avatar-shape-cercle")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Thread agent: Chief" })).toBeEnabled();
      await choose("Sales Outbound");
      await screen.findByRole("button", { name: "Thread agent: Sales Outbound" });
      expect(indicator.querySelector(".bot-avatar-shape-cercle")).not.toBeNull();
      emitAgentEvent?.({
        type: "turn-started",
        botId: "thread-recent",
        threadId: "native-1",
        turnId: "turn-2",
      });
      await waitFor(() =>
        expect(indicator.querySelector(".bot-avatar-shape-nuage")).not.toBeNull(),
      );
    });

    it("shows agent changes as discreet lines and follows a rename and a deletion", async () => {
      const state = useThreadAgentBackend(following("chief"));
      vi.mocked(window.openbot.agent.readConversation).mockImplementation(async (botId) => ({
        botId,
        threadId: null,
        activeTurnId: null,
        revision: 1,
        messages:
          botId === "thread-recent"
            ? [
                {
                  id: "agent-change-1",
                  author: "system",
                  source: "system",
                  text: "Now following Chief",
                  createdAt: "2026-12-19T09:00:00.000Z",
                  status: "completed",
                  itemType: "agentChanged",
                },
              ]
            : [],
      }));
      await openThreads();
      const note = await screen.findByText("Now following Chief");
      expect(note).toHaveClass("conversation-notice");

      const renamed = state.bots.map((bot) => (bot.id === "chief" ? { ...bot, name: "Lia" } : bot));
      emitAgentEvent?.({ type: "bots-changed", bots: structuredClone(renamed) });
      expect(await screen.findByRole("button", { name: "Thread agent: Lia" })).toBeInTheDocument();
      emitAgentEvent?.({
        type: "bots-changed",
        bots: structuredClone(renamed)
          .filter((bot) => bot.id !== "chief")
          .map((bot) => (bot.id === "thread-recent" ? { ...bot, agentId: undefined } : bot)),
      });
      await screen.findByRole("button", { name: "Thread agent: No agent" });
      expect(screen.getByRole("heading", { name: "Trip plan" })).toBeInTheDocument();
    });
  });

  it("shows a thread's routines in its tab and warns before deleting it", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    const routine = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Daily news",
      botId: "thread-recent",
      text: "Summarize",
      schedule: null,
      requiresApproval: false,
      emailResult: false,
      endsAt: null,
      version: 1,
      checkedAt: 0,
      webhookKey: null,
      createdAt: "2026-12-14T12:00:00.000Z",
      updatedAt: "2026-12-14T12:00:00.000Z",
    };
    const board = {
      routines: [routine],
      occurrences: [],
      webhook: { origin: null, error: null },
      started: true,
      revision: 0,
    };
    Object.assign(window.openbot, { routines: { board: vi.fn().mockResolvedValue(board) } });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });
    await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
    const panel = screen.getByRole("complementary", { name: "Subagents" });
    await fireEvent.click(await within(panel).findByRole("tab", { name: "Routines (1)" }));
    expect(within(panel).getByText(/Fixed requests this thread receives/)).toBeInTheDocument();
    expect(within(panel).getByText("Daily news")).toBeInTheDocument();
    await fireEvent.click(within(panel).getByRole("button", { name: "New routine" }));
    expect(within(panel).getByLabelText("Thread")).toHaveValue("Trip plan");

    const askToDelete = async (name: RegExp) => {
      const list = screen.getByRole("navigation", { name: "Thread list" });
      await fireEvent.contextMenu(within(list).getByRole("button", { name }));
      await fireEvent.click(screen.getByRole("menuitem", { name: "Delete thread" }));
      return screen.getByRole("alertdialog");
    };
    const dialog = await askToDelete(/Trip plan/);
    expect(dialog).toHaveTextContent(
      "Its routine stops; you can point it to another agent or thread in Routines.",
    );
    await fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(window.openbot.agent.deleteThread).not.toHaveBeenCalled();
    expect(await askToDelete(/Supplier comparison/)).not.toHaveTextContent("routine");
  });

  it("turns a thread into an agent from its menu and opens it in Agents", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    // The list may arrive before the call returns.
    const convert = vi.mocked(window.openbot.agent.convertThread).getMockImplementation();
    vi.mocked(window.openbot.agent.convertThread).mockImplementation(async (input) => {
      const agent = (await convert?.(input)) as BotSummary;
      const others = THREADS.filter((bot) => bot.id !== input.botId);
      emitAgentEvent?.({ type: "bots-changed", bots: [...BOTS, agent, ...others] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return agent;
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(screen.queryByRole("button", { name: "Turn into agent…" })).not.toBeInTheDocument();
    await fireEvent.click(railButton("Threads"));
    await screen.findByRole("heading", { name: "Trip plan" });
    await fireEvent.click(screen.getByRole("button", { name: "Turn into agent…" }));
    expect(screen.getByLabelText("Agent name")).toHaveValue("Trip plan");
    expect(screen.getByLabelText("Agent prompt")).toHaveValue("Answer in bullet points");
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(window.openbot.agent.convertThread).not.toHaveBeenCalled();

    await fireEvent.contextMenu(screen.getByRole("button", { name: /Supplier comparison/ }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Turn into agent…" }));
    const dialog = screen.getByRole("dialog", { name: "Turn into agent" });
    await fireEvent.input(within(dialog).getByLabelText("Agent name"), {
      target: { value: "Nina" },
    });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Turn into agent" }));
    expect(await screen.findByRole("heading", { name: "Nina" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Turn into agent" })).not.toBeInTheDocument();
    expect(listRows("Bot list").filter((name) => name === "Nina")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "View agent settings" })).toBeInTheDocument();
    await fireEvent.click(railButton("Threads"));
    expect(listRows("Thread list")).toEqual(["Trip plan"]);
  });

  it("offers threads apart in Routines, and never as an agent in Workflows or the new-agent picker", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    Object.assign(window.openbot, {
      routines: {
        board: vi.fn().mockResolvedValue({
          routines: [],
          occurrences: [],
          webhook: { origin: null, error: null },
          started: true,
          revision: 0,
        }),
      },
      workflows: {
        board: vi.fn().mockResolvedValue({ workflows: [], runs: [] }),
        session: vi.fn(),
      },
    });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    const optionNames = (select: HTMLElement) =>
      Array.from(select.querySelectorAll("option")).map((option) => option.textContent);

    await fireEvent.click(railButton("Routines"));
    const routines = await screen.findByRole("dialog", { name: "Routines" });
    await fireEvent.click(await within(routines).findByRole("button", { name: "New routine" }));
    const routineForm = within(routines).getByRole("form", { name: "New routine" });
    const routineAgents = optionNames(within(routineForm).getByLabelText("Agent or thread"));
    expect(routineAgents).toEqual([
      "Choose an agent or thread",
      "Chief",
      "Sales Outbound",
      "Trip plan",
      "Supplier comparison",
    ]);
    const threadGroup = routineForm.querySelector<HTMLElement>('optgroup[label="Threads"]');
    expect(threadGroup && optionNames(threadGroup)).toEqual(["Trip plan", "Supplier comparison"]);

    await fireEvent.click(railButton("Workflows"));
    const workflows = await screen.findByRole("dialog", { name: "Workflows" });
    await fireEvent.click(await within(workflows).findByRole("button", { name: "New workflow" }));
    const workflowForm = within(workflows).getByRole("form", { name: "New workflow" });
    const workflowAgents = optionNames(within(workflowForm).getByLabelText("Agent"));
    expect(workflowAgents).toEqual(expect.arrayContaining(["Chief", "Sales Outbound"]));
    expect(workflowAgents).not.toContain("Trip plan");
    expect(workflowAgents).not.toContain("Supplier comparison");

    await fireEvent.click(railButton("Agents"));
    await fireEvent.click(screen.getByRole("button", { name: "New agent" }));
    const picker = screen.getByRole("listbox");
    expect(
      within(picker)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Create new agent", "Chief", "Sales Outbound"]);
  });

  it("creates a group from the Threads +, lists it with its own mark, and keeps it out of agent pickers and mentions", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    Object.assign(window.openbot, {
      routines: {
        board: vi.fn().mockResolvedValue({
          routines: [],
          occurrences: [],
          webhook: { origin: null, error: null },
          started: true,
          revision: 0,
        }),
      },
      workflows: {
        board: vi.fn().mockResolvedValue({ workflows: [], runs: [] }),
        session: vi.fn(),
      },
    });
    const backend = useGroupsBackend();
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));

    await fireEvent.click(screen.getByRole("button", { name: "New thread or group" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "New group" }));
    expect(backend.api.create).toHaveBeenCalledTimes(1);
    expect(window.openbot.agent.createThread).not.toHaveBeenCalled();
    const pane = await screen.findByRole("region", { name: "Group" });
    expect(within(pane).getByRole("heading", { name: "New group" })).toBeInTheDocument();
    expect(within(pane).getByText(/No participants yet/)).toBeInTheDocument();

    // Mixed with the threads, most recent first, with its own mark, preview and state.
    await waitFor(() =>
      expect(listRows("Thread list")).toEqual(["New group", "Trip plan", "Supplier comparison"]),
    );
    const row = screen.getByRole("button", { name: /New group/ });
    expect(row.querySelector(".group-mark")).not.toBeNull();
    expect(within(row).getByText("No messages yet")).toBeInTheDocument();
    expect(within(row).getByText("Not started")).toBeInTheDocument();

    // Never an agent: not in the agent list, the agent picker or the mentions.
    await fireEvent.click(railButton("Agents"));
    expect(listRows("Bot list")).not.toContain("New group");
    await waitForComposerReady();
    const editor = screen.getByLabelText("Message Chief");
    editor.textContent = "@";
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    await fireEvent.input(editor);
    const mentions = await screen.findByRole("listbox", { name: "Tag an agent" });
    const mentionNames = Array.from(mentions.querySelectorAll('[role="option"]')).map(
      (option) => option.textContent ?? "",
    );
    expect(mentionNames.some((name) => name.includes("New group"))).toBe(false);
    expect(mentionNames.some((name) => name.includes("Sales Outbound"))).toBe(true);
    await fireEvent.click(screen.getByRole("button", { name: "New agent" }));
    expect(
      within(screen.getByRole("listbox", { name: "" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Create new agent", "Chief", "Sales Outbound"]);

    // Nor a recipient of a routine or a workflow step.
    const optionNames = (select: HTMLElement) =>
      Array.from(select.querySelectorAll("option")).map((option) => option.textContent ?? "");
    await fireEvent.click(railButton("Routines"));
    const routines = await screen.findByRole("dialog", { name: "Routines" });
    await fireEvent.click(await within(routines).findByRole("button", { name: "New routine" }));
    const routineForm = within(routines).getByRole("form", { name: "New routine" });
    expect(optionNames(within(routineForm).getByLabelText("Agent or thread"))).not.toContain(
      "New group",
    );
    await fireEvent.click(railButton("Workflows"));
    const workflows = await screen.findByRole("dialog", { name: "Workflows" });
    await fireEvent.click(await within(workflows).findByRole("button", { name: "New workflow" }));
    const workflowForm = within(workflows).getByRole("form", { name: "New workflow" });
    const stepAgents = optionNames(within(workflowForm).getByLabelText("Agent"));
    expect(stepAgents).toEqual(expect.arrayContaining(["Chief"]));
    expect(stepAgents).not.toContain("New group");
  });

  it("adds an agent's conversation to a group, reviews it instead of duplicating, and previews without calling a model", async () => {
    const backend = useGroupsBackend();
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });

    await fireEvent.click(screen.getByRole("button", { name: "Add to group…" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Chief to a group" });
    expect(within(dialog).getByRole("radio", { name: /This conversation/ })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "New group" })).toBeChecked();
    // A new group starts with the chat's title.
    expect(within(dialog).getByLabelText("Group title")).toHaveValue("Chief");
    await fireEvent.input(within(dialog).getByLabelText("Group title"), {
      target: { value: "Pilot" },
    });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Add to group" }));
    expect(backend.api.invite).toHaveBeenCalledWith({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "chief" },
    });
    const pane = await screen.findByRole("region", { name: "Group" });
    expect(within(pane).getByRole("heading", { name: "Pilot" })).toBeInTheDocument();
    const review = await within(pane).findByRole("region", { name: "Participant review" });
    expect(within(review).getByText("Plan a pilot for 40 customers.")).toBeInTheDocument();
    expect(within(review).getByText("Pilot plan: 4 weeks.")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Thread list" })).toBeInTheDocument();

    // From the agent list: the same origin again opens its review, never a second participant.
    await fireEvent.click(railButton("Agents"));
    await fireEvent.contextMenu(screen.getByRole("button", { name: /Chief/ }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Add to group…" }));
    const again = await screen.findByRole("dialog", { name: "Add Chief to a group" });
    expect(within(again).getByRole("radio", { name: /The agent/ })).toBeChecked();
    await fireEvent.click(within(again).getByRole("radio", { name: /This conversation/ }));
    await fireEvent.click(within(again).getByRole("radio", { name: "Pilot" }));
    await fireEvent.click(within(again).getByRole("button", { name: "Add to group" }));
    const reopened = await screen.findByRole("region", { name: "Group" });
    expect(
      await within(reopened).findByRole("region", { name: "Participant review" }),
    ).toBeInTheDocument();
    expect(backend.groups[0]?.participations).toHaveLength(1);

    // An agent on an ACP provider is unavailable as a voice, with another model to pick.
    await fireEvent.change(within(reopened).getByLabelText("Add participant"), {
      target: { value: "agent|sales-outbound" },
    });
    await fireEvent.click(within(reopened).getByRole("button", { name: "Add" }));
    await within(reopened).findByRole("region", { name: "Before you start" });
    await waitFor(() => {
      const current = within(reopened).getByRole("region", { name: "Before you start" });
      expect(
        within(current).getByText(/This provider can't be limited to read-only tools yet/),
      ).toBeInTheDocument();
      expect(within(current).getByLabelText("Model for Sales Outbound")).toBeInTheDocument();
      expect(
        within(current).getByRole("listitem", { name: "Preview of Chief · conversation" }),
      ).toHaveTextContent("Pilot plan: 4 weeks.");
    });
    // Start is offered once a voice is available; nothing has called a model yet.
    expect(
      within(within(reopened).getByRole("region", { name: "Before you start" })).getByRole(
        "button",
        { name: "Start" },
      ),
    ).toBeEnabled();
    expect(backend.api.start).not.toHaveBeenCalled();
    expect(window.openbot.agent.sendMessage).not.toHaveBeenCalled();
  });

  it("makes a group from a thread, by its row or its header, with its title and its excerpt to review", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    const backend = useGroupsBackend();
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));

    const list = screen.getByRole("navigation", { name: "Thread list" });
    await fireEvent.contextMenu(within(list).getByRole("button", { name: /Trip plan/ }));
    const menu = screen.getByRole("menu", { name: "Thread actions" });
    await fireEvent.click(within(menu).getByRole("menuitem", { name: "Add to group…" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Trip plan to a group" });
    // A thread has no agent of its own to bring.
    expect(within(dialog).queryByRole("radio", { name: /The agent/ })).toBeNull();
    expect(within(dialog).getByLabelText("Group title")).toHaveValue("Trip plan");
    await fireEvent.click(within(dialog).getByRole("button", { name: "Add to group" }));
    expect(backend.api.invite).toHaveBeenCalledWith({
      target: { newGroupTitle: "Trip plan" },
      origin: { kind: "conversation", id: "thread-recent" },
    });
    const pane = await screen.findByRole("region", { name: "Group" });
    const review = await within(pane).findByRole("region", { name: "Participant review" });
    expect(within(review).getByRole("heading", { name: "Review Trip plan" })).toBeInTheDocument();
    expect(within(review).getByText("Pilot plan: 4 weeks.")).toBeInTheDocument();
    const participants = within(pane).getByRole("region", { name: "Participants" });
    expect(within(participants).getByText("Thread")).toBeInTheDocument();
    expect(participants.querySelector(".thread-mark")).not.toBeNull();
    // The thread is still there, next to the group made from it.
    expect(listRows("Thread list")).toEqual(["Trip plan", "Trip plan", "Supplier comparison"]);

    // The group's own picker offers the other threads.
    const add = within(pane).getByLabelText("Add participant");
    expect(within(add).getByRole("option", { name: "Supplier comparison" })).toBeInTheDocument();
    await fireEvent.change(add, { target: { value: "conversation|thread-old" } });
    await fireEvent.click(within(pane).getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(backend.api.invite).toHaveBeenLastCalledWith({
        target: { groupId: "group-1" },
        origin: { kind: "conversation", id: "thread-old" },
      }),
    );

    // From the open thread's header too.
    await fireEvent.click(within(list).getByRole("button", { name: /Supplier comparison/ }));
    await fireEvent.click(await screen.findByRole("button", { name: "Add to group…" }));
    expect(
      await screen.findByRole("dialog", { name: "Add Supplier comparison to a group" }),
    ).toBeInTheDocument();
  });

  it("filters the Threads list with the search, and shows everything again for what was just opened", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    const backend = useGroupsBackend();
    await backend.api.create("Trip group");
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    expect(screen.queryByRole("group", { name: "Show in Threads" })).toBeNull();
    await fireEvent.click(railButton("Threads"));
    const filter = await screen.findByRole("group", { name: "Show in Threads" });
    const pick = (name: string) => fireEvent.click(within(filter).getByRole("button", { name }));
    expect(within(filter).getByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() =>
      expect(listRows("Thread list")).toEqual(["Trip group", "Trip plan", "Supplier comparison"]),
    );
    await pick("Groups");
    expect(listRows("Thread list")).toEqual(["Trip group"]);
    await pick("Threads");
    expect(listRows("Thread list")).toEqual(["Trip plan", "Supplier comparison"]);
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    await fireEvent.input(search, { target: { value: "trip" } });
    expect(listRows("Thread list")).toEqual(["Trip plan"]);
    await fireEvent.input(search, { target: { value: "" } });

    // A group created while only threads show: the list shows it.
    await fireEvent.click(screen.getByRole("button", { name: "New thread or group" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "New group" }));
    await waitFor(() => expect(listRows("Thread list")).toContain("New group"));
    expect(within(filter).getByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Opening one of what is shown keeps the filter.
    await pick("Groups");
    await fireEvent.click(screen.getByRole("button", { name: /Trip group/ }));
    expect(listRows("Thread list")).toHaveLength(2);
    expect(within(filter).getByRole("button", { name: "Groups" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("hides the thread's conversation and composer while a group is open, and says when groups were set aside", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    const backend = useGroupsBackend();
    backend.api.status.mockResolvedValue({ notice: GROUPS_QUARANTINE_NOTICE });
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    expect(await screen.findByText(GROUPS_QUARANTINE_NOTICE)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /^Message / })).toBeInTheDocument(),
    );
    const threadComposer = screen.getByRole("textbox", { name: /^Message / });
    const threadName = threadComposer.getAttribute("aria-label");

    await fireEvent.click(screen.getByRole("button", { name: "New thread or group" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "New group" }));
    await screen.findByRole("region", { name: "Group" });
    // Only the group's own composer can be reached; the thread's stays mounted, hidden and inert.
    expect(screen.queryByRole("textbox", { name: threadName ?? "" })).toBeNull();
    expect(screen.getAllByRole("textbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      "Message the group",
    ]);
    const hidden = threadComposer.closest("main");
    expect(hidden).toHaveAttribute("hidden");
    expect(hidden).toHaveAttribute("inert");
  });

  it("follows a participant's new name in the open group, which keeps its place in the list", async () => {
    vi.mocked(window.openbot.agent.listBots).mockResolvedValue([...BOTS, ...THREADS]);
    const backend = useGroupsBackend();
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "Add to group…" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Chief to a group" });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Add to group" }));
    await screen.findByRole("button", { name: "Review Chief · conversation" });
    const rows = listRows("Thread list");
    const identity = backend.groups[0]?.participations[0]?.identity;
    if (identity) identity.label = "Boss · conversation";
    const [listener] = vi.mocked(backend.api.onOriginsChanged).mock.calls[0] as unknown as [
      (change: { groupIds: string[] }) => void,
    ];
    listener({ groupIds: ["group-1"] });
    expect(
      await screen.findByRole("button", { name: "Review Boss · conversation" }),
    ).toBeInTheDocument();
    expect(listRows("Thread list")).toEqual(rows);
  });

  it("starts a round and shows who speaks, from where, what they quote, the usage and the pause", async () => {
    const backend = useGroupsBackend();
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(screen.getByRole("button", { name: "Add to group…" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Chief to a group" });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Add to group" }));
    const pane = await screen.findByRole("region", { name: "Group" });
    const start = await within(pane).findByRole("button", { name: "Start" });
    await waitFor(() => expect(start).toBeEnabled());
    await fireEvent.click(start);
    expect(backend.api.start).toHaveBeenCalledWith({
      groupId: "group-1",
      startKey: expect.any(String),
    });
    const conversation = await within(pane).findByRole("region", { name: "Group conversation" });
    expect(within(conversation).getByText("Pilot plan holds: 4 weeks.")).toBeInTheDocument();
    expect(within(conversation).getByText("Support can take 10 a week.")).toBeInTheDocument();
    expect(
      within(conversation).getAllByText("Chief · Chief of staff, conversation").length,
    ).toBeGreaterThan(0);
    expect(
      within(conversation).getByText(/Replying to Chief: “Pilot plan holds/),
    ).toBeInTheDocument();
    expect(within(conversation).getByText("Used: web_search weather friday")).toBeInTheDocument();
    expect(
      within(pane).getByText("Chief · Chief of staff, conversation is answering…"),
    ).toBeInTheDocument();
    expect(
      within(pane).getByText(/This round: 2 replies · 2,400 tokens · cost unknown/),
    ).toBeInTheDocument();

    // After Start the participants and the preview fold away; the person can unfold them.
    expect(within(pane).queryByRole("region", { name: "Before you start" })).toBeNull();
    expect(within(pane).queryByRole("region", { name: "Participants" })).toBeNull();
    const fold = within(pane).getByRole("button", { name: "Participants (1)" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(fold);
    expect(within(pane).getByRole("region", { name: "Before you start" })).toBeInTheDocument();
    const unfold = within(pane).getByRole("button", { name: "Hide participants" });
    expect(unfold).toHaveAttribute("aria-expanded", "true");
    await fireEvent.click(unfold);
    expect(within(pane).queryByRole("region", { name: "Before you start" })).toBeNull();

    await fireEvent.click(within(pane).getByRole("button", { name: "Pause" }));
    expect(backend.api.pause).toHaveBeenCalledWith("group-1");
    expect(await within(pane).findByRole("button", { name: "Resume" })).toBeInTheDocument();
    expect(within(pane).getByText("Paused")).toBeInTheDocument();
    expect(window.openbot.agent.interrupt).not.toHaveBeenCalled();
  });

  it("lists an idle group that already had rounds as Idle, and shows Bastion's notices and why a voice didn't respond", async () => {
    const backend = useGroupsBackend();
    const created = await backend.api.create("Pilot");
    const group = backend.groups.find((item) => item.id === created.id) as Group;
    group.rounds.push({
      id: "r-1",
      seq: 1,
      question: "",
      questionUtteranceId: null,
      startKey: "k",
      generation: 0,
      eligibleParticipationIds: [],
      mentionOnly: false,
      questionVersion: 1,
      maxUtterances: 3,
      state: "completed",
      callId: null,
      failedCallId: null,
      usage: {
        utterances: 1,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        unreportedCalls: 1,
      },
      stopReason: "budget",
      createdAt: group.createdAt,
      endedAt: group.createdAt,
    });
    const base = {
      quoteUtteranceId: null,
      roundId: "r-1",
      generation: 0,
      excerptIds: [],
      toolsUsed: [],
      mentions: [],
      nextParticipationId: null,
      createdAt: group.createdAt,
    };
    group.utterances.push(
      {
        ...base,
        id: "call-1",
        seq: 1,
        author: { kind: "participant", participationId: "p-1", name: "Chief" },
        text: "",
        state: "no-response",
        callId: "call-1",
        error: "took too long",
      },
      {
        ...base,
        id: "notice-1",
        seq: 2,
        author: { kind: "system" },
        text: "No one you mentioned can speak right now.",
        state: "published",
        callId: null,
        error: null,
      },
    );
    render(() => <App />);
    await screen.findByRole("heading", { name: "Chief" });
    await fireEvent.click(railButton("Threads"));
    const row = await screen.findByRole("button", { name: /Pilot/ });
    expect(within(row).getByText("Idle")).toBeInTheDocument();
    expect(within(row).queryByText("Not started")).toBeNull();
    await fireEvent.click(row);
    const pane = await screen.findByRole("region", { name: "Group" });
    const conversation = await within(pane).findByRole("region", { name: "Group conversation" });
    expect(within(conversation).getByText("Didn't respond: took too long")).toBeInTheDocument();
    expect(
      within(conversation).getByText("No one you mentioned can speak right now."),
    ).toBeInTheDocument();
    expect(within(pane).getByText("Idle")).toBeInTheDocument();
  });
});

function attachment(id: string, name: string, kind: "image" | "pdf") {
  return {
    id,
    name,
    size: 2048,
    kind: kind === "image" ? ("image" as const) : ("file" as const),
    mimeType: kind === "image" ? "image/png" : "application/pdf",
    previewKind: kind,
    previewUrl: `openbot-attachment://file/${id}`,
  };
}

const COPILOT_MODELS = [
  {
    id: "copilot:auto" as const,
    name: "Auto",
    description: "GitHub Copilot picks the model for each request.",
    defaultReasoningEffort: "medium" as const,
    supportedReasoningEfforts: ["medium" as const],
  },
  {
    id: "copilot:gpt-5.4" as const,
    name: "GPT-5.4",
    description: "GitHub Copilot model · 1× premium requests.",
    defaultReasoningEffort: "medium" as const,
    supportedReasoningEfforts: ["low" as const, "medium" as const, "high" as const],
    billingMultiplier: 1,
  },
  {
    id: "copilot:gpt-4.1" as const,
    name: "GPT-4.1",
    description: "GitHub Copilot model included in your plan.",
    defaultReasoningEffort: "medium" as const,
    supportedReasoningEfforts: ["medium" as const],
    billingMultiplier: 0,
  },
];

function copilotStatus(): AgentStatus {
  return {
    phase: "ready",
    cliVersion: "1.0.112",
    auth: { kind: "copilot", login: "octocat", host: "https://github.com" },
    providers: [
      { id: "codex", state: "available", version: "0.144.1", message: null },
      { id: "claude", state: "available", version: "2.1.231", message: null },
      {
        id: "copilot",
        state: "available",
        version: "1.0.112",
        message: null,
        email: null,
        account: "@octocat",
      },
    ],
    capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
    message: null,
    fullAccess: true,
  };
}

/** An in-memory groups backend: groups are never bots, and nothing here calls a model. */
function useGroupsBackend() {
  const groups: Group[] = [];
  let next = 0;
  const stamp = () => new Date(Date.UTC(2026, 11, 19, 13, 0, next++)).toISOString();
  const find = (groupId: string) => groups.find((group) => group.id === groupId) as Group;
  const bump = (group: Group) => {
    group.revision += 1;
    group.updatedAt = stamp();
  };
  const create = async (title?: string | null): Promise<Group> => {
    const at = stamp();
    const group: Group = {
      id: `group-${groups.length + 1}`,
      title: title || "New group",
      state: "idle",
      nextSeq: 1,
      revision: 1,
      generation: 0,
      createdAt: at,
      updatedAt: at,
      participations: [],
      excerpts: [],
      utterances: [],
      rounds: [],
      actions: [],
      calls: [],
    };
    groups.push(group);
    return structuredClone(group);
  };
  const api = {
    list: vi.fn(async () => groups.map(summarizeGroup)),
    get: vi.fn(async (groupId: string) => structuredClone(find(groupId))),
    create: vi.fn(create),
    rename: vi.fn(async (groupId: string, title: string) => {
      const group = find(groupId);
      group.title = title;
      bump(group);
      return structuredClone(group);
    }),
    remove: vi.fn(async (groupId: string) => {
      groups.splice(groups.indexOf(find(groupId)), 1);
      return groups.map(summarizeGroup);
    }),
    invite: vi.fn(async (input: InviteInput) => {
      const group =
        "groupId" in input.target
          ? find(input.target.groupId)
          : find((await create(input.target.newGroupTitle)).id);
      const key = `${group.id}:${input.origin.kind}:${input.origin.id}`;
      const existing = group.participations.find((item) => item.inviteKey === key);
      if (existing) {
        return { group: structuredClone(group), participationId: existing.id, review: true };
      }
      const bot = ([...BOTS, ...THREADS].find((item) => item.id === input.origin.id) ??
        BOTS[0]) as BotSummary;
      const id = `p-${group.participations.length + 1}`;
      const at = stamp();
      const conversation = input.origin.kind === "conversation";
      const thread = bot.kind === "thread";
      const excerptId = conversation ? `e-${id}` : null;
      group.participations.push({
        id,
        origin: input.origin,
        botId: bot.id,
        inviteKey: key,
        identity: {
          name: bot.name,
          label: conversation && !thread ? `${bot.name} · conversation` : bot.name,
          byline: null,
          mark: thread ? "thread" : "agent",
          role: bot.role,
          description: bot.description,
          avatarShape: bot.avatarShape,
          avatarColor: bot.avatarColor,
          model: bot.model,
          provider: bot.id === "sales-outbound" ? "gemini" : "codex",
        },
        modelOverride: null,
        excerptId,
        createdAt: at,
        updatedAt: at,
        removedAt: null,
      });
      if (excerptId) {
        group.excerpts.push({
          id: excerptId,
          participationId: id,
          version: 1,
          prev: null,
          source: {
            origin: input.origin,
            threadId: null,
            cutoffTurnId: "t",
          },
          fingerprint: "t",
          originState: "completed",
          selection: { exchanges: 1, includeQuestion: true },
          availableExchanges: 1,
          entries: [
            {
              id: "q",
              turnId: "t",
              author: "question",
              text: "Plan a pilot for 40 customers.",
              createdAt: at,
            },
            {
              id: "a",
              turnId: "t",
              author: "reply",
              text: "Pilot plan: 4 weeks.",
              createdAt: at,
            },
          ],
          text: "Question: Plan a pilot for 40 customers.\n\nChief: Pilot plan: 4 weeks.",
          createdAt: at,
        });
      }
      bump(group);
      return { group: structuredClone(group), participationId: id, review: false };
    }),
    setExcerpt: vi.fn(),
    reviewOrigin: vi.fn(),
    acceptOrigin: vi.fn(),
    setParticipantModel: vi.fn(),
    removeParticipant: vi.fn(),
    preview: vi.fn(async (groupId: string): Promise<GroupPreview> => {
      const group = find(groupId);
      const name = (item: Group["participations"][number]) => item.identity.label;
      return {
        groupId,
        revision: group.revision,
        participants: group.participations.map((item) => {
          const acp = item.identity.provider === "gemini";
          return {
            participationId: item.id,
            origin: item.origin,
            originState: "completed" as const,
            botId: item.botId,
            identity: item.identity,
            excerpt: group.excerpts.find((excerpt) => excerpt.id === item.excerptId) ?? null,
            hasNews: false,
            revokedUrls: [],
            sees: {
              members: group.participations.map(name),
              groupHistory: 0,
              sharedExcerpts: [],
            },
            provider: item.identity.provider,
            model: item.identity.model,
            modelOverridden: false,
            available: !acp,
            unavailableReason: acp ? "This provider can't be limited to read-only tools yet" : null,
          };
        }),
      };
    }),
    status: vi.fn(async () => ({ notice: null as string | null })),
    start: vi.fn(async (input: StartRoundInput) => {
      const group = find(input.groupId);
      const [conversation] = group.participations;
      const at = stamp();
      const utterance = (id: string, seq: number, text: string, extra: Partial<Utterance> = {}) =>
        ({
          id,
          seq,
          author: {
            kind: "participant",
            participationId: conversation?.id ?? "p-1",
            name: "Chief",
          },
          text,
          quoteUtteranceId: null,
          roundId: "r-1",
          generation: 0,
          excerptIds: [],
          toolsUsed: [],
          state: "published",
          callId: id,
          mentions: [],
          nextParticipationId: null,
          error: null,
          createdAt: at,
          ...extra,
        }) satisfies Utterance;
      group.utterances.push(
        utterance("call-1", 1, "Pilot plan holds: 4 weeks."),
        utterance("call-2", 2, "Support can take 10 a week.", {
          quoteUtteranceId: "call-1",
          toolsUsed: ["web_search weather friday"],
        }),
      );
      group.calls.push({
        id: "call-3",
        roundId: "r-1",
        participationId: group.participations.at(-1)?.id ?? "p-1",
        generation: 0,
        questionVersion: 1,
        state: "running",
        quoteUtteranceId: null,
        nextParticipationId: null,
        error: null,
        usage: { inputTokens: null, outputTokens: null, costUsd: null },
        startedAt: at,
        endedAt: null,
      });
      group.rounds.push({
        id: "r-1",
        seq: 1,
        question: "",
        questionUtteranceId: null,
        startKey: input.startKey,
        generation: 0,
        eligibleParticipationIds: group.participations.map((item) => item.id),
        mentionOnly: false,
        questionVersion: 1,
        maxUtterances: 3,
        state: "running",
        callId: "call-3",
        failedCallId: null,
        usage: {
          utterances: 2,
          inputTokens: 2_200,
          outputTokens: 200,
          costUsd: null,
          unreportedCalls: 0,
        },
        stopReason: null,
        createdAt: at,
        endedAt: null,
      });
      group.nextSeq = 3;
      group.state = "running";
      bump(group);
      return structuredClone(group);
    }),
    say: vi.fn(),
    pause: vi.fn(async (groupId: string) => {
      const group = find(groupId);
      const round = group.rounds.at(-1) as Group["rounds"][number];
      round.state = "paused";
      round.callId = null;
      group.state = "paused";
      bump(group);
      return structuredClone(group);
    }),
    resume: vi.fn(),
    skip: vi.fn(),
    retry: vi.fn(),
    onChanged: vi.fn(() => () => undefined),
    onOriginsChanged: vi.fn(() => () => undefined),
  };
  Object.assign(window.openbot, { groups: api });
  return { api, groups };
}

/** The Context tab of the agent panel, opened from the Subagents button of the header. */
async function openContextTab(): Promise<HTMLElement> {
  await fireEvent.click(screen.getByRole("button", { name: "Subagents" }));
  const panel = screen.getByRole("complementary", { name: "Subagents" });
  await fireEvent.click(within(panel).getByRole("tab", { name: "Context" }));
  return panel;
}
