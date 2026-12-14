import { render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { BOT_AVATAR_SHAPES } from "../../../shared/ipc";
import {
  AVATAR_SHAPE_NAMES,
  avatarFill,
  defaultAvatarExpression,
  installAvatarPack,
  parseAvatarPack,
} from "../avatar-art";
import { AgentAvatar } from "./AgentAvatar";

const fixturePack = {
  version: 1,
  shapes: {
    cercle: {
      color: "#ff8800",
      tint: "#ffbb66",
      position: [30, 40],
      body: '<circle cx="60" cy="60" r="50" fill="__BASTION_FILL__"/><script>alert(1)</script>',
    },
    poulpe: {
      color: "#22aa66",
      tint: "#77cc99",
      position: [28, 36],
      body: '<path d="M10 10H110V110H10Z" fill="__BASTION_FILL__"/>',
    },
  },
  eyes: {
    joie: '<g id="eyes-joie"/>',
    neutre: '<g id="eyes-neutre"/>',
  },
};

function renderedSvg(container: HTMLElement): string {
  const image = container.querySelector("img.agent-mark-bastion");
  expect(image).not.toBeNull();
  const source = image?.getAttribute("src") ?? "";
  expect(source.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
  return decodeURIComponent(source.slice(source.indexOf(",") + 1));
}

afterEach(() => {
  installAvatarPack(null);
});

describe("AgentAvatar", () => {
  it("falls back to the built-in silhouette for every shape without the avatar pack", () => {
    installAvatarPack(null);
    for (const shape of BOT_AVATAR_SHAPES) {
      const { container, unmount } = render(() => <AgentAvatar shape={shape} color="auto" />);
      expect(
        container.querySelector("svg.agent-mark path.agent-mark__head")?.getAttribute("d"),
      ).toMatch(/^M/);
      expect(container.querySelector("img")).toBeNull();
      unmount();
    }
  });

  it("uses a per-shape named color for automatic avatars without the pack", () => {
    installAvatarPack(null);
    const { container } = render(() => <AgentAvatar shape="cercle" color="auto" />);
    expect(container.querySelector(".bot-avatar")?.className).toContain("bot-avatar-color-orange");
    expect(avatarFill("cercle", "auto")).toBe("#f39a21");
  });

  it("renders the Bastion artwork as an image with the approved color and neutral face", () => {
    expect(installAvatarPack(fixturePack)).not.toBeNull();
    const { container } = render(() => <AgentAvatar shape="cercle" color="auto" />);
    const svg = renderedSvg(container);
    expect(svg).toContain('fill="#ff8800"');
    expect(svg).toContain('<g transform="translate(30 40)"><g id="eyes-neutre"/></g>');
    expect(container.querySelector("svg")).toBeNull();
    // The pack markup only exists inside the image URL, never in the document.
    expect(container.querySelector("script")).toBeNull();
  });

  it("keeps hostile pack markup inside a data: image and out of the document", () => {
    const hostilePack = {
      version: 1,
      shapes: {
        cercle: {
          color: "#ff8800",
          tint: "#ffbb66",
          position: [30, 40],
          body:
            '<circle cx="60" cy="60" r="50" fill="__BASTION_FILL__" onload="alert(1)"/>' +
            '<script>window.__pwned = true</script><foreignObject><div id="injected-body"/></foreignObject>',
        },
      },
      eyes: {
        neutre:
          '<g id="injected-eyes" onload="alert(2)"><script>window.__pwned = true</script>' +
          '<image href="x" onerror="alert(3)"/></g>',
      },
    };
    expect(installAvatarPack(hostilePack)).not.toBeNull();
    const { container } = render(() => <AgentAvatar shape="cercle" color="auto" />);
    const avatar = container.querySelector(".bot-avatar");
    expect(avatar?.children).toHaveLength(1);
    const image = avatar?.firstElementChild;
    expect(image?.tagName).toBe("IMG");
    expect(image?.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(image?.getAttributeNames().sort()).toEqual(["alt", "class", "draggable", "src"]);
    // The hostile markup is only inside the encoded URL.
    const svg = renderedSvg(container);
    expect(svg).toContain("<script>");
    expect(svg).toContain('onload="alert(1)"');
    expect(image?.getAttribute("src")).not.toMatch(/[<>"]/);
    for (const selector of [
      "script",
      "svg",
      "foreignObject",
      "image",
      "circle",
      "[onload]",
      "[onerror]",
      "#injected-body",
      "#injected-eyes",
    ]) {
      expect(container.querySelector(selector)).toBeNull();
      expect(document.querySelector(selector)).toBeNull();
    }
    expect(container.querySelectorAll("*")).toHaveLength(2);
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
  });

  it("colors the artwork with an explicitly chosen color", () => {
    installAvatarPack(fixturePack);
    const { container } = render(() => <AgentAvatar shape="poulpe" color="blue" />);
    expect(renderedSvg(container)).toContain('fill="#397fe4"');
  });

  it("falls back per shape when the pack lacks that shape", () => {
    installAvatarPack(fixturePack);
    const { container } = render(() => <AgentAvatar shape="losange" color="auto" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg.agent-mark")).not.toBeNull();
  });
});

describe("avatar pack", () => {
  it("rejects malformed packs", () => {
    expect(parseAvatarPack(null)).toBeNull();
    expect(parseAvatarPack({ ...fixturePack, version: 2 })).toBeNull();
    expect(
      parseAvatarPack({
        ...fixturePack,
        shapes: { cercle: { ...fixturePack.shapes.cercle, color: "red; x" } },
      }),
    ).toBeNull();
    expect(parseAvatarPack({ ...fixturePack, eyes: {} })).toBeNull();
  });

  it("prefers the neutral expression, otherwise the first one listed", () => {
    expect(defaultAvatarExpression(parseAvatarPack(fixturePack))).toBe("neutre");
    expect(
      defaultAvatarExpression(parseAvatarPack({ ...fixturePack, eyes: { joie: "<g/>" } })),
    ).toBe("joie");
  });

  it("names all 13 Bastion shapes", () => {
    expect(BOT_AVATAR_SHAPES).toHaveLength(13);
    expect(Object.keys(AVATAR_SHAPE_NAMES).sort()).toEqual([...BOT_AVATAR_SHAPES].sort());
  });
});
