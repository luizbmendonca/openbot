import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import type { BotMessage, BotProfile } from "../data";
import { MessageList } from "./MessageList";
import { decodeEntities } from "./MessageMarkdown";

const agent = { id: "bot-ana", name: "Ana", kind: "agent" } as unknown as BotProfile;

function renderMessages(messages: BotMessage[], onOpenLink = vi.fn(), onSelectAgent = vi.fn()) {
  const result = render(() => (
    <MessageList
      messages={messages}
      bots={[agent]}
      onSelectAgent={onSelectAgent}
      onOpenLink={onOpenLink}
      onPreview={() => {}}
      onAttachmentAction={() => {}}
    />
  ));
  return { ...result, onOpenLink, onSelectAgent };
}

function reply(body: string, author: BotMessage["author"] = "bot"): BotMessage {
  return { id: `m-${author}`, author, body, time: "10:00", kind: "text" };
}

describe("agent replies render Markdown", () => {
  it("shows headings, emphasis, lists, code and tables instead of raw markers", () => {
    const { container } = renderMessages([
      reply(
        [
          "## Resumo",
          "",
          "Texto com **negrito**, *itálico*, ~~riscado~~ e `código`.",
          "",
          "- primeiro",
          "- segundo",
          "",
          "1. um",
          "2. dois",
          "",
          "| Nome | Valor |",
          "| --- | ---: |",
          "| a | 1 |",
          "",
          "```ts",
          "const x = 1;",
          "```",
          "",
          "> citação",
        ].join("\n"),
      ),
    ]);
    const copy = container.querySelector(".message-markdown");
    expect(copy).not.toBeNull();
    expect(copy?.querySelector("h2")?.textContent).toBe("Resumo");
    expect(copy?.querySelector("strong")?.textContent).toBe("negrito");
    expect(copy?.querySelector("em")?.textContent).toBe("itálico");
    expect(copy?.querySelector("del")?.textContent).toBe("riscado");
    expect(copy?.querySelector("code.md-code")?.textContent).toBe("código");
    expect(copy?.querySelectorAll("ul > li")).toHaveLength(2);
    expect(copy?.querySelectorAll("ol > li")).toHaveLength(2);
    expect(copy?.querySelectorAll("th")).toHaveLength(2);
    expect(copy?.querySelector("td:last-child")?.getAttribute("style")).toContain("right");
    expect(copy?.querySelector("pre code")?.textContent).toBe("const x = 1;");
    expect(copy?.querySelector("blockquote")?.textContent).toBe("citação");
    expect(copy?.textContent).not.toContain("##");
    expect(copy?.textContent).not.toContain("**");
    expect(copy?.textContent).not.toContain("| ---");
  });

  it("never interprets HTML from a reply: it shows as the text the agent wrote", () => {
    const { container } = renderMessages([
      reply(
        'Olá <img src=x onerror="alert(1)"> e <script>alert(2)</script>\n\n<div onclick="x()">bloco</div>',
      ),
    ]);
    const copy = container.querySelector(".message-markdown");
    expect(copy?.querySelector("img:not(.message-link-icon img)")).toBeNull();
    expect(copy?.querySelector("script")).toBeNull();
    expect(copy?.querySelector("div[onclick]")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(copy?.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(copy?.textContent).toContain('<div onclick="x()">bloco</div>');
  });

  it("only links http(s) URLs, opens them through the app and never loads images", () => {
    const { container, onOpenLink } = renderMessages([
      reply(
        "[site](https://example.com/a) [mau](javascript:alert(1)) ![foto](https://example.com/p.png)",
      ),
    ]);
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>(".message-markdown a"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://example.com/a",
      "https://example.com/p.png",
    ]);
    expect(container.querySelector(".message-markdown")?.textContent).toContain("mau");
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(container.querySelector('img[src="https://example.com/p.png"]')).toBeNull();
    fireEvent.click(screen.getByText("site"));
    expect(onOpenLink).toHaveBeenCalledWith("https://example.com/a");
  });

  it("keeps @agent tags and bare links working inside Markdown", () => {
    const { onSelectAgent, onOpenLink } = renderMessages([
      reply("- fale com @Ana sobre https://example.com/doc."),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open agent Ana" }));
    expect(onSelectAgent).toHaveBeenCalledWith("bot-ana");
    fireEvent.click(screen.getByText("https://example.com/doc"));
    expect(onOpenLink).toHaveBeenCalledWith("https://example.com/doc");
  });

  it("shows task lists as checkboxes the reader cannot change", () => {
    const { container } = renderMessages([reply("- [x] feito\n- [ ] pendente")]);
    const boxes = Array.from(
      container.querySelectorAll<HTMLInputElement>(".message-markdown input"),
    );
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
  });

  it("leaves the person's own messages as typed", () => {
    const { container } = renderMessages([reply("## não é título **aqui**", "you")]);
    expect(container.querySelector(".message-markdown")).toBeNull();
    expect(container.querySelector(".message-copy")?.textContent).toBe("## não é título **aqui**");
  });

  it("hides link definitions and keeps @agent inside a link label as text", () => {
    const { container } = renderMessages([
      reply("[a]: https://example.com/def\n\nveja [a] e [@Ana](https://example.com/ana)"),
    ]);
    const copy = container.querySelector(".message-markdown");
    expect(copy?.textContent).not.toContain("[a]:");
    expect(copy?.querySelector('a[href="https://example.com/def"]')?.textContent).toBe("a");
    expect(copy?.querySelector('a[href="https://example.com/ana"] button')).toBeNull();
  });

  it("keeps the line breaks of raw HTML it shows as text", () => {
    const { container } = renderMessages([reply("<div>\nlinha 1\nlinha 2\n</div>")]);
    const raw = container.querySelector(".message-markdown .md-raw");
    expect(raw?.textContent).toContain("linha 1\nlinha 2");
  });

  it("decodes common HTML entities as text", () => {
    expect(decodeEntities("a &amp; b &lt;c&gt; &#39;d&#x27; &bogus;")).toBe(
      "a & b <c> 'd' &bogus;",
    );
  });
});
