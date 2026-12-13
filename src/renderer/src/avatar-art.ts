import {
  BOT_AVATAR_SHAPES,
  type BotAvatarColor,
  type BotAvatarShape,
  type NamedBotAvatarColor,
} from "../../shared/ipc";

/**
 * Bastion avatar art (docs/brand/bastion/AVATARS.md). The vector pack is downloaded and
 * SHA-256-verified at build time by scripts/prepare-bastion-avatars.ts into
 * build/bastion/avatar-pack.generated.json. When it is missing or holds `null`, agents use the
 * built-in AgentMark silhouettes.
 */
export interface AvatarArtwork {
  color: string;
  tint: string;
  position: [number, number];
  body: string;
}

export interface AvatarPack {
  version: 1;
  shapes: Partial<Record<BotAvatarShape, AvatarArtwork>>;
  eyes: Record<string, string>;
}

/** Display names of the approved collection, used as proper nouns in the English UI. */
export const AVATAR_SHAPE_NAMES: Record<BotAvatarShape, string> = {
  cercle: "Farol",
  galet: "Sonda",
  squircle: "Piloto",
  capsule: "Cápsula",
  triangle: "Vértice",
  hexagone: "Sentinela",
  nuage: "Nimbo",
  carre: "Dado",
  losange: "Prisma",
  pentagone: "Torre",
  fantome: "Vigia",
  meduse: "Medusa",
  poulpe: "Polvo",
};

/** Same values as the `.bot-avatar-color-*` rules in styles.css. */
export const AVATAR_COLOR_HEX: Record<NamedBotAvatarColor, string> = {
  black: "#f1f1ef",
  brown: "#8b654d",
  red: "#e52d3f",
  orange: "#f39a21",
  yellow: "#f1b51e",
  green: "#08a866",
  cyan: "#21b7ad",
  blue: "#397fe4",
  violet: "#8056e8",
  magenta: "#d33b9b",
  gray: "#a3a3a3",
};

/** Colors for `auto` when the pack (and so the approved palette) is not available. */
const FALLBACK_AUTO_COLORS: Record<BotAvatarShape, NamedBotAvatarColor> = {
  cercle: "orange",
  galet: "cyan",
  squircle: "blue",
  capsule: "violet",
  triangle: "yellow",
  hexagone: "green",
  nuage: "cyan",
  carre: "red",
  losange: "magenta",
  pentagone: "brown",
  fantome: "gray",
  meduse: "violet",
  poulpe: "red",
};

/**
 * The only expression shown in this slice. The pack's expression ids are French (`neutre` is the
 * neutral face in the Bastion collection); the first available preferred id wins, otherwise the
 * first expression the pack lists.
 */
const PREFERRED_EXPRESSIONS = ["neutre", "calme", "calm", "neutral"];

const HEX_COLOR = /^#[\da-f]{6}$/i;
const FILL_TOKEN = "__BASTION_FILL__";

const generated = import.meta.glob<unknown>("../../../build/bastion/avatar-pack.generated.json", {
  eager: true,
  import: "default",
});

let activePack: AvatarPack | null = parseAvatarPack(Object.values(generated)[0] ?? null);

export function parseAvatarPack(value: unknown): AvatarPack | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!isRecord(value.shapes) || !isRecord(value.eyes)) return null;
  const shapes: Partial<Record<BotAvatarShape, AvatarArtwork>> = {};
  for (const shape of BOT_AVATAR_SHAPES) {
    const artwork = value.shapes[shape];
    if (artwork === undefined) continue;
    if (!isArtwork(artwork)) return null;
    shapes[shape] = {
      color: artwork.color,
      tint: artwork.tint,
      position: [artwork.position[0], artwork.position[1]],
      body: artwork.body,
    };
  }
  const eyes: Record<string, string> = {};
  for (const [id, svg] of Object.entries(value.eyes)) {
    if (typeof svg !== "string") return null;
    eyes[id] = svg;
  }
  if (Object.keys(eyes).length === 0) return null;
  return { version: 1, shapes, eyes };
}

/** Replaces the active pack. The app uses the build-time pack; tests install fixtures. */
export function installAvatarPack(value: unknown): AvatarPack | null {
  activePack = parseAvatarPack(value);
  return activePack;
}

export function hasAvatarArt(): boolean {
  return activePack !== null;
}

export function defaultAvatarExpression(pack: AvatarPack | null = activePack): string | null {
  if (!pack) return null;
  return (
    PREFERRED_EXPRESSIONS.find((id) => Object.hasOwn(pack.eyes, id)) ??
    Object.keys(pack.eyes)[0] ??
    null
  );
}

/** The named color used for CSS classes; `auto` resolves per shape. */
export function namedAvatarColor(
  shape: BotAvatarShape,
  color: BotAvatarColor,
): NamedBotAvatarColor {
  return color === "auto" ? FALLBACK_AUTO_COLORS[shape] : color;
}

/** The fill of the avatar body: the approved shape color for `auto`, otherwise the named color. */
export function avatarFill(shape: BotAvatarShape, color: BotAvatarColor): string {
  const artwork = activePack?.shapes[shape];
  if (color === "auto" && artwork) return artwork.color;
  return AVATAR_COLOR_HEX[namedAvatarColor(shape, color)];
}

/** Renders the flat Bastion avatar as a standalone SVG document, or null without the pack. */
export function renderAvatarSvg(shape: BotAvatarShape, color: BotAvatarColor): string | null {
  const artwork = activePack?.shapes[shape];
  const expression = defaultAvatarExpression();
  const eyes = expression ? activePack?.eyes[expression] : undefined;
  if (!artwork || !eyes) return null;
  const [x, y] = artwork.position;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">${artwork.body.replace(FILL_TOKEN, avatarFill(shape, color))}<g transform="translate(${x} ${y})">${eyes}</g></svg>`;
}

/**
 * A data URL for an `<img>`: SVG loaded as an image never runs scripts or reaches the page, so the
 * pack's markup is never injected into the document.
 */
export function avatarImageSource(shape: BotAvatarShape, color: BotAvatarColor): string | null {
  const svg = renderAvatarSvg(shape, color);
  return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null;
}

function isArtwork(value: unknown): value is AvatarArtwork {
  return (
    isRecord(value) &&
    typeof value.color === "string" &&
    HEX_COLOR.test(value.color) &&
    typeof value.tint === "string" &&
    HEX_COLOR.test(value.tint) &&
    Array.isArray(value.position) &&
    value.position.length >= 2 &&
    Number.isFinite(value.position[0]) &&
    Number.isFinite(value.position[1]) &&
    typeof value.body === "string" &&
    value.body.includes(FILL_TOKEN)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
