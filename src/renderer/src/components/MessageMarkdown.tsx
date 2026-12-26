import { Lexer, type Token, type Tokens } from "marked";
import { createMemo, type JSX } from "solid-js";

/**
 * Renders an agent reply written in Markdown (headings, emphasis, lists, tables, code, quotes).
 *
 * Safety: the Markdown is only tokenized; every node is built with Solid elements and every piece of
 * text is inserted as text. No HTML string ever reaches the DOM, so raw HTML in a reply (a
 * `<script>`, an `onclick`, an `<img>`) shows up as the literal characters the agent wrote. Links
 * and images go through `renderLink`, which decides which URLs may become links; images are never
 * loaded, only offered as links.
 */
export interface MessageMarkdownProps {
  body: string;
  /** Plain text of the reply: lets the caller turn "@agent" mentions into tags. */
  renderText: (text: string) => JSX.Element;
  /** A link the agent wrote. The caller validates the URL and falls back to plain text. */
  renderLink: (href: string, label: JSX.Element, plainLabel: string) => JSX.Element;
}

export function MessageMarkdown(props: MessageMarkdownProps) {
  const tokens = createMemo(() => markdownTokens(props.body));
  return <>{renderBlocks(tokens(), props)}</>;
}

export function markdownTokens(body: string): Token[] {
  try {
    return Lexer.lex(body, { gfm: true, breaks: true });
  } catch {
    return [
      {
        type: "paragraph",
        raw: body,
        text: body,
        tokens: [{ type: "text", raw: body, text: body }],
      },
    ];
  }
}

type Renderers = Pick<MessageMarkdownProps, "renderText" | "renderLink">;

function renderBlocks(tokens: Token[], render: Renderers): JSX.Element[] {
  return tokens.map((token) => renderBlock(token, render));
}

function renderBlock(token: Token, render: Renderers): JSX.Element {
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      const heading = token as Tokens.Heading;
      const children = renderInline(heading.tokens, render);
      const level = Math.min(Math.max(heading.depth, 1), 6);
      if (level === 1) return <h1 class="md-heading">{children}</h1>;
      if (level === 2) return <h2 class="md-heading">{children}</h2>;
      if (level === 3) return <h3 class="md-heading">{children}</h3>;
      if (level === 4) return <h4 class="md-heading">{children}</h4>;
      if (level === 5) return <h5 class="md-heading">{children}</h5>;
      return <h6 class="md-heading">{children}</h6>;
    }
    case "paragraph":
      return <p>{renderInline((token as Tokens.Paragraph).tokens, render)}</p>;
    case "text": {
      // A tight list item holds "text" blocks whose inline content is in `tokens`.
      const text = token as Tokens.Text;
      return text.tokens
        ? renderInline(text.tokens, render)
        : render.renderText(decodeEntities(text.text));
    }
    case "blockquote":
      return <blockquote>{renderBlocks((token as Tokens.Blockquote).tokens, render)}</blockquote>;
    case "code": {
      const code = token as Tokens.Code;
      return (
        <pre class="md-code-block" data-language={code.lang || undefined}>
          <code>{code.text}</code>
        </pre>
      );
    }
    case "hr":
      return <hr />;
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item) => renderListItem(item, render));
      if (list.ordered) {
        const start = typeof list.start === "number" ? list.start : undefined;
        return <ol start={start !== 1 ? start : undefined}>{items}</ol>;
      }
      return <ul>{items}</ul>;
    }
    case "table":
      return renderTable(token as Tokens.Table, render);
    case "html":
      // Raw HTML is shown as written, never interpreted.
      return <p class="md-raw">{(token as Tokens.HTML).text}</p>;
    case "def":
      // A link definition ("[a]: https://…") only feeds reference links; it shows nothing itself.
      return null;
    default:
      return token.raw ? <p class="md-raw">{token.raw}</p> : null;
  }
}

function renderListItem(item: Tokens.ListItem, render: Renderers): JSX.Element {
  const content = item.tokens.filter((token) => token.type !== "checkbox");
  if (item.task) {
    return (
      <li class="md-task">
        <input
          type="checkbox"
          checked={Boolean(item.checked)}
          disabled
          aria-label={item.checked ? "Done" : "Not done"}
        />
        <div class="md-task-body">{renderBlocks(content, render)}</div>
      </li>
    );
  }
  return <li>{renderBlocks(content, render)}</li>;
}

function renderTable(table: Tokens.Table, render: Renderers): JSX.Element {
  const align = (value: Tokens.TableCell["align"]) => (value ? { "text-align": value } : undefined);
  return (
    <div class="md-table-scroll">
      <table>
        <thead>
          <tr>
            {table.header.map((cell) => (
              <th style={align(cell.align)}>{renderInline(cell.tokens, render)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr>
              {row.map((cell) => (
                <td style={align(cell.align)}>{renderInline(cell.tokens, render)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderInline(tokens: Token[] | undefined, render: Renderers): JSX.Element[] {
  return (tokens ?? []).map((token) => renderInlineToken(token, render));
}

/** Inside a link label "@agent" stays text: a tag button inside a link would take its click. */
function linkLabelRenderers(render: Renderers): Renderers {
  return { ...render, renderText: (text) => text };
}

function renderInlineToken(token: Token, render: Renderers): JSX.Element {
  switch (token.type) {
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens
        ? renderInline(text.tokens, render)
        : render.renderText(decodeEntities(text.text));
    }
    case "escape":
      return (token as Tokens.Escape).text;
    case "strong":
      return <strong>{renderInline((token as Tokens.Strong).tokens, render)}</strong>;
    case "em":
      return <em>{renderInline((token as Tokens.Em).tokens, render)}</em>;
    case "del":
      return <del>{renderInline((token as Tokens.Del).tokens, render)}</del>;
    case "codespan":
      return <code class="md-code">{(token as Tokens.Codespan).text}</code>;
    case "br":
      return <br />;
    case "link": {
      const link = token as Tokens.Link;
      return render.renderLink(
        link.href,
        renderInline(link.tokens, linkLabelRenderers(render)),
        plainText(link.tokens) || link.href,
      );
    }
    case "image": {
      // Never load remote images from a reply: offer the image as a link instead.
      const image = token as Tokens.Image;
      const label = image.text || image.href;
      return render.renderLink(image.href, label, label);
    }
    case "html":
      return (token as Tokens.Tag).text;
    case "checkbox":
      return null;
    default:
      return token.raw ?? "";
  }
}

function plainText(tokens: Token[] | undefined): string {
  return (tokens ?? [])
    .map((token) => {
      if ("tokens" in token && Array.isArray(token.tokens)) return plainText(token.tokens);
      return "text" in token && typeof token.text === "string" ? decodeEntities(token.text) : "";
    })
    .join("");
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/** Markdown keeps entities like `&amp;` as written; show the character, as a browser would. */
export function decodeEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/giu, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** A reply's words without Markdown marks, on one line: for previews and quotes. */
export function markdownPlainText(body: string): string {
  return tokensText(markdownTokens(body)).replace(/\s+/g, " ").trim();
}

const BLOCK_TYPES = new Set(["paragraph", "heading", "blockquote"]);

function tokensText(tokens: Token[] | undefined): string {
  return (tokens ?? [])
    .map((token) => {
      if (token.type === "list") {
        return (token as Tokens.List).items.map((item) => tokensText(item.tokens)).join(" ");
      }
      if (token.type === "table") {
        const table = token as Tokens.Table;
        return [...table.header, ...table.rows.flat()]
          .map((cell) => tokensText(cell.tokens))
          .join(" ");
      }
      if (token.type === "space" || token.type === "hr" || token.type === "def") return " ";
      if (token.type === "checkbox") return "";
      if ("tokens" in token && Array.isArray(token.tokens)) {
        const text = tokensText(token.tokens);
        return BLOCK_TYPES.has(token.type) ? ` ${text} ` : text;
      }
      return "text" in token && typeof token.text === "string" ? decodeEntities(token.text) : "";
    })
    .join("");
}
