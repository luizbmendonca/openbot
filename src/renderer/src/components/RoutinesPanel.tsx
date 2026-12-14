import { createMemo, createSignal, For, type JSX, onMount, Show } from "solid-js";
import type {
  MissedRunPolicy,
  Occurrence,
  OccurrenceState,
  Routine,
  RoutineBoard,
  RoutineDraft,
} from "../../../shared/routines";

interface RoutineAgent {
  id: string;
  name: string;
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
}

interface Form {
  id: string | null;
  version: number;
  name: string;
  botId: string;
  text: string;
  daily: boolean;
  time: string;
  zone: string;
  missed: MissedRunPolicy;
  requiresApproval: boolean;
  emailResult: boolean;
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
  schedule: "Daily schedule",
  webhook: "Webhook",
};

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
    daily: false,
    time: "09:00",
    zone: localZone(),
    missed: "latest",
    requiresApproval: false,
    emailResult: false,
  };
}

function formFor(routine: Routine): Form {
  return {
    id: routine.id,
    version: routine.version,
    name: routine.name,
    botId: routine.ownerDeleted ? "" : routine.botId,
    text: routine.text,
    daily: routine.schedule !== null,
    time: routine.schedule?.time ?? "09:00",
    zone: routine.schedule?.zone ?? localZone(),
    missed: routine.schedule?.missed ?? "latest",
    requiresApproval: routine.requiresApproval,
    emailResult: routine.emailResult,
  };
}

function draftOf(form: Form): RoutineDraft {
  return {
    name: form.name,
    botId: form.botId,
    text: form.text,
    schedule: form.daily ? { time: form.time, zone: form.zone.trim(), missed: form.missed } : null,
    requiresApproval: form.requiresApproval,
    emailResult: form.emailResult,
  };
}

export function RoutinesPanel(props: RoutinesPanelProps) {
  const [form, setForm] = createSignal<Form | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [webhookKey, setWebhookKey] = createSignal("");

  const routines = () => props.board?.routines ?? [];
  // The newest runs; the full history stays in routines.json.
  const occurrences = () => (props.board?.occurrences ?? []).slice(0, 50);
  /** The agents a routine can target: not the ones still being created. */
  const targets = () => props.bots.filter((bot) => !bot.settingUp);
  const agentName = (botId: string) =>
    props.bots.find((bot) => bot.id === botId)?.name ?? "Deleted agent";
  const routineName = (routineId: string) =>
    routines().find((routine) => routine.id === routineId)?.name ?? "Deleted routine";
  const editing = createMemo(() => {
    const id = form()?.id;
    return id ? (routines().find((routine) => routine.id === id) ?? null) : null;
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
    if (saved) setForm(null);
  }

  async function fire(routine: Routine): Promise<void> {
    await run(async () => {
      await window.openbot.routines.fire(routine.id, crypto.randomUUID());
      await refresh();
    }, "Bastion could not run this routine.");
  }

  async function remove(routine: Routine): Promise<void> {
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
    <main class="initial-setup-screen">
      <section
        class="initial-setup connections-panel routines-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="routines-title"
      >
        <header class="initial-setup-header">
          <p class="initial-setup-eyebrow">Bastion</p>
          <h1 id="routines-title">Routines</h1>
          <p class="initial-setup-intro">
            A fixed request for one agent. Each run delivers it once to the agent's conversation, by
            hand, daily, or from a signed webhook. Routines run only while Bastion is open.
          </p>
        </header>

        <Show
          when={form()}
          fallback={
            <section class="connections-list" aria-label="Routines">
              <Show
                when={routines().length}
                fallback={<p class="connections-empty">No routines yet.</p>}
              >
                <ul>
                  <For each={routines()}>
                    {(routine) => (
                      <li class="connection-row routine-row">
                        <span class="connection-copy">
                          <strong>{routine.name}</strong>
                          <small>
                            Agent:{" "}
                            {routine.ownerDeleted ? "Deleted agent" : agentName(routine.botId)}
                          </small>
                          <small>
                            {routine.schedule
                              ? `Daily at ${routine.schedule.time} (${routine.schedule.zone}) · missed: ${
                                  routine.schedule.missed === "latest" ? "run the latest" : "skip"
                                }`
                              : "No schedule"}
                            {routine.requiresApproval ? " · requires approval" : ""}
                            {routine.emailResult ? " · result by e-mail" : ""}
                            {routine.webhookKey ? " · webhook on" : ""}
                          </small>
                          <Show when={routine.ownerDeleted}>
                            <small class="connection-reason">
                              Its agent was deleted, so it no longer runs. Edit it to choose another
                              agent.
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
                            onClick={() => {
                              setWebhookKey("");
                              setForm(formFor(routine));
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            class="mac-permission-action"
                            aria-label={`Delete ${routine.name}`}
                            disabled={busy()}
                            onClick={() => void remove(routine)}
                          >
                            Delete
                          </button>
                        </span>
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
              <label>
                <span>Agent</span>
                <select
                  value={current().botId}
                  onChange={(event) => update({ botId: event.currentTarget.value })}
                >
                  <option value="" disabled>
                    Choose an agent
                  </option>
                  <For
                    each={props.bots.filter((bot) => !bot.settingUp || bot.id === current().botId)}
                  >
                    {(bot) => <option value={bot.id}>{bot.name}</option>}
                  </For>
                </select>
              </label>
              <label>
                <span>Request</span>
                <textarea
                  rows={4}
                  value={current().text}
                  onInput={(event) => update({ text: event.currentTarget.value })}
                />
              </label>
              <label class="routine-check">
                <input
                  type="checkbox"
                  checked={current().daily}
                  onChange={(event) => update({ daily: event.currentTarget.checked })}
                />
                <span>Run daily</span>
              </label>
              <Show when={current().daily}>
                <div class="routine-schedule">
                  <label>
                    <span>Time</span>
                    <input
                      type="time"
                      value={current().time}
                      onInput={(event) => update({ time: event.currentTarget.value })}
                    />
                  </label>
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
                      <option value="latest">Run only the latest missed run</option>
                      <option value="skip">Skip missed runs</option>
                    </select>
                  </label>
                </div>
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
                            Paste an Ed25519 public key (SPKI PEM). Bastion then accepts events
                            signed with its private key on this computer only.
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
                        <code>{`{"id": "<uuid>", "routineId": "${routine().id}"}`}</code> with the
                        hex Ed25519 signature in <code>x-openbot-signature</code> to:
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
                  onClick={() => setForm(null)}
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
                        <small>Agent: {agentName(occurrence.botId)}</small>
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
                              () =>
                                window.openbot.routines.approve(occurrence.id, occurrence.sha256),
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
          </section>
        </Show>

        <Show when={error()}>
          <p class="initial-setup-error" role="alert">
            {error()}
          </p>
        </Show>

        <Show when={!form()}>
          <div class="initial-setup-actions">
            <button type="button" class="initial-setup-secondary" onClick={() => props.onClose()}>
              Close
            </button>
            <button
              type="button"
              class="initial-setup-save"
              disabled={busy() || targets().length === 0}
              onClick={() => {
                setWebhookKey("");
                setForm(emptyForm(targets()[0]?.id ?? ""));
              }}
            >
              New routine
            </button>
          </div>
        </Show>
      </section>
    </main>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
