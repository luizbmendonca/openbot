import { BloubBot } from "@norbert_bodziony/bloub";
import { renderBastionAvatarSvg } from "@openbot/brand/bastion-avatar";
import { avatarStyleForSeed, bloubAvatarProfile } from "@openbot/brand/bloub-avatar";
import type { AvatarColor, AvatarHue } from "@openbot/contracts/ipc";
import { render } from "@solidjs/web";
import { flush } from "solid-js";

export type AvatarMotion = "hover" | "always" | "idle";
export {
  AVATAR_COLOR_CHOICES,
  AVATAR_EXPRESSIONS,
  AVATAR_HUE_CHOICES,
  AVATAR_STYLES,
  type AvatarColorChoice,
  type AvatarStyle,
  avatarDefaultSeed,
  avatarHeadColor,
  avatarHueForColor,
  avatarHueSwatch,
  avatarSeedForFace,
  avatarStyleForSeed,
  type BloubAvatarProfile,
  bloubAvatarProfile,
  isAvatarColorChoice,
  SUPPORTED_AVATAR_SILHOUETTES,
  type SupportedAvatarSilhouetteId,
} from "@openbot/brand/bloub-avatar";
export {
  type AvatarMood,
  avatarMoodIsBusy,
  avatarMoodPresentation,
  SHAPE_SAFE_STATES,
  type ShapeSafeStateId,
} from "@openbot/brand/bloub-avatar-motion";

export function createStaticAvatarSvg(
  seed: string,
  hue: AvatarHue | null,
  color: AvatarColor | null = null,
): SVGSVGElement {
  const profile = bloubAvatarProfile(seed, hue, color);
  const art = renderBastionAvatarSvg({
    ...profile,
    color: hue === null && color === null ? null : profile.color,
    style: avatarStyleForSeed(seed),
  });
  if (art) {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "-12 -12 144 144");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const image = document.createElementNS(namespace, "image");
    image.setAttribute("href", bastionAvatarImageUrl(art));
    image.setAttribute("width", "120");
    image.setAttribute("height", "120");
    svg.appendChild(image);
    return svg;
  }
  const host = document.createElement("span");
  const dispose = mountStaticAvatar(host, profile);
  const svg = host.querySelector("svg");
  if (!svg) {
    dispose();
    throw new Error("Bloub did not render an SVG avatar.");
  }
  const result = svg.cloneNode(true);
  if (!(result instanceof SVGSVGElement)) {
    dispose();
    throw new Error("Bloub did not clone an SVG avatar.");
  }
  dispose();
  return result;
}

export function bastionAvatarImageUrl(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function mountStaticAvatar(host: HTMLElement, profile: ReturnType<typeof bloubAvatarProfile>): () => void {
  const dispose = render(
    () => (
      <BloubBot
        size={100}
        shape={profile.shape}
        color={profile.color}
        expression={profile.expression}
        frozenAt={0}
        ariaLabel=""
      />
    ),
    host,
  );
  flush();
  const svg = host.querySelector("svg");
  if (!svg) {
    dispose();
    throw new Error("Bloub did not render an SVG avatar.");
  }
  svg.removeAttribute("role");
  svg.removeAttribute("aria-label");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  return dispose;
}
