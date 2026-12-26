import { createSignal } from "solid-js";

/** A redirect URL to register at a service, read-only, with a button that copies it. */
export function RedirectUrl(props: { url: string }) {
  const [copied, setCopied] = createSignal(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(props.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div class="direct-add-redirect">
      <label>
        <span>Redirect URL</span>
        <input type="text" readOnly aria-label="Redirect URL" value={props.url} />
      </label>
      <button type="button" class="initial-setup-secondary" onClick={() => void copy()}>
        {copied() ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
