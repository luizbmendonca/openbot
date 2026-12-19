import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { NavRail, type NavSection } from "./NavRail";

function baseProps() {
  return {
    active: "agents" as NavSection | null,
    onOpenAgents: vi.fn(),
    onOpenRoutines: vi.fn(),
    onOpenConnections: vi.fn(),
    onOpenProviders: vi.fn(),
  };
}

function railButtons() {
  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  return within(nav).getAllByRole("button");
}

describe("NavRail", () => {
  it("lists the main sections in order with names and tooltips", () => {
    render(() => <NavRail {...baseProps()} onOpenEmail={vi.fn()} />);

    const buttons = railButtons();
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Agents",
      "Routines",
      "Connections",
      "Providers",
      "Email",
    ]);
    const titles = buttons.map((button) => button.getAttribute("title"));
    expect(titles).toEqual([
      "Agents",
      "Routines",
      "Connections (MCP servers)",
      "Providers",
      "Email",
    ]);
  });

  it("shows Workflows, Results and Email only when they can be opened", () => {
    const { unmount } = render(() => <NavRail {...baseProps()} />);
    expect(screen.queryByRole("button", { name: "Workflows" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Results" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Email" })).not.toBeInTheDocument();
    unmount();

    render(() => (
      <NavRail
        {...baseProps()}
        onOpenWorkflows={vi.fn()}
        onOpenResults={vi.fn()}
        onOpenEmail={vi.fn()}
      />
    ));
    expect(railButtons().map((button) => button.getAttribute("aria-label"))).toEqual([
      "Agents",
      "Workflows",
      "Routines",
      "Results",
      "Connections",
      "Providers",
      "Email",
    ]);
  });

  it("badges Routines and Workflows when they need the person", () => {
    render(() => (
      <NavRail
        {...baseProps()}
        routinesAttention={2}
        onOpenWorkflows={vi.fn()}
        workflowsAttention={0}
      />
    ));

    const routines = screen.getByRole("button", { name: "Routines" });
    expect(routines).toHaveAccessibleDescription("2 missed runs to review");
    expect(within(routines).getByText("2")).toBeInTheDocument();
    const workflows = screen.getByRole("button", { name: "Workflows" });
    expect(workflows).not.toHaveAttribute("aria-describedby");
    expect(workflows.querySelector(".nav-rail-badge")).toBeNull();
  });

  it("badges Workflows the same way", () => {
    render(() => <NavRail {...baseProps()} onOpenWorkflows={vi.fn()} workflowsAttention={3} />);
    expect(screen.getByRole("button", { name: "Workflows" })).toHaveAccessibleDescription(
      "3 workflows need you",
    );
  });

  it("marks the section on screen as current", () => {
    const [active, setActive] = createSignal<NavSection | null>("agents");
    render(() => <NavRail {...baseProps()} active={active()} />);

    expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Routines" })).not.toHaveAttribute("aria-current");

    const routines = screen.getByRole("button", { name: "Routines" });
    setActive("routines");
    expect(routines).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Agents" })).not.toHaveAttribute("aria-current");

    setActive(null);
    for (const button of railButtons()) expect(button).not.toHaveAttribute("aria-current");
  });

  it("tells whether the agent sidebar the Agents item controls is shown", () => {
    const [open, setOpen] = createSignal(true);
    render(() => <NavRail {...baseProps()} agentsSidebarOpen={open()} />);

    const agents = screen.getByRole("button", { name: "Agents" });
    expect(agents).toHaveAttribute("aria-controls", "bot-sidebar");
    expect(agents).toHaveAttribute("aria-expanded", "true");
    setOpen(false);
    expect(agents).toHaveAttribute("aria-expanded", "false");
    const routines = screen.getByRole("button", { name: "Routines" });
    expect(routines).not.toHaveAttribute("aria-controls");
    expect(routines).not.toHaveAttribute("aria-expanded");
  });

  it("calls the handler of the clicked section", async () => {
    const props = {
      ...baseProps(),
      onOpenWorkflows: vi.fn(),
      onOpenResults: vi.fn(),
      onOpenEmail: vi.fn(),
    };
    render(() => <NavRail {...props} />);

    const handlers = {
      Agents: props.onOpenAgents,
      Workflows: props.onOpenWorkflows,
      Routines: props.onOpenRoutines,
      Results: props.onOpenResults,
      Connections: props.onOpenConnections,
      Providers: props.onOpenProviders,
      Email: props.onOpenEmail,
    };
    for (const [name, handler] of Object.entries(handlers)) {
      await fireEvent.click(screen.getByRole("button", { name }));
      expect(handler).toHaveBeenCalledTimes(1);
    }
  });

  it("puts Threads right below Agents, controlling the same sidebar", async () => {
    const [agentsOpen, setAgentsOpen] = createSignal(true);
    const [threadsOpen, setThreadsOpen] = createSignal(false);
    const onOpenThreads = vi.fn();
    render(() => (
      <NavRail
        {...baseProps()}
        onOpenWorkflows={vi.fn()}
        onOpenThreads={onOpenThreads}
        agentsSidebarOpen={agentsOpen()}
        threadsSidebarOpen={threadsOpen()}
      />
    ));

    expect(railButtons().map((button) => button.getAttribute("aria-label"))).toEqual([
      "Agents",
      "Threads",
      "Workflows",
      "Routines",
      "Connections",
      "Providers",
    ]);
    const threads = screen.getByRole("button", { name: "Threads" });
    expect(threads).toHaveAttribute("title", "Threads");
    expect(threads).toHaveAttribute("aria-controls", "bot-sidebar");
    expect(threads).toHaveAttribute("aria-expanded", "false");
    setAgentsOpen(false);
    setThreadsOpen(true);
    expect(threads).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await fireEvent.click(threads);
    expect(onOpenThreads).toHaveBeenCalledTimes(1);
  });
});
