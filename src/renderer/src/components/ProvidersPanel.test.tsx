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
    message: "Bastion downloads the Copilot runtime (85 MB) the first time you use Copilot.",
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
  unmount: () => void;
}

/** Renders the panel; retry and set-default update its props the way App does. */
function renderPanel(
  options: {
    providers?: AgentProviderStatus[];
    platform?: DesktopPlatform;
    retryResult?: (id: AgentProviderId) => AgentProviderStatus;
    /** Replaces retryResult: drives the provider's status through a check step by step. */
    retry?: (id: AgentProviderId, report: (next: AgentProviderStatus) => void) => Promise<void>;
    preferred?: AgentProviderId | null;
  } = {},
): Rendered {
  const onRetryProvider = vi.fn();
  const onSetDefault = vi.fn();
  const onClose = vi.fn();
  const { unmount } = render(() => {
    const [status, setStatus] = createSignal(statusWith(options.providers ?? PROVIDERS));
    const [preferred, setPreferred] = createSignal<AgentProviderId | null>(
      options.preferred === undefined ? "codex" : options.preferred,
    );
    const report = (next: AgentProviderStatus) =>
      setStatus((current) =>
        statusWith((current.providers ?? []).map((item) => (item.id === next.id ? next : item))),
      );
    onRetryProvider.mockImplementation(async (id: AgentProviderId) => {
      if (options.retry) return options.retry(id, report);
      const next = options.retryResult?.(id);
      if (next) report(next);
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
  return { onRetryProvider, onSetDefault, onClose, unmount };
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
  it("splits providers into Connected, Not checked yet and Add a provider by their state", () => {
    renderPanel();

    expect(screen.getByRole("dialog", { name: "Providers" })).toBeInTheDocument();
    const ids = (section: string) =>
      within(screen.getByRole("region", { name: section }))
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("aria-labelledby"));
    expect(ids("Connected")).toEqual(["provider-codex-name", "provider-grok-name"]);
    expect(ids("Not checked yet")).toEqual(["provider-copilot-name"]);
    expect(ids("Add more providers")).toEqual(["provider-claude-name", "provider-gemini-name"]);

    const codex = card("Connected", "Codex");
    expect(codex).toHaveTextContent("Connected");
    expect(codex).toHaveTextContent("Codex CLI · version 0.144.1");
    expect(within(codex).getByText("synthetic@example.test")).toBeInTheDocument();
    expect(
      within(codex).getByText("Files & commands · Bastion tools · Asks you · Usage reported"),
    ).toBeInTheDocument();
    expect(within(card("Connected", "Grok")).getByText("Authorized by @synthetic")).toBeVisible();

    expect(card("Add more providers", "Claude")).toHaveTextContent("Not installed");
    expect(card("Add more providers", "Claude")).toHaveTextContent("Claude CLI was not found.");
    expect(card("Add more providers", "Gemini")).toHaveTextContent("Sign in required");
  });

  it("labels beta providers with the Beta badge and its note", () => {
    renderPanel();

    for (const [section, name] of [
      ["Connected", "Grok"],
      ["Add more providers", "Gemini"],
    ] as const) {
      const item = card(section, name);
      expect(within(item).getByText("Beta")).toBeInTheDocument();
      expect(within(item).getByText(BETA_PROVIDER_NOTE)).toBeInTheDocument();
    }
    expect(within(card("Connected", "Codex")).queryByText("Beta")).not.toBeInTheDocument();
  });

  it("shows the steps to connect a provider with the commands for macOS and Linux", async () => {
    renderPanel({ platform: "darwin" });

    const claude = card("Add more providers", "Claude");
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

    for (const [section, name, install, toggle] of [
      ["Add more providers", "Claude", "irm https://claude.ai/install.ps1 | iex", "Connect"],
      ["Not checked yet", "GitHub Copilot", "winget install GitHub.Copilot", "How to connect"],
      [
        "Add more providers",
        "Gemini",
        "irm https://antigravity.google/cli/install.ps1 | iex",
        "Connect",
      ],
    ] as const) {
      const item = card(section, name);
      await fireEvent.click(within(item).getByRole("button", { name: `${toggle} ${name}` }));
      const steps = within(item).getByRole("list", { name: `Steps to connect ${name}` });
      expect(steps).toHaveTextContent("in PowerShell");
      expect(within(steps).getByText(install)).toBeInTheDocument();
    }
  });

  it("signs in to Gemini with agy acp --login, or by running agy", async () => {
    renderPanel();

    const gemini = card("Add more providers", "Gemini");
    await fireEvent.click(within(gemini).getByRole("button", { name: "Connect Gemini" }));
    const steps = within(gemini).getByRole("list", { name: "Steps to connect Gemini" });
    expect(
      within(steps).getByText("curl -fsSL https://antigravity.google/cli/install.sh | bash"),
    ).toBeInTheDocument();
    expect(within(steps).getByText("agy acp --login")).toBeInTheDocument();
    expect(steps).toHaveTextContent("Or run `agy` and sign in with your Google account");
  });

  it("shows the update command for an outdated CLI", async () => {
    renderPanel({
      platform: "win32",
      providers: PROVIDERS.map((item) =>
        item.id === "copilot"
          ? {
              ...item,
              state: "outdated",
              version: "1.0.90",
              message: "Copilot CLI 1.0.90 is too old.",
            }
          : item,
      ),
    });

    const copilot = card("Add more providers", "GitHub Copilot");
    await fireEvent.click(within(copilot).getByRole("button", { name: "Connect GitHub Copilot" }));
    const steps = within(copilot).getByRole("list", { name: "Steps to connect GitHub Copilot" });
    expect(steps).toHaveTextContent("Update Copilot CLI in PowerShell");
    expect(within(steps).getByText("winget upgrade GitHub.Copilot")).toBeInTheDocument();
    expect(within(steps).queryByText("winget install GitHub.Copilot")).not.toBeInTheDocument();
    expect(
      within(steps).getByRole("button", { name: "Copy GitHub Copilot update command" }),
    ).toBeInTheDocument();
  });

  it("copies a command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPanel();

    const claude = card("Add more providers", "Claude");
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

  it("shows a copy failure on its step and clears it after a later copy works", async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error("Denied"))
      .mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPanel();

    const claude = card("Add more providers", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    const copyInstall = within(claude).getByRole("button", { name: "Copy Claude install command" });
    await fireEvent.click(copyInstall);
    const steps = within(claude).getByRole("list", { name: "Steps to connect Claude" });
    const installStep = within(steps).getAllByRole("listitem")[0] as HTMLElement;
    expect(await within(installStep).findByRole("alert")).toHaveTextContent(
      "Bastion could not copy the command.",
    );
    expect(copyInstall).toHaveTextContent("Copy");
    expect(copyInstall).not.toHaveTextContent("Copied");
    // The panel-level error area stays empty: the failure belongs to the step.
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await fireEvent.click(copyInstall);
    await waitFor(() => expect(copyInstall).toHaveTextContent("Copied"));
    expect(within(installStep).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reports a refused copy command when the Clipboard API is missing", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = vi.fn().mockReturnValue(false);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    renderPanel();

    const claude = card("Add more providers", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    const copySignIn = within(claude).getByRole("button", { name: "Copy Claude sign-in command" });
    await fireEvent.click(copySignIn);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(await within(claude).findByRole("alert")).toHaveTextContent(
      "Bastion could not copy the command.",
    );
    expect(copySignIn).not.toHaveTextContent("Copied");
    expect(document.querySelector("textarea")).toBeNull();

    execCommand.mockReturnValue(true);
    await fireEvent.click(copySignIn);
    await waitFor(() => expect(copySignIn).toHaveTextContent("Copied"));
    expect(within(claude).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("checks a provider again and moves it to Connected once it works", async () => {
    const { onRetryProvider } = renderPanel({
      retryResult: (id) => ({ id, state: "available", version: "2.1.0", message: null }),
    });

    const claude = card("Add more providers", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    await fireEvent.click(within(claude).getByRole("button", { name: "Check Claude again" }));

    expect(onRetryProvider).toHaveBeenCalledWith("claude");
    await waitFor(() => expect(card("Connected", "Claude")).toHaveTextContent("Connected"));
    expect(screen.getByRole("status")).toHaveTextContent("Claude is connected.");
  });

  it("lists a provider not checked yet with Check now, its note and how to connect it", async () => {
    const { onRetryProvider } = renderPanel({
      retryResult: (id) => ({ id, state: "available", version: "1.0.112", message: null }),
    });

    const copilot = card("Not checked yet", "GitHub Copilot");
    expect(copilot).toHaveTextContent("Not checked");
    expect(copilot).toHaveTextContent("Bastion checks GitHub Copilot when an agent uses it.");
    expect(copilot).toHaveTextContent("Bastion downloads the Copilot runtime (85 MB)");
    expect(
      within(copilot).queryByRole("button", { name: "Connect GitHub Copilot" }),
    ).not.toBeInTheDocument();
    // Not connected: no Make default.
    expect(
      within(copilot).queryByRole("button", { name: /the default for new agents/ }),
    ).not.toBeInTheDocument();

    const howTo = within(copilot).getByRole("button", { name: "How to connect GitHub Copilot" });
    expect(howTo).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(howTo);
    const steps = within(copilot).getByRole("list", { name: "Steps to connect GitHub Copilot" });
    expect(within(steps).getByText("npm install -g @github/copilot")).toBeInTheDocument();
    expect(within(steps).getByText("copilot login")).toBeInTheDocument();
    await fireEvent.click(
      within(copilot).getByRole("button", { name: "Hide how to connect GitHub Copilot" }),
    );

    await fireEvent.click(
      within(copilot).getByRole("button", { name: "Check GitHub Copilot now" }),
    );
    expect(onRetryProvider).toHaveBeenCalledWith("copilot");
    await waitFor(() => expect(card("Connected", "GitHub Copilot")).toHaveTextContent("Connected"));
    expect(screen.queryByRole("region", { name: "Not checked yet" })).not.toBeInTheDocument();
  });

  it("shows the default marker on a provider that is not connected", () => {
    renderPanel({ preferred: "copilot" });
    expect(
      within(card("Not checked yet", "GitHub Copilot")).getByText("Default for new agents"),
    ).toBeInTheDocument();
  });

  it("keeps a card in its section while the person checks it", async () => {
    let finish: () => void = () => undefined;
    renderPanel({
      retry: async (id, report) => {
        // The backend reports the provider as checking until its check ends.
        report({ id, state: "checking", version: null, message: null });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        report({ id, state: "not-installed", version: null, message: "Claude CLI was not found." });
      },
    });

    const claude = card("Add more providers", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Check Claude again" }));
    await waitFor(() =>
      expect(
        within(card("Add more providers", "Claude")).getByRole("button", {
          name: "Check Claude again",
        }),
      ).toHaveTextContent("Checking…"),
    );
    expect(
      within(screen.getByRole("region", { name: "Not checked yet" })).queryByRole("listitem", {
        name: "Claude",
      }),
    ).not.toBeInTheDocument();
    finish();
    await waitFor(() =>
      expect(
        within(card("Add more providers", "Claude")).getByRole("button", {
          name: "Check Claude again",
        }),
      ).toHaveTextContent("Check again"),
    );
  });

  it("says a provider not checked yet is being checked while its check runs", async () => {
    let finish: () => void = () => undefined;
    renderPanel({
      retry: async (id, report) => {
        report({ id, state: "checking", version: null, message: null });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        report({ id, state: "available", version: "1.0.112", message: null });
      },
    });

    await fireEvent.click(
      within(card("Not checked yet", "GitHub Copilot")).getByRole("button", {
        name: "Check GitHub Copilot now",
      }),
    );
    await waitFor(() =>
      expect(card("Not checked yet", "GitHub Copilot")).toHaveTextContent(
        "Bastion is checking GitHub Copilot…",
      ),
    );
    expect(card("Not checked yet", "GitHub Copilot")).not.toHaveTextContent(
      "when an agent uses it",
    );
    finish();
    await waitFor(() => expect(card("Connected", "GitHub Copilot")).toHaveTextContent("Connected"));
  });

  it("checks each provider being connected when the window regains focus, once per burst", async () => {
    let now = 100_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const { onRetryProvider, unmount } = renderPanel();
    const calls = (id: AgentProviderId) =>
      onRetryProvider.mock.calls.filter(([called]) => called === id).length;

    // No steps open: focus checks nothing.
    window.dispatchEvent(new Event("focus"));
    expect(onRetryProvider).not.toHaveBeenCalled();

    const claude = card("Add more providers", "Claude");
    await fireEvent.click(within(claude).getByRole("button", { name: "Connect Claude" }));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(calls("claude")).toBe(1));

    // Gemini's steps open within Claude's window: Gemini has its own, so it is checked at once.
    now += 1_000;
    const gemini = card("Add more providers", "Gemini");
    await fireEvent.click(within(gemini).getByRole("button", { name: "Connect Gemini" }));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(calls("gemini")).toBe(1));
    expect(calls("claude")).toBe(1);

    // Once Claude's window passes, focus checks it again; Gemini's has not passed yet.
    now = 105_000;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(calls("claude")).toBe(2));
    expect(calls("gemini")).toBe(1);

    // Closed, the panel no longer listens for focus.
    unmount();
    now += 60_000;
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(onRetryProvider).toHaveBeenCalledTimes(3);
    clock.mockRestore();
  });

  it("shows a check error on the provider's card", async () => {
    const { onRetryProvider } = renderPanel();
    onRetryProvider.mockRejectedValueOnce(
      new Error("Error invoking remote method 'agent:retry-provider': Error: Claude is busy."),
    );

    const claude = card("Add more providers", "Claude");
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
      within(card("Add more providers", "Claude")).queryByRole("button", {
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
    await fireEvent.keyDown(screen.getByRole("dialog", { name: "Providers" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("keeps Escape from the window's other Escape handlers", async () => {
    // Like the conversation's and the sidebar's handlers, registered before the panel opens.
    const otherHandler = vi.fn();
    window.addEventListener("keydown", otherHandler);
    try {
      const { onClose, unmount } = renderPanel();
      await fireEvent.keyDown(screen.getByRole("dialog", { name: "Providers" }), {
        key: "Escape",
      });
      await fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(2);
      expect(otherHandler).not.toHaveBeenCalled();

      // Other keys pass through, and once the panel closes Escape reaches them again.
      await fireEvent.keyDown(document.body, { key: "a" });
      expect(otherHandler).toHaveBeenCalledTimes(1);
      unmount();
      await fireEvent.keyDown(document.body, { key: "Escape" });
      expect(otherHandler).toHaveBeenCalledTimes(2);
      expect(onClose).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("keydown", otherHandler);
    }
  });

  it("lists a provider being checked under Checking, with its steps but no connect action", async () => {
    renderPanel({
      providers: PROVIDERS.map((item) =>
        item.id === "codex" ? { ...item, state: "checking", email: undefined } : item,
      ),
      preferred: null,
    });
    const codex = card("Checking", "Codex");
    expect(codex).toHaveTextContent("Checking");
    expect(codex).toHaveTextContent(
      "Bastion is checking Codex. This can take up to 30 seconds. You can open the steps meanwhile.",
    );
    expect(within(codex).queryByRole("button", { name: "Connect Codex" })).not.toBeInTheDocument();
    // The person can read how to connect it while the check runs.
    await fireEvent.click(within(codex).getByRole("button", { name: "How to connect Codex" }));
    const steps = within(codex).getByRole("list", { name: "Steps to connect Codex" });
    expect(steps).toHaveTextContent("Sign in");
    expect(within(steps).getByRole("button", { name: "Check Codex again" })).toBeDisabled();
    expect(
      within(screen.getByRole("region", { name: "Not checked yet" })).queryByRole("listitem", {
        name: "Codex",
      }),
    ).not.toBeInTheDocument();
  });

  it("shows the quoted commands of a provider message as code", () => {
    renderPanel();
    const gemini = card("Add more providers", "Gemini");
    const code = gemini.querySelector(".provider-card-message code");
    expect(code).toHaveTextContent(/^agy$/);
    expect(gemini).toHaveTextContent("Run agy in a terminal and sign in with your Google account.");
  });
});
