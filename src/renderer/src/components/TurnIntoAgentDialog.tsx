import { createSignal, onMount, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { AGENT_INSTRUCTIONS_MAX_LENGTH, type ConvertThreadInput } from "../../../shared/ipc";
import type { BotProfile } from "../data";
import { errorMessage } from "../errors";
import { AgentAvatar } from "./AgentAvatar";
import { AvatarEditor } from "./AvatarEditor";

interface TurnIntoAgentDialogProps {
  thread: BotProfile;
  /** The agent the thread follows: its role and prompt are the starting point. */
  agent?: BotProfile;
  /** Rejects with the reason, shown here with everything typed still in place. */
  onConfirm: (input: ConvertThreadInput) => Promise<void>;
  onClose: () => void;
}

/** "Turn into agent": what the agent made from a thread is called and told. */
export function TurnIntoAgentDialog(props: TurnIntoAgentDialogProps) {
  // As they were when the dialog opened: what arrives meanwhile never changes what is typed.
  const { thread, agent } = untrack(() => ({ thread: props.thread, agent: props.agent }));
  const [name, setName] = createSignal(thread.titlePending ? "" : thread.name);
  const [role, setRole] = createSignal(agent?.role ?? "");
  const [prompt, setPrompt] = createSignal(agent ? agent.description : thread.description);
  const [shape, setShape] = createSignal(thread.avatarShape);
  const [color, setColor] = createSignal(thread.avatarColor);
  const [avatarOpen, setAvatarOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** The thread's own prompt, not in use while it follows an agent. */
  const ownPrompt = agent ? thread.description.trim() : "";
  const [ownPromptAdded, setOwnPromptAdded] = createSignal(false);
  const tooLong = () => prompt().trim().length > AGENT_INSTRUCTIONS_MAX_LENGTH;
  /** The followed agent's name, left in the prompt of an agent called something else. */
  const mentionsAgent = () =>
    agent !== undefined && name().trim() !== agent.name && hasWord(prompt(), agent.name);
  let nameField: HTMLInputElement | undefined;

  onMount(() => nameField?.focus());

  function close() {
    if (!busy()) props.onClose();
  }

  async function confirm(event: Event) {
    event.preventDefault();
    if (busy() || !name().trim() || tooLong()) return;
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm({
        botId: thread.id,
        name: name().trim(),
        role: role().trim(),
        description: prompt(),
        avatarShape: shape(),
        avatarColor: color(),
      });
    } catch (cause) {
      setError(errorMessage(cause, "Could not turn this thread into an agent."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Portal>
      <div
        class="bot-delete-backdrop"
        role="presentation"
        onPointerDown={(event) => {
          if (event.currentTarget === event.target) close();
        }}
      >
        <form
          class="bot-delete-dialog turn-agent-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="turn-agent-title"
          aria-describedby="turn-agent-description"
          onSubmit={(event) => void confirm(event)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            close();
          }}
        >
          <h2 id="turn-agent-title">Turn into agent</h2>
          <p id="turn-agent-description">
            The thread leaves Threads and appears in Agents, with its history, folder and routines.
            <Show when={agent}>
              {(followed) => (
                <>
                  {" "}
                  The agent starts from {followed().name}'s title and prompt; {followed().name}{" "}
                  itself does not change. Its notes and files are not copied.
                </>
              )}
            </Show>
          </p>
          <div class="turn-agent-fields">
            <button
              type="button"
              class="agent-settings-avatar"
              aria-label="Edit agent avatar"
              aria-expanded={avatarOpen()}
              onClick={() => setAvatarOpen((open) => !open)}
            >
              <AgentAvatar shape={shape()} color={color()} bot={thread} />
            </button>
            <Show when={avatarOpen()}>
              <AvatarEditor
                bot={thread}
                shape={shape()}
                color={color()}
                onShape={setShape}
                onColor={setColor}
              />
            </Show>
            <label class="agent-settings-field">
              <span>Name</span>
              <input
                ref={(element) => (nameField = element)}
                value={name()}
                aria-label="Agent name"
                maxLength={80}
                onInput={(event) => setName(event.currentTarget.value)}
              />
            </label>
            <label class="agent-settings-field">
              <span>Title</span>
              <input
                value={role()}
                aria-label="Agent title"
                placeholder="Describe what your agent does"
                maxLength={120}
                onInput={(event) => setRole(event.currentTarget.value)}
              />
            </label>
            <label class="agent-settings-field">
              <span>Prompt</span>
              <textarea
                rows="6"
                value={prompt()}
                aria-label="Agent prompt"
                aria-describedby={mentionsAgent() ? "turn-agent-mention" : undefined}
                placeholder="Instructions sent with every message"
                onInput={(event) => setPrompt(event.currentTarget.value)}
              />
            </label>
            <Show when={mentionsAgent()}>
              <p id="turn-agent-mention" class="turn-agent-mention">
                The prompt still mentions {agent?.name}.
              </p>
            </Show>
            <Show when={ownPrompt}>
              <section class="turn-agent-own-prompt" aria-label="This thread's own prompt">
                <strong>This thread also has its own prompt</strong>
                <p class="turn-agent-own-prompt-text">{ownPrompt}</p>
                <Show
                  when={!ownPromptAdded()}
                  fallback={<p role="status">Added to the prompt above.</p>}
                >
                  <p>Not in use now. The agent gets it only if you add it.</p>
                  <button
                    type="button"
                    class="context-tab-button"
                    disabled={busy()}
                    onClick={() => {
                      setPrompt((current) =>
                        [current.trimEnd(), ownPrompt].filter(Boolean).join("\n\n"),
                      );
                      setOwnPromptAdded(true);
                    }}
                  >
                    Add to the prompt
                  </button>
                </Show>
              </section>
            </Show>
          </div>
          <Show when={tooLong()}>
            <p class="bot-delete-error" role="alert">
              The prompt is too long: {prompt().trim().length.toLocaleString("en-US")} of{" "}
              {AGENT_INSTRUCTIONS_MAX_LENGTH.toLocaleString("en-US")} characters.
            </p>
          </Show>
          <Show when={error()}>
            {(message) => (
              <p class="bot-delete-error" role="alert">
                {message()}
              </p>
            )}
          </Show>
          <div class="bot-delete-actions">
            <button type="button" disabled={busy()} onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              class="turn-agent-confirm"
              disabled={busy() || !name().trim() || tooLong()}
            >
              {busy() ? "Turning into agent…" : "Turn into agent"}
            </button>
          </div>
        </form>
      </div>
    </Portal>
  );
}

function hasWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "u").test(text);
}
