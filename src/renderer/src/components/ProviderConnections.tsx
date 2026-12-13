import { createEffect, createSignal, For, onMount, Show } from "solid-js";
import {
  CHAT_PROVIDERS,
  type ChatProvider,
  DEFAULT_ENDPOINTS,
  isLocalProvider,
  PROVIDERS,
  type ProviderSettingsView,
} from "../../../shared/providers";

export function ProviderConnections() {
  const [expanded, setExpanded] = createSignal(false);
  const [entries, setEntries] = createSignal<ProviderSettingsView[]>([]);
  const [provider, setProvider] = createSignal<ChatProvider>("ollama");
  const [model, setModel] = createSignal(""),
    [endpoint, setEndpoint] = createSignal(""),
    [apiKey, setKey] = createSignal(""),
    [contextWindow, setContextWindow] = createSignal(""),
    [file, setFile] = createSignal(false),
    [busy, setBusy] = createSignal(false),
    [notice, setNotice] = createSignal("");
  const entry = () => entries().find((item) => item.provider === provider());
  async function reload() {
    if (window.openbot.agent.listProviders) setEntries(await window.openbot.agent.listProviders());
  }
  onMount(() => {
    void reload().catch(() => setNotice("Unable to read provider settings."));
  });
  createEffect(() => {
    const settings = entry();
    setModel(settings?.model ?? "");
    setEndpoint(settings?.endpoint ?? DEFAULT_ENDPOINTS[provider()]);
    setContextWindow(settings?.contextWindow?.toString() ?? "");
    setFile(settings?.allowFileTool ?? false);
    setKey("");
  });
  async function change(remove: boolean) {
    setBusy(true);
    setNotice("");
    try {
      if (remove) await window.openbot.agent.disconnectProvider(provider());
      else
        await window.openbot.agent.configureProvider({
          provider: provider(),
          endpoint: endpoint(),
          model: model().trim(),
          allowFileTool: file(),
          contextWindow: contextWindow() ? Number(contextWindow()) : undefined,
          apiKey: apiKey() || undefined,
        });
      setNotice(
        remove ? "Disconnected." : "Connected. The model is available in the agent model picker.",
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Connection failed.");
    } finally {
      setKey("");
      await reload().catch(() => undefined);
      setBusy(false);
    }
  }
  return (
    <details
      class="provider-connections"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>Local models and API connections</summary>
      <Show when={expanded()}>
        <fieldset disabled={busy()}>
          <label>
            Service
            <select
              value={provider()}
              onChange={(event) => {
                setProvider(event.currentTarget.value as ChatProvider);
                setNotice("");
              }}
            >
              <For each={CHAT_PROVIDERS}>{(id) => <option value={id}>{PROVIDERS[id]}</option>}</For>
            </select>
          </label>
          <label>
            Destination
            <input
              value={endpoint()}
              readOnly={!isLocalProvider(provider())}
              onInput={(event) => setEndpoint(event.currentTarget.value)}
            />
          </label>
          <label>
            Model ID
            <input value={model()} onInput={(event) => setModel(event.currentTarget.value)} />
          </label>
          <label>
            {provider() === "copilot" ? "GitHub token with Copilot access" : "API key"}
            {isLocalProvider(provider()) ? " (optional)" : ""}
            <input
              type="password"
              autocomplete="off"
              value={apiKey()}
              placeholder={entry()?.hasKey ? "Protected by system credential storage" : ""}
              onInput={(event) => setKey(event.currentTarget.value)}
            />
          </label>
          <Show when={isLocalProvider(provider())}>
            <label>
              Loaded context window (tokens)
              <input
                type="number"
                min="512"
                max="4194304"
                placeholder="4096 estimated"
                value={contextWindow()}
                onInput={(event) => setContextWindow(event.currentTarget.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={file()}
                onChange={(event) => setFile(event.currentTarget.checked)}
              />{" "}
              Allow supported models to request a file selected for the task
            </label>
          </Show>
          <div>
            <button type="button" disabled={!model().trim()} onClick={() => void change(false)}>
              Test and connect
            </button>{" "}
            <Show when={entry()}>
              <button type="button" onClick={() => void change(true)}>
                Disconnect
              </button>
            </Show>
          </div>
          <Show when={notice()}>
            <p role="status">{notice()}</p>
          </Show>
        </fieldset>
      </Show>
    </details>
  );
}

export function ProviderFileGrant(props: { botId: string }) {
  const [notice, setNotice] = createSignal("");
  async function update(revoke: boolean) {
    try {
      if (revoke) {
        await window.openbot.agent.revokeProviderFile(props.botId);
        setNotice("File access revoked.");
      } else {
        const file = await window.openbot.agent.chooseProviderFile(props.botId);
        if (file) setNotice(`Shared with this task: ${file}`);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "File access failed.");
    }
  }
  return (
    <section class="provider-connections">
      <button type="button" onClick={() => void update(false)}>
        Allow a text file
      </button>{" "}
      <button type="button" onClick={() => void update(true)}>
        Revoke file access
      </button>
      <Show when={notice()}>
        <p role="status">{notice()}</p>
      </Show>
    </section>
  );
}
