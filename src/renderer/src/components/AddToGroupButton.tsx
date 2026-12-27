/** "Add to group…" beside what it brings: the open conversation, a research or a step attempt. */
export function AddToGroupButton(props: { class: string; label?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      class={props.class}
      aria-label={props.label ?? "Add to group…"}
      title="Add to group…"
      onClick={() => props.onClick()}
    >
      {/* The group mark drawn like its header neighbors: 14px, no circle behind it. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        class="size-[14px] fill-none stroke-current"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <circle cx="7" cy="7.5" r="2.6" />
        <circle cx="13.4" cy="7.5" r="2.6" />
        <path d="M2.6 15.6c.5-2.4 2.3-3.9 4.4-3.9s3.9 1.5 4.4 3.9M9.6 12.3c.9-.4 1.8-.6 2.9-.6 2.1 0 3.9 1.5 4.4 3.9" />
      </svg>
    </button>
  );
}
