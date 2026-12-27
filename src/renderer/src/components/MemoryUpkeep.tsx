import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import type {
  MemoryUpkeepHold,
  MemoryUpkeepView,
  UpdateMemoryUpkeepInput,
} from "../../../shared/ipc";
import { errorMessage } from "../errors";

type Settings = Pick<MemoryUpkeepView, "enabled" | "notes" | "dailyLimitTokens">;

/**
 * What Bastion spent today naming jobs and adding notes in the background, and the settings of it: a
 * switch for each, and one daily limit. All are for all agents and threads; only one line is about
 * this agent.
 */
export function MemoryUpkeep(props: {
  botId: string;
  /** Shown in a standalone thread's Context. Default an agent's. */
  thread?: boolean;
  /** Counts the `memory-upkeep-changed` events: each one is a reason to read again. */
  revision?: number;
}) {
  const botId = createMemo(() => props.botId);
  const revision = createMemo(() => props.revision ?? 0);
  /** The last answer, and whose part of today's use it tells. */
  const [answer, setAnswer] = createSignal<{ botId: string; view: MemoryUpkeepView } | null>(null);
  /** What the person chose and is still being kept: the controls show it until the answer comes. */
  const [chosen, setChosen] = createSignal<Partial<Settings>>({});
  const [readError, setReadError] = createSignal<string | null>(null);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  // Answers are recognised by number, not by agent: the person can leave an agent and come back
  // while an old answer is on its way.
  let visit = 0;
  let lastRead = 0;
  let lastSave = 0;
  /** The newest save whose answer was taken: one before it can only tell an older state. */
  let lastKept = 0;
  let reading = false;

  createEffect(
    on([botId, revision], ([id], previous) => {
      if (previous && previous[0] !== id) {
        visit += 1;
        setChosen({});
        setSaveError(null);
        setReadError(null);
      }
      void read();
    }),
  );

  async function read() {
    const id = botId();
    lastRead += 1;
    const thisRead = lastRead;
    reading = true;
    try {
      const view = await window.openbot.agent.getMemoryUpkeep(id);
      if (thisRead !== lastRead) return;
      reading = false;
      setAnswer({ botId: id, view });
      setReadError(null);
    } catch (cause) {
      if (thisRead !== lastRead) return;
      reading = false;
      setReadError(errorMessage(cause, "Could not read today's use."));
    }
  }

  async function save(change: Partial<Settings>) {
    const id = botId();
    const thisVisit = visit;
    lastSave += 1;
    const thisSave = lastSave;
    setChosen((current) => ({ ...current, ...change }));
    setSaveError(null);
    let refused = false;
    const input: UpdateMemoryUpkeepInput = { ...change, botId: id };
    try {
      const view = await window.openbot.agent.updateMemoryUpkeep(input);
      if (thisVisit !== visit) return;
      if (thisSave > lastKept) {
        lastKept = thisSave;
        setAnswer({ botId: id, view });
      }
    } catch (cause) {
      if (thisVisit !== visit) return;
      refused = true;
      setSaveError(errorMessage(cause, "Could not save the change."));
    }
    // With a later change still on its way the controls keep showing what was chosen.
    if (thisSave === lastSave) setChosen({});
    // A read that began during the save may tell what was before it, and a refusal can mean that
    // the file cannot be used any more: ask again.
    if (reading || refused) void read();
  }

  const view = () => answer()?.view;
  const usable = () => view()?.usable === true;
  const settings = (): Settings | undefined => {
    const current = view();
    return current && { ...current, ...chosen() };
  };
  const enabled = () => settings()?.enabled === true;
  // Without the first switch nothing runs, whatever was chosen here: that choice is kept for later.
  const notes = () => enabled() && settings()?.notes === true;
  // An unusable file has one line that says it all.
  const error = () => (view()?.usable === false ? null : (saveError() ?? readError()));

  return (
    <section class="memory-upkeep" aria-labelledby="memory-upkeep-heading">
      <div class="context-tab-heading">
        <strong id="memory-upkeep-heading">Memory upkeep</strong>
      </div>
      <p class="memory-upkeep-intro">
        What Bastion may do in the background, for all your agents and threads. Bastion wrote
        nothing in the prompt above.
      </p>
      <Show when={view()}>
        {(current) => (
          <>
            <div class="memory-upkeep-controls">
              <UpkeepSwitch
                id="memory-upkeep-jobs"
                name="Name past jobs in the background"
                description="While an agent is idle, Bastion sends excerpts of the jobs it did to a small model of the agent's provider, to give each a title, a group and what you said of the result."
                on={enabled()}
                disabled={!usable()}
                onToggle={() => void save({ enabled: !enabled() })}
              />
              <UpkeepSwitch
                id="memory-upkeep-notes"
                name="Also add notes in the background"
                description="While an agent is idle, Bastion sends what you and the agent said since the last time to a small model of the agent's provider, which proposes notes for the notebook. What was said while this was off is not sent."
                on={notes()}
                disabled={!usable() || !enabled()}
                onToggle={() => void save({ notes: !notes() })}
              />
              <div class="memory-upkeep-row">
                <div>
                  <span>
                    Notes you ask an agent for, and the memories of its jobs, work with both off.
                  </span>
                </div>
              </div>
              <label class="memory-upkeep-row memory-upkeep-limit">
                <span>Daily limit</span>
                <select
                  aria-label="Daily limit"
                  value={settings()?.dailyLimitTokens}
                  disabled={!usable()}
                  onChange={(event) =>
                    void save({ dailyLimitTokens: Number(event.currentTarget.value) })
                  }
                >
                  <For each={current().limits}>
                    {(limit) => <option value={limit}>{tokens(limit)} tokens a day</option>}
                  </For>
                </select>
              </label>
            </div>
            <Show when={usable()}>
              <p class="memory-upkeep-use">{usedToday(current())}</p>
              <Show when={answer()?.botId === botId()}>
                <p class="memory-upkeep-use">{usedByThis(current(), props.thread === true)}</p>
              </Show>
            </Show>
            <Show when={stateLine(current())}>
              {(line) => <p class="memory-upkeep-state">{line()}</p>}
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="agent-settings-save-error context-tab-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}

function UpkeepSwitch(props: {
  id: string;
  name: string;
  description: string;
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div class="memory-upkeep-row">
      <div>
        <strong>{props.name}</strong>
        <span id={props.id}>{props.description}</span>
      </div>
      <button
        type="button"
        role="switch"
        class="settings-switch"
        classList={{ "settings-switch-on": props.on }}
        aria-label={props.name}
        aria-describedby={props.id}
        aria-checked={props.on}
        disabled={props.disabled}
        onClick={() => props.onToggle()}
      >
        <span />
      </button>
    </div>
  );
}

function tokens(count: number): string {
  return count.toLocaleString("en-US");
}

/** An estimate is told in words, so that it never reads as a reported number. */
function usedToday(view: MemoryUpkeepView): string {
  const use = `${tokens(view.usedTokens)} of ${tokens(view.dailyLimitTokens)} tokens`;
  return view.estimated
    ? `Used today: about ${use} (estimated: a provider did not report its use)`
    : `Used today: ${use}`;
}

function usedByThis(view: MemoryUpkeepView, thread: boolean): string {
  const about = view.agentEstimated ? "about " : "";
  return `This ${thread ? "thread" : "agent"} today: ${about}${tokens(view.agentTokens)} tokens`;
}

const WAITING: Readonly<Record<MemoryUpkeepHold, string>> = {
  codex_servers:
    "Waiting: Codex still has an MCP server on for these requests, so nothing is sent. Bastion tries again every few minutes.",
  codex_unanswered:
    "Waiting: Codex did not confirm that your MCP servers are off for these requests, so nothing is sent. Bastion tries again every few minutes.",
  codex_folder:
    "Waiting: Bastion could not make the empty folder these requests run in, so nothing is sent. It tries again every few minutes.",
};

function blockedLine(blocked: NonNullable<MemoryUpkeepView["blocked"]>): string {
  if (blocked.reason !== "codex_version") return WAITING[blocked.reason];
  const { version, minimum } = blocked;
  const using = version ? `, and Bastion is using ${version}` : "";
  return `Not running for agents on Codex: it needs Codex CLI ${minimum} or newer${using}. Update Codex CLI and open Bastion again. What is said until then is not sent later.`;
}

function stateLine(view: MemoryUpkeepView): string | null {
  if (!view.usable) return "Today's use could not be read, so nothing runs in the background.";
  if (!view.enabled) return "Off.";
  if (view.blocked) return blockedLine(view.blocked);
  if (view.working) return `Working on ${view.working.name} now.`;
  if (view.limitReached) {
    return "What is left of today's limit is too little for more notes. They go on tomorrow.";
  }
  return null;
}
