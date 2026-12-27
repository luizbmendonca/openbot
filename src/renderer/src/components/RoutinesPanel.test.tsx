import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { type ComponentProps, createSignal, type JSX } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Occurrence, Routine, RoutineBoard } from "../../../shared/routines";
import { RoutinesManager, RoutinesPanel } from "./RoutinesPanel";

const BOTS = [
  { id: "chief", name: "Chief" },
  { id: "sales", name: "Sales" },
];

const ROUTINE: Routine = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Supplier summary",
  botId: "chief",
  text: "Summarize ROUTINE-SYNTH-27",
  schedule: null,
  requiresApproval: false,
  emailResult: false,
  endsAt: null,
  version: 1,
  checkedAt: 0,
  webhookKey: null,
  createdAt: "2026-12-14T12:00:00.000Z",
  updatedAt: "2026-12-14T12:00:00.000Z",
};

function occurrence(patch: Partial<Occurrence>): Occurrence {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    routineId: ROUTINE.id,
    identity: "manual.33333333-3333-4333-8333-333333333333",
    trigger: "manual",
    version: 1,
    botId: "chief",
    text: ROUTINE.text,
    sha256: "digest-synth",
    emailResult: false,
    state: "delivered",
    messageId: "message-synth",
    detail: null,
    createdAt: "2026-12-14T12:00:00.000Z",
    updatedAt: "2026-12-14T12:00:00.000Z",
    ...patch,
  };
}

function board(routines: Routine[], occurrences: Occurrence[] = []): RoutineBoard {
  return {
    routines,
    occurrences,
    webhook: { origin: null, error: null },
    started: true,
    revision: 0,
  };
}

let current: RoutineBoard = board([]);

function renderPanel(
  initial: RoutineBoard | null = null,
  renderEmailStatus?: (occurrence: Occurrence) => JSX.Element,
) {
  const onClose = vi.fn();
  render(() => {
    const [value, setValue] = createSignal<RoutineBoard | null>(initial);
    return (
      <RoutinesPanel
        bots={BOTS}
        board={value()}
        onBoardChange={setValue}
        onClose={onClose}
        renderEmailStatus={renderEmailStatus}
      />
    );
  });
  return { onClose };
}

beforeEach(() => {
  current = board([]);
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      routines: {
        board: vi.fn(async () => current),
        save: vi.fn(async () => {
          current = board([ROUTINE]);
          return ROUTINE;
        }),
        delete: vi.fn(async () => undefined),
        fire: vi.fn(async () => {
          const fired = occurrence({});
          current = board([ROUTINE], [fired]);
          return fired;
        }),
        approve: vi.fn(async () => occurrence({ state: "delivered" })),
        reject: vi.fn(async () => occurrence({ state: "cancelled" })),
        reconcile: vi.fn(async () => occurrence({ state: "delivered" })),
        configureWebhook: vi.fn(async () => ROUTINE),
        runMissed: vi.fn(async () => {
          const ran = occurrence({
            trigger: "schedule",
            identity: "interval.UTC.2026-12-14 14:00",
          });
          current = board([ROUTINE], [ran]);
          return ran;
        }),
        dismissMissed: vi.fn(async () => {
          current = board([ROUTINE]);
          return ROUTINE;
        }),
      },
    },
  });
});

describe("RoutinesPanel", () => {
  it("creates a routine for an agent and fires it once", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "New routine" }));
    const form = screen.getByRole("form", { name: "New routine" });
    await fireEvent.input(within(form).getByLabelText("Name"), {
      target: { value: "Supplier summary" },
    });
    await fireEvent.change(within(form).getByLabelText("Agent or thread"), {
      target: { value: "sales" },
    });
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Summarize ROUTINE-SYNTH-27" },
    });
    await fireEvent.change(within(form).getByLabelText("Schedule"), {
      target: { value: "daily" },
    });
    expect(within(form).getByLabelText("Time zone")).toHaveValue(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    await fireEvent.input(within(form).getByLabelText("Time zone"), {
      target: { value: "America/Sao_Paulo" },
    });
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));

    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: null,
        expectedVersion: 0,
        draft: {
          name: "Supplier summary",
          botId: "sales",
          text: "Summarize ROUTINE-SYNTH-27",
          schedule: { kind: "daily", times: ["09:00"], zone: "America/Sao_Paulo", missed: "ask" },
          requiresApproval: false,
          emailResult: false,
          endsAt: null,
        },
      }),
    );

    await fireEvent.click(await screen.findByRole("button", { name: "Fire Supplier summary now" }));
    await waitFor(() => expect(window.openbot.routines.fire).toHaveBeenCalledTimes(1));
    const [routineId, requestId] = vi.mocked(window.openbot.routines.fire).mock.calls[0];
    expect(routineId).toBe(ROUTINE.id);
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const occurrences = await screen.findByRole("region", { name: "Occurrences" });
    expect(within(occurrences).getByText("Delivered")).toBeInTheDocument();
  });

  it("saves an interval with a window and weekdays, and describes it", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "New routine" }));
    const form = screen.getByRole("form", { name: "New routine" });
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Inbox" } });
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Check ROUTINE-SYNTH-40" },
    });
    await fireEvent.change(within(form).getByLabelText("Schedule"), {
      target: { value: "interval" },
    });
    await fireEvent.input(within(form).getByLabelText("Every (minutes)"), {
      target: { value: "30" },
    });
    await fireEvent.click(within(form).getByLabelText("Only between"));
    await fireEvent.input(within(form).getByLabelText("From"), { target: { value: "08:00" } });
    await fireEvent.input(within(form).getByLabelText("Until (not included)"), {
      target: { value: "18:00" },
    });
    await fireEvent.click(within(form).getByLabelText("Fri"));
    await fireEvent.click(within(form).getByLabelText("Mon"));
    await fireEvent.input(within(form).getByLabelText("Time zone"), { target: { value: "UTC" } });
    const schedule = {
      kind: "interval" as const,
      everyMinutes: 30,
      zone: "UTC",
      window: { start: "08:00", end: "18:00" },
      days: [1, 5],
      missed: "ask" as const,
    };
    vi.mocked(window.openbot.routines.save).mockImplementationOnce(async () => {
      const saved = { ...ROUTINE, name: "Inbox", schedule };
      current = board([saved]);
      return saved;
    });
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: null,
        expectedVersion: 0,
        draft: expect.objectContaining({ schedule }),
      }),
    );
    const routines = await screen.findByRole("region", { name: "Routines" });
    expect(
      await within(routines).findByText(/Every 30 min, 08:00–18:00 on Mon, Fri \(UTC\)/),
    ).toBeInTheDocument();
  });

  it("saves several times a day on weekdays, and describes them", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "New routine" }));
    const form = screen.getByRole("form", { name: "New routine" });
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Inbox" } });
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Check ROUTINE-SYNTH-41" },
    });
    await fireEvent.change(within(form).getByLabelText("Schedule"), {
      target: { value: "daily" },
    });
    await fireEvent.input(within(form).getByLabelText("Time 1"), { target: { value: "08:00" } });
    await fireEvent.click(within(form).getByRole("button", { name: "Add time" }));
    await fireEvent.click(within(form).getByRole("button", { name: "Add time" }));
    await fireEvent.input(within(form).getByLabelText("Time 2"), { target: { value: "17:30" } });
    await fireEvent.click(within(form).getByRole("button", { name: "Remove time 3" }));
    expect(within(form).queryByLabelText("Time 3")).toBeNull();
    await fireEvent.click(within(form).getByRole("button", { name: "Weekdays" }));
    expect(within(form).getByLabelText("Mon")).toBeChecked();
    expect(within(form).getByLabelText("Sat")).not.toBeChecked();
    await fireEvent.input(within(form).getByLabelText("Time zone"), { target: { value: "UTC" } });
    // No end date unless one is chosen.
    expect(within(form).getByLabelText(/^Ends \(optional, this computer's local time/)).toHaveValue(
      "",
    );
    expect(within(form).getByText("No end date: the routine keeps running.")).toBeInTheDocument();
    const schedule = {
      kind: "daily" as const,
      times: ["08:00", "17:30"],
      zone: "UTC",
      days: [1, 2, 3, 4, 5],
      missed: "ask" as const,
    };
    vi.mocked(window.openbot.routines.save).mockImplementationOnce(async () => {
      const saved = { ...ROUTINE, name: "Inbox", schedule };
      current = board([saved]);
      return saved;
    });
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: null,
        expectedVersion: 0,
        draft: expect.objectContaining({ schedule, endsAt: null }),
      }),
    );
    const routines = await screen.findByRole("region", { name: "Routines" });
    expect(
      await within(routines).findByText(/Mon–Fri at 08:00 and 17:30 \(UTC\)/),
    ).toBeInTheDocument();
  });

  it("saves random times in a window, and describes them", async () => {
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "New routine" }));
    const form = screen.getByRole("form", { name: "New routine" });
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Check" } });
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Check ROUTINE-SYNTH-42" },
    });
    await fireEvent.change(within(form).getByLabelText("Schedule"), {
      target: { value: "random" },
    });
    await fireEvent.input(within(form).getByLabelText("Runs per day"), {
      target: { value: "3" },
    });
    await fireEvent.input(within(form).getByLabelText("From"), { target: { value: "09:00" } });
    await fireEvent.input(within(form).getByLabelText("Until (not included)"), {
      target: { value: "18:00" },
    });
    await fireEvent.input(within(form).getByLabelText("Time zone"), { target: { value: "UTC" } });
    const schedule = {
      kind: "random" as const,
      count: 3,
      window: { start: "09:00", end: "18:00" },
      zone: "UTC",
      missed: "ask" as const,
    };
    vi.mocked(window.openbot.routines.save).mockImplementationOnce(async () => {
      const saved = { ...ROUTINE, name: "Check", schedule };
      current = board([saved]);
      return saved;
    });
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: null,
        expectedVersion: 0,
        draft: expect.objectContaining({ schedule }),
      }),
    );
    const routines = await screen.findByRole("region", { name: "Routines" });
    expect(
      await within(routines).findByText(
        /3 random times between 09:00 and 18:00, every day \(UTC\)/,
      ),
    ).toBeInTheDocument();
  });

  it("asks whether to run the latest missed run, and runs or dismisses it", async () => {
    const missed = {
      count: 12,
      from: Date.parse("2026-12-14T08:30:00Z"),
      to: Date.parse("2026-12-14T14:00:00Z"),
      identity: "interval.UTC.2026-12-14 14:00",
    };
    current = board([{ ...ROUTINE, missed }]);
    renderPanel();
    const banner = await screen.findByRole("region", { name: "Missed runs" });
    expect(banner).toHaveTextContent(
      `Supplier summary: 12 runs between ${new Date(missed.from).toLocaleString()} and ${new Date(missed.to).toLocaleString()} didn't run while Bastion was closed or asleep. Run the latest now?`,
    );
    await fireEvent.click(
      within(banner).getByRole("button", { name: "Run the missed run of Supplier summary now" }),
    );
    expect(window.openbot.routines.runMissed).toHaveBeenCalledWith(ROUTINE.id, missed.identity);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Missed runs" })).not.toBeInTheDocument(),
    );
    expect(await screen.findByText(/^Schedule · version 1/)).toBeInTheDocument();
  });

  it("shows missed runs before routines started, and runs them once they did", async () => {
    const missed = { count: 2, from: 0, to: 0, identity: "daily.UTC.2026-12-14 09:00" };
    current = { ...board([{ ...ROUTINE, missed }]), started: false };
    const [value, setValue] = createSignal<RoutineBoard | null>(current);
    render(() => (
      <RoutinesPanel bots={BOTS} board={value()} onBoardChange={setValue} onClose={vi.fn()} />
    ));
    const banner = await screen.findByRole("region", { name: "Missed runs" });
    expect(banner).toHaveTextContent("Available once agents finish starting.");
    const runNow = within(banner).getByRole("button", {
      name: "Run the missed run of Supplier summary now",
    });
    expect(runNow).toBeDisabled();
    expect(within(banner).getByRole("button", { name: /Dismiss/ })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    setValue({ ...board([{ ...ROUTINE, missed }]), revision: 1 });
    // The row is drawn again for the new board.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Run the missed run of Supplier summary now" }),
      ).toBeEnabled(),
    );
    expect(screen.getByRole("region", { name: "Missed runs" })).not.toHaveTextContent(
      "Available once agents finish starting.",
    );
  });

  it("shows missed runs when the board changes while the panel is open", async () => {
    current = board([ROUTINE]);
    const [value, setValue] = createSignal<RoutineBoard | null>(board([ROUTINE]));
    render(() => (
      <RoutinesPanel bots={BOTS} board={value()} onBoardChange={setValue} onClose={vi.fn()} />
    ));
    expect(await screen.findByText("Supplier summary")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Missed runs" })).not.toBeInTheDocument();

    const missed = { count: 2, from: 0, to: 0, identity: "daily.UTC.2026-12-14 09:00" };
    setValue({ ...board([{ ...ROUTINE, missed }]), revision: 1 });
    expect(await screen.findByRole("region", { name: "Missed runs" })).toHaveTextContent(
      /Supplier summary: 2 runs between/,
    );
  });

  it("dismisses missed runs", async () => {
    current = board([
      { ...ROUTINE, missed: { count: 1, from: 0, to: 0, identity: "daily.UTC.2026-12-14 09:00" } },
    ]);
    renderPanel();
    const banner = await screen.findByRole("region", { name: "Missed runs" });
    expect(banner).toHaveTextContent("1 run at");
    await fireEvent.click(
      within(banner).getByRole("button", { name: "Dismiss the missed runs of Supplier summary" }),
    );
    expect(window.openbot.routines.dismissMissed).toHaveBeenCalledWith(ROUTINE.id);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Missed runs" })).not.toBeInTheDocument(),
    );
    expect(window.openbot.routines.runMissed).not.toHaveBeenCalled();
  });

  it("saves an end date in local time and shows when the routine ends or ended", async () => {
    const future = Date.parse("2099-01-02T03:04:00Z");
    current = board([
      { ...ROUTINE, endsAt: future },
      { ...ROUTINE, id: "55555555-5555-4555-8555-555555555555", name: "Old", endsAt: 1_000 },
    ]);
    renderPanel();
    const routines = await screen.findByRole("region", { name: "Routines" });
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    expect(
      await within(routines).findByText(`Ends ${new Date(future).toLocaleString()} (${zone})`),
    ).toBeInTheDocument();
    expect(within(routines).getByText("Ended")).toBeInTheDocument();
    // An ended routine can still be fired by hand.
    expect(within(routines).getByRole("button", { name: "Fire Old now" })).toBeEnabled();

    await fireEvent.click(within(routines).getByRole("button", { name: "Edit Supplier summary" }));
    const form = screen.getByRole("form", { name: "Edit routine" });
    const ends = within(form).getByLabelText(
      `Ends (optional, this computer's local time, ${zone})`,
    );
    const local = new Date(future);
    const pad = (value: number) => String(value).padStart(2, "0");
    expect(ends).toHaveValue(
      `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`,
    );
    await fireEvent.input(ends, { target: { value: "2099-06-01T08:30" } });
    expect(within(form).getByText(/no longer runs on schedule or from the/)).toBeVisible();
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: ROUTINE.id,
        expectedVersion: 1,
        draft: expect.objectContaining({ endsAt: new Date(2099, 5, 1, 8, 30).getTime() }),
      }),
    );
  });

  it("shows an error from the backend", async () => {
    vi.mocked(window.openbot.routines.fire).mockRejectedValueOnce(
      new Error("The routine's agent no longer exists. Choose another agent."),
    );
    current = board([ROUTINE]);
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Fire Supplier summary now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer exists");
  });

  it("shows an uncertain delivery with its reason and reconciles it", async () => {
    current = board(
      [ROUTINE],
      [
        occurrence({
          state: "uncertain",
          messageId: null,
          detail: "App restarted during delivery; reconcile.",
        }),
      ],
    );
    renderPanel();
    const occurrences = await screen.findByRole("region", { name: "Occurrences" });
    expect(within(occurrences).getByText("Uncertain")).toBeInTheDocument();
    expect(within(occurrences).getByText(/App restarted during delivery/)).toBeInTheDocument();
    current = board([ROUTINE], [occurrence({ state: "delivered" })]);
    await fireEvent.click(within(occurrences).getByRole("button", { name: "Reconcile" }));
    expect(window.openbot.routines.reconcile).toHaveBeenCalledWith(
      "22222222-2222-4222-8222-222222222222",
    );
    await waitFor(() => expect(screen.getByText("Delivered")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Reconcile" })).not.toBeInTheDocument();
  });

  it("shows the exact request and agent before approving", async () => {
    const waiting = occurrence({
      state: "awaiting-approval",
      messageId: null,
      botId: "sales",
      text: "Send the ROUTINE-SYNTH-31 report",
    });
    current = board([{ ...ROUTINE, requiresApproval: true }], [waiting]);
    renderPanel();
    const occurrences = await screen.findByRole("region", { name: "Occurrences" });
    expect(within(occurrences).getByText("Awaiting approval")).toBeInTheDocument();
    expect(within(occurrences).getByText("Agent: Sales")).toBeInTheDocument();
    expect(
      within(occurrences).getByText("Request: Send the ROUTINE-SYNTH-31 report"),
    ).toBeInTheDocument();
    await fireEvent.click(within(occurrences).getByRole("button", { name: "Approve" }));
    expect(window.openbot.routines.approve).toHaveBeenCalledWith(waiting.id, "digest-synth");
  });

  it("turns on the webhook with a pasted key and shows the endpoint", async () => {
    current = board([ROUTINE]);
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Supplier summary" }));
    const webhook = screen.getByRole("region", { name: "Webhook" });
    await fireEvent.input(within(webhook).getByLabelText("Webhook public key"), {
      target: { value: "-----BEGIN PUBLIC KEY-----\nSYNTH\n-----END PUBLIC KEY-----" },
    });
    current = {
      ...board([{ ...ROUTINE, webhookKey: "pem" }]),
      webhook: { origin: "http://127.0.0.1:41234", error: null },
    };
    await fireEvent.click(within(webhook).getByRole("button", { name: "Turn on webhook" }));
    expect(window.openbot.routines.configureWebhook).toHaveBeenCalledWith(
      ROUTINE.id,
      "-----BEGIN PUBLIC KEY-----\nSYNTH\n-----END PUBLIC KEY-----",
    );
    expect(
      await screen.findByText(`http://127.0.0.1:41234/routines/${ROUTINE.id}`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `{"id": "<uuid>", "routineId": "${ROUTINE.id}", "text": "<optional event content>"}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/up to 8 KB, is added to that run's request as event data/),
    ).toBeVisible();
  });

  it("turns on sending the result by e-mail and shows it on the routine", async () => {
    current = board([ROUTINE]);
    renderPanel();
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Supplier summary" }));
    const form = screen.getByRole("form", { name: "Edit routine" });
    const email = within(form).getByLabelText("Send the result by e-mail");
    expect(email).not.toBeChecked();
    await fireEvent.click(email);
    expect(within(form).getByText(/final reply is sent to your connected Gmail/)).toBeVisible();
    vi.mocked(window.openbot.routines.save).mockImplementationOnce(async () => {
      const saved = { ...ROUTINE, version: 2, emailResult: true };
      current = board([saved]);
      return saved;
    });
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));

    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: ROUTINE.id,
        expectedVersion: 1,
        draft: expect.objectContaining({ emailResult: true }),
      }),
    );
    const routines = await screen.findByRole("region", { name: "Routines" });
    expect(await within(routines).findByText(/result by e-mail/)).toBeInTheDocument();
  });

  it("shows before approving that the result is e-mailed, and the send status slot", async () => {
    const waiting = occurrence({ state: "awaiting-approval", messageId: null, emailResult: true });
    const plain = occurrence({ id: "44444444-4444-4444-8444-444444444444" });
    current = board([{ ...ROUTINE, requiresApproval: true, emailResult: true }], [waiting, plain]);
    renderPanel(null, (item) => <small>Email status for {item.id}</small>);
    const occurrences = await screen.findByRole("region", { name: "Occurrences" });
    expect(within(occurrences).getByText("The result will be sent by e-mail.")).toBeInTheDocument();
    expect(within(occurrences).getByText(`Email status for ${waiting.id}`)).toBeInTheDocument();
    expect(within(occurrences).queryByText(`Email status for ${plain.id}`)).toBeNull();
  });

  it("does not offer an agent still being created as a routine target", async () => {
    render(() => {
      const [value, setValue] = createSignal<RoutineBoard | null>(null);
      return (
        <RoutinesPanel
          bots={[{ id: "draft", name: "Draft agent", settingUp: true }, ...BOTS]}
          board={value()}
          onBoardChange={setValue}
          onClose={() => undefined}
        />
      );
    });
    await fireEvent.click(await screen.findByRole("button", { name: "New routine" }));
    const form = screen.getByRole("form", { name: "New routine" });
    const select = within(form).getByLabelText("Agent or thread") as HTMLSelectElement;
    expect(select.value).toBe("chief");
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      "Choose an agent or thread",
      "Chief",
      "Sales",
    ]);
  });

  it("lists a thread's routines by its current name and offers threads in their own group", async () => {
    current = board([{ ...ROUTINE, botId: "thread-1" }]);
    const trip = { id: "thread-1", name: "Trip plan", kind: "thread" as const };
    const [bots, setBots] = createSignal<ComponentProps<typeof RoutinesPanel>["bots"]>([
      trip,
      ...BOTS,
    ]);
    render(() => {
      const [value, setValue] = createSignal<RoutineBoard | null>(null);
      return (
        <RoutinesPanel
          bots={bots()}
          board={value()}
          onBoardChange={setValue}
          onClose={() => undefined}
        />
      );
    });
    expect(await screen.findByText("Thread: Trip plan")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "New routine" }));
    const select = screen.getByLabelText("Agent or thread") as HTMLSelectElement;
    const names = (group: string) =>
      Array.from(select.querySelectorAll(`optgroup[label="${group}"] option`)).map(
        (option) => option.textContent,
      );
    expect(names("Agents")).toEqual(["Chief", "Sales"]);
    expect(names("Threads")).toEqual(["Trip plan"]);
    // An agent by default, although a thread comes first.
    expect(select.value).toBe("chief");

    await fireEvent.change(select, { target: { value: "thread-1" } });
    setBots([...BOTS, { ...trip, name: "Lisbon" }]);
    expect(names("Threads")).toEqual(["Lisbon"]);
    expect(select.value).toBe("thread-1");
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Thread: Lisbon")).toBeInTheDocument();

    // With no agent, a new routine goes to the thread.
    setBots([trip]);
    await fireEvent.click(screen.getByRole("button", { name: "New routine" }));
    expect((screen.getByLabelText("Agent or thread") as HTMLSelectElement).value).toBe("thread-1");
  });

  it("says when a routine's agent or thread was deleted, and offers another", async () => {
    current = board([{ ...ROUTINE, botId: "thread-1", ownerDeleted: true }]);
    renderPanel();
    expect(await screen.findByText("Deleted agent or thread")).toBeInTheDocument();
    expect(screen.getByText(/Its agent or thread was deleted/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Edit Supplier summary" }));
    await fireEvent.change(screen.getByLabelText("Agent or thread"), {
      target: { value: "sales" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith(
        expect.objectContaining({ draft: expect.objectContaining({ botId: "sales" }) }),
      ),
    );
  });
});

describe("RoutinesManager for one agent", () => {
  const SALES_ROUTINE: Routine = {
    ...ROUTINE,
    id: "55555555-5555-4555-8555-555555555555",
    name: "Sales digest",
    botId: "sales",
  };
  const MISSED = { count: 1, from: 0, to: 0, identity: "daily.UTC.2026-12-14 09:00" };

  function renderTab(initial: RoutineBoard | null = null, botId = "sales") {
    render(() => {
      const [value, setValue] = createSignal<RoutineBoard | null>(initial);
      return <RoutinesManager botId={botId} bots={BOTS} board={value()} onBoardChange={setValue} />;
    });
  }

  it("shows only this agent's routines, missed runs and occurrences", async () => {
    current = board(
      [
        { ...ROUTINE, missed: MISSED },
        { ...SALES_ROUTINE, missed: { ...MISSED, count: 3 } },
      ],
      [
        occurrence({ id: "66666666-6666-4666-8666-666666666666", detail: "Chief run" }),
        occurrence({
          id: "77777777-7777-4777-8777-777777777777",
          routineId: SALES_ROUTINE.id,
          botId: "sales",
          detail: "Sales run",
        }),
      ],
    );
    renderTab();
    await screen.findByRole("button", { name: "Edit Sales digest" });
    const list = screen.getByRole("region", { name: "Routines" });
    expect(within(list).getByText("Sales digest")).toBeInTheDocument();
    expect(within(list).queryByText("Supplier summary")).not.toBeInTheDocument();
    // The agent is implied: no "Agent:" line per routine, and no Close button.
    expect(within(list).queryByText(/^Agent:/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();

    const occurrences = screen.getByRole("region", { name: "Occurrences" });
    expect(within(occurrences).getByText("Sales run")).toBeInTheDocument();
    expect(within(occurrences).queryByText("Chief run")).not.toBeInTheDocument();

    const banner = screen.getByRole("region", { name: "Missed runs" });
    expect(banner).toHaveTextContent(/^Sales digest: 3 runs between/);
    expect(banner).not.toHaveTextContent("Supplier summary");
    await fireEvent.click(
      within(banner).getByRole("button", { name: "Run the missed run of Sales digest now" }),
    );
    expect(window.openbot.routines.runMissed).toHaveBeenCalledWith(
      SALES_ROUTINE.id,
      MISSED.identity,
    );
  });

  it("keeps Run now disabled with the hint until agents finish starting", async () => {
    current = { ...board([{ ...SALES_ROUTINE, missed: MISSED }]), started: false };
    renderTab(current);
    const banner = await screen.findByRole("region", { name: "Missed runs" });
    expect(banner).toHaveTextContent("Available once agents finish starting.");
    expect(
      within(banner).getByRole("button", { name: "Run the missed run of Sales digest now" }),
    ).toBeDisabled();
    await fireEvent.click(
      within(banner).getByRole("button", { name: "Dismiss the missed runs of Sales digest" }),
    );
    expect(window.openbot.routines.dismissMissed).toHaveBeenCalledWith(SALES_ROUTINE.id);
  });

  it("creates a new routine for this agent, with the agent locked", async () => {
    renderTab();
    expect(await screen.findByText("This agent has no routines yet.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "New routine" }));
    const form = screen.getByRole("form", { name: "New routine" });
    const agent = within(form).getByLabelText("Agent");
    expect(agent).toHaveValue("Sales");
    expect(agent).toHaveAttribute("readonly");
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Digest" } });
    await fireEvent.input(within(form).getByLabelText("Request"), {
      target: { value: "Summarize sales" },
    });
    await fireEvent.change(within(form).getByLabelText("Schedule"), {
      target: { value: "random" },
    });
    await fireEvent.input(within(form).getByLabelText("Time zone"), { target: { value: "UTC" } });
    await fireEvent.click(within(form).getByLabelText("Requires approval before each delivery"));
    await fireEvent.click(within(form).getByLabelText("Send the result by e-mail"));
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: null,
        expectedVersion: 0,
        draft: {
          name: "Digest",
          botId: "sales",
          text: "Summarize sales",
          schedule: {
            kind: "random",
            count: 3,
            window: { start: "08:00", end: "18:00" },
            zone: "UTC",
            missed: "ask",
          },
          requiresApproval: true,
          emailResult: true,
          endsAt: null,
        },
      }),
    );
  });

  it("speaks of the thread in a thread's tab, with the thread locked", async () => {
    render(() => (
      <RoutinesManager
        botId="thread-1"
        bots={[{ id: "thread-1", name: "Trip plan", kind: "thread" }]}
        board={current}
        onBoardChange={() => undefined}
      />
    ));
    expect(screen.getByText("This thread has no routines yet.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "New routine" }));
    expect(screen.getByLabelText("Thread")).toHaveValue("Trip plan");
    expect(screen.getByLabelText("Thread")).toHaveAttribute("readonly");
    expect(screen.getByText(/Routines here belong to this thread/)).toBeInTheDocument();
  });

  it("does not offer New routine while this agent is being created", async () => {
    render(() => (
      <RoutinesManager
        botId="draft"
        bots={[{ id: "draft", name: "Draft agent", settingUp: true }, ...BOTS]}
        board={board([])}
        onBoardChange={() => undefined}
      />
    ));
    expect(await screen.findByRole("button", { name: "New routine" })).toBeDisabled();
  });

  it("edits, fires and deletes this agent's routine", async () => {
    current = board([ROUTINE, SALES_ROUTINE]);
    vi.mocked(window.openbot.routines.save).mockImplementation(async () => SALES_ROUTINE);
    vi.mocked(window.openbot.routines.fire).mockImplementation(async () =>
      occurrence({ routineId: SALES_ROUTINE.id, botId: "sales" }),
    );
    renderTab(current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    const form = screen.getByRole("form", { name: "Edit routine" });
    expect(within(form).getByLabelText("Agent")).toHaveAttribute("readonly");
    expect(within(form).getByRole("region", { name: "Webhook" })).toBeInTheDocument();
    await fireEvent.input(within(form).getByLabelText("Name"), {
      target: { value: "Sales digest v2" },
    });
    await fireEvent.click(within(form).getByRole("button", { name: "Save routine" }));
    await waitFor(() =>
      expect(window.openbot.routines.save).toHaveBeenCalledWith({
        id: SALES_ROUTINE.id,
        expectedVersion: 1,
        draft: expect.objectContaining({ name: "Sales digest v2", botId: "sales" }),
      }),
    );

    await fireEvent.click(await screen.findByRole("button", { name: "Fire Sales digest now" }));
    await waitFor(() =>
      expect(window.openbot.routines.fire).toHaveBeenCalledWith(
        SALES_ROUTINE.id,
        expect.any(String),
      ),
    );
    const remove = await screen.findByRole("button", { name: "Delete Sales digest" });
    await waitFor(() => expect(remove).toBeEnabled());
    await fireEvent.click(remove);
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Delete routine Sales digest?" })).getByRole(
        "button",
        { name: "Delete" },
      ),
    );
    await waitFor(() =>
      expect(window.openbot.routines.delete).toHaveBeenCalledWith(SALES_ROUTINE.id),
    );
  });

  it("approves and reconciles this agent's occurrences", async () => {
    current = board(
      [SALES_ROUTINE],
      [
        occurrence({ routineId: SALES_ROUTINE.id, botId: "sales", state: "awaiting-approval" }),
        occurrence({
          id: "88888888-8888-4888-8888-888888888888",
          routineId: SALES_ROUTINE.id,
          botId: "sales",
          state: "uncertain",
        }),
      ],
    );
    renderTab(current);
    const occurrences = await screen.findByRole("region", { name: "Occurrences" });
    await fireEvent.click(within(occurrences).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(window.openbot.routines.approve).toHaveBeenCalledWith(
        "22222222-2222-4222-8222-222222222222",
        "digest-synth",
      ),
    );
    const reconcile = within(occurrences).getByRole("button", { name: "Reconcile" });
    await waitFor(() => expect(reconcile).toBeEnabled());
    await fireEvent.click(reconcile);
    await waitFor(() =>
      expect(window.openbot.routines.reconcile).toHaveBeenCalledWith(
        "88888888-8888-4888-8888-888888888888",
      ),
    );
  });
});

describe("Routine form across live updates", () => {
  const SALES_ROUTINE: Routine = {
    ...ROUTINE,
    id: "55555555-5555-4555-8555-555555555555",
    name: "Sales digest",
    botId: "sales",
  };

  function renderLive(botId: string | undefined, initial: RoutineBoard) {
    const [bots, setBots] = createSignal(BOTS.map((bot) => ({ ...bot })));
    const [value, setValue] = createSignal<RoutineBoard | null>(initial);
    const [agent, setAgent] = createSignal(botId);
    render(() => (
      <RoutinesManager botId={agent()} bots={bots()} board={value()} onBoardChange={setValue} />
    ));
    return { setBots, setBoard: setValue, setAgent };
  }

  it("keeps the agent of an open form when the agent list is rebuilt (agent tab)", async () => {
    current = board([ROUTINE, SALES_ROUTINE]);
    const { setBots } = renderLive("sales", current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    const form = screen.getByRole("form", { name: "Edit routine" });
    expect(within(form).getByLabelText("Agent")).toHaveValue("Sales");
    // A delivered run re-renders the agent list: new objects, another order.
    setBots([
      { id: "sales", name: "Sales" },
      { id: "other", name: "Other" },
      { id: "chief", name: "Chief" },
    ]);
    setBots([
      { id: "other", name: "Other" },
      { id: "chief", name: "Chief" },
      { id: "sales", name: "Sales" },
    ]);
    expect(within(form).getByLabelText("Agent")).toHaveValue("Sales");
    expect(within(form).getByLabelText("Agent")).toHaveAttribute("readonly");
  });

  it("keeps the chosen agent of an open form when the agent list is rebuilt (all routines)", async () => {
    current = board([ROUTINE, SALES_ROUTINE]);
    const { setBots } = renderLive(undefined, current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    const form = screen.getByRole("form", { name: "Edit routine" });
    const select = within(form).getByLabelText("Agent or thread") as HTMLSelectElement;
    expect(select.value).toBe("sales");
    setBots([
      { id: "other", name: "Other" },
      { id: "chief", name: "Chief" },
      { id: "sales", name: "Sales" },
    ]);
    expect(select.value).toBe("sales");
    expect(select.selectedOptions[0]?.textContent).toBe("Sales");
    setBots([
      { id: "sales", name: "Sales" },
      { id: "chief", name: "Chief" },
    ]);
    expect(select.value).toBe("sales");
    await fireEvent.change(select, { target: { value: "chief" } });
    setBots([
      { id: "chief", name: "Chief" },
      { id: "sales", name: "Sales" },
    ]);
    expect(select.value).toBe("chief");
  });

  it("keeps an open form across a live board update", async () => {
    current = board([SALES_ROUTINE]);
    const { setBoard } = renderLive("sales", current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    const form = screen.getByRole("form", { name: "Edit routine" });
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Kept" } });
    setBoard({
      ...board(
        [{ ...SALES_ROUTINE }],
        [occurrence({ routineId: SALES_ROUTINE.id, botId: "sales" })],
      ),
      revision: 1,
    });
    expect(screen.getByRole("form", { name: "Edit routine" })).toBe(form);
    expect(within(form).getByLabelText("Name")).toHaveValue("Kept");
  });

  it("resets the form when another agent's tab is shown", async () => {
    current = board([ROUTINE, SALES_ROUTINE]);
    const { setAgent } = renderLive("sales", current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    expect(screen.getByRole("form", { name: "Edit routine" })).toBeInTheDocument();
    setAgent("chief");
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Supplier summary" })).toBeInTheDocument();
  });

  it("closes the form with a notice when its routine is deleted elsewhere", async () => {
    current = board([SALES_ROUTINE]);
    const { setBoard } = renderLive("sales", current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    setBoard({ ...board([]), revision: 1 });
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sales digest was deleted elsewhere, so the form closed.",
    );
  });

  it("closes the form with a notice when its routine moves to another agent", async () => {
    current = board([SALES_ROUTINE]);
    const { setBoard } = renderLive("sales", current);
    await fireEvent.click(await screen.findByRole("button", { name: "Edit Sales digest" }));
    setBoard({ ...board([{ ...SALES_ROUTINE, botId: "chief", version: 2 }]), revision: 1 });
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sales digest was moved to another agent or thread, so the form closed.",
    );
  });

  it.each([
    ["agent tab", "sales"],
    ["all routines", undefined],
  ])("asks before deleting a routine (%s)", async (_, botId) => {
    current = board([SALES_ROUTINE]);
    renderLive(botId, current);
    await fireEvent.click(await screen.findByRole("button", { name: "Delete Sales digest" }));
    expect(window.openbot.routines.delete).not.toHaveBeenCalled();
    const confirm = screen.getByRole("group", { name: "Delete routine Sales digest?" });
    expect(confirm).toHaveTextContent("Delete routine “Sales digest”?");
    await fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: /Delete routine/ })).not.toBeInTheDocument();
    expect(window.openbot.routines.delete).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole("button", { name: "Delete Sales digest" }));
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Delete routine Sales digest?" })).getByRole(
        "button",
        { name: "Delete" },
      ),
    );
    await waitFor(() =>
      expect(window.openbot.routines.delete).toHaveBeenCalledWith(SALES_ROUTINE.id),
    );
  });

  it("offers Use in workflow on a routine only where a workflow can be opened", async () => {
    current = board([ROUTINE]);
    const onUseInWorkflow = vi.fn();
    render(() => (
      <RoutinesPanel
        bots={BOTS}
        board={current}
        onBoardChange={() => undefined}
        onClose={() => undefined}
        onUseInWorkflow={onUseInWorkflow}
      />
    ));
    await fireEvent.click(
      await screen.findByRole("button", { name: "Use Supplier summary in a workflow" }),
    );
    expect(onUseInWorkflow).toHaveBeenCalledWith(ROUTINE);
    expect(window.openbot.routines.fire).not.toHaveBeenCalled();
    cleanup();

    renderPanel(current);
    await screen.findByRole("button", { name: "Edit Supplier summary" });
    expect(screen.queryByRole("button", { name: /in a workflow/ })).not.toBeInTheDocument();
  });

  it("offers New routine above the occurrences and shows more on request", async () => {
    current = board(
      [SALES_ROUTINE],
      Array.from({ length: 14 }, (_, index) =>
        occurrence({
          id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          routineId: SALES_ROUTINE.id,
          botId: "sales",
          detail: `Run ${index}`,
        }),
      ),
    );
    renderLive("sales", current);
    const occurrences = await screen.findByRole("region", { name: "Occurrences" });
    const create = screen.getByRole("button", { name: "New routine" });
    expect(
      create.compareDocumentPosition(occurrences) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(occurrences).getAllByRole("listitem")).toHaveLength(10);
    await fireEvent.click(within(occurrences).getByRole("button", { name: "Show more" }));
    expect(within(occurrences).getAllByRole("listitem")).toHaveLength(14);
    expect(
      within(occurrences).queryByRole("button", { name: "Show more" }),
    ).not.toBeInTheDocument();
  });
});
