import { createResource, createSignal, For, Show } from "solid-js";
import { type ConnectorService, connectorServices } from "../../../shared/operator-tools";

export function OperatorToolsPanel(props: { botId: string }) {
  const api = window.openbot?.operatorTools;
  if (!api) return null;
  const [skills, { refetch: loadSkills }] = createResource(
    () => props.botId,
    (id) => api.skills(id),
  );
  const [connections, { refetch: loadConnections }] = createResource(() => api.connections());
  const [name, setName] = createSignal(""),
    [body, setBody] = createSignal("");
  const [service, setService] = createSignal<ConnectorService>("slack"),
    [target, setTarget] = createSignal(""),
    [phone, setPhone] = createSignal("");
  const [err, setErr] = createSignal(""),
    [busy, setBusy] = createSignal(false);
  let credential: HTMLInputElement | undefined;
  async function perform(f: () => Promise<unknown>) {
    setErr("");
    setBusy(true);
    try {
      await f();
      await Promise.all([loadSkills(), loadConnections()]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <details class="operator-panel">
        <summary>Local skill versions</summary>
        <label>
          Skill name
          <input value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        </label>
        <label>
          Instructions
          <textarea value={body()} onInput={(e) => setBody(e.currentTarget.value)} />
        </label>
        <label>
          Import instruction file
          <input
            type="file"
            accept=".md,.txt"
            onChange={async (e) => {
              const file = e.currentTarget.files?.[0];
              if (file) {
                if (file.size > 40000) {
                  setErr("File exceeds 40 KB.");
                  return;
                }
                setBody(await file.text());
                if (!name()) setName(file.name.replace(/\.[^.]+$/, ""));
              }
            }}
          />
        </label>
        <button
          type="button"
          disabled={busy() || !name() || !body()}
          onClick={() => void perform(() => api.install(props.botId, name(), body()))}
        >
          Save and activate version
        </button>
        <label>
          Version for new turns
          <select
            value={skills()?.activeId ?? ""}
            onChange={(e) => {
              const id = e.currentTarget.value;
              void perform(() => api.activate(props.botId, id || null));
            }}
          >
            <option value="">Disabled</option>
            <For each={skills()?.versions}>
              {(v) => (
                <option value={v.id}>
                  {v.name} · v{v.version}
                </option>
              )}
            </For>
          </select>
        </label>
        <p>Skills run with the task’s current tool permissions on isolated chat providers.</p>
      </details>
      <details class="operator-panel">
        <summary>Delivery connections</summary>
        <label>
          Service
          <select
            value={service()}
            onChange={(e) => setService(e.currentTarget.value as ConnectorService)}
          >
            <For each={connectorServices}>{(s) => <option value={s}>{s}</option>}</For>
          </select>
        </label>
        <label>
          Destination (channel, chat, phone or email)
          <input value={target()} onInput={(e) => setTarget(e.currentTarget.value)} />
        </label>
        <Show when={service() === "whatsapp"}>
          <label>
            Business phone number ID
            <input value={phone()} onInput={(e) => setPhone(e.currentTarget.value)} />
          </label>
        </Show>
        <label>
          API credential for this session
          <input type="password" autocomplete="off" ref={credential} />
        </label>
        <button
          type="button"
          disabled={busy()}
          onClick={() =>
            void perform(async () => {
              const token = credential?.value ?? "";
              if (credential) credential.value = "";
              await api.connect({
                service: service(),
                target: target(),
                phoneId: service() === "whatsapp" ? phone() : undefined,
                token,
              });
            })
          }
        >
          Verify account and connect
        </button>
        <For each={connections()}>
          {(c) => (
            <p>
              {c.service} · {c.account} → {c.target} · {c.connected ? "Connected" : "Disconnected"}
              <Show when={c.connected}>
                <button type="button" onClick={() => void perform(() => api.disconnect(c.id))}>
                  Disconnect
                </button>
              </Show>
            </p>
          )}
        </For>
      </details>
      <Show when={err()}>
        <p role="alert">{err()}</p>
      </Show>
    </>
  );
}
