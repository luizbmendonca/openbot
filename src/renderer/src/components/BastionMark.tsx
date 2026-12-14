import { createSignal, Show } from "solid-js";

/**
 * The Bastion app icon. The PNG is downloaded and checksum-verified at build time
 * (scripts/prepare-bastion-assets.ts) and served next to index.html; when it was not prepared,
 * the mark falls back to a styled "B".
 */
export function BastionMark(props: { class?: string }) {
  const [available, setAvailable] = createSignal(true);
  return (
    <span class={`bastion-mark ${props.class ?? ""}`} aria-hidden="true">
      <Show when={available()} fallback="B">
        <img src="./icon.png" alt="" draggable={false} onError={() => setAvailable(false)} />
      </Show>
    </span>
  );
}
