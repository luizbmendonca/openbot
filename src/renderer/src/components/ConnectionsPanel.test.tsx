import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStatus, ConnectionSetupSnapshot, McpConnection } from "../../../shared/ipc";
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
    name: "Docs",
    origin: "codex",
    server: "docs",
    app: null,
    via: "Through origin: Codex App Server",
    tools: [{ name: "read_document", description: "Read a synthetic document" }],
    testRead: { tool: "read_document", arguments: { id: "DOC-SYNTH-42" } },
  },
  error: null,
};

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
        confirmProposal: vi.fn().mockResolvedValue({ ...CONNECTION, state: "available" }),
        closeSetup: vi.fn().mockResolvedValue(undefined),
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
    const basePreview = PREVIEW_SESSION.preview as NonNullable<ConnectionSetupSnapshot["preview"]>;
    setSetup({ ...PREVIEW_SESSION, preview: { ...basePreview, tools } });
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
      return {
        ...CONNECTION,
        state: "unavailable",
        failure: "tool-error",
        reason: "Document missing",
      };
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
    let resolve: (value: McpConnection) => void = () => undefined;
    vi.mocked(window.openbot.connections.confirmProposal).mockImplementationOnce(
      () => new Promise<McpConnection>((done) => (resolve = done)),
    );
    renderPanel(READY, [CONNECTION]);
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    setSetup(PREVIEW_SESSION);
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    await fireEvent.click(within(preview).getByRole("button", { name: "Save" }));

    expect(window.openbot.connections.confirmProposal).toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    resolve({ ...CONNECTION, state: "available" });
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
      return {
        ...CONNECTION,
        state: "unavailable",
        failure: "invalid-arguments",
        reason:
          "The test read's arguments were rejected: missing fileId. Ask the assistant for a new test.",
      };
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

    const basePreview = PREVIEW_SESSION.preview as NonNullable<ConnectionSetupSnapshot["preview"]>;
    setSetup({
      ...PREVIEW_SESSION,
      preview: {
        ...basePreview,
        proposalId: "proposal_second",
        name: "Google Drive",
        server: "codex_apps",
        app: { id: "connector_drive", name: "Google Drive" },
        testRead: { tool: "google_drive_fetch", arguments: { fileId: "SYNTH-1" } },
      },
    });
    const second = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(second).getByText("Codex · codex_apps · only Google Drive")).toBeInTheDocument();
    expect(within(second).getByRole("button", { name: "Save" })).toBeEnabled();
    await fireEvent.click(within(second).getByRole("button", { name: "Save" }));
    expect(window.openbot.connections.confirmProposal).toHaveBeenLastCalledWith("proposal_second");
  });

  it("shortens a long tool list", async () => {
    const tools = Array.from({ length: 40 }, (_, index) => ({
      name: `tool_${index}`,
      description: "Synthetic",
    }));
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Configure" }));
    const basePreview = PREVIEW_SESSION.preview as NonNullable<ConnectionSetupSnapshot["preview"]>;
    setSetup({ ...PREVIEW_SESSION, preview: { ...basePreview, tools } });
    const preview = await screen.findByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText(/tool_29 and 10 more/)).toBeInTheDocument();
    expect(within(preview).queryByText(/tool_30/)).not.toBeInTheDocument();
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
