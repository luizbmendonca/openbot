import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { BASTION_HOSTED_CALLBACK_URL, DIRECT_REDIRECT_URL } from "../../../shared/connections";
import {
  type CatalogEntry,
  type CatalogGroup,
  type CatalogServer,
  catalogQuestion,
  isConnectable,
  REQUIREMENT_LABELS,
  SERVICE_CATALOG,
  searchCatalog,
} from "../../../shared/service-catalog";
import { RedirectUrl } from "./RedirectUrl";

const GROUP_LABELS: Record<CatalogGroup, string> = { work: "Work", personal: "Personal" };

/** Opens a link of the catalog in the default browser (https only, checked by main). */
function openLink(url: string): void {
  void window.openbot.openUrl(url).catch(() => undefined);
}

/** The badges an entry shows before the person starts: what it will ask of them. */
export function CatalogBadges(props: { entry: CatalogEntry }) {
  const labels = () => {
    if (props.entry.status === "closed") return ["Approved clients only"];
    if (props.entry.status === "checking") return ["Being checked"];
    const requirements = props.entry.requirements.map((item) => REQUIREMENT_LABELS[item]);
    return requirements.length ? requirements : ["Nothing to set up"];
  };
  return (
    <span class="catalog-badges">
      <For each={labels()}>{(label) => <span class="catalog-badge">{label}</span>}</For>
    </span>
  );
}

/**
 * The guide to the person's own app at a service: its console, the steps, the exact redirect URL
 * to register and the APIs and scopes of the chosen servers. Shown before starting and next to
 * the sign-in form.
 */
export function CatalogGuide(props: { entry: CatalogEntry; servers: CatalogServer[] }) {
  const ownApp = () => props.entry.ownApp;
  const apis = () => [...new Set(props.servers.flatMap((server) => server.enableApis ?? []))];
  const scoped = () => props.servers.filter((server) => server.scopes);
  return (
    <Show when={ownApp()}>
      {(guide) => (
        <section class="catalog-guide" aria-label={`Create your app at ${props.entry.name}`}>
          <h4>Create your app at {props.entry.name}</h4>
          <p>
            <button
              type="button"
              class="direct-add-link"
              onClick={() => openLink(guide().consoleUrl)}
            >
              Open {new URL(guide().consoleUrl).host}
            </button>
          </p>
          <ol>
            <For each={guide().steps}>{(step) => <li>{step}</li>}</For>
          </ol>
          <RedirectUrl
            url={guide().redirect === "hosted" ? BASTION_HOSTED_CALLBACK_URL : DIRECT_REDIRECT_URL}
          />
          <Show when={apis().length}>
            <p class="connections-note">APIs to enable:</p>
            <ul class="catalog-codes" aria-label="APIs to enable">
              <For each={apis()}>
                {(api) => (
                  <li>
                    <code>{api}</code>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={scoped().length}>
            <p class="connections-note">Read-only scopes Bastion asks for:</p>
            <ul class="catalog-codes" aria-label="Scopes">
              <For each={scoped()}>
                {(server) => (
                  <li>
                    {server.name}: <code>{server.scopes}</code>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <small class="connections-note">
            {guide().secretRequired
              ? "You enter the Client ID and the secret on the next step, in a secure field; the secret is stored encrypted on this computer and never shown again."
              : "You enter the Client ID on the next step."}
          </small>
        </section>
      )}
    </Show>
  );
}

interface CatalogPickerProps {
  busy: boolean;
  /** The entry whose details are open; null shows the search. */
  selected: string | null;
  onSelect: (entryId: string | null) => void;
  /** Closes the add dialog from an entry's details (the dialog's own Cancel). */
  onCancel: () => void;
  /**
   * Starts the add flow for one server of an entry (the answer is never a secret). queued: the
   * entry's other chosen servers, connected one after another once this one is saved.
   */
  onStart: (entryId: string, serverId: string, answer?: string, queued?: readonly string[]) => void;
  /** An entry to open on its details when the picker shows (for example the assistant's). */
  initialEntryId?: string | null;
  /** Servers to check instead of the defaults when the details open (to retry the rest). */
  initialServerIds?: readonly string[] | null;
}

type CatalogFilter = "all" | CatalogGroup;

const FILTERS: Array<{ value: CatalogFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "work", label: GROUP_LABELS.work },
  { value: "personal", label: GROUP_LABELS.personal },
];

/**
 * The catalog of known services in the add dialog: a search, filters for Work and Personal, each
 * service once with its groups and what it asks of the person, and an entry's details (its
 * own-app guide, why it cannot connect, its servers) before the same add flow starts.
 */
export function CatalogPicker(props: CatalogPickerProps) {
  const [query, setQuery] = createSignal("");
  const [filter, setFilter] = createSignal<CatalogFilter>("all");
  const results = createMemo(() => {
    const group = filter();
    const found = searchCatalog(query());
    return group === "all" ? found : found.filter((item) => item.groups.includes(group));
  });
  const entry = () => SERVICE_CATALOG.find((candidate) => candidate.id === props.selected) ?? null;
  // A known entry asked for from outside opens on its details; an unknown id leaves the search.
  createEffect(
    on(
      () => props.initialEntryId,
      (id) => {
        if (id && SERVICE_CATALOG.some((candidate) => candidate.id === id)) props.onSelect(id);
      },
    ),
  );
  return (
    <section class="catalog-picker" aria-label="Known services">
      <Show
        when={entry()}
        fallback={
          <>
            <label>
              <span>Known services</span>
              <input
                type="search"
                aria-label="Search known services"
                placeholder="Google, Slack, Notion…"
                autocomplete="off"
                spellcheck={false}
                value={query()}
                onInput={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            <fieldset class="catalog-filters" aria-label="Show services">
              <For each={FILTERS}>
                {(option) => (
                  <button
                    type="button"
                    class="catalog-filter"
                    aria-pressed={filter() === option.value}
                    onClick={() => setFilter(option.value)}
                  >
                    {option.label}
                  </button>
                )}
              </For>
            </fieldset>
            <Show
              when={results().length}
              fallback={
                <p class="connections-note">
                  No known service matches. Paste its address or command below.
                </p>
              }
            >
              <ul class="catalog-results" aria-label="Services">
                <For each={results()}>
                  {(item) => (
                    <li>
                      <button
                        type="button"
                        class="catalog-result"
                        disabled={props.busy}
                        onClick={() => props.onSelect(item.id)}
                      >
                        <strong>{item.name}</strong>
                        <span class="catalog-result-groups">
                          <For each={item.groups}>
                            {(group) => (
                              <span class="catalog-group-tag">{GROUP_LABELS[group]}</span>
                            )}
                          </For>
                        </span>
                        <CatalogBadges entry={item} />
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </>
        }
      >
        {(current) => (
          <CatalogDetails
            entry={current()}
            busy={props.busy}
            onBack={() => props.onSelect(null)}
            onCancel={props.onCancel}
            onStart={props.onStart}
            initialServerIds={props.initialServerIds ?? null}
          />
        )}
      </Show>
    </section>
  );
}

function CatalogDetails(props: {
  entry: CatalogEntry;
  busy: boolean;
  onBack: () => void;
  onCancel: () => void;
  onStart: (entryId: string, serverId: string, answer?: string, queued?: readonly string[]) => void;
  initialServerIds: readonly string[] | null;
}) {
  const defaults = (item: CatalogEntry) =>
    new Set(item.servers.filter((server) => server.defaultSelected).map((server) => server.id));
  const [checked, setChecked] = createSignal<ReadonlySet<string>>(
    props.initialServerIds?.length ? new Set(props.initialServerIds) : defaults(props.entry),
  );
  const [answer, setAnswer] = createSignal("");
  createEffect(
    on(
      () => props.entry,
      (item) => {
        setChecked(defaults(item));
        setAnswer("");
      },
      { defer: true },
    ),
  );
  // An entry with one server has no checkbox: that server is the one connected (a risky one is
  // still accepted at the preview before it is saved).
  const chosen = () =>
    props.entry.servers.length === 1
      ? props.entry.servers
      : props.entry.servers.filter((server) => checked().has(server.id));
  const first = () => chosen()[0] ?? null;
  const question = () => {
    const server = first();
    return server ? catalogQuestion(server) : null;
  };
  function toggle(id: string, value: boolean): void {
    const next = new Set(checked());
    if (value) next.add(id);
    else next.delete(id);
    setChecked(next);
  }
  function start(): void {
    const server = first();
    if (!server) return;
    const text = answer().trim();
    const queued = chosen()
      .slice(1)
      .map((item) => item.id);
    props.onStart(props.entry.id, server.id, question() ? text : undefined, queued);
  }
  return (
    <div class="catalog-details">
      <p>
        <button type="button" class="direct-add-link" disabled={props.busy} onClick={props.onBack}>
          All services
        </button>
      </p>
      <h3>{props.entry.name}</h3>
      <CatalogBadges entry={props.entry} />
      <Show when={props.entry.status !== "available"}>
        <p class="direct-add-explanation" role="note">
          {props.entry.closedReason}
        </p>
        <Show when={props.entry.originPath}>
          {(path) => <p class="connections-note">{path()}</p>}
        </Show>
      </Show>
      <Show when={isConnectable(props.entry)}>
        <Show when={props.entry.note}>{(note) => <p class="connections-note">{note()}</p>}</Show>
        <Show when={props.entry.adminAsk}>
          {(ask) => (
            <p class="connections-note">
              <strong>Ask your admin:</strong> {ask()}
            </p>
          )}
        </Show>
        <Show when={props.entry.loginValidity}>
          {(validity) => <p class="connections-note">{validity()}</p>}
        </Show>
        <CatalogGuide entry={props.entry} servers={chosen()} />
        <Show when={props.entry.servers.length > 1}>
          <fieldset class="catalog-servers">
            <legend>Servers to connect</legend>
            <For each={props.entry.servers}>
              {(server) => (
                <label class="catalog-server">
                  <input
                    type="checkbox"
                    checked={checked().has(server.id)}
                    disabled={props.busy}
                    onChange={(event) => toggle(server.id, event.currentTarget.checked)}
                  />
                  <span>{server.name}</span>
                  <Show when={server.note}>
                    {(note) => <small class="connections-note">{note()}</small>}
                  </Show>
                  <Show when={server.risk}>
                    {(risk) => <small class="connection-risk">{risk()}</small>}
                  </Show>
                </label>
              )}
            </For>
          </fieldset>
        </Show>
        <Show when={props.entry.servers.length === 1 ? props.entry.servers[0]?.risk : null}>
          {(risk) => <p class="connection-risk">{risk()}</p>}
        </Show>
        <Show when={question()}>
          {(ask) => (
            <label>
              <span>{ask().label}</span>
              <input
                type="text"
                autocomplete="off"
                spellcheck={false}
                aria-label={ask().label}
                placeholder={ask().placeholder}
                value={answer()}
                disabled={props.busy}
                onInput={(event) => setAnswer(event.currentTarget.value)}
              />
            </label>
          )}
        </Show>
        <Show when={chosen().length > 1}>
          <small class="connections-note">
            Each server becomes its own connection. Bastion connects {first()?.name} first, then{" "}
            {chosen()
              .slice(1)
              .map((server) => server.name)
              .join(", ")}{" "}
            one after another
            {props.entry.ownApp ? ", reusing the same app: you only sign in again" : ""}.
          </small>
        </Show>
      </Show>
      <div class="initial-setup-actions">
        <button
          type="button"
          class="initial-setup-secondary"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <Show when={isConnectable(props.entry)}>
          <button
            type="button"
            class="initial-setup-save"
            disabled={props.busy || !first() || (question() !== null && !answer().trim())}
            onClick={start}
          >
            {props.busy ? "Checking…" : `Connect ${first()?.name ?? ""}`.trim()}
          </button>
        </Show>
      </div>
    </div>
  );
}
