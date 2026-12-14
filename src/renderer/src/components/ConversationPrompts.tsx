import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { AgentPromptQuestion } from "../../../shared/ipc";

export function ChoiceCard(props: {
  title: string;
  hint?: string;
  choices: string[];
  customChoice?: string;
  pending?: boolean;
  onSubmit: (answer: string) => Promise<boolean>;
}) {
  const [answer, setAnswer] = createSignal("");
  const [customSelected, setCustomSelected] = createSignal(false);
  let customInput: HTMLInputElement | undefined;
  const submit = async () => {
    const value = answer().trim();
    if (value && !props.pending) await props.onSubmit(value);
  };
  return (
    <div class="choice-card">
      <div class="choice-card-heading">
        <div>
          <strong>{props.title}</strong>
          <span>{props.hint ?? "Pick whatever fits, or type your own."}</span>
        </div>
      </div>
      <div class="choice-options" role="listbox" aria-label={props.title}>
        <For each={props.choices}>
          {(choice, index) => (
            <button
              type="button"
              role="option"
              aria-selected={choice === props.customChoice ? customSelected() : answer() === choice}
              class="choice-option"
              classList={{
                "choice-option-selected":
                  choice === props.customChoice ? customSelected() : answer() === choice,
              }}
              disabled={props.pending}
              onClick={() => {
                if (choice === props.customChoice) {
                  setAnswer("");
                  setCustomSelected(true);
                  customInput?.focus();
                  return;
                }
                setCustomSelected(false);
                setAnswer(choice);
                void props.onSubmit(choice);
              }}
            >
              <span class="choice-key">{String.fromCharCode(65 + index())}</span>
              <span>{choice}</span>
            </button>
          )}
        </For>
      </div>
      <input
        ref={(element) => (customInput = element)}
        class="choice-input"
        value={answer()}
        placeholder="Type your own answer"
        aria-label="Custom answer"
        disabled={props.pending}
        onInput={(event) => {
          setCustomSelected(true);
          setAnswer(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit();
        }}
      />
    </div>
  );
}

/**
 * The question card. With `allowSkip`, each question can be skipped: a skipped question is sent
 * with no answer. `initialAnswers` fills the card again, for example when a step is resumed.
 * A `multiSelect` question lets the person pick several options and add an answer of their own.
 */
export function PromptCard(props: {
  questions: AgentPromptQuestion[];
  onSubmit: (answers: Record<string, string[]>) => Promise<boolean>;
  allowSkip?: boolean;
  initialAnswers?: Record<string, string[]>;
  submitLabel?: string;
}) {
  const optionLabels = (question: AgentPromptQuestion) =>
    (question.options ?? []).map((option) => option.label);
  const initial = (question: AgentPromptQuestion) =>
    (props.initialAnswers?.[question.id] ?? []).filter((value) => value.trim());
  /** The typed answer of each question; for a single choice, also the option picked. */
  const [answers, setAnswers] = createSignal<Record<string, string>>(
    Object.fromEntries(
      props.questions.map((question) => {
        const values = initial(question);
        const typed = question.multiSelect
          ? values.filter((value) => !optionLabels(question).includes(value))
          : values;
        return [question.id, typed.join(", ")];
      }),
    ),
  );
  /** The options picked on each multiSelect question. */
  const [picked, setPicked] = createSignal<Record<string, ReadonlySet<string>>>(
    Object.fromEntries(
      props.questions
        .filter((question) => question.multiSelect)
        .map((question) => [
          question.id,
          new Set(initial(question).filter((value) => optionLabels(question).includes(value))),
        ]),
    ),
  );
  const [skipped, setSkipped] = createSignal<ReadonlySet<string>>(
    new Set(
      props.allowSkip
        ? Object.entries(props.initialAnswers ?? {})
            .filter(([, values]) => !values.some((value) => value.trim()))
            .map(([id]) => id)
        : [],
    ),
  );
  const hintKey = createUniqueId();
  const missingHintId = (id: string) => `prompt-hint-${hintKey}-${id}`;
  const multiHintId = (id: string) => `prompt-multi-${hintKey}-${id}`;
  const [submitting, setSubmitting] = createSignal(false);
  /** Questions left neither answered nor skipped on the last Continue; each shows a hint. */
  const [missing, setMissing] = createSignal<ReadonlySet<string>>(new Set());
  const isSkipped = (id: string) => skipped().has(id);
  const isMissing = (id: string) => missing().has(id);
  const isPicked = (id: string, label: string) => picked()[id]?.has(label) ?? false;
  const clearMissing = (id: string) =>
    setMissing((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  const toggleSkip = (id: string) => {
    clearMissing(id);
    setSkipped((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const togglePick = (id: string, label: string) => {
    clearMissing(id);
    setPicked((current) => {
      const next = new Set(current[id] ?? []);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return { ...current, [id]: next };
    });
  };
  /** The answer values of one question, in option order, then the typed answer. */
  const valuesOf = (question: AgentPromptQuestion): string[] => {
    const typed = answers()[question.id]?.trim() ?? "";
    if (!question.multiSelect) return typed ? [typed] : [];
    const chosen = optionLabels(question).filter((label) => isPicked(question.id, label));
    return typed && !chosen.includes(typed) ? [...chosen, typed] : chosen;
  };
  const submit = async () => {
    if (submitting()) return;
    const unanswered = props.questions
      .filter((question) => !isSkipped(question.id) && valuesOf(question).length === 0)
      .map((question) => question.id);
    setMissing(new Set(unanswered));
    if (unanswered.length) return;
    const result = Object.fromEntries(
      props.questions.map((question) => [
        question.id,
        isSkipped(question.id) ? [] : valuesOf(question),
      ]),
    );
    setSubmitting(true);
    try {
      await props.onSubmit(result);
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <section class="prompt-card" aria-label="Agent question">
      <For each={props.questions}>
        {(question) => (
          <div
            class="prompt-question"
            classList={{ "prompt-question-skipped": isSkipped(question.id) }}
          >
            <div class="prompt-question-heading">
              <strong>{question.question}</strong>
              <Show when={props.allowSkip}>
                <button
                  type="button"
                  class="prompt-skip"
                  aria-pressed={isSkipped(question.id)}
                  aria-label={`Skip ${question.header}`}
                  disabled={submitting()}
                  onClick={() => toggleSkip(question.id)}
                >
                  {isSkipped(question.id) ? "Skipped" : "Skip"}
                </button>
              </Show>
            </div>
            <Show
              when={question.multiSelect && question.options?.length && !isSkipped(question.id)}
            >
              <p class="prompt-question-multi" id={multiHintId(question.id)}>
                Pick all that apply, or add your own.
              </p>
            </Show>
            <Show when={question.options?.length && !isSkipped(question.id)}>
              <Show
                when={question.multiSelect}
                fallback={
                  <div class="choice-options">
                    <For each={question.options ?? []}>
                      {(option) => (
                        <button
                          type="button"
                          class="choice-option"
                          classList={{
                            "choice-option-selected": answers()[question.id] === option.label,
                          }}
                          disabled={submitting()}
                          onClick={() => {
                            clearMissing(question.id);
                            setAnswers((current) => ({ ...current, [question.id]: option.label }));
                          }}
                        >
                          <span>{option.label}</span>
                          <Show when={option.description}>
                            <small>{option.description}</small>
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                }
              >
                <fieldset
                  class="choice-options choice-options-multi"
                  aria-label={question.header}
                  aria-describedby={[
                    multiHintId(question.id),
                    isMissing(question.id) ? missingHintId(question.id) : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-invalid={isMissing(question.id) || undefined}
                >
                  <For each={question.options ?? []}>
                    {(option) => (
                      <button
                        type="button"
                        class="choice-option choice-option-multi"
                        classList={{
                          "choice-option-selected": isPicked(question.id, option.label),
                        }}
                        aria-pressed={isPicked(question.id, option.label)}
                        disabled={submitting()}
                        onClick={() => togglePick(question.id, option.label)}
                      >
                        <span class="choice-check" aria-hidden="true">
                          {isPicked(question.id, option.label) ? "✓" : ""}
                        </span>
                        <span>{option.label}</span>
                        <Show when={option.description}>
                          <small>{option.description}</small>
                        </Show>
                      </button>
                    )}
                  </For>
                </fieldset>
              </Show>
            </Show>
            <Show when={!isSkipped(question.id)}>
              <input
                class="choice-input"
                type={question.isSecret ? "password" : "text"}
                value={answers()[question.id] ?? ""}
                placeholder={question.multiSelect ? "Add your own answer" : "Type your answer"}
                aria-label={
                  question.multiSelect ? `Your own answer: ${question.header}` : question.header
                }
                aria-invalid={isMissing(question.id) || undefined}
                aria-describedby={isMissing(question.id) ? missingHintId(question.id) : undefined}
                disabled={submitting()}
                onInput={(event) => {
                  clearMissing(question.id);
                  setAnswers((current) => ({
                    ...current,
                    [question.id]: event.currentTarget.value,
                  }));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                }}
              />
            </Show>
            <Show when={isMissing(question.id)}>
              <p class="prompt-question-hint" id={missingHintId(question.id)}>
                {props.allowSkip ? "Answer this question or skip it." : "Answer this question."}
              </p>
            </Show>
          </div>
        )}
      </For>
      <button
        type="button"
        class="prompt-submit"
        disabled={submitting()}
        onClick={() => void submit()}
      >
        {submitting() ? "Sending…" : (props.submitLabel ?? "Send answer")}
      </button>
    </section>
  );
}

/**
 * The proposed initial prompt of a new agent: the whole text, editable, saved only on Save.
 * `onWriteMyself` lets the person drop a drafted proposal and write the prompt themselves.
 */
export function PromptProposalCard(props: {
  proposal: string;
  title?: string;
  hint?: string;
  /** A quiet line under the heading, for example when the template stands in for a draft. */
  note?: string;
  maxLength: number;
  onSave: (prompt: string) => Promise<boolean>;
  onWriteMyself?: () => void;
}) {
  const [text, setText] = createSignal(props.proposal);
  const [saving, setSaving] = createSignal(false);
  const tooLong = () => text().trim().length > props.maxLength;
  const save = async () => {
    if (saving() || !text().trim() || tooLong()) return;
    setSaving(true);
    try {
      await props.onSave(text());
    } finally {
      setSaving(false);
    }
  };
  return (
    <section class="prompt-card prompt-proposal-card" aria-label="Proposed prompt">
      <div class="choice-card-heading">
        <div>
          <strong>{props.title ?? "Initial prompt"}</strong>
          <span>
            {props.hint ??
              "Sent to the agent with every message. Edit anything, then save. You can change it later in Context."}
          </span>
        </div>
      </div>
      <Show when={props.note}>
        {(note) => (
          <p class="prompt-proposal-note" role="status">
            {note()}
          </p>
        )}
      </Show>
      <textarea
        class="prompt-proposal-editor"
        aria-label="Proposed prompt"
        rows="12"
        maxLength={props.maxLength}
        value={text()}
        disabled={saving()}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <div class="prompt-proposal-footer">
        <span class="prompt-proposal-count">
          {text().length.toLocaleString("en-US")} / {props.maxLength.toLocaleString("en-US")}
        </span>
        <div class="prompt-proposal-actions">
          <Show when={props.onWriteMyself}>
            {(writeMyself) => (
              <button
                type="button"
                class="prompt-proposal-secondary"
                disabled={saving()}
                onClick={() => writeMyself()()}
              >
                Write it myself
              </button>
            )}
          </Show>
          <button
            type="button"
            class="prompt-submit"
            disabled={saving() || !text().trim() || tooLong()}
            onClick={() => void save()}
          >
            {saving() ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </section>
  );
}
