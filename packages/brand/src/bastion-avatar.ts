import type { ExpressionId } from "@norbert_bodziony/bloub";
import verifiedPack from "../dist/bastion-avatar-pack.generated.json";
import type { AvatarStyle, SupportedAvatarSilhouetteId } from "./bloub-avatar";

interface AvatarArtwork {
  color: string;
  tint: string;
  position: readonly number[];
  body: string;
}

interface AvatarArtworkPack {
  version: number;
  shapes: Record<SupportedAvatarSilhouetteId, AvatarArtwork>;
  eyes: Record<ExpressionId, string>;
}

const pack: AvatarArtworkPack | null = verifiedPack;
const HEX_COLOR = /^#[a-f\d]{6}$/i;

export function hasBastionAvatarArt(): boolean {
  return pack?.version === 1;
}

export function bastionAvatarHeadColor(shape: SupportedAvatarSilhouetteId): string | null {
  return pack?.shapes[shape]?.color ?? null;
}

export function renderBastionAvatarSvg({
  shape,
  expression,
  style,
  color,
  eyeScale = 1,
}: {
  shape: SupportedAvatarSilhouetteId;
  expression: ExpressionId;
  style: AvatarStyle;
  color?: string | null;
  eyeScale?: number;
}): string | null {
  const artwork = pack?.shapes[shape];
  const eyes = pack?.eyes[expression];
  if (!artwork || !eyes) return null;

  const customColor = color && HEX_COLOR.test(color) ? color : null;
  const fill = customColor ?? artwork.color;
  const tint = customColor ? lighterHex(customColor) : artwork.tint;
  const bodyFill = style === "plush" ? "url(#bastion-shade)" : fill;
  const gradient =
    style === "plush"
      ? `<defs><linearGradient id="bastion-shade" x1="16%" y1="0%" x2="90%" y2="100%"><stop stop-color="${tint}"/><stop offset="44%" stop-color="${fill}"/><stop offset="100%" stop-color="#243043"/></linearGradient></defs>`
      : "";
  const [x, y] = artwork.position;
  if (x === undefined || y === undefined) return null;
  const scale = Number.isFinite(eyeScale) && eyeScale > 0 && eyeScale !== 1 ? ` scale(${eyeScale})` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">${gradient}${artwork.body.replace("__BASTION_FILL__", bodyFill)}<g transform="translate(${x} ${y})${scale}">${eyes}</g></svg>`;
}

function lighterHex(color: string): string {
  const red = lightenChannel(color.slice(1, 3));
  const green = lightenChannel(color.slice(3, 5));
  const blue = lightenChannel(color.slice(5, 7));
  return `#${red}${green}${blue}`;
}

function lightenChannel(hex: string): string {
  return Math.round(Number.parseInt(hex, 16) * 0.7 + 255 * 0.3)
    .toString(16)
    .padStart(2, "0");
}
