import { hasBastionAvatarArt, renderBastionAvatarSvg } from "@openbot/brand/bastion-avatar";
import { createComponent, render } from "@solidjs/web";
import { flush } from "solid-js";
import { describe, expect, test } from "vitest";
import {
  AVATAR_EXPRESSIONS,
  AVATAR_STYLES,
  avatarSeedForFace,
  createStaticAvatarSvg,
  SUPPORTED_AVATAR_SILHOUETTES,
} from "./bloub-avatar";
import { AgentAvatar } from "./features/agents/AgentAvatar";

describe.skipIf(!hasBastionAvatarArt())("Bastion avatars", () => {
  test("has art for each supported face, expression, and style", () => {
    expect(SUPPORTED_AVATAR_SILHOUETTES).toHaveLength(13);
    expect(AVATAR_EXPRESSIONS).toHaveLength(16);
    expect(AVATAR_STYLES).toHaveLength(2);

    for (const shape of SUPPORTED_AVATAR_SILHOUETTES) {
      for (const expression of AVATAR_EXPRESSIONS) {
        for (const style of AVATAR_STYLES) {
          const svg = renderBastionAvatarSvg({ shape, expression, style });
          expect(svg).toMatch(/^<svg /);
          expect(svg).not.toContain("__BASTION_FILL__");
        }
      }
    }
  });

  test("puts the chosen face, finish, and color into the static mention avatar", () => {
    const face = { shape: "cercle", expression: "curieux" } as const;
    const seed = avatarSeedForFace("mention-avatar", face, "plush");
    const color = "#123456";
    const staticAvatar = createStaticAvatarSvg(seed, null, color);
    const src = staticAvatar.querySelector("image")?.getAttribute("href");
    const art = src && decodeURIComponent(src.slice("data:image/svg+xml,".length));

    expect(staticAvatar).toBeInstanceOf(SVGSVGElement);
    expect(art).toBe(renderBastionAvatarSvg({ ...face, style: "plush", color }));
    expect(art).toContain('stop-color="#123456"');
  });

  test("preserves a custom photo and falls back to the chosen Bastion face", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const seed = avatarSeedForFace("custom-photo", { shape: "cercle", expression: "curieux" }, "flat");
    const url = "data:image/png;base64,AA==";
    const dispose = render(() => createComponent(AgentAvatar, { seed, url, paused: true }), container);

    try {
      flush();
      const photo = container.querySelector(`[src="${url}"]`);
      expect(photo?.closest("[data-avatar]")?.getAttribute("data-avatar")).toBe("image");
      photo?.dispatchEvent(new Event("error"));
      flush();
      expect(container.querySelector("svg image")?.getAttribute("href")).toMatch(/^data:image\/svg\+xml,/);
    } finally {
      dispose();
      container.remove();
    }
  });
});
