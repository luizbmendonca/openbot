import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentProviderId,
  AgentProviderStatus,
  AgentStatus,
  DesktopPlatform,
} from "../../../shared/ipc";
import { BETA_PROVIDER_NOTE } from "../../../shared/providers";
import { ProvidersPanel } from "./ProvidersPanel";

const PROVIDERS: AgentProviderStatus[] = [
  {
    id: "codex",
    state: "available",
    version: "0.144.1",
    message: null,
    email: "synthetic@example.test",
  },
  {
    id: "claude",
    state: "not-installed",
    version: null,
    message: "Claude CLI was not found.",
  },
  {
    id: "copilot",
    state: "not-started",
    version: null,
    message: null,
  },
  {
    id: "gemini",
    state: "sign-in-required",
    version: "1.2.0",
    message: "Run `agy` in a terminal and sign in with your Google account.",
  },
  {
    id: "grok",
    state: "available",
    version: "1.0.112",
    message: null,
    account: "@synthetic",
  },
];

function statusWith(providers: AgentProviderStatus[]): AgentStatus {
  return {
    phase: "ready",
    cliVersion: "0.144.1",
    auth: { kind: "chatgpt", email: "synthetic@example.test" },
    providers,
    capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
    message: null,
    fullAccess: true,
  };
}

interface Rendered {
  onRetryProvider: ReturnType<typeof vi.fn>;
  onSetDefault: ReturnType<typeof vi.fn>;
  onClose: ReturnType<typeof vi.fn>;
}

/** Renders the panel; retry and set-default update its props the way App does. */
function renderPanel(
  options: {
    platform?: DesktopPlatform;
    retryResult?: (id: AgentProviderId) => AgentProviderStatus;
    preferred?: AgentProviderId | null;
  } = {},
): Rendered {
  const onRetryProvider = vi.fn();
  const onSetDefault = vi.fn();
  const onClose = vi.fn();
  render(() => {
    const [status, setStatus] = createSignal(statusWith(PROVIDERS));
    const [preferred, setPreferred] = createSignal<AgentProviderId | null>(
      options.preferred === undefined ? "codex" : options.preferred,
    );
    onRetryProvider.mockImplementation(async (id: AgentProviderId) => {
      const next = options.retryResult?.(id);
      if (!next) return;
      setStatus((current) =>
        statusWith((current.providers ?? []).map((item) => (item.id === id ? next : item))),
      );
    });
    onSetDefault.mockImplementation(async (id: AgentProviderId) => setPreferred(id));
    return (
      <ProvidersPanel
        agentStatus={status()}
        preferredProvider={preferred()}
        platform={options.platform ?? "linux"}
        onSetDefault={onSetDefault}
        onRetryProvider={onRetryProvider}
        onClose={onClose}
      />
    );
  });
  return { onRetryProvider, onSetDefault, onClose };
}

const card = (section: string, name: string) =>
  within(screen.getByRole("region", { name: section })).getByRole("listitem", { name });

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      getMacPermissions: vi
        .fn()
        .mockResolvedValue({ screenRecording: "granted", accessibility: "not-determined" }),
      requestMacPermission: vi.fn(),
    },
  });
});

describe("ProvidersPanel", () => {
  it("splits providers into Connected and Add a provider by their state", () => {
    renderPanel();

    expect(screen.getByRole("dialog", { name: "Providers" })).toBeInTheDocument();
    const connected = screen.getByRole("region", { name: "Connected" });
    const add = screen.getByRole("region", { name: "Add a provider" });
    expect(
      within(connected)
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("aria-labelledby")),
    ).toEqual(["provider-codex-name", "provider-grok-name"]);
    expect(within(add).getAllByRole("listitem")).toHaveLength(3);

    const codex = card("Connected", "Codex");
    expect(codex).toHaveTextContent("Connected");
    expect(codex).toHaveTextContent("Codex CLI · version 0.144.1");
    expect(within(codex).getByText("synthetic@example.test")).toBeInTheDocument();
    expect(
      within(codex).getByText("Files & commands · Bastion tools · Asks you · Usage reported"),
    ).toBeInTheDocument();
    expect(within(card("Connected", "Grok")).getByText("Authorized by @synthetic")).toBeVisible();

    expect(card("Add a provider", "Claude")).toHaveTextContent("Not installed");
    expect(card("Add a provider", "Claude")).toHaveTextContent("Claude CLI was not found.");
    expect(card("Add a provider", "Gemini")).toHaveTextContent("Sign in required");
  });

  it("labels beta providers with the Beta badge and its note", () => {
    renderPanel();

    for (const [section, name] of [
      ["Connected", "Grok"],
      ["Add a provider", "Gemini"],
    ] as const) {
      const item = card(section, name);
      expect(within(item).getByText("Beta")).toBeInTheDocument();
      expect(within(item).getByText(BETA_PROVIDER_NOTE)).toBeInTheDocument();
    }
    expect(within(card("Connected", "Codex")).queryByText("Beta")).not.toBeInTheDocument();
  });

  it("shows the steps to connect a provider with the commands for macOS and Linux", async () => {
    renderPanel({ platform: "darwin" });

    const claude = card("Add a provider", "Claude");
    const connect = within(claude).getByRole("button", { name: "Connect Claude" });
    expect(connect).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(connect);

    const steps = within(claude).getByRole("list", { name: "Steps to connect Claude" });
    expect(steps).toHaveTextContent("Install Claude Code in Terminal");
    expect(
      within(steps).getByText("curl -fsSL https://claude.ai/install.sh | bash"),
    ).toBeInTheDocument();
    expect(within(steps).getByText("claude auth login")).toBeInTheDocument();
    expect(
      within(claude).getByRole("button", { name: "Hide steps to connect Claude" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("shows the Windows install commands on Windows", async () => {
    renderPanel({ platform: "win32" });

    for (const [name, install] of [
      ["Claude", "irm https://claude.ai/install.ps1 | iex"],
      ["GitHub Copilot", "winget install GitHub.Copilot"],
      ["Gemini", "irm https://antigravity.google/cli/install.ps1 | iex"],
    ] as const) {
      const item = card("Add a provider", name);
      await fireEvent.click(within(item).getByRole("button", { name: `Connect ${name}` }));
      const steps = within(item).getByRole("list", { name: `Steps to connect ${name}` });
      expect(steps).toHaveTextContent("in PowerShell");
      expect(within(steps).getByText(install)).toBeInTheDocument();
    }
  });

  it("says Gemini signs in on its first run instead of inventing a login command", async () => {
    renderPanel();

    const gemini = card("Add a provider", "Gemini");
    await fireEvent.click(within(gemini).getByRole("button", { name: "Connect Gemini" }));
    const steps = within(gemini).getByRole("list", { name: "Steps to connect Gemini" });
    expect(
      within(steps).getByText("curl -fsSL https://antigravity.google/cli/install.sh | bash"),
    ).toBeInTheDocument();
    expect(within(steps).getByText("agy")).toBeInTheDocument();
    expect(steps).toHaveTextContent("no separate sign-in command");
  });

  it("copies a command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPanel();

    const claude = card("Add a provider", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    await fireEvent.click(
      within(claude).getByRole("button", { name: "Copy Claude install command" }),
    );
    expect(writeText).toHaveBeenLastCalledWith("curl -fsSL https://claude.ai/install.sh | bash");
    await waitFor(() =>
      expect(
        within(claude).getByRole("button", { name: "Copy Claude install command" }),
      ).toHaveTextContent("Copied"),
    );
    await fireEvent.click(
      within(claude).getByRole("button", { name: "Copy Claude sign-in command" }),
    );
    expect(writeText).toHaveBeenLastCalledWith("claude auth login");
  });

  it("checks a provider again and moves it to Connected once it works", async () => {
    const { onRetryProvider } = renderPanel({
      retryResult: (id) => ({ id, state: "available", version: "2.1.0", message: null }),
    });

    const claude = card("Add a provider", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    await fireEvent.click(within(claude).getByRole("button", { name: "Check Claude again" }));

    expect(onRetryProvider).toHaveBeenCalledWith("claude");
    await waitFor(() => expect(card("Connected", "Claude")).toHaveTextContent("Connected"));
    expect(screen.getByRole("status")).toHaveTextContent("Claude is connected.");
  });

  it("says a lazy provider is checked when chosen and offers Check again", async () => {
    const { onRetryProvider } = renderPanel();

    const copilot = card("Add a provider", "GitHub Copilot");
    expect(copilot).toHaveTextContent("Connects when chosen");
    expect(copilot).toHaveTextContent("Bastion checks GitHub Copilot when you choose it.");
    await fireEvent.click(
      within(copilot).getByRole("button", { name: "Check GitHub Copilot again" }),
    );
    expect(onRetryProvider).toHaveBeenCalledWith("copilot");
  });

  it("checks the providers being connected when the window regains focus, once per burst", async () => {
    const { onRetryProvider } = renderPanel();

    // No steps open: focus checks nothing.
    window.dispatchEvent(new Event("focus"));
    expect(onRetryProvider).not.toHaveBeenCalled();

    const claude = card("Add a provider", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(onRetryProvider).toHaveBeenCalledTimes(1));
    expect(onRetryProvider).toHaveBeenCalledWith("claude");
  });

  it("shows a check error on the provider's card", async () => {
    const { onRetryProvider } = renderPanel();
    onRetryProvider.mockRejectedValueOnce(
      new Error("Error invoking remote method 'agent:retry-provider': Error: Claude is busy."),
    );

    const claude = card("Add a provider", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Check Claude again" }));
    expect(await within(claude).findByRole("alert")).toHaveTextContent("Claude is busy.");
  });

  it("makes a connected provider the default for new agents", async () => {
    const { onSetDefault } = renderPanel();

    const codex = card("Connected", "Codex");
    const grok = card("Connected", "Grok");
    expect(within(codex).getByText("Default for new agents")).toBeInTheDocument();
    expect(
      within(codex).queryByRole("button", { name: /the default for new agents/ }),
    ).not.toBeInTheDocument();
    // Only connected providers offer Make default.
    expect(
      within(card("Add a provider", "Claude")).queryByRole("button", {
        name: /the default for new agents/,
      }),
    ).not.toBeInTheDocument();

    await fireEvent.click(
      within(grok).getByRole("button", { name: "Make Grok the default for new agents" }),
    );
    expect(onSetDefault).toHaveBeenCalledWith("grok");
    await waitFor(() =>
      expect(within(grok).getByText("Default for new agents")).toBeInTheDocument(),
    );
    expect(
      within(codex).getByRole("button", { name: "Make Codex the default for new agents" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("New agents will use Grok.");
  });

  it("shows the Mac permissions section only on macOS", async () => {
    renderPanel({ platform: "darwin" });
    expect(await screen.findByRole("heading", { name: "Mac permissions" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Allowed" })).toBeDisabled());
  });

  it("has no Mac permissions section on Linux or Windows", () => {
    renderPanel({ platform: "win32" });
    expect(screen.queryByRole("heading", { name: "Mac permissions" })).not.toBeInTheDocument();
    expect(window.openbot.getMacPermissions).not.toHaveBeenCalled();
  });

  it("closes with Escape and with Close", async () => {
    const { onClose } = renderPanel();
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
