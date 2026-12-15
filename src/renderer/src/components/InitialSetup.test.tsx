import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProviderId, AgentProviderStatus, AgentStatus } from "../../../shared/ipc";
import { InitialSetup } from "./InitialSetup";

function statusWith(providers: AgentProviderStatus[]): AgentStatus {
  return {
    phase: "ready",
    cliVersion: null,
    auth: { kind: "unknown" },
    providers,
    capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
    message: null,
    fullAccess: true,
  };
}

const provider = (
  id: AgentProviderId,
  state: AgentProviderStatus["state"],
  message: string | null = null,
): AgentProviderStatus => ({ id, state, version: null, message });

function renderSetup(options: {
  providers: AgentProviderStatus[];
  preferred?: AgentProviderId | null;
  onSave?: (provider: AgentProviderId) => Promise<void>;
}) {
  const onSave = vi.fn(options.onSave ?? (async () => undefined));
  const onRetryProvider = vi.fn(async () => undefined);
  const [status, setStatus] = createSignal(statusWith(options.providers));
  render(() => (
    <InitialSetup
      state={{ completed: false, preferredProvider: options.preferred ?? null }}
      agentStatus={status()}
      platform="linux"
      onSave={onSave}
      onRetryProvider={onRetryProvider}
    />
  ));
  return {
    onSave,
    onRetryProvider,
    setProviders: (next: AgentProviderStatus[]) => setStatus(statusWith(next)),
  };
}

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: { getMacPermissions: vi.fn(), requestMacPermission: vi.fn() },
  });
});

describe("InitialSetup", () => {
  it("asks to add providers, with Continue in place of Close, and Escape does not leave it", async () => {
    renderSetup({
      providers: [
        provider("codex", "available"),
        provider("claude", "not-installed", "Claude CLI was not found."),
        provider("copilot", "not-started"),
      ],
    });

    const setup = screen.getByRole("dialog", { name: "Add your providers" });
    expect(setup).toHaveAccessibleDescription(/Connect at least one to start/);
    expect(within(setup).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(within(setup).getByRole("region", { name: "Add more providers" })).toBeInTheDocument();
    expect(within(setup).getByRole("listitem", { name: "GitHub Copilot" })).toHaveTextContent(
      "Check GitHub Copilot now to add it.",
    );

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Add your providers" })).toBeInTheDocument();
    expect(within(setup).getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("falls back to a connected provider while the saved one is checking, then returns to it", async () => {
    const { setProviders, onSave } = renderSetup({
      preferred: "claude",
      providers: [provider("codex", "available"), provider("claude", "checking")],
    });

    expect(
      screen.getByText("1 provider connected. New agents start with Codex."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();

    setProviders([provider("codex", "available"), provider("claude", "available")]);
    expect(
      await screen.findByText("2 providers connected. New agents start with Claude."),
    ).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSave).toHaveBeenCalledWith("claude");
  });

  it("locks the cards while saving and lets the person try again after a failure", async () => {
    let fail: (error: Error) => void = () => undefined;
    const { onSave } = renderSetup({
      providers: [
        provider("codex", "available"),
        provider("grok", "available"),
        provider("claude", "not-installed"),
      ],
      onSave: () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    });

    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSave).toHaveBeenCalledWith("codex");
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Make Grok the default for new agents" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check Claude again" })).toBeDisabled();

    fail(new Error("Could not save setup."));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save setup.");
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Make Grok the default for new agents" }),
    ).toBeEnabled();
  });
});
