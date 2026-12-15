import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentStatus,
  ConnectionSetupSnapshot,
  DirectAddSnapshot,
  McpConnection,
} from "../../../shared/ipc";
import { ConnectionsPanel } from "./ConnectionsPanel";

const CODEX_MISSING: AgentStatus = {
  phase: "ready",
  cliVersion: "0.144.1",
  auth: { kind: "chatgpt", email: "synthetic@example.test" },
  providers: [
    {
      id: "codex",
      state: "sign-in-required",
      version: "0.144.1",
      message: "Run `codex login` to use Codex.",
    },
  ],
  capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
  message: null,
  fullAccess: true,
};

const CODEX_CONNECTION: McpConnection = {
  id: "conn_codex",
  name: "Docs",
  origin: "codex",
  reference: { kind: "origin-app-server", server: "docs" },
  tools: [{ name: "read_document", description: "Read" }],
  testRead: { tool: "read_document", arguments: {} },
  state: "available",
  failure: null,
  reason: null,
  createdAt: "2026-12-13T00:00:00.000Z",
  testedAt: "2026-12-13T00:00:00.000Z",
};

const DIRECT_HTTP: McpConnection = {
  ...CODEX_CONNECTION,
  id: "conn_notes",
  name: "Synthetic Notes",
  origin: "direct",
  reference: {
    kind: "direct",
    transport: "streamable-http",
    url: "https://notes.example.test/mcp",
    auth: "oauth",
    headers: ["X-Proxy-Client", "X-Proxy-Token"],
    login: { client: "own", clientId: "notes-app-SYNTH" },
  },
  state: "needs-connect",
  failure: "authorization",
  reason: "The sign-in expired. Connect again.",
};

const DIRECT_COMMAND: McpConnection = {
  ...CODEX_CONNECTION,
  id: "conn_files",
  name: "Synthetic Files",
  origin: "direct",
  reference: {
    kind: "direct",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@synthetic/files-server@1.2.3"],
    package: { name: "@synthetic/files-server", version: "1.2.3" },
    envNames: [],
  },
  state: "unavailable",
  failure: "transport",
  reason: "The command exited early.",
};

const FLOW: DirectAddSnapshot = {
  flowId: "flow_synthetic",
  stage: "needs-login",
  target: "https://notes.example.test/mcp",
  kind: "http",
  explanation: null,
  error: null,
  canUseKey: false,
  secretStorageUnavailable: false,
  preview: null,
  reconnectOf: "conn_notes",
  command: null,
  canChooseMethod: false,
  config: null,
  redirectUrl: null,
  warning: null,
  editOf: null,
  errorStep: null,
};

let pushFlow: (flow: DirectAddSnapshot | null) => void = () => undefined;

function renderPanel(status: AgentStatus, initial: McpConnection[]) {
  render(() => {
    const [connections, setConnections] = createSignal<McpConnection[]>(initial);
    const [setup, setSetup] = createSignal<ConnectionSetupSnapshot | null>(null);
    const [flow, setFlow] = createSignal<DirectAddSnapshot | null>(null);
    pushFlow = setFlow;
    return (
      <ConnectionsPanel
        agentStatus={status}
        connections={connections()}
        setup={setup()}
        onConnectionsChange={setConnections}
        onSetupChange={setSetup}
        directFlow={flow()}
        onDirectFlowChange={setFlow}
        onClose={() => undefined}
      />
    );
  });
}

const api = () => window.openbot.connections as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      connections: {
        list: vi.fn().mockResolvedValue([CODEX_CONNECTION, DIRECT_HTTP, DIRECT_COMMAND]),
        test: vi.fn().mockResolvedValue(DIRECT_COMMAND),
        startSetup: vi.fn(),
        closeSetup: vi.fn().mockResolvedValue(undefined),
        startDirect: vi.fn().mockResolvedValue({ ...FLOW, stage: "probing", reconnectOf: null }),
        cancelDirect: vi.fn().mockResolvedValue(undefined),
        reconnect: vi.fn().mockResolvedValue(FLOW),
        remove: vi.fn().mockResolvedValue({
          revokeHint: "You may also revoke Bastion's access in the service's settings.",
        }),
      },
    },
  });
});

describe("ConnectionsPanel direct connections", () => {
  it("splits connections by origin and shows each direct address or command and state", async () => {
    renderPanel(CODEX_MISSING, [CODEX_CONNECTION, DIRECT_HTTP, DIRECT_COMMAND]);

    const codex = screen.getByRole("list", { name: "Linked from Codex" });
    expect(within(codex).getByText("Docs")).toBeInTheDocument();
    expect(within(codex).queryByText("Synthetic Notes")).toBeNull();

    const direct = screen.getByRole("list", { name: "Configured directly in Bastion" });
    const notes = within(direct).getByText("Synthetic Notes").closest("li") as HTMLElement;
    expect(within(notes).getByText("https://notes.example.test/mcp")).toBeInTheDocument();
    expect(
      within(notes).getByText(
        "Headers: X-Proxy-Client, X-Proxy-Token · Signs in with your app notes-app-SYNTH",
      ),
    ).toBeInTheDocument();
    expect(within(notes).getByText("Needs to connect")).toBeInTheDocument();
    expect(
      within(notes).getByRole("button", { name: "Connect again Synthetic Notes" }),
    ).toBeEnabled();

    const files = within(direct).getByText("Synthetic Files").closest("li") as HTMLElement;
    expect(within(files).getByText("npx -y @synthetic/files-server@1.2.3")).toBeInTheDocument();
    expect(within(files).getByText("Unavailable")).toBeInTheDocument();
    expect(within(files).getByText("The command exited early.")).toBeInTheDocument();
    expect(within(files).getByRole("button", { name: "Reconnect Synthetic Files" })).toBeEnabled();

    await fireEvent.click(within(files).getByRole("button", { name: "Retest Synthetic Files" }));
    expect(api().test).toHaveBeenCalledWith("conn_files");
  });

  it("opens Add even when Codex is not ready", async () => {
    renderPanel(CODEX_MISSING, []);
    expect(screen.getByRole("button", { name: "Configure" })).toBeDisabled();
    await fireEvent.click(screen.getByRole("button", { name: "Add by address or command" }));

    const dialog = screen.getByRole("region", { name: "Add a server" });
    await fireEvent.input(within(dialog).getByRole("textbox", { name: "Address or command" }), {
      target: { value: "https://notes.example.test/mcp" },
    });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(api().startDirect).toHaveBeenCalledWith("https://notes.example.test/mcp");
    expect(await screen.findByText("Checking what this server needs…")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api().cancelDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(screen.queryByRole("region", { name: "Add a server" })).toBeNull();
  });

  it("follows direct-add events and closes when the flow ends", async () => {
    renderPanel(CODEX_MISSING, [DIRECT_HTTP]);
    pushFlow({ ...FLOW, stage: "waiting-browser" });
    expect(await screen.findByText(/Waiting for you to finish signing in/)).toBeInTheDocument();
    pushFlow(null);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Add a server" })).toBeNull());
  });

  it("reconnects a connection through the same flow", async () => {
    renderPanel(CODEX_MISSING, [DIRECT_HTTP]);
    await fireEvent.click(screen.getByRole("button", { name: "Connect again Synthetic Notes" }));
    expect(api().reconnect).toHaveBeenCalledWith("conn_notes");
    const dialog = await screen.findByRole("region", { name: "Add a server" });
    expect(within(dialog).getByRole("heading", { name: "Connect again" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Sign in in browser" })).toBeInTheDocument();
  });

  it("asks before removing and then shows the revoke hint", async () => {
    renderPanel(CODEX_MISSING, [DIRECT_HTTP]);
    await fireEvent.click(screen.getByRole("button", { name: "Remove Synthetic Notes" }));
    expect(api().remove).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "Remove Synthetic Notes?" });
    await fireEvent.click(within(confirm).getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await fireEvent.click(screen.getByRole("button", { name: "Remove Synthetic Notes" }));
    await fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    expect(api().remove).toHaveBeenCalledWith("conn_notes");
    expect(
      await screen.findByText(
        "Removed Synthetic Notes. You may also revoke Bastion's access in the service's settings.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Synthetic Notes")).toBeNull();
  });
});
