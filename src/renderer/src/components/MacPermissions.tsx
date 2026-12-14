import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { APP_NAME } from "../../../shared/branding";
import type { MacPermissionId, MacPermissionsState } from "../../../shared/ipc";
import { errorMessage } from "../errors";

const PERMISSIONS: Array<{
  id: MacPermissionId;
  title: string;
  description: string;
}> = [
  {
    id: "screen-recording",
    title: "Screen Recording",
    description: "Let Computer Use see what is on your screen.",
  },
  {
    id: "accessibility",
    title: "Accessibility",
    description: "Let Computer Use control apps on your Mac.",
  },
];

const EMPTY_PERMISSIONS: MacPermissionsState = {
  screenRecording: "unknown",
  accessibility: "unknown",
};

/** The macOS permissions Computer Use needs, read again whenever the window regains focus. */
export function MacPermissions() {
  const [permissions, setPermissions] = createSignal(EMPTY_PERMISSIONS);
  const [busy, setBusy] = createSignal<MacPermissionId | null>(null);
  const [error, setError] = createSignal("");

  async function refresh(): Promise<void> {
    try {
      setPermissions(await window.openbot.getMacPermissions());
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not read macOS permissions.`));
    }
  }

  onMount(() => {
    void refresh();
    const handleFocus = () => void refresh();
    window.addEventListener("focus", handleFocus);
    onCleanup(() => window.removeEventListener("focus", handleFocus));
  });

  async function request(permission: MacPermissionId): Promise<void> {
    if (busy()) return;
    setBusy(permission);
    setError("");
    try {
      setPermissions(await window.openbot.requestMacPermission(permission));
    } catch (cause) {
      setError(errorMessage(cause, `${APP_NAME} could not open this macOS permission.`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section class="mac-permissions" aria-labelledby="mac-permissions-title">
      <div class="mac-permissions-heading">
        <div>
          <h2 id="mac-permissions-title">Mac permissions</h2>
          <p>Optional. Computer Use needs both permissions.</p>
        </div>
      </div>
      <div class="mac-permission-list">
        <For each={PERMISSIONS}>
          {(permission) => {
            const state = () => permissionState(permissions(), permission.id);
            return (
              <div class="mac-permission-row">
                <span class="mac-permission-copy">
                  <strong>{permission.title}</strong>
                  <small>{permission.description}</small>
                </span>
                <button
                  type="button"
                  class="mac-permission-action"
                  classList={{ "mac-permission-allowed": state() === "granted" }}
                  disabled={busy() !== null || state() === "granted" || state() === "restricted"}
                  onClick={() => void request(permission.id)}
                >
                  {busy() === permission.id ? "Checking…" : permissionLabel(state())}
                </button>
              </div>
            );
          }}
        </For>
      </div>
      <Show when={error()}>
        <p class="initial-setup-error" role="alert">
          {error()}
        </p>
      </Show>
    </section>
  );
}

function permissionState(
  permissions: MacPermissionsState,
  permission: MacPermissionId,
): MacPermissionsState["screenRecording"] {
  return permission === "screen-recording"
    ? permissions.screenRecording
    : permissions.accessibility;
}

function permissionLabel(state: MacPermissionsState["screenRecording"]): string {
  if (state === "granted") return "Allowed";
  if (state === "denied" || state === "unknown") return "Open Settings";
  if (state === "restricted") return "Restricted";
  return "Allow";
}
