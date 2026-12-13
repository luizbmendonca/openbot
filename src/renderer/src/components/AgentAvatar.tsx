import { Show } from "solid-js";
import {
  type BotAvatarColor,
  type BotAvatarShape,
  DEFAULT_AVATAR_SHAPE,
} from "../../../shared/ipc";
import { avatarImageSource, namedAvatarColor } from "../avatar-art";
import type { BotProfile } from "../data";
import { AgentMark } from "./AgentMark";

interface AgentAvatarProps {
  bot?: Pick<BotProfile, "avatarShape" | "avatarColor" | "accent">;
  shape?: BotAvatarShape;
  color?: BotAvatarColor;
  class?: string;
  style?: Record<string, string>;
}

export function AgentAvatar(props: AgentAvatarProps) {
  const shape = () => props.shape ?? props.bot?.avatarShape ?? DEFAULT_AVATAR_SHAPE;
  const color = () => props.color ?? props.bot?.avatarColor ?? "auto";
  const artwork = () => avatarImageSource(shape(), color());
  return (
    <span
      class={`bot-avatar bot-avatar-${props.bot?.accent ?? "neutral"} bot-avatar-shape-${shape()} bot-avatar-color-${namedAvatarColor(shape(), color())} ${props.class ?? ""}`}
      style={props.style}
      aria-hidden="true"
    >
      <Show when={artwork()} fallback={<AgentMark shape={shape()} />}>
        {(source) => (
          <img class="agent-mark agent-mark-bastion" src={source()} alt="" draggable={false} />
        )}
      </Show>
    </span>
  );
}
