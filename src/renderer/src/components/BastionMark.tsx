import { createSignal, Show } from "solid-js";

export function BastionMark() {
  const [available, setAvailable] = createSignal(true);
  return (
    <span class="bastion-mark" aria-hidden="true">
      <Show when={available()} fallback="B">
        <img src="./icon.png" alt="" onError={() => setAvailable(false)} />
      </Show>
    </span>
  );
}
