import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  type JSX,
  on,
  onMount,
  Show,
} from "solid-js";
import type { BotSummary } from "../../../shared/ipc";
import type {
  MissedRunPolicy,
  Occurrence,
  OccurrenceState,
  Routine,
  RoutineBoard,
  RoutineDraft,
  RoutineSchedule,
} from "../../../shared/routines";

interface RoutineAgent {
  id: string;
  name: string;
  /** "thread" for a standalone thread; an agent otherwise. */
  kind?: BotSummary["kind"];
  /** Still being created: it cannot receive messages yet, so it is not offered as a target. */
  settingUp?: boolean;
}

interface RoutinesPanelProps {
  bots: RoutineAgent[];
  board: RoutineBoard | null;
  onBoardChange: (board: RoutineBoard) => void;
  onClose: () => void;
  /**
   * The e-mail send status of an occurrence whose result is sent by e-mail (its chip and actions).
   * Rendered only for occurrences with emailResult; without it the occurrence shows nothing extra.
   */
  renderEmailStatus?: (occurrence: Occurrence) => JSX.Element;
  /** Opens the Workflows editor on a new workflow that uses this routine's result. */
  onUseInWorkflow?: (routine: Routine) => void;
}

interface Form {
  id: string | null;
  version: number;
  name: string;
  botId: string;
  text: string;
  scheduleKind: "none" | RoutineSchedule["kind"];
  /** Local "HH:mm" times of a daily schedule. */
  times: string[];
  everyMinutes: string;
  /** Random runs per day. */
  count: string;
  windowOn: boolean;
  windowStart: string;
  windowEnd: string;
  /** Chosen weekdays, 0 = Sunday; none chosen means every day. */
  days: number[];
  zone: string;
  missed: MissedRunPolicy;
  requiresApproval: boolean;
  emailResult: boolean;
  /** Local "YYYY-MM-DDTHH:mm" from a datetime-local input; empty: never ends. */
  endsAt: string;
}

const STATE_LABELS: Record<OccurrenceState, string> = {
  "awaiting-approval": "Awaiting approval",
  delivering: "Delivering…",
  delivered: "Delivered",
  uncertain: "Uncertain",
  failed: "Failed",
  cancelled: "Cancelled",
};

const TRIGGER_LABELS: Record<Occurrence["trigger"], string> = {
  manual: "Manual",
  schedule: "Schedule",
  webhook: "Webhook",
};

const DELETED_OWNER = "Deleted agent or thread";

/** Occurrences shown at first, and added by each Show more. */
const OCCURRENCES_PAGE = 10;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MISSED_LABELS: Record<MissedRunPolicy, string> = {
  ask: "ask",
  latest: "run the latest",
  skip: "skip",
};

/** Monday first, so Mon–Fri and Sat, Sun read as one run each. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const DAY_PRESETS: { label: string; days: number[] }[] = [
  { label: "Every day", days: [] },
  { label: "Weekdays", days: [1, 2, 3, 4, 5] },
  { label: "Weekends", days: [0, 6] },
];

/** Chosen weekdays, three or more in a row as a range: "Mon–Fri", "Mon, Wed", "every day". */
export function describeDays(days: number[] | undefined): string {
  if (!days?.length || days.length === 7) return "every day";
  const ordered = WEEK_ORDER.filter((day) => days.includes(day));
  const parts: string[] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length >= 3) parts.push(`${WEEKDAYS[run[0]]}–${WEEKDAYS[run[run.length - 1]]}`);
    else parts.push(...run.map((day) => WEEKDAYS[day]));
    run = [];
  };
  for (const day of ordered) {
    const previous = run[run.length - 1];
    if (run.length && WEEK_ORDER.indexOf(day) !== WEEK_ORDER.indexOf(previous) + 1) flush();
    run.push(day);
  }
  flush();
  return parts.join(", ");
}

/** "08:00", "08:00 and 17:30", "08:00, 12:00 and 17:30". */
function listTimes(times: string[]): string {
  return times.length > 1
    ? `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`
    : (times[0] ?? "");
}

/**
 * One line for the routine list, for example "Mon–Fri at 08:00 and 17:30 (UTC)", "3 random times
 * between 09:00 and 18:00, every day (UTC)" or "Every 30 min, 08:00–18:00 on Mon, Tue (UTC)".
 */
export function describeSchedule(schedule: RoutineSchedule | null): string {
  if (!schedule) return "No schedule";
  const days = describeDays(schedule.days);
  let when: string;
  if (schedule.kind === "daily") {
    when = `${days === "every day" ? "Every day" : days} at ${listTimes(schedule.times)}`;
  } else if (schedule.kind === "random") {
    when = `${schedule.count} random time${schedule.count === 1 ? "" : "s"} between ${
      schedule.window.start
    } and ${schedule.window.end}, ${days}`;
  } else {
    when = `Every ${schedule.everyMinutes} min${
      schedule.window ? `, ${schedule.window.start}–${schedule.window.end}` : ""
    }${schedule.days?.length ? ` on ${days}` : ""}`;
  }
  return `${when} (${schedule.zone}) · missed: ${MISSED_LABELS[schedule.missed]}`;
}

/** An epoch as a datetime-local value in this computer's time zone. */
function localDateTime(stamp: number): string {
  const date = new Date(stamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * "Ended" once the end date passed, "Ends <date> (<this computer's zone>)" before it, nothing
 * without one. The end date is in this computer's time, not the schedule's zone.
 */
export function describeEnd(endsAt: number | null, now = Date.now()): string {
  if (endsAt === null) return "";
  return endsAt <= now ? "Ended" : `Ends ${new Date(endsAt).toLocaleString()} (${localZone()})`;
}

function localZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function emptyForm(botId: string): Form {
  return {
    id: null,
    version: 0,
    name: "",
    botId,
    text: "",
    scheduleKind: "none",
    times: ["09:00"],
    everyMinutes: "30",
    count: "3",
    windowOn: false,
    windowStart: "08:00",
    windowEnd: "18:00",
    days: [],
    zone: localZone(),
    missed: "ask",
    requiresApproval: false,
    emailResult: false,
    endsAt: "",
  };
}

function formFor(routine: Routine): Form {
  const schedule = routine.schedule;
  return {
    id: routine.id,
    version: routine.version,
    name: routine.name,
    botId: routine.ownerDeleted ? "" : routine.botId,
    text: routine.text,
    scheduleKind: schedule?.kind ?? "none",
    times: schedule?.kind === "daily" ? [...schedule.times] : ["09:00"],
    everyMinutes: schedule?.kind === "interval" ? String(schedule.everyMinutes) : "30",
    count: schedule?.kind === "random" ? String(schedule.count) : "3",
    windowOn: schedule?.kind === "interval" && schedule.window !== undefined,
    windowStart: (schedule?.kind !== "daily" && schedule?.window?.start) || "08:00",
    windowEnd: (schedule?.kind !== "daily" && schedule?.window?.end) || "18:00",
    days: schedule?.days ?? [],
    zone: schedule?.zone ?? localZone(),
    missed: routine.schedule?.missed ?? "ask",
    requiresApproval: routine.requiresApproval,
    emailResult: routine.emailResult,
    endsAt: routine.endsAt === null ? "" : localDateTime(routine.endsAt),
  };
}

function draftOf(form: Form): RoutineDraft {
  return {
    name: form.name,
    botId: form.botId,
    text: form.text,
    schedule: scheduleOf(form),
    requiresApproval: form.requiresApproval,
    emailResult: form.emailResult,
    // A datetime-local value without a zone is read as local time.
    endsAt: form.endsAt ? new Date(form.endsAt).getTime() : null,
  };
}

function scheduleOf(form: Form): RoutineSchedule | null {
  const zone = form.zone.trim();
  const days = form.days.length ? { days: [...form.days].sort((a, b) => a - b) } : {};
  if (form.scheduleKind === "daily") {
    // The backend sorts and drops repeated times.
    return { kind: "daily", times: [...form.times], zone, ...days, missed: form.missed };
  }
  if (form.scheduleKind === "random") {
    return {
      kind: "random",
      count: Number(form.count),
      window: { start: form.windowStart, end: form.windowEnd },
      zone,
      ...days,
      missed: form.missed,
    };
  }
  if (form.scheduleKind === "interval") {
    return {
      kind: "interval",
      everyMinutes: Number(form.everyMinutes),
      zone,
      ...(form.windowOn ? { window: { start: form.windowStart, end: form.windowEnd } } : {}),
      ...days,
      missed: form.missed,
    };
  }
  return null;
}

/** The missed-runs prompt of a routine, for example "Inbox: 12 runs between … didn't run …". */
export function describeMissed(routine: Routine): string {
  const missed = routine.missed;
  if (!missed) return "";
  const at = (stamp: number) => new Date(stamp).toLocaleString();
  return missed.count === 1
    ? `${routine.name}: 1 run at ${at(missed.to)} didn't run while Bastion was closed or asleep. Run it now?`
    : `${routine.name}: ${missed.count} runs between ${at(missed.from)} and ${at(
        missed.to,
      )} didn't run while Bastion was closed or asleep. Run the latest now?`;
}

export function RoutinesPanel(props: RoutinesPanelProps) {
  return (
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel routines-panel"
        role="dialog"
        aria-labelledby="routines-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="routines-title">Routines</h1>
          <p class="initial-setup-intro">
            A fixed request for one agent or thread. Each run delivers it once to that conversation,
            by hand, on a schedule, or from a signed webhook. Routines run only while Bastion is
            open.
          </p>
        </header>
        <RoutinesManager
          bots={props.bots}
          board={props.board}
          onBoardChange={props.onBoardChange}
          renderEmailStatus={props.renderEmailStatus}
          onUseInWorkflow={props.onUseInWorkflow}
          onClose={props.onClose}
        />
      </section>
    </main>
  );
}

interface RoutinesManagerProps {
  bots: RoutineAgent[];
  board: RoutineBoard | null;
  onBoardChange: (board: RoutineBoard) => void;
  renderEmailStatus?: (occurrence: Occurrence) => JSX.Element;
  /**
   * Shows and manages only this agent's or thread's routines, missed runs and occurrences: new routines go to
   * it and its owner cannot be changed here. Without it, every routine.
   */
  botId?: string;
  /** Adds "Use in workflow" to each routine: a new workflow that continues from its result. */
  onUseInWorkflow?: (routine: Routine) => void;
  /** Adds a Close button next to New routine. */
  onClose?: () => void;
}

/**
 * The routine list, form, missed-run prompts and occurrences: the whole of the Routines panel, or
 * one agent's or thread's part of it in its Routines tab.
 */
export function RoutinesManager(props: RoutinesManagerProps) {
  const [form, setForm] = createSignal<Form | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [webhookKey, setWebhookKey] = createSignal("");
  /** The routine whose Delete asks to confirm. */
  const [confirmingDelete, setConfirmingDelete] = createSignal<string | null>(null);
  /** Why an open form closed on its own, for example its routine was deleted elsewhere. */
  const [notice, setNotice] = createSignal("");
  const [shownOccurrences, setShownOccurrences] = createSignal(OCCURRENCES_PAGE);

  const allRoutines = () => props.board?.routines ?? [];
  const scoped = () => props.botId !== undefined;
  /** An agent's tab shows the routines it owns; a deleted owner's routines show only globally. */
  const routines = () =>
    scoped()
      ? allRoutines().filter((routine) => routine.botId === props.botId && !routine.ownerDeleted)
      : allRoutines();
  const missedRoutines = () => routines().filter((routine) => routine.missed);
  // Before the agents finish starting, missed runs show but cannot run yet.
  const starting = () => props.board?.started === false;
  // The newest runs; the full history stays in routines.json.
  // An agent's tab shows the runs delivered to that agent.
  const allOccurrences = () =>
    (props.board?.occurrences ?? [])
      .filter((occurrence) => !scoped() || occurrence.botId === props.botId)
      .slice(0, 50);
  const occurrences = () => allOccurrences().slice(0, shownOccurrences());
  /** The agents a routine can target: not the ones still being created; in a tab, only its own. */
  const targets = () =>
    props.bots.filter((bot) => !bot.settingUp && (!scoped() || bot.id === props.botId));
  /** A new routine goes to an agent; to a thread only when there is no agent. */
  const defaultTarget = () =>
    (targets().find((bot) => bot.kind !== "thread") ?? targets()[0])?.id ?? "";
  const isThread = (botId: string | undefined) =>
    props.bots.find((bot) => bot.id === botId)?.kind === "thread";
  const agentName = (botId: string) =>
    props.bots.find((bot) => bot.id === botId)?.name ?? DELETED_OWNER;
  /** "Agent: Chief", "Thread: Trip plan". */
  const ownerLine = (botId: string) =>
    props.bots.some((bot) => bot.id === botId)
      ? `${isThread(botId) ? "Thread" : "Agent"}: ${agentName(botId)}`
      : DELETED_OWNER;
  /** What this tab belongs to, in words. */
  const scopeNoun = () => (isThread(props.botId) ? "thread" : "agent");
  const routineName = (routineId: string) =>
    allRoutines().find((routine) => routine.id === routineId)?.name ?? "Deleted routine";
  const editing = createMemo(() => {
    const id = form()?.id;
    return id ? (allRoutines().find((routine) => routine.id === id) ?? null) : null;
  });
  /**
   * The agents, or the threads, offered in the owner select, by id. Keyed by id (strings), so a rebuilt agent list
   * (new objects, another order, after any message) keeps the same option elements: recreating
   * the selected option made the browser fall back to the first agent while the form still held
   * the chosen one.
   */
  const optionIds = (threads: boolean) =>
    createMemo(
      () =>
        props.bots
          .filter((bot) => (bot.kind === "thread") === threads)
          .filter((bot) => !bot.settingUp || bot.id === form()?.botId)
          .map((bot) => bot.id),
      undefined,
      { equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]) },
    );
  const agentOptions = optionIds(false);
  const threadOptions = optionIds(true);

  const ownerOption = (botId: string) => (
    <option value={botId} selected={botId === form()?.botId}>
      {agentName(botId)}
    </option>
  );

  let agentSelect: HTMLSelectElement | undefined;
  // After any change to the options, the select shows the form's agent again.
  createEffect(() => {
    const botId = form()?.botId;
    agentOptions();
    threadOptions();
    if (botId !== undefined && agentSelect?.isConnected && agentSelect.value !== botId) {
      agentSelect.value = botId;
    }
  });

  function openForm(next: Form | null): void {
    setWebhookKey("");
    setNotice("");
    setConfirmingDelete(null);
    setForm(next);
  }

  // Another agent's tab never keeps this one's open form, webhook key, notice or error.
  createEffect(
    on(
      () => props.botId,
      () => {
        openForm(null);
        setError("");
        setShownOccurrences(OCCURRENCES_PAGE);
      },
      { defer: true },
    ),
  );

  // A form whose routine was deleted elsewhere, or moved to another agent while it is open in
  // this agent's tab, closes with a notice instead of failing on Save.
  createEffect(() => {
    const current = form();
    if (!current?.id || !props.board) return;
    const routine = editing();
    const name = current.name.trim() || "This routine";
    if (!routine) {
      openForm(null);
      setNotice(`${name} was deleted elsewhere, so the form closed.`);
    } else if (scoped() && (routine.botId !== props.botId || routine.ownerDeleted)) {
      openForm(null);
      setNotice(`${name} was moved to another agent or thread, so the form closed.`);
    }
  });

  onMount(() => {
    window.openbot.routines
      .board()
      .then(props.onBoardChange)
      .catch((cause) => setError(errorMessage(cause, "Bastion could not load routines.")));
  });

  async function run<T>(action: () => Promise<T>, fallback: string): Promise<T | undefined> {
    if (busy()) return undefined;
    setBusy(true);
    setError("");
    try {
      return await action();
    } catch (cause) {
      setError(errorMessage(cause, fallback));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function refresh(): Promise<void> {
    props.onBoardChange(await window.openbot.routines.board());
  }

  function update(patch: Partial<Form>): void {
    const current = form();
    if (current) setForm({ ...current, ...patch });
  }

  async function save(): Promise<void> {
    const current = form();
    if (!current) return;
    const saved = await run(async () => {
      const routine = await window.openbot.routines.save({
        id: current.id,
        expectedVersion: current.version,
        draft: draftOf(current),
      });
      await refresh();
      return routine;
    }, "Bastion could not save this routine.");
    if (saved) openForm(null);
  }

  async function fire(routine: Routine): Promise<void> {
    await run(async () => {
      await window.openbot.routines.fire(routine.id, crypto.randomUUID());
      await refresh();
    }, "Bastion could not run this routine.");
  }

  async function remove(routine: Routine): Promise<void> {
    setConfirmingDelete(null);
    await run(async () => {
      await window.openbot.routines.delete(routine.id);
      await refresh();
      if (form()?.id === routine.id) setForm(null);
    }, "Bastion could not delete this routine.");
  }

  async function act(action: () => Promise<unknown>, fallback: string): Promise<void> {
    await run(async () => {
      await action();
      await refresh();
    }, fallback);
  }

  async function setWebhook(routine: Routine, key: string | null): Promise<void> {
    await run(async () => {
      await window.openbot.routines.configureWebhook(routine.id, key);
      await refresh();
      setWebhookKey("");
    }, "Bastion could not change the webhook.");
  }

  return (
    <>
      <Show when={!form() && missedRoutines().length}>
        <section class="routine-missed" aria-label="Missed runs">
          <For each={missedRoutines()}>
            {(routine) => (
              <div class="routine-missed-row" role="status">
                <div>
                  <p>{describeMissed(routine)}</p>
                  <Show when={starting()}>
                    <p class="routine-missed-hint">Available once agents finish starting.</p>
                  </Show>
                </div>
                <span class="routine-row-actions">
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Run the missed run of ${routine.name} now`}
                    disabled={busy() || starting() || routine.ownerDeleted === true}
                    onClick={() => {
                      const identity = routine.missed?.identity;
                      if (!identity) return;
                      void act(
                        () => window.openbot.routines.runMissed(routine.id, identity),
                        "Bastion could not run the missed run.",
                      );
                    }}
                  >
                    Run now
                  </button>
                  <button
                    type="button"
                    class="mac-permission-action"
                    aria-label={`Dismiss the missed runs of ${routine.name}`}
                    disabled={busy()}
                    onClick={() =>
                      void act(
                        () => window.openbot.routines.dismissMissed(routine.id),
                        "Bastion could not dismiss the missed runs.",
                      )
                    }
                  >
                    Dismiss
                  </button>
                </span>
              </div>
            )}
          </For>
        </section>
      </Show>

      <Show when={notice()}>
        <p class="connections-note routine-notice" role="status">
          {notice()}
        </p>
      </Show>

      <Show when={!form()}>
        <div class="routine-new">
          <button
            type="button"
            class="initial-setup-save"
            disabled={busy() || targets().length === 0}
            onClick={() => openForm(emptyForm(defaultTarget()))}
          >
            New routine
          </button>
        </div>
      </Show>

      <Show
        when={form()}
        fallback={
          <section class="connections-list" aria-label="Routines">
            <Show
              when={routines().length}
              fallback={
                <p class="connections-empty">
                  {scoped() ? `This ${scopeNoun()} has no routines yet.` : "No routines yet."}
                </p>
              }
            >
              <ul>
                <For each={routines()}>
                  {(routine) => (
                    <li class="connection-row routine-row">
                      <span class="connection-copy">
                        <strong>{routine.name}</strong>
                        <Show when={!scoped()}>
                          <small>
                            {routine.ownerDeleted ? DELETED_OWNER : ownerLine(routine.botId)}
                          </small>
                        </Show>
                        <small>
                          {describeSchedule(routine.schedule)}
                          {routine.requiresApproval ? " · requires approval" : ""}
                          {routine.emailResult ? " · result by e-mail" : ""}
                          {routine.webhookKey ? " · webhook on" : ""}
                        </small>
                        <Show when={describeEnd(routine.endsAt)}>
                          {(end) => <small class="routine-end">{end()}</small>}
                        </Show>
                        <Show when={routine.ownerDeleted}>
                          <small class="connection-reason">
                            Its agent or thread was deleted, so it no longer runs. Edit it to choose
                            another.
                          </small>
                        </Show>
                      </span>
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-label={`Fire ${routine.name} now`}
                        disabled={busy() || routine.ownerDeleted === true}
                        onClick={() => void fire(routine)}
                      >
                        Fire now
                      </button>
                      <span class="routine-row-actions">
                        <button
                          type="button"
                          class="mac-permission-action"
                          aria-label={`Edit ${routine.name}`}
                          disabled={busy()}
                          onClick={() => openForm(formFor(routine))}
                        >
                          Edit
                        </button>
                        <Show when={props.onUseInWorkflow}>
                          {(useInWorkflow) => (
                            <button
                              type="button"
                              class="mac-permission-action"
                              aria-label={`Use ${routine.name} in a workflow`}
                              disabled={busy()}
                              onClick={() => useInWorkflow()(routine)}
                            >
                              Use in workflow
                            </button>
                          )}
                        </Show>
                        <button
                          type="button"
                          class="mac-permission-action"
                          aria-label={`Delete ${routine.name}`}
                          aria-expanded={confirmingDelete() === routine.id}
                          disabled={busy()}
                          onClick={() => setConfirmingDelete(routine.id)}
                        >
                          Delete
                        </button>
                      </span>
                      <Show when={confirmingDelete() === routine.id}>
                        <fieldset
                          class="routine-delete-confirm"
                          aria-label={`Delete routine ${routine.name}?`}
                        >
                          <p>
                            Delete routine “{routine.name}”?
                            {routine.webhookKey ? " Its webhook stops working." : ""}
                          </p>
                          <span class="routine-row-actions">
                            <button
                              type="button"
                              class="mac-permission-action"
                              disabled={busy()}
                              onClick={() => setConfirmingDelete(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              class="mac-permission-action routine-delete-action"
                              disabled={busy()}
                              onClick={() => void remove(routine)}
                            >
                              Delete
                            </button>
                          </span>
                        </fieldset>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </section>
        }
      >
        {(current) => (
          <form
            class="routine-form"
            aria-label={current().id ? "Edit routine" : "New routine"}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label>
              <span>Name</span>
              <input
                value={current().name}
                maxLength={120}
                onInput={(event) => update({ name: event.currentTarget.value })}
              />
            </label>
            <Show
              when={!scoped()}
              fallback={
                // The agent is fixed here: read-only text, never a select whose shown option
                // could drift from the routine's agent.
                <label>
                  <span>{isThread(props.botId) ? "Thread" : "Agent"}</span>
                  <input
                    value={agentName(current().botId)}
                    readOnly
                    aria-describedby="routine-agent-locked"
                  />
                </label>
              }
            >
              <label>
                <span>Agent or thread</span>
                <select
                  ref={agentSelect}
                  value={current().botId}
                  onChange={(event) => update({ botId: event.currentTarget.value })}
                >
                  <option value="" disabled>
                    Choose an agent or thread
                  </option>
                  <Show when={agentOptions().length}>
                    <optgroup label="Agents">
                      <For each={agentOptions()}>{ownerOption}</For>
                    </optgroup>
                  </Show>
                  <Show when={threadOptions().length}>
                    <optgroup label="Threads">
                      <For each={threadOptions()}>{ownerOption}</For>
                    </optgroup>
                  </Show>
                </select>
              </label>
            </Show>
            <Show when={scoped()}>
              <p class="connections-note" id="routine-agent-locked">
                Routines here belong to this {scopeNoun()}. To move one to another agent or thread,
                use Routines in the side menu.
              </p>
            </Show>
            <label>
              <span>Request</span>
              <textarea
                rows={4}
                value={current().text}
                onInput={(event) => update({ text: event.currentTarget.value })}
              />
            </label>
            <label>
              <span>Schedule</span>
              <select
                value={current().scheduleKind}
                onChange={(event) =>
                  update({ scheduleKind: event.currentTarget.value as Form["scheduleKind"] })
                }
              >
                <option value="none">No schedule</option>
                <option value="daily">At set times</option>
                <option value="interval">Every few minutes</option>
                <option value="random">Random times</option>
              </select>
            </label>
            <Show when={current().scheduleKind !== "none"}>
              <div class="routine-schedule">
                <Show when={current().scheduleKind === "daily"}>
                  <fieldset class="routine-times">
                    <legend>Times</legend>
                    <Index each={current().times}>
                      {(time, index) => (
                        <span class="routine-time">
                          <input
                            type="time"
                            aria-label={`Time ${index + 1}`}
                            value={time()}
                            onInput={(event) => {
                              const times = [...current().times];
                              times[index] = event.currentTarget.value;
                              update({ times });
                            }}
                          />
                          <Show when={current().times.length > 1}>
                            <button
                              type="button"
                              class="mac-permission-action"
                              aria-label={`Remove time ${index + 1}`}
                              onClick={() =>
                                update({
                                  times: current().times.filter((_, other) => other !== index),
                                })
                              }
                            >
                              Remove
                            </button>
                          </Show>
                        </span>
                      )}
                    </Index>
                    <Show when={current().times.length < 24}>
                      <button
                        type="button"
                        class="mac-permission-action"
                        onClick={() => update({ times: [...current().times, "12:00"] })}
                      >
                        Add time
                      </button>
                    </Show>
                  </fieldset>
                </Show>
                <Show when={current().scheduleKind === "random"}>
                  <label>
                    <span>Runs per day</span>
                    <input
                      type="number"
                      min="1"
                      max="24"
                      step="1"
                      value={current().count}
                      onInput={(event) => update({ count: event.currentTarget.value })}
                    />
                  </label>
                  <label>
                    <span>From</span>
                    <input
                      type="time"
                      value={current().windowStart}
                      onInput={(event) => update({ windowStart: event.currentTarget.value })}
                    />
                  </label>
                  <label>
                    <span>Until (not included)</span>
                    <input
                      type="time"
                      value={current().windowEnd}
                      onInput={(event) => update({ windowEnd: event.currentTarget.value })}
                    />
                  </label>
                  <p class="connections-note routine-wide">
                    Bastion picks these times once for each day, so restarting it does not pick
                    again. Changing the schedule picks new times.
                  </p>
                </Show>
                <Show when={current().scheduleKind === "interval"}>
                  <label>
                    <span>Every (minutes)</span>
                    <input
                      type="number"
                      min="5"
                      max="1440"
                      step="1"
                      value={current().everyMinutes}
                      onInput={(event) => update({ everyMinutes: event.currentTarget.value })}
                    />
                  </label>
                  <label class="routine-check">
                    <input
                      type="checkbox"
                      checked={current().windowOn}
                      onChange={(event) => update({ windowOn: event.currentTarget.checked })}
                    />
                    <span>Only between</span>
                  </label>
                  <Show when={current().windowOn}>
                    <label>
                      <span>From</span>
                      <input
                        type="time"
                        value={current().windowStart}
                        onInput={(event) => update({ windowStart: event.currentTarget.value })}
                      />
                    </label>
                    <label>
                      <span>Until (not included)</span>
                      <input
                        type="time"
                        value={current().windowEnd}
                        onInput={(event) => update({ windowEnd: event.currentTarget.value })}
                      />
                    </label>
                  </Show>
                </Show>
                <fieldset class="routine-days">
                  <legend>Days (none chosen: every day)</legend>
                  <For each={DAY_PRESETS}>
                    {(preset) => (
                      <button
                        type="button"
                        class="mac-permission-action"
                        aria-pressed={
                          [...current().days].sort().join() === [...preset.days].sort().join()
                        }
                        onClick={() => update({ days: [...preset.days] })}
                      >
                        {preset.label}
                      </button>
                    )}
                  </For>
                  <For each={WEEKDAYS}>
                    {(label, day) => (
                      <label class="routine-check">
                        <input
                          type="checkbox"
                          checked={current().days.includes(day())}
                          onChange={(event) =>
                            update({
                              days: event.currentTarget.checked
                                ? [...current().days, day()]
                                : current().days.filter((value) => value !== day()),
                            })
                          }
                        />
                        <span>{label}</span>
                      </label>
                    )}
                  </For>
                </fieldset>
                <label>
                  <span>Time zone</span>
                  <input
                    value={current().zone}
                    onInput={(event) => update({ zone: event.currentTarget.value })}
                  />
                </label>
                <label>
                  <span>When Bastion was closed</span>
                  <select
                    value={current().missed}
                    onChange={(event) =>
                      update({ missed: event.currentTarget.value as MissedRunPolicy })
                    }
                  >
                    <option value="ask">Ask me when Bastion opens</option>
                    <option value="latest">Run only the latest missed run</option>
                    <option value="skip">Skip missed runs</option>
                  </select>
                </label>
              </div>
            </Show>
            <label>
              <span>Ends (optional, this computer's local time, {localZone()})</span>
              <input
                type="datetime-local"
                value={current().endsAt}
                onInput={(event) => update({ endsAt: event.currentTarget.value })}
              />
            </label>
            <Show
              when={current().endsAt}
              fallback={<p class="connections-note">No end date: the routine keeps running.</p>}
            >
              <p class="connections-note">
                After this date and time, the routine no longer runs on schedule or from the
                webhook. You can still fire it by hand.
              </p>
              <button
                type="button"
                class="mac-permission-action"
                onClick={() => update({ endsAt: "" })}
              >
                No end date
              </button>
            </Show>
            <label class="routine-check">
              <input
                type="checkbox"
                checked={current().requiresApproval}
                onChange={(event) => update({ requiresApproval: event.currentTarget.checked })}
              />
              <span>Requires approval before each delivery</span>
            </label>
            <label class="routine-check">
              <input
                type="checkbox"
                checked={current().emailResult}
                onChange={(event) => update({ emailResult: event.currentTarget.checked })}
              />
              <span>Send the result by e-mail</span>
            </label>
            <Show when={current().emailResult}>
              <p class="connections-note">
                After each run, the agent's final reply is sent to your connected Gmail account.
              </p>
            </Show>

            <Show when={editing()}>
              {(routine) => (
                <section class="routine-webhook" aria-label="Webhook">
                  <h2>Webhook</h2>
                  <Show
                    when={routine().webhookKey}
                    fallback={
                      <>
                        <p class="connections-note">
                          Paste an Ed25519 public key (SPKI PEM). Bastion then accepts events signed
                          with its private key on this computer only.
                        </p>
                        <textarea
                          aria-label="Webhook public key"
                          rows={3}
                          value={webhookKey()}
                          onInput={(event) => setWebhookKey(event.currentTarget.value)}
                        />
                        <button
                          type="button"
                          class="mac-permission-action"
                          disabled={busy() || !webhookKey().trim()}
                          onClick={() => void setWebhook(routine(), webhookKey())}
                        >
                          Turn on webhook
                        </button>
                      </>
                    }
                  >
                    <p class="connections-note">
                      POST signed JSON{" "}
                      <code>{`{"id": "<uuid>", "routineId": "${routine().id}", "text": "<optional event content>"}`}</code>{" "}
                      with the hex Ed25519 signature of the raw body in{" "}
                      <code>x-openbot-signature</code> to the address below. The optional text, up
                      to 8 KB, is added to that run's request as event data, after the fixed
                      request. Each id runs once.
                    </p>
                    <Show
                      when={props.board?.webhook.origin}
                      fallback={<p class="connections-note">Opening the endpoint…</p>}
                    >
                      {(origin) => (
                        <code class="routine-endpoint">{`${origin()}/routines/${routine().id}`}</code>
                      )}
                    </Show>
                    <button
                      type="button"
                      class="mac-permission-action"
                      disabled={busy()}
                      onClick={() => void setWebhook(routine(), null)}
                    >
                      Turn off webhook
                    </button>
                  </Show>
                  <Show when={props.board?.webhook.error}>
                    {(message) => <p class="connection-reason">{message()}</p>}
                  </Show>
                </section>
              )}
            </Show>

            <div class="initial-setup-actions">
              <button
                type="button"
                class="initial-setup-secondary"
                disabled={busy()}
                onClick={() => openForm(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                class="initial-setup-save"
                disabled={
                  busy() || !current().name.trim() || !current().text.trim() || !current().botId
                }
              >
                {busy() ? "Saving…" : "Save routine"}
              </button>
            </div>
          </form>
        )}
      </Show>

      <Show when={!form() && occurrences().length}>
        <section class="connections-list" aria-label="Occurrences">
          <h2 class="routine-heading">Occurrences</h2>
          <ul>
            <For each={occurrences()}>
              {(occurrence) => (
                <li class="connection-row routine-occurrence">
                  <span class="connection-copy">
                    <strong>{routineName(occurrence.routineId)}</strong>
                    <small>
                      {TRIGGER_LABELS[occurrence.trigger]} · version {occurrence.version} ·{" "}
                      {new Date(occurrence.createdAt).toLocaleString()}
                    </small>
                    <Show when={occurrence.state === "awaiting-approval"}>
                      <small>{ownerLine(occurrence.botId)}</small>
                      <small class="routine-request">Request: {occurrence.text}</small>
                      <Show when={occurrence.emailResult}>
                        <small>The result will be sent by e-mail.</small>
                      </Show>
                    </Show>
                    <Show when={occurrence.detail}>
                      {(detail) => <small class="connection-reason">{detail()}</small>}
                    </Show>
                    <Show when={occurrence.emailResult && props.renderEmailStatus}>
                      {(render) => render()(occurrence)}
                    </Show>
                  </span>
                  <span class={`connection-state routine-state-${occurrence.state}`}>
                    {STATE_LABELS[occurrence.state]}
                  </span>
                  <span class="routine-row-actions">
                    <Show when={occurrence.state === "awaiting-approval"}>
                      <button
                        type="button"
                        class="mac-permission-action"
                        disabled={busy()}
                        onClick={() =>
                          void act(
                            () => window.openbot.routines.approve(occurrence.id, occurrence.sha256),
                            "Bastion could not approve this request.",
                          )
                        }
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        class="mac-permission-action"
                        disabled={busy()}
                        onClick={() =>
                          void act(
                            () => window.openbot.routines.reject(occurrence.id),
                            "Bastion could not reject this request.",
                          )
                        }
                      >
                        Reject
                      </button>
                    </Show>
                    <Show when={occurrence.state === "uncertain"}>
                      <button
                        type="button"
                        class="mac-permission-action"
                        disabled={busy()}
                        onClick={() =>
                          void act(
                            () => window.openbot.routines.reconcile(occurrence.id),
                            "Bastion could not reconcile this delivery.",
                          )
                        }
                      >
                        Reconcile
                      </button>
                    </Show>
                  </span>
                </li>
              )}
            </For>
          </ul>
          <Show when={allOccurrences().length > occurrences().length}>
            <button
              type="button"
              class="mac-permission-action routine-show-more"
              onClick={() => setShownOccurrences((shown) => shown + OCCURRENCES_PAGE)}
            >
              Show more
            </button>
          </Show>
        </section>
      </Show>

      <Show when={error()}>
        <p class="initial-setup-error" role="alert">
          {error()}
        </p>
      </Show>

      <Show when={!form() && props.onClose}>
        {(close) => (
          <div class="initial-setup-actions">
            <button type="button" class="initial-setup-secondary" onClick={() => close()()}>
              Close
            </button>
          </div>
        )}
      </Show>
    </>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
