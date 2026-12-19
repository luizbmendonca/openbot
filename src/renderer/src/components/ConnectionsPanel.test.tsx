import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentStatus,
  ConnectionPreview,
  ConnectionSetupSnapshot,
  DirectAddSnapshot,
  McpConnection,
  OriginEntry,
  OriginsSnapshot,
} from "../../../shared/ipc";
import { ConnectionsPanel } from "./ConnectionsPanel";

const READY: AgentStatus = {
  phase: "ready",
  cliVersion: "0.144.1",
  auth: { kind: "chatgpt", email: "synthetic@example.test" },
  providers: [{ id: "codex", state: "available", version: "0.144.1", message: null }],
  capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
  message: null,
  fullAccess: true,
};

const CONNECTION: McpConnection = {
  id: "conn_synthetic",
  name: "Docs",
  origin: "codex",
  reference: { kind: "origin-app-server", server: "docs" },
  tools: [{ name: "read_document", description: "Read a synthetic document" }],
  testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
  state: "needs-origin-auth",
  failure: "authorization",
  reason: "Codex reports that docs needs sign-in. Run `codex mcp login docs` and retest.",
  createdAt: "2026-12-13T00:00:00.000Z",
  testedAt: "2026-12-13T00:00:00.000Z",
};

const PREVIEW_SESSION: ConnectionSetupSnapshot = {
  open: true,
  busy: false,
  messages: [
    { id: "u1", role: "user", text: "Use the docs MCP from Codex", status: "completed" },
    { id: "a1", role: "assistant", text: "Review the preview card.", status: "completed" },
  ],
  preview: {
    proposalId: "proposal_synthetic",
    origin: "codex",
    via: "Through origin: Codex App Server",
    items: [
      {
        itemId: "item_docs",
        name: "Docs",
        server: "docs",
        app: null,
        tools: [{ name: "read_document", description: "Read a synthetic document" }],
        testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
        testCandidates: [{ tool: "read_document", arguments: { id: "DOC-SYNTH-42" } }],
        testReadSource: "assistant",
        needsSignIn: false,
        defaultSelected: true,
      },
    ],
    rejected: [],
  },
  error: null,
};

type Preview = NonNullable<ConnectionSetupSnapshot["preview"]>;
type PreviewItem = Preview["items"][number];

/** The single-item preview with its item (and optionally the preview) changed. */
function singlePreview(item: Partial<PreviewItem>, preview: Partial<Preview> = {}): Preview {
  const base = PREVIEW_SESSION.preview as Preview;
  return { ...base, ...preview, items: [{ ...base.items[0], ...item } as PreviewItem] };
}

function originEntry(entry: Partial<OriginEntry> & Pick<OriginEntry, "name" | "server">) {
  return {
    key: JSON.stringify([entry.server, entry.app?.id ?? null]),
    app: null,
    plugin: null,
    action: "link",
    reason: null,
    canSetUpDirectly: false,
    tools: 1,
    ...entry,
  } as OriginEntry;
}

const ORIGINS: OriginsSnapshot = {
  origins: [
    {
      originId: "codex",
      label: "Codex",
      kind: "codex",
      status: "ok",
      reason: null,
      linked: 0,
      plugins: { github: { id: "github@openai-curated", name: "github" } },
      entries: [
        originEntry({
          name: "Gmail",
          server: "codex_apps",
          app: { id: "connector_gmail", name: "Gmail" },
        }),
        originEntry({
          name: "Synthetic Bank",
          server: "codex_apps",
          app: { id: "connector_bank", name: "Synthetic Bank" },
          risk: "Payments or finance",
        }),
        originEntry({
          name: "GitHub",
          server: "github",
          plugin: { id: "github@openai-curated", name: "github" },
        }),
        originEntry({
          name: "Calendar",
          server: "calendar",
          action: "sign-in",
          reason: "Codex reports it needs sign-in.",
          canSetUpDirectly: true,
        }),
        originEntry({
          name: "Notes",
          server: "notes",
          action: "explain",
          reason: "Bastion can't pick a safe test read for it.",
        }),
        // Already linked (CONNECTION): never offered again.
        originEntry({ name: "Docs (origin)", server: "docs" }),
      ],
    },
  ],
};

function screenPreview(names: Array<[string, string, boolean]>): ConnectionPreview {
  return {
    proposalId: "proposal_screen",
    origin: "codex",
    via: "Through origin: Codex App Server",
    items: names.map(([itemId, name, selected]) => ({
      itemId,
      name,
      server: "codex_apps",
      app: { id: `connector_${itemId}`, name },
      tools: [{ name: `${itemId}_list`, description: "List" }],
      testRead: { tool: `${itemId}_list`, arguments: {} },
      testCandidates: [{ tool: `${itemId}_list`, arguments: {} }],
      testReadSource: "bastion",
      needsSignIn: false,
      originLabel: "Codex",
      defaultSelected: selected,
      ...(selected ? {} : { risk: "Payments or finance" }),
    })),
    rejected: [],
  };
}

let setSetup: (value: ConnectionSetupSnapshot | null) => void = () => undefined;

function renderPanel(status: AgentStatus = READY, initial: McpConnection[] = []) {
  const onClose = vi.fn();
  render(() => {
    const [connections, setConnections] = createSignal<McpConnection[]>(initial);
    const [setup, setSetupSignal] = createSignal<ConnectionSetupSnapshot | null>(null);
    setSetup = setSetupSignal;
    return (
      <ConnectionsPanel
        agentStatus={status}
        connections={connections()}
        setup={setup()}
        onConnectionsChange={setConnections}
        onSetupChange={setSetupSignal}
        directFlow={null}
        onDirectFlowChange={() => undefined}
        onClose={onClose}
      />
    );
  });
  return { onClose };
}

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      connections: {
        list: vi.fn().mockResolvedValue([CONNECTION]),
        test: vi.fn().mockResolvedValue({ ...CONNECTION, state: "available" }),
        startSetup: vi.fn().mockResolvedValue({ ...PREVIEW_SESSION, messages: [], preview: null }),
        sendSetupMessage: vi
          .fn()
          .mockResolvedValue({ ...PREVIEW_SESSION, busy: true, preview: null }),
        confirmProposal: vi.fn().mockResolvedValue([{ ...CONNECTION, state: "available" }]),
        closeSetup: vi.fn().mockResolvedValue(undefined),
        listOrigins: vi.fn().mockResolvedValue(ORIGINS),
        previewOrigin: vi.fn(),
        cancelProposal: vi.fn().mockResolvedValue(undefined),
        directFromOrigin: vi.fn().mockResolvedValue({ flowId: "flow_synthetic" }),
        discoverOrigins: vi.fn(),
        currentProposal: vi.fn().mockResolvedValue(null),
        confirmCommands: vi.fn(),
        reviewOrigin: vi.fn(),
      },
    },
  });
});

describe("ConnectionsPanel", () => {
  it("lists connections with origin, state, reason and retest", async () => {
    renderPanel();

    const row = (await screen.findByText("Docs")).closest("li") as HTMLElement;
    expect(within(row).getByText("Origin: Codex · docs")).toBeInTheDocument();
    expect(within(row).getByText("Needs sign-in at origin")).toBeInTheDocument();
    expect(within(row).getByText(/codex mcp login docs/)).toBeInTheDocument();
    await fireEvent.click(within(row).getByRole("button", { name: "Retest Docs" }));
    expect(window.openbot.connections.test).toHaveBeenCalledWith("conn_synthetic");
  });

  it("chats with the assistant, previews and saves only on Save", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    const box = await screen.findByRole("textbox", { name: "Message the setup assistant" });
    await fireEvent.input(box, { target: { value: "Use the docs MCP from Codex" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(window.openbot.connections.sendSetupMessage).toHaveBeenCalledWith(
      "Use the docs MCP from Codex",
    );
    expect(window.openbot.connections.confirmProposal).not.toHaveBeenCalled();

    setSetup(PREVIEW_SESSION);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText("Codex · docs")).toBeInTheDocument();
    expect(within(preview).getByText("Through origin: Codex App Server")).toBeInTheDocument();
    expect(within(preview).getAllByText("read_document")).toHaveLength(2);
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    expect(window.openbot.connections.confirmProposal).toHaveBeenCalledWith("proposal_synthetic");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "may need a new or resumed conversation",
    );
    expect(screen.queryByRole("region", { name: "Connection preview" })).not.toBeInTheDocument();
  });

  it("labels writing tools and shows the test arguments without blocking them", async () => {
    const tools = [
      { name: "read_document", description: "Read a synthetic document" },
      { name: "delete_doc", description: "Delete a synthetic document", writes: true },
    ];
    vi.mocked(window.openbot.connections.list).mockResolvedValueOnce([{ ...CONNECTION, tools }]);
    renderPanel();

    const row = (await screen.findByText("Docs")).closest("li") as HTMLElement;
    expect(within(row).getByText("Tools: read_document, delete_doc (writes)")).toBeInTheDocument();
    expect(
      within(row).getByText("Every agent can call these tools, including the ones that write."),
    ).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Configure" }));
    setSetup({ ...PREVIEW_SESSION, preview: singlePreview({ tools }) });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText('{"id":"DOC-SYNTH-42"}')).toBeInTheDocument();
    expect(within(preview).getByText(/read_document, delete_doc \(writes\)/)).toBeInTheDocument();
    expect(
      within(preview).getByText("Every agent can call these tools, including the ones that write."),
    ).toBeInTheDocument();
    expect(within(preview).getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("shows no write note when every tool only reads", async () => {
    renderPanel();
    const row = (await screen.findByText("Docs")).closest("li") as HTMLElement;
    expect(within(row).getByText("Tools: read_document")).toBeInTheDocument();
    expect(screen.queryByText(/including the ones that write/)).not.toBeInTheDocument();
  });

  it("shows a save error inline and keeps the preview", async () => {
    vi.mocked(window.openbot.connections.confirmProposal).mockRejectedValueOnce(
      new Error("This preview is no longer current. Ask the assistant for a new one."),
    );
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup(PREVIEW_SESSION);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    expect(await within(preview).findByRole("alert")).toHaveTextContent("no longer current");
    expect(screen.getByRole("region", { name: "Connection preview" })).toBeInTheDocument();
  });

  it("shows the test read result after Save, including a failure reason", async () => {
    vi.mocked(window.openbot.connections.confirmProposal).mockImplementationOnce(async () => {
      // The backend clears the preview once the connection is stored, then tests it.
      setSetup({ ...PREVIEW_SESSION, preview: null });
      return [
        {
          ...CONNECTION,
          state: "unavailable",
          failure: "tool-error",
          reason: "Document missing",
        },
      ];
    });
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup(PREVIEW_SESSION);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    const note = await screen.findByRole("status");
    await waitFor(() => expect(note).toHaveTextContent("test read did not succeed"));
    expect(note).toHaveTextContent("Unavailable");
    expect(note).toHaveTextContent("Document missing");
    expect(note).not.toHaveTextContent("available to every agent");
  });

  it("shows an error raised after the preview was stored where the user can see it", async () => {
    vi.mocked(window.openbot.connections.confirmProposal).mockImplementationOnce(async () => {
      setSetup({ ...PREVIEW_SESSION, preview: null });
      throw new Error("Codex stopped during the test read.");
    });
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup(PREVIEW_SESSION);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Codex stopped during the test read.",
    );
    // The listed docs connection must not be presented as the result of this failed save.
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not show a saved note while Save is still pending", async () => {
    let resolve: (value: McpConnection[]) => void = () => undefined;
    vi.mocked(window.openbot.connections.confirmProposal).mockImplementationOnce(
      () => new Promise<McpConnection[]>((done) => (resolve = done)),
    );
    renderPanel(READY, [CONNECTION]);
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup(PREVIEW_SESSION);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    expect(window.openbot.connections.confirmProposal).toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    resolve([{ ...CONNECTION, state: "available" }]);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "may need a new or resumed conversation",
    );
  });

  it("lets the user retest a connection left in the testing state", async () => {
    const stuck: McpConnection = { ...CONNECTION, state: "testing", failure: null, reason: null };
    vi.mocked(window.openbot.connections.list).mockResolvedValueOnce([stuck]);
    renderPanel(READY, [stuck]);
    await waitFor(() => expect(window.openbot.connections.list).toHaveBeenCalled());
    const row = (await screen.findByText("Docs")).closest("li") as HTMLElement;
    const retest = within(row).getByRole("button", { name: "Retest Docs" });
    expect(retest).toBeEnabled();
    await fireEvent.click(retest);
    expect(window.openbot.connections.test).toHaveBeenCalledWith("conn_synthetic");
  });

  it("shows a new proposal after an earlier one was saved", async () => {
    vi.mocked(window.openbot.connections.confirmProposal).mockImplementationOnce(async () => {
      setSetup({ ...PREVIEW_SESSION, preview: null });
      return [
        {
          ...CONNECTION,
          state: "unavailable",
          failure: "invalid-arguments",
          reason:
            "The test read's arguments were rejected: missing fileId. Ask the assistant for a new test.",
        },
      ];
    });
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup(PREVIEW_SESSION);
    const first = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(first).getByRole("button", { name: "Save" }));
    const note = await screen.findByRole("status");
    await waitFor(() => expect(note).toHaveTextContent("Ask the assistant for a new test."));
    // A wrong test argument is not the origin's fault.
    expect(note).not.toHaveTextContent("Fix it at the origin");
    expect(screen.queryByRole("region", { name: "Connection preview" })).not.toBeInTheDocument();

    setSetup({
      ...PREVIEW_SESSION,
      preview: singlePreview(
        {
          name: "Google Drive",
          server: "codex_apps",
          app: { id: "connector_drive", name: "Google Drive" },
          testRead: { tool: "google_drive_fetch", arguments: { fileId: "SYNTH-1" } },
        },
        { proposalId: "proposal_second" },
      ),
    });
    const second = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(second).getByText("Codex · codex_apps · only Google Drive")).toBeInTheDocument();
    expect(within(second).getByRole("button", { name: "Save" })).toBeEnabled();
    await fireEvent.click(within(second).getByRole("button", { name: "Save" }));
    expect(window.openbot.connections.confirmProposal).toHaveBeenLastCalledWith("proposal_second");
  });

  it("shows the test read Bastion picked and the ones it tries next", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup({
      ...PREVIEW_SESSION,
      preview: singlePreview({
        testRead: { tool: "list_labels", arguments: {} },
        testCandidates: [
          { tool: "list_labels", arguments: {} },
          { tool: "search_emails", arguments: {} },
        ],
        testReadSource: "bastion",
      }),
    });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText(/list_labels\s*\(picked by Bastion\)/)).toBeInTheDocument();
    expect(within(preview).getByText("search_emails")).toBeInTheDocument();
  });

  it("shortens a long tool list", async () => {
    const tools = Array.from({ length: 40 }, (_, index) => ({
      name: `tool_${index}`,
      description: "Synthetic",
    }));
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup({ ...PREVIEW_SESSION, preview: singlePreview({ tools }) });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText(/tool_29 and 10 more/)).toBeInTheDocument();
    expect(within(preview).queryByText(/tool_30/)).not.toBeInTheDocument();
  });

  it("lists a batch with checkboxes, saves only the checked items and summarizes their states live", async () => {
    const item = (patch: Partial<PreviewItem>): PreviewItem => ({
      itemId: `item_${patch.name}`,
      name: "",
      server: "codex_apps",
      app: null,
      tools: [{ name: "search", description: "Synthetic" }],
      testRead: { tool: "search", arguments: { query: "synthetic" } },
      testCandidates: [{ tool: "search", arguments: { query: "synthetic" } }],
      testReadSource: "assistant",
      needsSignIn: false,
      defaultSelected: true,
      ...patch,
    });
    const items = [
      item({ name: "Google Drive", app: { id: "connector_drive", name: "Google Drive" } }),
      item({ name: "Gmail", app: { id: "connector_gmail", name: "Gmail" } }),
      item({
        name: "Synthetic Pay",
        app: { id: "connector_pix", name: "Synthetic Pay" },
        tools: [{ name: "pay_send", description: "Synthetic", writes: true }],
        testRead: null,
      }),
      item({ name: "Calendar", server: "calendar", tools: [], testRead: null, needsSignIn: true }),
    ];
    const connection = (name: string, state: McpConnection["state"]): McpConnection => ({
      ...CONNECTION,
      id: `conn_${name}`,
      name,
      state,
      failure: null,
      reason: null,
    });
    let pushConnections: (connections: McpConnection[]) => void = () => undefined;
    vi.mocked(window.openbot.connections.confirmProposal).mockImplementationOnce(async () => {
      setSetup({ ...PREVIEW_SESSION, preview: null });
      return [
        connection("Google Drive", "testing"),
        connection("Synthetic Pay", "testing"),
        connection("Calendar", "testing"),
      ];
    });
    const onClose = vi.fn();
    render(() => {
      const [connections, setConnections] = createSignal<McpConnection[]>([]);
      const [setup, setSetupSignal] = createSignal<ConnectionSetupSnapshot | null>(null);
      setSetup = setSetupSignal;
      pushConnections = setConnections;
      return (
        <ConnectionsPanel
          agentStatus={READY}
          connections={connections()}
          setup={setup()}
          onConnectionsChange={setConnections}
          onSetupChange={setSetupSignal}
          directFlow={null}
          onDirectFlowChange={() => undefined}
          onClose={onClose}
        />
      );
    });
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup({
      ...PREVIEW_SESSION,
      preview: {
        ...(PREVIEW_SESSION.preview as Preview),
        proposalId: "proposal_batch",
        items,
        rejected: [{ name: "wiki", reason: 'Codex has no MCP server named "wiki".' }],
      },
    });

    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText("4 connections from Codex")).toBeInTheDocument();
    expect(
      within(preview).getByText("Origin: Codex · codex_apps · only Gmail"),
    ).toBeInTheDocument();
    expect(within(preview).getByText("Tools: 1 tool (1 write)")).toBeInTheDocument();
    expect(within(preview).getByText("Needs sign-in at origin")).toBeInTheDocument();
    expect(
      within(preview).getByText(/No test read: it will be saved as Unavailable/),
    ).toBeInTheDocument();
    expect(within(preview).getByText(/wiki: Codex has no MCP server named/)).toBeInTheDocument();
    const boxes = within(preview).getAllByRole("checkbox");
    expect(boxes).toHaveLength(4);
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(within(preview).getByRole("button", { name: "Save 4 connections" })).toBeEnabled();

    await fireEvent.click(within(preview).getByRole("checkbox", { name: "Gmail" }));
    const save = within(preview).getByRole("button", { name: "Save 3 connections" });
    await fireEvent.click(save);

    expect(window.openbot.connections.confirmProposal).toHaveBeenCalledWith("proposal_batch", [
      "item_Google Drive",
      "item_Synthetic Pay",
      "item_Calendar",
    ]);
    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent(
      "3 saved: 0 available, 0 need sign-in, 0 unavailable, 3 testing…",
    );
    pushConnections([
      connection("Google Drive", "available"),
      connection("Synthetic Pay", "unavailable"),
      connection("Calendar", "testing"),
    ]);
    await waitFor(() =>
      expect(note).toHaveTextContent(
        "3 saved: 1 available, 0 need sign-in, 1 unavailable, 1 testing…",
      ),
    );
    pushConnections([
      connection("Google Drive", "available"),
      connection("Synthetic Pay", "unavailable"),
      connection("Calendar", "needs-origin-auth"),
    ]);
    await waitFor(() =>
      expect(note).toHaveTextContent("3 saved: 1 available, 1 need sign-in, 1 unavailable."),
    );
  });

  it("disables Save when every batch item is unchecked", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    const base = PREVIEW_SESSION.preview as Preview;
    setSetup({
      ...PREVIEW_SESSION,
      preview: {
        ...base,
        items: [base.items[0], { ...base.items[0], itemId: "item_other", name: "Other" }],
      },
    });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    for (const box of within(preview).getAllByRole("checkbox")) await fireEvent.click(box);
    expect(within(preview).getByRole("button", { name: "Save 0 connections" })).toBeDisabled();
    await fireEvent.click(within(preview).getByRole("checkbox", { name: "Other" }));
    expect(within(preview).getByRole("button", { name: "Save 1 connection" })).toBeEnabled();
  });

  it("leaves risky batch items unchecked with their reason, and lets the user check them", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    const base = PREVIEW_SESSION.preview as Preview;
    setSetup({
      ...PREVIEW_SESSION,
      preview: {
        ...base,
        proposalId: "proposal_risky",
        items: [
          base.items[0],
          {
            ...base.items[0],
            itemId: "item_pay",
            name: "Synthetic Pay",
            defaultSelected: false,
            risk: "Payments or finance",
          },
          {
            ...base.items[0],
            itemId: "item_safety",
            name: "Safety Settings",
            defaultSelected: false,
            risk: "Changes safety settings",
          },
        ],
      },
    });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(
      within(preview).getByText("Risky: Payments or finance. Unchecked by default."),
    ).toBeInTheDocument();
    expect(
      within(preview).getByText("Risky: Changes safety settings. Unchecked by default."),
    ).toBeInTheDocument();
    expect(within(preview).getByRole("checkbox", { name: "Docs" })).toBeChecked();
    expect(within(preview).getByRole("checkbox", { name: "Synthetic Pay" })).not.toBeChecked();
    expect(within(preview).getByRole("checkbox", { name: "Safety Settings" })).not.toBeChecked();
    expect(within(preview).getByRole("button", { name: "Save 1 connection" })).toBeEnabled();

    await fireEvent.click(within(preview).getByRole("checkbox", { name: "Synthetic Pay" }));
    await fireEvent.click(within(preview).getByRole("button", { name: "Save 2 connections" }));

    expect(window.openbot.connections.confirmProposal).toHaveBeenCalledWith("proposal_risky", [
      "item_docs",
      "item_pay",
    ]);
  });

  it("saves a single risky proposal with Save and shows its risk", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup({
      ...PREVIEW_SESSION,
      preview: singlePreview({ defaultSelected: false, risk: "Payments or finance" }),
    });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText("Payments or finance")).toBeInTheDocument();
    expect(within(preview).queryByRole("checkbox")).not.toBeInTheDocument();
    const save = within(preview).getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    await fireEvent.click(save);
    expect(window.openbot.connections.confirmProposal).toHaveBeenCalledWith("proposal_synthetic");
  });

  it("disables Configure with the reason when Codex is not ready", async () => {
    renderPanel({
      ...READY,
      providers: [
        {
          id: "codex",
          state: "sign-in-required",
          version: "0.144.1",
          message: "Run `codex login` to use Codex.",
        },
      ],
    });

    expect(await screen.findByRole("button", { name: "Configure" })).toBeDisabled();
    expect(
      screen.getByText("Configure needs Codex: Run `codex login` to use Codex."),
    ).toBeInTheDocument();
    await waitFor(() => expect(window.openbot.connections.list).toHaveBeenCalled());
    expect(window.openbot.connections.startSetup).not.toHaveBeenCalled();
  });
});

describe("ConnectionsPanel origins", () => {
  it("shows the three groups, with what each origin offers and nothing already linked", async () => {
    renderPanel();

    expect(await screen.findByRole("heading", { name: "Linked to Bastion" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Available at origins" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Configured directly in Bastion" }),
    ).toBeInTheDocument();
    const linked = await screen.findByRole("list", { name: "Linked to Bastion" });
    expect(within(linked).getByText("Docs")).toBeInTheDocument();
    // Origin links are retested, never removed here.
    expect(within(linked).queryByRole("button", { name: /Remove/ })).toBeNull();

    const codex = await screen.findByRole("region", { name: "Available at Codex" });
    expect(within(codex).getByText("3 ready to link")).toBeInTheDocument();
    expect(within(codex).getByRole("button", { name: "Link all from Codex" })).toBeEnabled();
    expect(within(codex).queryByText("Docs (origin)")).toBeNull();
    expect(within(codex).getByText("Codex · codex_apps · only Gmail")).toBeInTheDocument();
    expect(within(codex).getByText("Codex · github · plugin github")).toBeInTheDocument();
    expect(
      within(codex).getByText("Risky: Payments or finance. Unchecked by default in a preview."),
    ).toBeInTheDocument();

    const calendar = within(codex).getByText("Calendar").closest("li") as HTMLElement;
    expect(within(calendar).getByText("Sign in at Codex")).toBeInTheDocument();
    expect(within(calendar).queryByRole("button", { name: "Link Calendar" })).toBeNull();
    expect(
      within(calendar).getByRole("button", { name: "Set up Calendar directly" }),
    ).toBeEnabled();

    const notes = within(codex).getByText("Notes").closest("li") as HTMLElement;
    expect(within(notes).getByText(/can't pick a safe test read/)).toBeInTheDocument();
    expect(within(notes).queryByRole("button", { name: "Link Notes" })).toBeNull();
    // No safe automatic test read: Configure opens the assistant to choose one.
    await fireEvent.click(within(notes).getByRole("button", { name: "Configure Notes" }));
    await waitFor(() => expect(window.openbot.connections.startSetup).toHaveBeenCalled());
  });

  it("links one entry through a preview, with the assistant closed", async () => {
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce(
      screenPreview([["gmail", "Gmail", true]]),
    );
    renderPanel();

    await fireEvent.click(await screen.findByRole("button", { name: "Link Gmail" }));

    expect(window.openbot.connections.previewOrigin).toHaveBeenCalledWith("codex", [
      JSON.stringify(["codex_apps", "connector_gmail"]),
    ]);
    expect(window.openbot.connections.startSetup).not.toHaveBeenCalled();
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText("Codex · codex_apps · only Gmail")).toBeInTheDocument();
    expect(window.openbot.connections.confirmProposal).not.toHaveBeenCalled();
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    expect(window.openbot.connections.confirmProposal).toHaveBeenCalledWith("proposal_screen");
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Connection preview" })).toBeNull(),
    );
  });

  it("links all from an origin with risky items unchecked, and cancel saves nothing", async () => {
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce(
      screenPreview([
        ["gmail", "Gmail", true],
        ["bank", "Synthetic Bank", false],
      ]),
    );
    renderPanel();

    await fireEvent.click(await screen.findByRole("button", { name: "Link all from Codex" }));

    expect(window.openbot.connections.previewOrigin).toHaveBeenCalledWith("codex", undefined);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText("2 connections from Codex")).toBeInTheDocument();
    expect(within(preview).getByRole("checkbox", { name: "Gmail" })).toBeChecked();
    expect(within(preview).getByRole("checkbox", { name: "Synthetic Bank" })).not.toBeChecked();
    expect(within(preview).getByRole("button", { name: "Save 1 connection" })).toBeEnabled();

    await fireEvent.click(within(preview).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(window.openbot.connections.cancelProposal).toHaveBeenCalledWith("proposal_screen"),
    );
    expect(screen.queryByRole("region", { name: "Connection preview" })).toBeNull();
    expect(window.openbot.connections.confirmProposal).not.toHaveBeenCalled();
  });

  it("explains an unavailable Codex origin and keeps the other groups working", async () => {
    vi.mocked(window.openbot.connections.listOrigins).mockResolvedValueOnce({
      origins: [
        {
          ...ORIGINS.origins[0],
          status: "unavailable",
          reason: "Codex is not available. Check that the Codex CLI is installed and running.",
          entries: [],
          plugins: {},
        },
      ],
    });
    renderPanel();

    const codex = await screen.findByRole("region", { name: "Available at Codex" });
    expect(
      within(codex).getByText(
        "Codex is not available. Check that the Codex CLI is installed and running.",
      ),
    ).toBeInTheDocument();
    expect(within(codex).queryByRole("button")).toBeNull();
    const linked = await screen.findByRole("list", { name: "Linked to Bastion" });
    await fireEvent.click(within(linked).getByRole("button", { name: "Retest Docs" }));
    expect(window.openbot.connections.test).toHaveBeenCalledWith("conn_synthetic");
    const adds = screen.getAllByRole("button", { name: "Add a connection" });
    // One under the intro, one in the footer: no scrolling needed to add.
    expect(adds).toHaveLength(2);
    for (const add of adds) expect(add).toBeEnabled();
  });

  it("opens the add dialog to set up an entry that needs sign-in directly", async () => {
    renderPanel();

    await fireEvent.click(await screen.findByRole("button", { name: "Set up Calendar directly" }));

    expect(window.openbot.connections.directFromOrigin).toHaveBeenCalledWith(
      "codex",
      JSON.stringify(["calendar", null]),
    );
  });
  it("looks in other programs and shows each program origin with its entries", async () => {
    const program = {
      originId: "claude-desktop",
      label: "Claude Desktop",
      kind: "program" as const,
      program: "claude-desktop" as const,
      source: "/Users/me/Library/Application Support/Claude/claude_desktop_config.json",
      status: "ok" as const,
      reason: null,
      linked: 0,
      plugins: {},
      entries: [
        originEntry({
          key: "k-files",
          name: "files",
          server: "files",
          tools: 0,
          transport: "stdio",
          display: "npx -y files@1.0.0",
          reason: null,
          canSetUpDirectly: true,
        }),
        originEntry({
          key: "k-secret",
          name: "acme",
          server: "acme",
          tools: 0,
          action: "direct",
          transport: "stdio",
          display: "API_KEY=•••• npx -y acme@2.0.0",
          secretNames: ["API_KEY"],
          reason: "Claude Desktop keeps API_KEY for it.",
          canSetUpDirectly: true,
        }),
        originEntry({
          key: "k-reserved",
          name: "reserved",
          server: "reserved",
          tools: 0,
          action: "explain",
          reason: "It sets PATH, which Bastion sets itself.",
        }),
      ],
    };
    vi.mocked(window.openbot.connections.discoverOrigins).mockResolvedValueOnce({
      snapshot: { origins: [ORIGINS.origins[0], program] },
      searched: [
        { label: "Claude Desktop", path: program.source, result: "found", servers: 3 },
        { label: "Cursor", path: "/Users/me/.cursor/mcp.json", result: "missing", servers: 0 },
      ],
    });
    renderPanel();

    await fireEvent.click(await screen.findByRole("button", { name: "Look in other programs" }));

    const card = await screen.findByRole("region", { name: "Available at Claude Desktop" });
    expect(within(card).getByText(`3 MCP servers in ${program.source}`)).toBeInTheDocument();
    expect(
      within(card).getByText("Claude Desktop · API_KEY=•••• npx -y acme@2.0.0"),
    ).toBeInTheDocument();
    expect(within(card).getByText(/It sets PATH/)).toBeInTheDocument();
    // Only an entry without secrets is linked by reference; it can still be set up directly.
    expect(within(card).getByRole("button", { name: "Link files" })).toBeEnabled();
    expect(within(card).getByRole("button", { name: "Set up files directly" })).toBeEnabled();
    expect(
      within(card).getByRole("button", { name: "Link all from Claude Desktop" }),
    ).toBeEnabled();
    expect(within(card).queryByRole("button", { name: "Link acme" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Set up reserved directly" })).toBeNull();
    const searched = screen.getByRole("list", { name: "Places Bastion looked" });
    expect(within(searched).getByText(/Cursor: not found/)).toBeInTheDocument();

    await fireEvent.click(within(card).getByRole("button", { name: "Set up acme directly" }));
    expect(window.openbot.connections.directFromOrigin).toHaveBeenCalledWith(
      "claude-desktop",
      "k-secret",
    );
  });
});

const PROGRAM_LINK: McpConnection = {
  id: "conn_fake",
  name: "fake",
  origin: "program",
  reference: {
    kind: "origin-definition",
    originId: "claude-desktop",
    program: "claude-desktop",
    source: "/Users/me/Library/Application Support/Claude/claude_desktop_config.json",
    server: "fake",
    transport: "stdio",
    display: "LOG_LEVEL= npx -y fake@1.0.0",
    fingerprint: "a".repeat(64),
  },
  tools: [{ name: "list_items", description: "Lists items." }],
  testRead: { tool: "list_items", arguments: {} },
  state: "unavailable",
  failure: "origin-changed",
  reason: "Claude Desktop changed the command or address of fake.",
  createdAt: "2026-12-15T00:00:00.000Z",
  testedAt: "2026-12-15T00:00:00.000Z",
};

const REVIEW: ConnectionPreview = {
  proposalId: "proposal_review",
  origin: "program",
  via: "Through origin: Claude Desktop's configuration",
  phase: "review-commands",
  commands: [
    {
      name: "fake",
      transport: "stdio",
      command: "LOG_LEVEL=info npx -y fake@1.0.0",
      source: "/Users/me/Library/Application Support/Claude/claude_desktop_config.json",
      scope: null,
    },
  ],
  items: [],
  rejected: [],
};

describe("ConnectionsPanel program origins", () => {
  it("reviews every command before anything runs, then shows the preview to save", async () => {
    const ready: ConnectionPreview = {
      ...screenPreview([["fake", "fake", true]]),
      proposalId: "proposal_review",
      origin: "program",
      phase: "ready",
    };
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce(REVIEW);
    vi.mocked(window.openbot.connections.confirmCommands).mockResolvedValueOnce(ready);
    vi.mocked(window.openbot.connections.listOrigins).mockResolvedValue({
      origins: [
        ORIGINS.origins[0] as OriginsSnapshot["origins"][number],
        {
          originId: "claude-desktop",
          label: "Claude Desktop",
          kind: "program",
          program: "claude-desktop",
          source: REVIEW.commands?.[0]?.source,
          status: "ok",
          reason: null,
          linked: 0,
          plugins: {},
          entries: [originEntry({ key: "k-fake", name: "fake", server: "fake", tools: 0 })],
        },
      ],
    });
    renderPanel();

    const card = await screen.findByRole("region", { name: "Available at Claude Desktop" });
    await fireEvent.click(within(card).getByRole("button", { name: "Link fake" }));
    expect(window.openbot.connections.previewOrigin).toHaveBeenCalledWith("claude-desktop", [
      "k-fake",
    ]);
    const review = await screen.findByRole("region", { name: "Review commands" });
    expect(within(review).getByText("LOG_LEVEL=info npx -y fake@1.0.0")).toBeInTheDocument();
    expect(within(review).getByText(/Command from \/Users\/me\/Library/)).toBeInTheDocument();
    expect(within(review).queryByRole("button", { name: /^Save/ })).toBeNull();
    expect(window.openbot.connections.confirmCommands).not.toHaveBeenCalled();

    await fireEvent.click(within(review).getByRole("button", { name: "Run and list tools" }));

    expect(window.openbot.connections.confirmCommands).toHaveBeenCalledWith("proposal_review");
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));
    expect(window.openbot.connections.confirmProposal).toHaveBeenCalledWith("proposal_review");
  });

  it("cancels a command review without running anything", async () => {
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce(REVIEW);
    vi.mocked(window.openbot.connections.listOrigins).mockResolvedValue({
      origins: [
        {
          originId: "claude-desktop",
          label: "Claude Desktop",
          kind: "program",
          status: "ok",
          reason: null,
          linked: 0,
          plugins: {},
          entries: [originEntry({ key: "k-fake", name: "fake", server: "fake", tools: 0 })],
        },
      ],
    });
    renderPanel();
    await fireEvent.click(
      await screen.findByRole("button", { name: "Link all from Claude Desktop" }),
    );
    const review = await screen.findByRole("region", { name: "Review commands" });

    await fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(window.openbot.connections.cancelProposal).toHaveBeenCalledWith("proposal_review"),
    );
    expect(screen.queryByRole("region", { name: "Review commands" })).toBeNull();
    expect(window.openbot.connections.confirmCommands).not.toHaveBeenCalled();
  });

  it("shows a linked program entry with its origin and a Review action when it changed", async () => {
    vi.mocked(window.openbot.connections.list).mockResolvedValue([CONNECTION, PROGRAM_LINK]);
    vi.mocked(window.openbot.connections.reviewOrigin).mockResolvedValueOnce({
      ...REVIEW,
      reviewOf: "conn_fake",
    });
    vi.mocked(window.openbot.connections.confirmCommands).mockResolvedValueOnce(null);
    renderPanel();

    const linked = await screen.findByRole("list", { name: "Linked to Bastion" });
    const row = (await within(linked).findByText("fake")).closest("li") as HTMLElement;
    expect(within(row).getByText("Origin: Claude Desktop · fake")).toBeInTheDocument();
    // Its own label, not "Unavailable", next to Review.
    expect(within(row).getByText("Origin changed")).toHaveClass("connection-state-origin-changed");
    expect(within(row).queryByText("Unavailable")).toBeNull();
    expect(within(row).queryByRole("button", { name: "Retest fake" })).toBeNull();
    expect(within(row).queryByRole("button", { name: /Remove/ })).toBeNull();

    await fireEvent.click(within(row).getByRole("button", { name: "Review fake" }));

    expect(window.openbot.connections.reviewOrigin).toHaveBeenCalledWith("conn_fake");
    const review = await screen.findByRole("region", { name: "Review commands" });
    expect(within(review).getByText("Review the changed command")).toBeInTheDocument();
    await fireEvent.click(within(review).getByRole("button", { name: "Run it and retest" }));
    expect(window.openbot.connections.confirmCommands).toHaveBeenCalledWith("proposal_review");
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Review commands" })).toBeNull(),
    );
  });
});

describe("ConnectionsPanel origins refresh", () => {
  it("reads the origins again when the assistant saved a new origin", async () => {
    renderPanel();
    await waitFor(() => expect(window.openbot.connections.listOrigins).toHaveBeenCalledTimes(1));

    setSetup({ ...PREVIEW_SESSION, preview: null, messages: [] });
    await Promise.resolve();
    expect(window.openbot.connections.listOrigins).toHaveBeenCalledTimes(1);

    // find_origin found servers: the snapshot's revision changes.
    setSetup({ ...PREVIEW_SESSION, preview: null, messages: [], originsRevision: 1 });
    await waitFor(() => expect(window.openbot.connections.listOrigins).toHaveBeenCalledTimes(2));
  });
});

describe("ConnectionsPanel S2/S3 fixes and plugins", () => {
  const programOrigin = (entries: OriginsSnapshot["origins"][number]["entries"]) => ({
    origins: [
      {
        originId: "claude-code",
        label: "Claude Code",
        kind: "program" as const,
        program: "claude-code" as const,
        source: "~/.claude.json",
        status: "ok" as const,
        reason: null,
        linked: 0,
        plugins: {},
        entries,
      },
    ],
  });

  it("drops the review on both sides when the commands cannot start", async () => {
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce(REVIEW);
    vi.mocked(window.openbot.connections.confirmCommands).mockRejectedValueOnce(
      new Error("Claude Code cannot be read now."),
    );
    vi.mocked(window.openbot.connections.listOrigins).mockResolvedValue(
      programOrigin([originEntry({ key: "k-fake", name: "fake", server: "fake", tools: 0 })]),
    );
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Link all from Claude Code" }));
    const review = await screen.findByRole("region", { name: "Review commands" });

    await fireEvent.click(within(review).getByRole("button", { name: "Run and list tools" }));

    await waitFor(() =>
      expect(window.openbot.connections.cancelProposal).toHaveBeenCalledWith("proposal_review"),
    );
    expect(screen.queryByRole("region", { name: "Review commands" })).toBeNull();
    expect(await screen.findByText(/cannot be read now/)).toBeInTheDocument();
  });

  it("labels plugin entries, marks a turned-off plugin and shows where a command runs", async () => {
    vi.mocked(window.openbot.connections.listOrigins).mockResolvedValue(
      programOrigin([
        originEntry({
          key: "k-notes",
          name: "notes-local",
          server: "notes-local",
          tools: 0,
          plugin: { id: "notes@market", name: "notes" },
          scope: "plugin:notes@market",
        }),
        originEntry({
          key: "k-off",
          name: "off-server",
          server: "off-server",
          tools: 0,
          plugin: { id: "off@market", name: "off" },
          pluginDisabled: true,
        }),
      ]),
    );
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce({
      ...REVIEW,
      commands: [
        {
          name: "notes-local",
          transport: "stdio",
          command: "node /home/me/.claude/plugins/notes/server.js",
          source: "~/.claude/plugins/notes/.mcp.json",
          scope: null,
          cwd: "~/.claude/plugins/notes",
          plugin: { id: "notes@market", name: "notes" },
        },
      ],
    });
    renderPanel();

    const card = await screen.findByRole("region", { name: "Available at Claude Code" });
    expect(within(card).getByText(/Claude Code · plugin notes$/)).toBeInTheDocument();
    expect(within(card).getByText(/plugin off \(turned off\)/)).toBeInTheDocument();
    expect(within(card).queryByText(/project plugin:/)).toBeNull();
    await fireEvent.click(within(card).getByRole("button", { name: "Link notes-local" }));
    const review = await screen.findByRole("region", { name: "Review commands" });
    expect(within(review).getByText(/· plugin notes/)).toBeInTheDocument();
    expect(within(review).getByText("Runs in ~/.claude/plugins/notes")).toBeInTheDocument();
  });
});

describe("ConnectionsPanel S1 fixes", () => {
  it("reads the origins again on focus at most every 15 seconds", async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      renderPanel();
      await waitFor(() => expect(window.openbot.connections.listOrigins).toHaveBeenCalledTimes(1));
      await screen.findByRole("region", { name: "Available at Codex" });

      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
      now += 5_000;
      window.dispatchEvent(new Event("focus"));
      expect(window.openbot.connections.listOrigins).toHaveBeenCalledTimes(1);

      now += 15_000;
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(window.openbot.connections.listOrigins).toHaveBeenCalledTimes(2));
    } finally {
      clock.mockRestore();
    }
  });

  it("shows the risk of a single risky entry linked from the screen", async () => {
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce({
      ...singlePreview({
        name: "Synthetic Bank",
        defaultSelected: false,
        risk: "Payments or finance",
      }),
      proposalId: "proposal_bank",
    });
    renderPanel();

    await fireEvent.click(await screen.findByRole("button", { name: "Link Synthetic Bank" }));

    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(
      within(preview).getByText("Risky: Payments or finance. Check it before you save."),
    ).toBeInTheDocument();
  });

  it("reads the origins again after a link is saved", async () => {
    vi.mocked(window.openbot.connections.previewOrigin).mockResolvedValueOnce({
      ...singlePreview({}),
      proposalId: "proposal_gmail",
    });
    vi.mocked(window.openbot.connections.confirmProposal).mockResolvedValueOnce([
      { ...CONNECTION, id: "conn_gmail", name: "Gmail", state: "testing" },
    ]);
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Link Gmail" }));
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    const before = vi.mocked(window.openbot.connections.listOrigins).mock.calls.length;

    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(vi.mocked(window.openbot.connections.listOrigins).mock.calls.length).toBeGreaterThan(
        before,
      ),
    );
  });
});

describe("ConnectionsPanel catalog entry from the assistant", () => {
  it("opens the add dialog when the assistant opens an entry, and clears it on close", async () => {
    const changes: Array<string | null> = [];
    let open: (entryId: string | null) => void = () => undefined;
    render(() => {
      const [entry, setEntry] = createSignal<string | null>(null);
      open = setEntry;
      return (
        <ConnectionsPanel
          agentStatus={READY}
          connections={[]}
          setup={null}
          onConnectionsChange={() => undefined}
          onSetupChange={() => undefined}
          directFlow={null}
          onDirectFlowChange={() => undefined}
          catalogEntry={entry()}
          onCatalogEntryChange={(value) => {
            changes.push(value);
            setEntry(value);
          }}
          onClose={vi.fn()}
        />
      );
    });
    expect(screen.queryByRole("region", { name: "Add a server" })).toBeNull();
    open("notion");
    const dialog = await screen.findByRole("region", { name: "Add a server" });
    expect(within(dialog).getByRole("region", { name: "Known services" })).toBeInTheDocument();
    // The dialog opens on that entry's details.
    expect(await within(dialog).findByRole("heading", { name: "Notion" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Connect Notion" })).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole("button", { name: "All services" }));
    await fireEvent.click(
      within(dialog).getAllByRole("button", { name: "Cancel" })[0] as HTMLElement,
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "Add a server" })).toBeNull());
    expect(changes).toEqual([null]);
  });
});

describe("ConnectionsPanel saved note after a catalog queue", () => {
  const NAMES: Record<string, string> = {
    gmail: "Gmail",
    drive: "Google Drive",
    calendar: "Google Calendar",
  };
  const address = (serverId: string) => `https://${serverId}mcp.example.test/mcp/v1`;
  function flowFor(serverId: string, stage: DirectAddSnapshot["stage"]): DirectAddSnapshot {
    return {
      flowId: `flow_${serverId}`,
      stage,
      target: address(serverId),
      kind: "http",
      explanation: null,
      error: null,
      canUseKey: false,
      secretStorageUnavailable: false,
      preview:
        stage === "preview"
          ? {
              proposalId: `flow_${serverId}`,
              origin: "direct",
              via: "Directly from Bastion",
              rejected: [],
              items: [
                {
                  itemId: "direct",
                  name: NAMES[serverId] ?? serverId,
                  server: serverId,
                  app: null,
                  tools: [{ name: "list_items", description: "List" }],
                  testRead: null,
                  testCandidates: [],
                  testReadSource: null,
                  needsSignIn: false,
                  defaultSelected: true,
                  direct: {
                    auth: "oauth",
                    transport: "streamable-http",
                    address: address(serverId),
                  },
                  writeTools: [],
                },
              ],
            }
          : null,
      reconnectOf: null,
      command: null,
      canChooseMethod: true,
      config: {
        form: "login",
        headers: [],
        clientId: "own-client-SYNTH",
        hasClientSecret: true,
        authorizationServer: "https://accounts.example.test",
        scopes: null,
      },
      redirectUrl: "http://127.0.0.1:27180/callback",
      warning: null,
      editOf: null,
      errorStep: null,
      catalog: { entryId: "google", serverId },
    };
  }
  function savedFor(serverId: string): McpConnection {
    return {
      ...CONNECTION,
      id: `conn_${serverId}`,
      name: NAMES[serverId] ?? serverId,
      origin: "direct",
      reference: {
        kind: "direct",
        transport: "streamable-http",
        url: address(serverId),
        auth: "oauth",
      },
      state: "testing",
      failure: null,
      reason: null,
    };
  }

  it("names every connection the queue saved, not only the last one", async () => {
    const connections = window.openbot.connections as unknown as Record<string, unknown>;
    connections.startDirectCatalog = vi.fn(async (_entry: string, serverId: string) =>
      flowFor(serverId, "needs-login"),
    );
    connections.loginDirect = vi.fn(async (flowId: string) => flowFor(flowId.slice(5), "preview"));
    connections.confirmDirect = vi.fn(async (flowId: string) => ({
      flow: null,
      connection: savedFor(flowId.slice(5)),
    }));
    connections.cancelDirect = vi.fn().mockResolvedValue(undefined);
    let open: (entryId: string | null) => void = () => undefined;
    render(() => {
      const [entry, setEntry] = createSignal<string | null>(null);
      const [saved, setSaved] = createSignal<McpConnection[]>([]);
      const [flow, setFlow] = createSignal<DirectAddSnapshot | null>(null);
      open = setEntry;
      return (
        <ConnectionsPanel
          agentStatus={READY}
          connections={saved()}
          setup={null}
          onConnectionsChange={setSaved}
          onSetupChange={() => undefined}
          directFlow={flow()}
          onDirectFlowChange={setFlow}
          catalogEntry={entry()}
          onCatalogEntryChange={setEntry}
          onClose={vi.fn()}
        />
      );
    });
    open("google");
    const dialog = await screen.findByRole("region", { name: "Add a server" });
    await fireEvent.click(await within(dialog).findByRole("button", { name: "Connect Gmail" }));
    for (let index = 0; index < 3; index += 1) {
      const signIn = await screen.findByRole("button", { name: "Sign in in browser" });
      await waitFor(() => expect(signIn).toBeEnabled());
      await fireEvent.click(signIn);
      const connect = await screen.findByRole("button", { name: "Connect" });
      await waitFor(() => expect(connect).toBeEnabled());
      await fireEvent.click(connect);
    }
    await waitFor(() => expect(screen.queryByRole("region", { name: "Add a server" })).toBeNull());
    expect(connections.confirmDirect).toHaveBeenCalledTimes(3);
    const note = screen
      .getAllByRole("status")
      .find((element) => element.textContent?.startsWith("Saved "));
    expect(note).toHaveTextContent("Saved Gmail, Google Drive and Google Calendar.");
  });
});
