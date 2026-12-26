import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionPreview, DirectAddSnapshot, McpConnection } from "../../../shared/ipc";
import { DirectAddDialog } from "./DirectAddDialog";

const SECRET = "synthetic-key-DO-NOT-SHOW-123";

const BASE: DirectAddSnapshot = {
  flowId: "flow_synthetic",
  stage: "probing",
  target: "https://mcp.example.test/mcp",
  kind: "http",
  explanation: null,
  error: null,
  canUseKey: false,
  secretStorageUnavailable: false,
  preview: null,
  reconnectOf: null,
  command: null,
  canChooseMethod: false,
  config: null,
  redirectUrl: null,
  warning: null,
  editOf: null,
  errorStep: null,
};

const COMMAND: DirectAddSnapshot = {
  ...BASE,
  stage: "confirm-command",
  kind: "command",
  target: "npx -y @synthetic/files-server",
  command: {
    commandLine: "npx -y @synthetic/files-server",
    command: "npx",
    args: ["-y", "@synthetic/files-server"],
    runner: "npx",
    package: { name: "@synthetic/files-server", version: null },
    pinned: false,
    envNames: ["SYNTH_TOKEN"],
  },
};

const PREVIEW: ConnectionPreview = {
  proposalId: "proposal_direct",
  origin: "direct",
  via: "Directly from Bastion",
  rejected: [],
  items: [
    {
      itemId: "item_direct",
      name: "Synthetic Files",
      server: "synthetic-files",
      app: null,
      tools: [
        { name: "read_file", description: "Read a synthetic file" },
        { name: "delete_file", description: "Delete a synthetic file" },
        { name: "write_note", description: "Write a note", writes: true },
      ],
      testRead: { tool: "read_file", arguments: {} },
      testCandidates: [{ tool: "read_file", arguments: {} }],
      testReadSource: "bastion",
      needsSignIn: false,
      defaultSelected: true,
      direct: { auth: "open", transport: "streamable-http", address: BASE.target },
      writeTools: ["delete_file", "write_note"],
    },
  ],
};

const SAVED: McpConnection = {
  id: "conn_direct",
  name: "Synthetic Files",
  origin: "direct",
  reference: {
    kind: "direct",
    transport: "streamable-http",
    url: BASE.target,
    auth: "open",
  },
  tools: [],
  testRead: null,
  state: "testing",
  failure: null,
  reason: null,
  createdAt: "2026-12-13T00:00:00.000Z",
  testedAt: null,
};

let setFlow: (flow: DirectAddSnapshot | null) => void = () => undefined;
let currentFlow: () => DirectAddSnapshot | null = () => null;

function renderDialog(initial: DirectAddSnapshot | null) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const result = render(() => {
    const [flow, setFlowSignal] = createSignal<DirectAddSnapshot | null>(initial);
    setFlow = setFlowSignal;
    currentFlow = flow;
    return (
      <DirectAddDialog
        flow={flow()}
        onFlowChange={setFlowSignal}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  });
  return { ...result, onClose, onSaved };
}

const api = () => window.openbot.connections as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      connections: {
        startDirect: vi.fn().mockResolvedValue(BASE),
        submitDirectSecret: vi.fn().mockResolvedValue({ ...BASE, stage: "listing" }),
        loginDirect: vi.fn().mockResolvedValue({ ...BASE, stage: "waiting-browser" }),
        confirmDirect: vi
          .fn()
          .mockResolvedValue({ flow: { ...BASE, stage: "listing" }, connection: null }),
        cancelDirect: vi.fn().mockResolvedValue(undefined),
        configureDirect: vi.fn().mockResolvedValue({ ...BASE, stage: "probing" }),
      },
    },
  });
});

describe("DirectAddDialog", () => {
  it("starts from a pasted address and cancels the probe without saving", async () => {
    const { onClose } = renderDialog(null);
    const field = screen.getByRole("textbox", { name: "Address or command" });
    await fireEvent.input(field, { target: { value: "  https://mcp.example.test/mcp " } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(api().startDirect).toHaveBeenCalledWith("https://mcp.example.test/mcp");
    expect(await screen.findByText("Checking what this server needs…")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api().cancelDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(onClose).toHaveBeenCalled();
    expect(currentFlow()).toBeNull();
  });

  it("explains an open server and continues to the tool listing", async () => {
    renderDialog({ ...BASE, stage: "confirm-open" });
    expect(screen.getByText(/needs no sign-in or key/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().confirmDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(await screen.findByText("Listing the server's tools…")).toBeInTheDocument();
  });

  it("checks a local address the assistant proposed only when the person continues", async () => {
    api().confirmDirect.mockResolvedValueOnce({
      flow: { ...BASE, stage: "needs-key" },
      connection: null,
    });
    renderDialog({
      ...BASE,
      stage: "confirm-address",
      target: "http://127.0.0.1:8080/mcp",
      explanation: "The assistant proposed an address on this computer.",
    });
    expect(screen.getByText("http://127.0.0.1:8080/mcp")).toBeInTheDocument();
    expect(screen.getByText(/assistant proposed an address/)).toBeInTheDocument();
    expect(api().confirmDirect).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: "Check this address" }));
    expect(api().confirmDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(await screen.findByLabelText("Access key")).toBeInTheDocument();
  });

  it("sends the key from a password field and clears it right away", async () => {
    const { container } = renderDialog({ ...BASE, stage: "needs-key" });
    const key = screen.getByLabelText("Access key") as HTMLInputElement;
    expect(key.type).toBe("password");
    expect(key.getAttribute("autocomplete")).toBe("off");
    await fireEvent.input(key, { target: { value: SECRET } });
    await fireEvent.input(screen.getByLabelText("Header name"), {
      target: { value: "X-API-Key" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Use key" }));

    expect(api().submitDirectSecret).toHaveBeenCalledWith("flow_synthetic", {
      value: SECRET,
      header: "X-API-Key",
    });
    expect(key.value).toBe("");
    await screen.findByText("Listing the server's tools…");
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it("refuses to take a key when the computer offers no secure storage", () => {
    renderDialog({ ...BASE, stage: "needs-key", secretStorageUnavailable: true });
    expect(screen.getByText(/offers no secure storage/)).toBeInTheDocument();
    expect(screen.getByLabelText("Access key")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Use key" })).toBeDisabled();
  });

  it("signs in through the browser, or takes a key instead", async () => {
    renderDialog({ ...BASE, stage: "needs-login", canUseKey: true });
    expect(screen.getByText(/signs you in through the browser/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "I have an access key" }));
    expect(screen.getByLabelText("Access key")).toBeInTheDocument();

    setFlow({ ...BASE, stage: "needs-login", canUseKey: false });
    expect(screen.queryByRole("button", { name: "I have an access key" })).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Sign in in browser" }));
    expect(api().loginDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(await screen.findByText(/Waiting for you to finish signing in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("shows the command, warns about an unpinned version and sends env values securely", async () => {
    const { container } = renderDialog(COMMAND);
    expect(screen.getByText("npx -y @synthetic/files-server")).toBeInTheDocument();
    expect(screen.getByText("@synthetic/files-server (no version)")).toBeInTheDocument();
    expect(screen.getByText(/Version not pinned/)).toBeInTheDocument();
    const env = screen.getByLabelText("SYNTH_TOKEN") as HTMLInputElement;
    expect(env.type).toBe("password");
    await fireEvent.input(env, { target: { value: SECRET } });
    api().submitDirectSecret.mockResolvedValueOnce(COMMAND);
    await fireEvent.click(screen.getByRole("button", { name: "Run and list tools" }));

    expect(api().submitDirectSecret).toHaveBeenCalledWith("flow_synthetic", {
      env: { SYNTH_TOKEN: SECRET },
    });
    expect(env.value).toBe("");
    await waitFor(() => expect(api().confirmDirect).toHaveBeenCalledWith("flow_synthetic"));
    await screen.findByText("Listing the server's tools…");
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it("runs a command without env values straight away and lets the person edit it", async () => {
    renderDialog({
      ...COMMAND,
      command: {
        ...(COMMAND.command as NonNullable<DirectAddSnapshot["command"]>),
        pinned: true,
        envNames: [],
        package: { name: "@synthetic/files-server", version: "1.2.3" },
      },
    });
    expect(screen.queryByText(/Version not pinned/)).toBeNull();
    expect(screen.getByText("@synthetic/files-server@1.2.3")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Edit command" }));
    const field = screen.getByRole("textbox", {
      name: "Address or command",
    }) as HTMLTextAreaElement;
    expect(field.value).toBe("npx -y @synthetic/files-server");
    await fireEvent.input(field, { target: { value: "npx -y @synthetic/files-server@1.2.4" } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().startDirect).toHaveBeenCalledWith("npx -y @synthetic/files-server@1.2.4");
    expect(api().submitDirectSecret).not.toHaveBeenCalled();
  });

  it("keeps the declared variable names when the person edits the command", async () => {
    renderDialog(COMMAND);
    await fireEvent.click(screen.getByRole("button", { name: "Edit command" }));
    const field = screen.getByRole("textbox", {
      name: "Address or command",
    }) as HTMLTextAreaElement;
    expect(field.value).toBe("SYNTH_TOKEN= npx -y @synthetic/files-server");
    await fireEvent.input(field, {
      target: { value: "SYNTH_TOKEN= npx -y @synthetic/files-server@1.2.4" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().startDirect).toHaveBeenCalledWith(
      "SYNTH_TOKEN= npx -y @synthetic/files-server@1.2.4",
    );
  });

  it("explains a server that does not register Bastion and offers a key", async () => {
    const { onClose } = renderDialog({
      ...BASE,
      stage: "explained",
      canUseKey: true,
      explanation: "This service does not let Bastion register itself.",
    });
    expect(
      screen.getByText("This service does not let Bastion register itself."),
    ).toBeInTheDocument();
    expect(screen.getByText("Nothing was saved.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "I have an access key" }));
    const key = screen.getByLabelText("Access key") as HTMLInputElement;
    await fireEvent.input(key, { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Use key" }));
    expect(api().submitDirectSecret).toHaveBeenCalledWith("flow_synthetic", { value: SECRET });
    expect(key.value).toBe("");

    setFlow({ ...BASE, stage: "explained", explanation: "Still not supported." });
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(api().cancelDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(onClose).toHaveBeenCalled();
  });

  it("previews the whole server with the tools that write or delete and connects", async () => {
    api().confirmDirect.mockResolvedValueOnce({ flow: null, connection: SAVED });
    const { onSaved } = renderDialog({ ...BASE, stage: "preview", preview: PREVIEW });
    const card = screen.getByRole("region", { name: "Connection preview" });
    expect(within(card).getByText("Synthetic Files")).toBeInTheDocument();
    expect(within(card).getByText(/connects the whole server/)).toHaveTextContent(
      "including the 2 that write or delete",
    );
    const tools = within(card).getByRole("list", { name: "Tools" });
    const deleteRow = within(tools).getByText("delete_file").closest("li") as HTMLElement;
    expect(deleteRow).toHaveClass("direct-add-tool-writes");
    expect(within(deleteRow).getByText("writes or deletes")).toBeInTheDocument();
    const readRow = within(tools).getByText("read_file").closest("li") as HTMLElement;
    expect(readRow).not.toHaveClass("direct-add-tool-writes");

    await fireEvent.click(within(card).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
    expect(currentFlow()).toBeNull();
  });

  it("shows waiting stages while listing and saving", () => {
    renderDialog({ ...BASE, stage: "saving" });
    expect(screen.getByText("Saving and testing the connection…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    setFlow({ ...BASE, stage: "listing" });
    expect(screen.getByText("Listing the server's tools…")).toBeInTheDocument();
  });

  it("shows a failure with Edit and Close, and any step error inline", async () => {
    renderDialog({
      ...BASE,
      stage: "failed",
      explanation: "The server did not answer.",
      error: "Use the secure field for the token, not the command.",
    });
    expect(screen.getByText("The server did not answer.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Use the secure field");
    await fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(
      (screen.getByRole("textbox", { name: "Address or command" }) as HTMLTextAreaElement).value,
    ).toBe(BASE.target);
  });

  it("does not put a masked address back in the field on Edit", async () => {
    renderDialog({ ...BASE, stage: "failed", target: "https://mcp.example.test/s/••••/mcp" });
    await fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(
      (screen.getByRole("textbox", { name: "Address or command" }) as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it("shows a step error inline and keeps the stage", () => {
    renderDialog({ ...BASE, stage: "needs-key", error: "The key was refused." });
    expect(screen.getByRole("alert")).toHaveTextContent("The key was refused.");
    expect(screen.getByLabelText("Access key")).toBeInTheDocument();
  });

  it("takes a key on the sign-in step and shows the server's refusal", async () => {
    renderDialog({ ...BASE, stage: "needs-login", canUseKey: true });
    api().submitDirectSecret.mockResolvedValueOnce({
      ...BASE,
      stage: "needs-login",
      canUseKey: true,
      error: "The server did not accept this key.",
    });
    await fireEvent.click(screen.getByRole("button", { name: "I have an access key" }));
    await fireEvent.input(screen.getByLabelText("Access key"), { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Use key" }));
    expect(api().submitDirectSecret).toHaveBeenCalledWith("flow_synthetic", { value: SECRET });
    expect(await screen.findByRole("alert")).toHaveTextContent("did not accept this key");
  });

  it("takes a key after the registration explanation, or shows why it cannot", async () => {
    renderDialog({
      ...BASE,
      stage: "explained",
      canUseKey: true,
      explanation: "The server refused to register Bastion.",
    });
    await fireEvent.click(screen.getByRole("button", { name: "I have an access key" }));
    await fireEvent.input(screen.getByLabelText("Access key"), { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Use key" }));
    expect(api().submitDirectSecret).toHaveBeenCalledWith("flow_synthetic", { value: SECRET });
    expect(await screen.findByText("Listing the server's tools…")).toBeInTheDocument();

    setFlow({
      ...BASE,
      stage: "explained",
      canUseKey: true,
      secretStorageUnavailable: true,
      error: "This computer offers no secure storage for the key, so Bastion won't save it.",
    });
    await fireEvent.click(screen.getByRole("button", { name: "I have an access key" }));
    expect(screen.getByLabelText("Access key")).toBeDisabled();
    expect(
      screen
        .getAllByRole("alert")
        .map((alert) => alert.textContent)
        .join(" "),
    ).toMatch(/won't save it/);
  });

  it("opens the sign-in again or switches to a key while the browser is open", async () => {
    renderDialog({ ...BASE, stage: "waiting-browser", canUseKey: true });
    expect(screen.getByText(/Waiting for you to finish signing in/)).toBeInTheDocument();
    api().loginDirect.mockResolvedValueOnce({ ...BASE, stage: "preview", preview: PREVIEW });
    await fireEvent.click(screen.getByRole("button", { name: "Open the sign-in again" }));
    expect(api().loginDirect).toHaveBeenCalledWith("flow_synthetic");
    await waitFor(() => expect(currentFlow()?.stage).toBe("preview"));

    setFlow({ ...BASE, stage: "waiting-browser", canUseKey: true });
    await fireEvent.click(screen.getByRole("button", { name: "I have an access key" }));
    await fireEvent.input(screen.getByLabelText("Access key"), { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Use key" }));
    expect(api().submitDirectSecret).toHaveBeenCalledWith("flow_synthetic", { value: SECRET });
  });

  it("chooses headers: names in text fields, values only in password fields cleared at once", async () => {
    const { container } = renderDialog({
      ...BASE,
      stage: "choose-method",
      canChooseMethod: true,
      canUseKey: true,
      explanation: "This server refuses requests without credentials.",
      config: {
        form: "headers",
        headers: [{ name: "Authorization", hasValue: false }],
        clientId: null,
        hasClientSecret: false,
        authorizationServer: null,
        scopes: null,
      },
    });
    expect(screen.getByText(/refuses requests without credentials/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Headers" })).toBeChecked();
    expect(screen.queryByText("Set up manually")).toBeNull();
    const firstName = screen.getByLabelText("Header 1 name") as HTMLInputElement;
    expect(firstName.value).toBe("Authorization");
    await fireEvent.input(firstName, { target: { value: "X-Proxy-Client" } });
    const firstValue = screen.getByLabelText("Header 1 value") as HTMLInputElement;
    expect(firstValue.type).toBe("password");
    await fireEvent.input(firstValue, { target: { value: `${SECRET}-a` } });
    await fireEvent.click(screen.getByRole("button", { name: "Add header" }));
    await fireEvent.input(screen.getByLabelText("Header 2 name"), {
      target: { value: "X-Proxy-Token" },
    });
    const secondValue = screen.getByLabelText("Header 2 value") as HTMLInputElement;
    expect(secondValue.type).toBe("password");
    await fireEvent.input(secondValue, { target: { value: `${SECRET}-b` } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(api().configureDirect).toHaveBeenCalledWith("flow_synthetic", {
      form: "headers",
      headers: [
        { name: "X-Proxy-Client", value: `${SECRET}-a` },
        { name: "X-Proxy-Token", value: `${SECRET}-b` },
      ],
    });
    expect(firstValue.value).toBe("");
    expect(secondValue.value).toBe("");
    expect(container.innerHTML).not.toContain(SECRET);
    expect(await screen.findByText("Checking what this server needs…")).toBeInTheDocument();
  });

  it("offers the login with the person's own client and shows the redirect URL to copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    api().configureDirect.mockResolvedValueOnce({
      ...BASE,
      stage: "needs-login",
      redirectUrl: "http://127.0.0.1:27180/callback",
      config: {
        form: "login",
        headers: [],
        clientId: "own-client-SYNTH",
        hasClientSecret: true,
        authorizationServer: null,
        scopes: null,
      },
    });
    const { container } = renderDialog({
      ...BASE,
      stage: "choose-method",
      canChooseMethod: true,
      explanation: "This server does not let Bastion register itself.",
      redirectUrl: "http://127.0.0.1:27180/callback",
      config: {
        form: "login",
        headers: [],
        clientId: null,
        hasClientSecret: false,
        authorizationServer: null,
        scopes: null,
      },
    });
    expect(screen.getByRole("radio", { name: "Sign in through the browser" })).toBeChecked();
    expect(screen.getByLabelText("Redirect URL")).toHaveValue("http://127.0.0.1:27180/callback");
    expect(screen.getByLabelText("Redirect URL")).toHaveProperty("readOnly", true);
    await fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("http://127.0.0.1:27180/callback");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();

    await fireEvent.input(screen.getByLabelText("Client ID"), {
      target: { value: " own-client-SYNTH " },
    });
    // Outside the catalog the service may not need a secret.
    expect(screen.getByText("Client secret (optional)")).toBeInTheDocument();
    const secret = screen.getByLabelText("Client secret") as HTMLInputElement;
    expect(secret.type).toBe("password");
    await fireEvent.input(secret, { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).toHaveBeenCalledWith("flow_synthetic", {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: SECRET,
    });
    expect(secret.value).toBe("");

    // Before signing in, the needs-login step names the app and the redirect URL again.
    expect(await screen.findByText(/signs in with your app/)).toBeInTheDocument();
    expect(screen.getByText("own-client-SYNTH")).toBeInTheDocument();
    expect(screen.getByLabelText("Redirect URL")).toHaveValue("http://127.0.0.1:27180/callback");
    await fireEvent.click(screen.getByRole("button", { name: "Sign in in browser" }));
    expect(api().loginDirect).toHaveBeenCalledWith("flow_synthetic");
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it("sets up an automatic outcome by hand", async () => {
    api().configureDirect.mockResolvedValueOnce({ ...BASE, stage: "listing" });
    renderDialog({ ...BASE, stage: "confirm-open", canChooseMethod: true });
    await fireEvent.click(screen.getByRole("button", { name: "Set up manually" }));
    expect(screen.getByRole("group", { name: "How this server connects" })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("radio", { name: "No sign-in" }));
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).toHaveBeenCalledWith("flow_synthetic", { form: "open" });
    expect(await screen.findByText("Listing the server's tools…")).toBeInTheDocument();
  });
  const CHOOSE: DirectAddSnapshot = {
    ...BASE,
    stage: "choose-method",
    canChooseMethod: true,
    redirectUrl: "http://127.0.0.1:27180/callback",
    config: {
      form: "headers",
      headers: [],
      clientId: null,
      hasClientSecret: false,
      authorizationServer: null,
      scopes: null,
    },
  };

  it("keeps header values when a name is wrong, and clears them once sent", async () => {
    renderDialog(CHOOSE);
    const name = screen.getByLabelText("Header 1 name") as HTMLInputElement;
    const value = screen.getByLabelText("Header 1 value") as HTMLInputElement;
    await fireEvent.input(name, { target: { value: "Content-Type" } });
    await fireEvent.input(value, { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/valid header name/);
    expect(value.value).toBe(SECRET);

    await fireEvent.click(screen.getByRole("button", { name: "Add header" }));
    await fireEvent.input(name, { target: { value: "X-Proxy-Token" } });
    await fireEvent.input(screen.getByLabelText("Header 2 name"), {
      target: { value: "x-proxy-token" },
    });
    await fireEvent.input(screen.getByLabelText("Header 2 value"), { target: { value: "b" } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/listed twice/);
    expect(value.value).toBe(SECRET);

    await fireEvent.click(screen.getByRole("button", { name: "Remove header 2" }));
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).toHaveBeenCalledWith("flow_synthetic", {
      form: "headers",
      headers: [{ name: "X-Proxy-Token", value: SECRET }],
    });
    expect(value.value).toBe("");
  });

  it("shows the names and saved values Bastion answers with", async () => {
    renderDialog(CHOOSE);
    expect((screen.getByLabelText("Header 1 value") as HTMLInputElement).placeholder).toBe("");
    setFlow({
      ...CHOOSE,
      error: "The server did not accept these headers.",
      config: {
        ...(CHOOSE.config as NonNullable<DirectAddSnapshot["config"]>),
        headers: [
          { name: "X-Proxy-Client", hasValue: true },
          { name: "X-Proxy-Token", hasValue: false },
        ],
      },
    });
    await waitFor(() =>
      expect((screen.getByLabelText("Header 1 name") as HTMLInputElement).value).toBe(
        "X-Proxy-Client",
      ),
    );
    expect((screen.getByLabelText("Header 1 value") as HTMLInputElement).placeholder).toBe(
      "Saved; leave empty to keep",
    );
    expect((screen.getByLabelText("Header 2 value") as HTMLInputElement).placeholder).toBe("");
    // A saved value may stay empty; one Bastion does not hold may not.
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/Enter a value for X-Proxy-Token/)).toBeInTheDocument();
    expect(api().configureDirect).not.toHaveBeenCalled();
  });

  it("disables header values and the client secret without secure storage", async () => {
    renderDialog({ ...CHOOSE, secretStorageUnavailable: true });
    expect(screen.getByLabelText("Header 1 value")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByText(/offers no secure storage/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("radio", { name: "Sign in through the browser" }));
    expect(screen.getByLabelText("Client secret")).toBeDisabled();
    expect(screen.getByLabelText("Client ID")).not.toBeDisabled();
  });

  it("sends a provider, pinned scopes and headers in front of the sign-in", async () => {
    renderDialog({
      ...CHOOSE,
      config: {
        form: "login",
        headers: [{ name: "Authorization", hasValue: false }],
        clientId: null,
        hasClientSecret: false,
        authorizationServer: "https://login.example.test",
        scopes: "read",
      },
    });
    expect(screen.getByLabelText("Provider address")).toHaveValue("https://login.example.test");
    expect(screen.getByLabelText("Scopes")).toHaveValue("read");
    await fireEvent.input(screen.getByLabelText("Client ID"), {
      target: { value: "own-client-SYNTH" },
    });
    await fireEvent.input(screen.getByLabelText("Scopes"), { target: { value: " read write " } });
    await fireEvent.click(screen.getByRole("button", { name: "Add header" }));
    await fireEvent.input(screen.getByLabelText("Header 2 name"), {
      target: { value: "X-Proxy-Token" },
    });
    const gate = screen.getByLabelText("Header 2 value") as HTMLInputElement;
    await fireEvent.input(gate, { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    // The Authorization row left empty is not sent with a sign-in.
    expect(api().configureDirect).toHaveBeenCalledWith("flow_synthetic", {
      form: "login",
      headers: [{ name: "X-Proxy-Token", value: SECRET }],
      clientId: "own-client-SYNTH",
      authorizationServer: "https://login.example.test",
      scopes: "read write",
    });
    expect(gate.value).toBe("");
  });

  it("keeps the Copy label when the clipboard refuses", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderDialog({
      ...CHOOSE,
      config: { ...(CHOOSE.config as NonNullable<DirectAddSnapshot["config"]>), form: "login" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("http://127.0.0.1:27180/callback");
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("keeps typed header rows when switching between headers, sign-in and open", async () => {
    renderDialog(CHOOSE);
    await fireEvent.input(screen.getByLabelText("Header 1 name"), {
      target: { value: "X-Proxy-Token" },
    });
    await fireEvent.input(screen.getByLabelText("Header 1 value"), { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("radio", { name: "Sign in through the browser" }));
    expect(screen.getByText("Headers in front of the sign-in (optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("X-Proxy-Token");
    expect(screen.getByLabelText("Header 1 value")).toHaveValue(SECRET);
    await fireEvent.click(screen.getByRole("radio", { name: "No sign-in" }));
    await fireEvent.click(screen.getByRole("radio", { name: "Headers" }));
    expect(screen.getByText("Headers Bastion sends on every request")).toBeInTheDocument();
    const value = screen.getByLabelText("Header 1 value") as HTMLInputElement;
    expect(value).toHaveValue(SECRET);
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).toHaveBeenCalledWith("flow_synthetic", {
      form: "headers",
      headers: [{ name: "X-Proxy-Token", value: SECRET }],
    });
    expect(value.value).toBe("");
  });

  const EDIT: DirectAddSnapshot = {
    ...CHOOSE,
    editOf: "conn_direct",
    explanation: "Change how Bastion connects to this server.",
    config: {
      form: "login",
      headers: [{ name: "X-Proxy-Token", hasValue: true }],
      clientId: "own-client-SYNTH",
      hasClientSecret: true,
      authorizationServer: null,
      scopes: "read",
    },
  };

  it("edits a saved connection prefilled, sending only what changed", async () => {
    // Bastion answers with the same step (for example a refused test), so the form stays.
    api().configureDirect.mockResolvedValue(EDIT);
    renderDialog(EDIT);
    expect(screen.getByRole("heading", { name: "Edit connection" })).toBeInTheDocument();
    expect(screen.getByLabelText("Server address")).toHaveValue(EDIT.target);
    expect(screen.getByRole("radio", { name: "Sign in through the browser" })).toBeChecked();
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("X-Proxy-Token");
    expect((screen.getByLabelText("Header 1 value") as HTMLInputElement).placeholder).toBe(
      "Saved; leave empty to keep",
    );
    expect(screen.getByLabelText("Client ID")).toHaveValue("own-client-SYNTH");
    expect((screen.getByLabelText("Client secret") as HTMLInputElement).placeholder).toBe(
      "Saved; leave empty to keep",
    );
    expect(screen.getByLabelText("Scopes")).toHaveValue("read");

    // Unchanged: no address is sent and the saved values stay.
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).toHaveBeenLastCalledWith("flow_synthetic", {
      form: "login",
      headers: [{ name: "X-Proxy-Token" }],
      clientId: "own-client-SYNTH",
      scopes: "read",
    });
    await waitFor(() => expect(screen.getByLabelText("Server address")).toBeEnabled());

    await fireEvent.input(screen.getByLabelText("Server address"), {
      target: { value: "https://other.example.test/mcp" },
    });
    await fireEvent.input(screen.getByLabelText("Header 1 value"), { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(api().configureDirect).toHaveBeenLastCalledWith("flow_synthetic", {
      form: "login",
      address: "https://other.example.test/mcp",
      headers: [{ name: "X-Proxy-Token", value: SECRET }],
      clientId: "own-client-SYNTH",
      scopes: "read",
    });
    expect(screen.getByLabelText("Header 1 value")).toHaveValue("");
  });

  it("saves an edit's preview as changes", () => {
    renderDialog({ ...EDIT, stage: "preview", preview: PREVIEW });
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Edit connection" })).toBeInTheDocument();
  });

  it("drops the suggested Authorization row, still empty, when switching to the sign-in", async () => {
    renderDialog({
      ...CHOOSE,
      config: {
        ...(CHOOSE.config as NonNullable<DirectAddSnapshot["config"]>),
        headers: [
          { name: "Authorization", hasValue: false },
          { name: "X-Proxy-Token", hasValue: false },
        ],
      },
    });
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("Authorization");
    await fireEvent.click(screen.getByRole("radio", { name: "Sign in through the browser" }));

    expect(screen.getByText("Headers in front of the sign-in (optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("X-Proxy-Token");
    expect(screen.queryByLabelText("Header 2 name")).toBeNull();
  });

  it("restores the dropped Authorization row when switching back to access keys", async () => {
    renderDialog({
      ...CHOOSE,
      config: {
        ...(CHOOSE.config as NonNullable<DirectAddSnapshot["config"]>),
        headers: [
          { name: "Authorization", hasValue: false },
          { name: "X-Proxy-Token", hasValue: false },
        ],
      },
    });
    await fireEvent.click(screen.getByRole("radio", { name: "Sign in through the browser" }));
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("X-Proxy-Token");
    await fireEvent.click(screen.getByRole("radio", { name: "Headers" }));
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("Authorization");
    expect(screen.getByLabelText("Header 2 name")).toHaveValue("X-Proxy-Token");
    expect(screen.queryByLabelText("Header 3 name")).toBeNull();
  });

  it("restores a lone dropped Authorization row in place of the empty one", async () => {
    renderDialog({
      ...CHOOSE,
      config: {
        ...(CHOOSE.config as NonNullable<DirectAddSnapshot["config"]>),
        headers: [{ name: "Authorization", hasValue: false }],
      },
    });
    await fireEvent.click(screen.getByRole("radio", { name: "Sign in through the browser" }));
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("");
    await fireEvent.click(screen.getByRole("radio", { name: "Headers" }));
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("Authorization");
    expect(screen.queryByLabelText("Header 2 name")).toBeNull();
  });

  it("keeps an Authorization row the person filled in when switching to the sign-in", async () => {
    renderDialog({
      ...CHOOSE,
      config: {
        ...(CHOOSE.config as NonNullable<DirectAddSnapshot["config"]>),
        headers: [{ name: "Authorization", hasValue: false }],
      },
    });
    await fireEvent.input(screen.getByLabelText("Header 1 value"), { target: { value: SECRET } });
    await fireEvent.click(screen.getByRole("radio", { name: "Sign in through the browser" }));
    expect(screen.getByLabelText("Header 1 name")).toHaveValue("Authorization");
    expect(screen.getByLabelText("Header 1 value")).toHaveValue(SECRET);
  });

  it("shows the provider and pinned scopes in an edit's preview", () => {
    const item = PREVIEW.items[0] as ConnectionPreview["items"][number];
    renderDialog({
      ...EDIT,
      stage: "preview",
      preview: {
        ...PREVIEW,
        items: [
          {
            ...item,
            direct: {
              auth: "oauth",
              transport: "streamable-http",
              address: BASE.target,
              authorizationServer: "https://login.example.test",
              scopes: "read write:notes",
            },
          },
        ],
      },
    });
    const preview = screen.getByRole("region", { name: "Connection preview" });
    expect(within(preview).getByText("Scopes")).toBeInTheDocument();
    expect(within(preview).getByText("read write:notes")).toBeInTheDocument();
    expect(within(preview).getByText("https://login.example.test")).toBeInTheDocument();
  });

  it("names the step each error stopped at", () => {
    const labels = {
      address: "address",
      certificate: "certificate",
      headers: "headers",
      redirect: "redirect URL",
      client: "client",
      scope: "scopes",
      "sign-in": "sign-in",
      unsupported: "unsupported",
    } as const;
    renderDialog({ ...BASE, stage: "failed", error: "Synthetic failure." });
    expect(screen.queryByTestId("direct-add-step")).toBeNull();
    for (const [step, label] of Object.entries(labels)) {
      setFlow({
        ...BASE,
        stage: "failed",
        error: "Synthetic failure.",
        errorStep: step as keyof typeof labels,
      });
      expect(screen.getByTestId("direct-add-step")).toHaveTextContent(`Stopped at: ${label}`);
      expect(screen.getByRole("alert")).toHaveTextContent("Synthetic failure.");
    }
  });

  it("shows the unencrypted-traffic warning up to the preview", () => {
    const warning = "Traffic to this address is not encrypted.";
    renderDialog({
      ...BASE,
      stage: "confirm-open",
      target: "http://192.168.1.20:7401/mcp",
      warning,
    });
    expect(screen.getByTestId("direct-add-warning")).toHaveTextContent(warning);
    setFlow({ ...BASE, stage: "preview", preview: PREVIEW, warning });
    expect(screen.getByTestId("direct-add-warning")).toHaveTextContent(warning);
    setFlow({ ...BASE, stage: "preview", preview: PREVIEW, warning: null });
    expect(screen.queryByTestId("direct-add-warning")).toBeNull();
  });
});
