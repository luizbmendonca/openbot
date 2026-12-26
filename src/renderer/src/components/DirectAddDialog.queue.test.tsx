import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionPreview, DirectAddSnapshot, McpConnection } from "../../../shared/ipc";
import { DirectAddDialog } from "./DirectAddDialog";

// The picker hands the dialog the servers the person checked (Gmail first, then the others).
vi.mock("./CatalogPicker", () => ({
  CatalogPicker: (props: {
    selected: string | null;
    initialServerIds?: readonly string[] | null;
    onStart: (entryId: string, serverId: string, answer?: string, queued?: string[]) => void;
  }) => (
    <>
      <p data-testid="picker-state">
        {props.selected ?? "search"}: {(props.initialServerIds ?? []).join(",")}
      </p>
      <button
        type="button"
        onClick={() => props.onStart("google", "gmail", undefined, ["drive", "calendar"])}
      >
        Connect Gmail and more
      </button>
    </>
  ),
  CatalogGuide: () => null,
}));

const BASE: DirectAddSnapshot = {
  flowId: "flow_synthetic",
  stage: "needs-login",
  target: "https://gmailmcp.example.test/mcp/v1",
  kind: "http",
  explanation: null,
  error: null,
  canUseKey: false,
  secretStorageUnavailable: false,
  preview: null,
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
};

function flowFor(serverId: string, stage: DirectAddSnapshot["stage"] = "needs-login") {
  return {
    ...BASE,
    flowId: `flow_${serverId}`,
    stage,
    catalog: { entryId: "google", serverId },
    ...(stage === "preview" ? { preview: previewFor(serverId) } : {}),
  };
}

function previewFor(serverId: string): ConnectionPreview {
  return {
    proposalId: `flow_${serverId}`,
    origin: "direct",
    via: "Directly from Bastion",
    rejected: [],
    items: [
      {
        itemId: "direct",
        name: serverId,
        server: serverId,
        app: null,
        tools: [{ name: "list_items", description: "List" }],
        testRead: null,
        testCandidates: [],
        testReadSource: null,
        needsSignIn: false,
        defaultSelected: true,
        direct: { auth: "oauth", transport: "streamable-http", address: BASE.target },
        writeTools: [],
      },
    ],
  };
}

function savedFor(serverId: string): McpConnection {
  return {
    id: `conn_${serverId}`,
    name: serverId,
    origin: "direct",
    reference: { kind: "direct", transport: "streamable-http", url: BASE.target, auth: "oauth" },
    tools: [],
    testRead: null,
    state: "testing",
    failure: null,
    reason: null,
    createdAt: "2026-12-19T00:00:00.000Z",
    testedAt: null,
  };
}

let currentFlow: () => DirectAddSnapshot | null = () => null;
// The flow as the backend's direct-add event sets it.
let emitFlow: (flow: DirectAddSnapshot | null) => void = () => undefined;
// The catalog entry the assistant opens (catalog-open).
let openEntry: (entryId: string | null) => void = () => undefined;

function renderDialog() {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(() => {
    const [flow, setFlow] = createSignal<DirectAddSnapshot | null>(null);
    const [entry, setEntry] = createSignal<string | null>(null);
    currentFlow = flow;
    emitFlow = setFlow;
    openEntry = setEntry;
    return (
      <DirectAddDialog
        flow={flow()}
        onFlowChange={setFlow}
        onClose={onClose}
        onSaved={onSaved}
        initialEntryId={entry()}
      />
    );
  });
  return { onClose, onSaved };
}

const api = () => window.openbot.connections as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      connections: {
        startDirectCatalog: vi.fn(async (_entry: string, serverId: string) => flowFor(serverId)),
        loginDirect: vi.fn(async (flowId: string) => flowFor(flowId.slice(5), "preview")),
        confirmDirect: vi.fn(async (flowId: string) => ({
          flow: null,
          connection: savedFor(flowId.slice(5)),
        })),
        cancelDirect: vi.fn().mockResolvedValue(undefined),
      },
    },
  });
});

/** Signs in and connects the server shown now. */
async function connectShown(): Promise<void> {
  const signIn = await screen.findByRole("button", { name: "Sign in in browser" });
  await waitFor(() => expect(signIn).toBeEnabled());
  await fireEvent.click(signIn);
  const connect = await screen.findByRole("button", { name: "Connect" });
  await waitFor(() => expect(connect).toBeEnabled());
  await fireEvent.click(connect);
}

describe("DirectAddDialog catalog queue", () => {
  it("starts each checked server after the previous one is saved, with its progress", async () => {
    const { onSaved, onClose } = renderDialog();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail and more" }));
    expect(api().startDirectCatalog).toHaveBeenCalledWith("google", "gmail");
    expect(await screen.findByTestId("direct-add-queue")).toHaveTextContent("1 of 3: Gmail");

    await connectShown();
    await waitFor(() => expect(api().startDirectCatalog).toHaveBeenCalledWith("google", "drive"));
    const progress = await screen.findByTestId("direct-add-queue");
    await waitFor(() => expect(progress).toHaveTextContent("2 of 3: Google Drive"));
    expect(progress).toHaveTextContent("Saved: Gmail.");
    expect(onSaved).toHaveBeenCalledWith(savedFor("gmail"), { keepOpen: true });
    // The app is already filled in: the person only signs in again.
    expect(screen.getByText("own-client-SYNTH")).toBeInTheDocument();

    await connectShown();
    await waitFor(() =>
      expect(screen.getByTestId("direct-add-queue")).toHaveTextContent("3 of 3: Google Calendar"),
    );
    await connectShown();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(3));
    expect(api().startDirectCatalog).toHaveBeenCalledTimes(3);
    expect(currentFlow()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // The dialog stays open while the queue goes on; the last save lets it close.
    expect(onSaved.mock.calls.map((call) => call[1]?.keepOpen ?? false)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("keeps the dialog on the entry, with the rest checked, when the next server cannot start", async () => {
    api().startDirectCatalog?.mockImplementation(async (_entry: string, serverId: string) => {
      if (serverId === "drive") throw new Error("Google did not answer.");
      return flowFor(serverId);
    });
    const { onSaved, onClose } = renderDialog();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail and more" }));
    await connectShown();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved Gmail. Bastion could not start Google Drive: Google did not answer.",
    );
    // Gmail stays saved; the dialog shows Google's details with Drive and Calendar to retry.
    expect(onSaved).toHaveBeenCalledWith(savedFor("gmail"), { keepOpen: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(currentFlow()).toBeNull();
    expect(screen.getByTestId("picker-state")).toHaveTextContent("google: drive,calendar");
    expect(api().cancelDirect).not.toHaveBeenCalled();
  });

  it("stops the queue the same way when the next server's flow fails", async () => {
    api().startDirectCatalog?.mockImplementation(async (_entry: string, serverId: string) =>
      serverId === "drive"
        ? { ...flowFor("drive", "failed"), explanation: "The server refused the connection." }
        : flowFor(serverId),
    );
    const { onSaved, onClose } = renderDialog();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail and more" }));
    await connectShown();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved Gmail. Bastion could not start Google Drive: The server refused the connection.",
    );
    expect(onSaved).toHaveBeenCalledWith(savedFor("gmail"), { keepOpen: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(currentFlow()).toBeNull();
    expect(screen.getByTestId("picker-state")).toHaveTextContent("google: drive,calendar");
    // The failed flow is closed; Calendar is not started behind it.
    expect(api().cancelDirect).toHaveBeenCalledWith("flow_drive");
    expect(api().startDirectCatalog).not.toHaveBeenCalledWith("google", "calendar");
  });

  it("never hides the next server's flow behind a catalog the assistant opens meanwhile", async () => {
    let release: () => void = () => undefined;
    api().startDirectCatalog?.mockImplementation(async (_entry: string, serverId: string) => {
      if (serverId === "drive") await new Promise<void>((resolve) => (release = resolve));
      return flowFor(serverId);
    });
    // The backend reports no flow once Gmail is saved, as its direct-add event does.
    api().confirmDirect?.mockImplementation(async (flowId: string) => {
      emitFlow(null);
      return { flow: null, connection: savedFor(flowId.slice(5)) };
    });
    renderDialog();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail and more" }));
    await connectShown();
    await waitFor(() => expect(api().startDirectCatalog).toHaveBeenCalledWith("google", "drive"));
    openEntry("google");
    release();
    await waitFor(() => expect(currentFlow()?.flowId).toBe("flow_drive"));
    expect(await screen.findByTestId("direct-add-queue")).toHaveTextContent("2 of 3: Google Drive");
    expect(screen.getByRole("button", { name: "Sign in in browser" })).toBeInTheDocument();
    expect(screen.queryByTestId("picker-state")).not.toBeInTheDocument();
  });

  it("stops the queue on cancel and keeps what was already saved", async () => {
    const { onSaved, onClose } = renderDialog();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail and more" }));
    await connectShown();
    await waitFor(() => expect(screen.getByTestId("direct-add-queue")).toHaveTextContent("2 of 3"));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toBeEnabled());
    await fireEvent.click(cancel);
    expect(api().cancelDirect).toHaveBeenCalledWith("flow_drive");
    expect(onClose).toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(api().cancelDirect).not.toHaveBeenCalledWith("flow_gmail");
    expect(api().startDirectCatalog).not.toHaveBeenCalledWith("google", "calendar");
    expect(currentFlow()).toBeNull();
  });
});
