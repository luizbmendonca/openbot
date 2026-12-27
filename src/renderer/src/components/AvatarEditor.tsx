import { For } from "solid-js";
import type { BotAvatarColor, BotAvatarShape } from "../../../shared/ipc";
import { AVATAR_SHAPE_NAMES } from "../avatar-art";
import { AVATAR_COLORS, AVATAR_SHAPES, type BotProfile } from "../data";
import { AgentAvatar } from "./AgentAvatar";

const AVATAR_COLOR_LABELS: Record<BotAvatarColor, string> = {
  auto: "Automatic",
  black: "Black",
  brown: "Brown",
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  cyan: "Cyan",
  blue: "Blue",
  violet: "Violet",
  magenta: "Magenta",
  gray: "Gray",
};

/** Chooses an agent's avatar: a character shape and a color. */
export function AvatarEditor(props: {
  bot: BotProfile | undefined;
  shape: BotAvatarShape;
  color: BotAvatarColor;
  onShape: (shape: BotAvatarShape) => void;
  onColor: (color: BotAvatarColor) => void;
}) {
  return (
    <section class="avatar-editor" aria-label="Avatar editor">
      <fieldset class="avatar-shape-grid" aria-label="Character shape">
        <For each={AVATAR_SHAPES}>
          {(shape) => (
            <button
              type="button"
              class="avatar-shape-choice"
              classList={{ "avatar-choice-selected": props.shape === shape }}
              aria-label={`${AVATAR_SHAPE_NAMES[shape]} character shape`}
              title={AVATAR_SHAPE_NAMES[shape]}
              aria-pressed={props.shape === shape}
              onClick={() => props.onShape(shape)}
            >
              <AgentAvatar shape={shape} color={props.color} bot={props.bot} />
            </button>
          )}
        </For>
      </fieldset>
      <div class="avatar-editor-divider" />
      <fieldset class="avatar-color-grid" aria-label="Character color">
        <For each={AVATAR_COLORS}>
          {(color) => (
            <button
              type="button"
              class="avatar-color-choice"
              classList={{ "avatar-choice-selected": props.color === color }}
              aria-label={`${AVATAR_COLOR_LABELS[color]} character color`}
              aria-pressed={props.color === color}
              onClick={() => props.onColor(color)}
            >
              <span class={`avatar-color-swatch avatar-color-swatch-${color}`} />
            </button>
          )}
        </For>
      </fieldset>
    </section>
  );
}
