import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal, type JSX } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Occurrence, Routine, RoutineBoard } from "../../../shared/routines";
import { RoutinesPanel } from "./RoutinesPanel";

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
    await fireEvent.change(within(form).getByLabelText("Agent"), { target: { value: "sales" } });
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
    const select = within(form).getByLabelText("Agent") as HTMLSelectElement;
    expect(select.value).toBe("chief");
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      "Choose an agent",
      "Chief",
      "Sales",
    ]);
  });
});
