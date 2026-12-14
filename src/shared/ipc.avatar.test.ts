// @vitest-environment node

import { describe, expect, it } from "vitest";
import { isAvatarShape, LEGACY_BOT_AVATAR_SHAPES, normalizeAvatarShape } from "./ipc";

describe("avatar shapes", () => {
  it("maps every legacy shape to its Bastion shape", () => {
    expect(LEGACY_BOT_AVATAR_SHAPES).toEqual({
      blob: "cercle",
      pebble: "galet",
      squircle: "squircle",
      tablet: "capsule",
      wedge: "triangle",
      hex: "hexagone",
      cloud: "nuage",
      teardrop: "fantome",
    });
    for (const [legacy, bastion] of Object.entries(LEGACY_BOT_AVATAR_SHAPES)) {
      expect(normalizeAvatarShape(legacy)).toBe(bastion);
      expect(isAvatarShape(bastion)).toBe(true);
    }
  });

  it("keeps Bastion shapes and rejects unknown values", () => {
    expect(normalizeAvatarShape("poulpe")).toBe("poulpe");
    expect(normalizeAvatarShape("toString")).toBeNull();
    expect(normalizeAvatarShape("goutte")).toBeNull();
    expect(normalizeAvatarShape(3)).toBeNull();
    expect(isAvatarShape("blob")).toBe(false);
  });
});
