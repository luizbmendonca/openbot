import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DIRECT_REDIRECT_URL } from "../../../shared/connections";
import type { ConnectionPreview, DirectAddSnapshot } from "../../../shared/ipc";
import { CatalogPicker } from "./CatalogPicker";
import { DirectAddDialog } from "./DirectAddDialog";

const BASE: DirectAddSnapshot = {
  flowId: "flow_catalog",
  stage: "probing",
  target: "https://gmailmcp.googleapis.com/mcp/v1",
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
  catalog: { entryId: "google", serverId: "gmail" },
};

const RISKY_PREVIEW: ConnectionPreview = {
  proposalId: "flow_catalog",
  origin: "direct",
  via: "mcp.stripe.com",
  rejected: [],
  items: [
    {
      itemId: "direct",
      name: "Stripe",
      server: "mcp.stripe.com",
      app: null,
      tools: [{ name: "list_balance", description: "Read the balance" }],
      testRead: { tool: "list_balance", arguments: {} },
      testCandidates: [{ tool: "list_balance", arguments: {} }],
      testReadSource: "bastion",
      needsSignIn: false,
      defaultSelected: false,
      risk: "Moves money: its tools can create refunds, payouts and transfers.",
      direct: { auth: "oauth", transport: "streamable-http", address: "https://mcp.stripe.com" },
      writeTools: [],
    },
  ],
};

function renderDialog(initial: DirectAddSnapshot | null) {
  return render(() => {
    const [flow, setFlow] = createSignal<DirectAddSnapshot | null>(initial);
    return (
      <DirectAddDialog flow={flow()} onFlowChange={setFlow} onClose={vi.fn()} onSaved={vi.fn()} />
    );
  });
}

const connections = () =>
  window.openbot.connections as unknown as Record<string, ReturnType<typeof vi.fn>>;
const openUrl = () => window.openbot.openUrl as unknown as ReturnType<typeof vi.fn>;

async function search(text: string): Promise<void> {
  await fireEvent.input(screen.getByRole("searchbox", { name: "Search known services" }), {
    target: { value: text },
  });
}

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      openUrl: vi.fn().mockResolvedValue(undefined),
      connections: {
        startDirect: vi.fn().mockResolvedValue(BASE),
        startDirectCatalog: vi.fn().mockResolvedValue(BASE),
        confirmDirect: vi.fn().mockResolvedValue({ flow: null, connection: null }),
        cancelDirect: vi.fn().mockResolvedValue(undefined),
      },
    },
  });
});

describe("catalog of known services", () => {
  it("shows what Google asks before starting, its guide, and starts Gmail by ids only", async () => {
    renderDialog(null);
    // Pasting an address stays available in the same dialog.
    expect(screen.getByRole("textbox", { name: "Address or command" })).toBeInTheDocument();
    await search("Google");
    const result = screen.getByRole("button", { name: /^Google/ });
    expect(within(result).getByText("Your own app")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Slack/ })).toBeNull();

    await fireEvent.click(result);
    expect(screen.queryByRole("textbox", { name: "Address or command" })).toBeNull();
    expect(screen.getByText(/create an OAuth client of type Desktop app/)).toBeInTheDocument();
    expect(screen.getByText(/AI-powered agent/)).toBeInTheDocument();
    expect(screen.getByText(/after 7 days/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Redirect URL" })).toHaveValue(DIRECT_REDIRECT_URL);
    expect(screen.getByText("gmailmcp.googleapis.com")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Gmail/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Google Drive/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Google Calendar/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Google Docs/ })).not.toBeChecked();

    await fireEvent.click(screen.getByRole("button", { name: "Open console.cloud.google.com" }));
    expect(openUrl()).toHaveBeenCalledWith("https://console.cloud.google.com/auth/clients");

    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(connections().startDirectCatalog).toHaveBeenCalledWith("google", "gmail");
  });

  it("explains that Figma only accepts approved clients, with no way to connect here", async () => {
    renderDialog(null);
    await search("figma");
    const result = screen.getByRole("button", { name: /^Figma/ });
    expect(within(result).getByText("Approved clients only")).toBeInTheDocument();
    await fireEvent.click(result);
    expect(screen.getByText(/only accepts clients Figma approved/)).toBeInTheDocument();
    expect(screen.getByText(/Connect Figma in Codex/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(connections().startDirectCatalog).not.toHaveBeenCalled();
  });

  it("shows Microsoft 365 as being checked, without a connect button", async () => {
    renderDialog(null);
    await search("outlook");
    const result = screen.getByRole("button", { name: /^Microsoft 365/ });
    expect(within(result).getByText("Being checked")).toBeInTheDocument();
    await fireEvent.click(result);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
  });

  it("asks Home Assistant's address before starting and sends it as the answer", async () => {
    renderDialog(null);
    await search("home assistant");
    await fireEvent.click(screen.getByRole("button", { name: /^Home Assistant/ }));
    const connect = screen.getByRole("button", { name: "Connect Home Assistant" });
    expect(connect).toBeDisabled();
    await fireEvent.input(
      screen.getByRole("textbox", { name: "Your Home Assistant https address" }),
      {
        target: { value: " https://home.example.test " },
      },
    );
    await fireEvent.click(connect);
    expect(connections().startDirectCatalog).toHaveBeenCalledWith(
      "home-assistant",
      "home-assistant",
      "https://home.example.test",
    );
  });

  it("keeps the own-app guide next to the sign-in form of a catalog flow", () => {
    renderDialog({
      ...BASE,
      stage: "choose-method",
      canChooseMethod: true,
      redirectUrl: DIRECT_REDIRECT_URL,
      config: {
        form: "login",
        headers: [],
        clientId: null,
        hasClientSecret: false,
        authorizationServer: "https://accounts.google.com",
        scopes: "https://www.googleapis.com/auth/gmail.readonly",
      },
    });
    expect(screen.getByRole("region", { name: "Create your app at Google" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Provider address" })).toHaveValue(
      "https://accounts.google.com",
    );
    // Google requires the client secret: the field is not labelled optional.
    expect(screen.getByText("Client secret")).toBeInTheDocument();
    expect(screen.queryByText("Client secret (optional)")).toBeNull();
  });

  it("connects Stripe, its only server, and leaves the risk to the preview", async () => {
    renderDialog(null);
    await search("stripe");
    await fireEvent.click(screen.getByRole("button", { name: /^Stripe/ }));
    // One server: no checkbox, and the server is the one connected.
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/Moves money/)).toBeInTheDocument();
    const connect = screen.getByRole("button", { name: "Connect Stripe" });
    expect(connect).toBeEnabled();
    await fireEvent.click(connect);
    expect(connections().startDirectCatalog).toHaveBeenCalledWith("stripe", "stripe");
  });

  it("opens on an entry's details when given one (the assistant's catalog-open)", () => {
    render(() => (
      <DirectAddDialog
        flow={null}
        initialEntryId="notion"
        onFlowChange={vi.fn()}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />
    ));
    expect(screen.getByRole("heading", { name: "Notion" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Notion" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search known services" })).toBeNull();
  });

  it("tells, when editing a connection of a shared app, that the others keep their copy", () => {
    renderDialog({
      ...BASE,
      stage: "choose-method",
      canChooseMethod: true,
      editOf: "conn_gmail",
      redirectUrl: DIRECT_REDIRECT_URL,
      config: {
        form: "login",
        headers: [],
        clientId: "own-client-SYNTH",
        hasClientSecret: true,
        authorizationServer: "https://accounts.google.com",
        scopes: "https://www.googleapis.com/auth/gmail.readonly",
      },
    });
    expect(screen.getByTestId("direct-add-shared-app")).toHaveTextContent(
      "Other connections that use this app keep their own copy; update them too.",
    );
  });

  it("connects the checked Google servers one after another, Drive once Gmail is saved", async () => {
    const flowFor = (serverId: string, stage: DirectAddSnapshot["stage"]) => ({
      ...BASE,
      flowId: `flow_${serverId}`,
      stage,
      canChooseMethod: true,
      catalog: { entryId: "google", serverId },
      ...(stage === "preview"
        ? { preview: { ...RISKY_PREVIEW, items: [{ ...RISKY_PREVIEW.items[0], risk: undefined }] } }
        : {}),
    });
    const api = connections();
    api.startDirectCatalog?.mockImplementation(async (_entry: string, serverId: string) =>
      flowFor(serverId, "needs-login"),
    );
    api.loginDirect = vi.fn(async (flowId: string) => flowFor(flowId.slice(5), "preview"));
    api.confirmDirect?.mockImplementation(async (flowId: string) => ({
      flow: null,
      connection: { id: `conn_${flowId.slice(5)}`, name: flowId.slice(5) },
    }));
    renderDialog(null);
    await search("google");
    await fireEvent.click(screen.getByRole("button", { name: /^Google/ }));
    expect(
      screen.getByText(
        /then Google Drive, Google Calendar one after another, reusing the same app/,
      ),
    ).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(api.startDirectCatalog).toHaveBeenCalledWith("google", "gmail");
    expect(await screen.findByTestId("direct-add-queue")).toHaveTextContent("1 of 3: Gmail");
    expect(api.startDirectCatalog).not.toHaveBeenCalledWith("google", "drive");
    await fireEvent.click(await screen.findByRole("button", { name: "Sign in in browser" }));
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toBeEnabled());
    await fireEvent.click(connect);
    await waitFor(() => expect(api.startDirectCatalog).toHaveBeenCalledWith("google", "drive"));
    expect(api.confirmDirect).toHaveBeenCalledWith("flow_gmail");
    await waitFor(() =>
      expect(screen.getByTestId("direct-add-queue")).toHaveTextContent("2 of 3: Google Drive"),
    );
  });

  it("connects a risky server only once its risk is accepted", async () => {
    renderDialog({
      ...BASE,
      stage: "preview",
      catalog: { entryId: "stripe", serverId: "stripe" },
      preview: RISKY_PREVIEW,
    });
    const connect = screen.getByRole("button", { name: "Connect" });
    expect(connect).toBeDisabled();
    await fireEvent.click(screen.getByRole("checkbox", { name: "I accept this risk" }));
    expect(connect).not.toBeDisabled();
    await fireEvent.click(connect);
    expect(connections().confirmDirect).toHaveBeenCalledWith("flow_catalog", true);
  });
});

function renderPicker(initialEntryId?: string | null) {
  const onStart = vi.fn();
  const onCancel = vi.fn();
  render(() => {
    const [selected, setSelected] = createSignal<string | null>(null);
    return (
      <CatalogPicker
        busy={false}
        selected={selected()}
        onSelect={setSelected}
        onCancel={onCancel}
        onStart={onStart}
        initialEntryId={initialEntryId}
      />
    );
  });
  return { onStart, onCancel };
}

const rowNames = () =>
  within(screen.getByRole("list", { name: "Services" }))
    .getAllByRole("button")
    .map((button) => button.querySelector("strong")?.textContent);

describe("catalog details", () => {
  it("hands the other checked servers over as the queue", async () => {
    const { onStart } = renderPicker("google");
    expect(screen.getAllByText("Not yet tested with Bastion.").length).toBeGreaterThan(0);
    expect(screen.getByText(/sending messages also needs a Chat app/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("checkbox", { name: /Google Calendar/ }));
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(onStart).toHaveBeenCalledWith("google", "gmail", undefined, ["drive"]);
  });

  it("checks the servers it is given to retry instead of the defaults", async () => {
    const onStart = vi.fn();
    render(() => {
      const [selected, setSelected] = createSignal<string | null>("google");
      return (
        <CatalogPicker
          busy={false}
          selected={selected()}
          onSelect={setSelected}
          onCancel={vi.fn()}
          onStart={onStart}
          initialServerIds={["drive", "calendar"]}
        />
      );
    });
    expect(screen.getByRole("checkbox", { name: /Gmail/ })).not.toBeChecked();
    await fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    expect(onStart).toHaveBeenCalledWith("google", "drive", undefined, ["calendar"]);
  });

  it("closes the dialog from an entry's details with Cancel", async () => {
    const { onCancel, onStart } = renderPicker("figma");
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("numbers the steps of the own-app guide in an ordered list", () => {
    renderPicker("google");
    const guide = screen.getByRole("region", { name: "Create your app at Google" });
    const steps = guide.querySelector("ol");
    expect(steps?.children.length).toBeGreaterThan(1);
  });
});

describe("catalog listing", () => {
  it("shows each service once, with its groups as tags", () => {
    renderPicker();
    const names = rowNames();
    expect(names).toEqual([...new Set(names)]);
    expect(names.filter((name) => name === "Google")).toHaveLength(1);
    const google = screen.getByRole("button", { name: /^Google/ });
    expect(within(google).getByText("Work")).toBeInTheDocument();
    expect(within(google).getByText("Personal")).toBeInTheDocument();
    const slack = screen.getByRole("button", { name: /^Slack/ });
    expect(within(slack).getByText("Work")).toBeInTheDocument();
    expect(within(slack).queryByText("Personal")).toBeNull();
  });

  it("filters All, Work and Personal, starting with All", async () => {
    renderPicker();
    const filters = screen.getByRole("group", { name: "Show services" });
    const all = within(filters).getByRole("button", { name: "All" });
    const work = within(filters).getByRole("button", { name: "Work" });
    const personal = within(filters).getByRole("button", { name: "Personal" });
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(work).toHaveAttribute("aria-pressed", "false");
    expect(rowNames()).toEqual(expect.arrayContaining(["Slack", "Home Assistant", "Google"]));

    await fireEvent.click(work);
    expect(work).toHaveAttribute("aria-pressed", "true");
    expect(all).toHaveAttribute("aria-pressed", "false");
    expect(rowNames()).toEqual(expect.arrayContaining(["Slack", "Google"]));
    expect(rowNames()).not.toContain("Home Assistant");

    await fireEvent.click(personal);
    expect(rowNames()).toEqual(expect.arrayContaining(["Home Assistant", "Google"]));
    expect(rowNames()).not.toContain("Slack");

    // The filter and the search combine.
    await search("slack");
    expect(screen.getByText(/No known service matches/)).toBeInTheDocument();
    await fireEvent.click(all);
    expect(rowNames()).toEqual(["Slack"]);
  });

  it("opens on the details of the entry it is given", () => {
    renderPicker("slack");
    expect(screen.getByRole("heading", { name: "Slack" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search known services" })).toBeNull();
    expect(screen.getByRole("button", { name: "Connect Slack" })).toBeInTheDocument();
  });

  it("stays on the search for an unknown entry", () => {
    renderPicker("nope");
    expect(screen.getByRole("searchbox", { name: "Search known services" })).toBeInTheDocument();
  });
});
