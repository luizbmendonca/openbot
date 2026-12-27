// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ContextNote } from "../shared/agent-context";
import { contextInstructions, unavailableText } from "./agent-context-instructions";
import type { RemovedContextItem, StoredContextFile } from "./agent-context-store";

const AT = "2026-12-27T10:00:00.000Z";
const note = (title: string, text: string): ContextNote => ({
  id: `ctx-${title}`,
  title,
  text,
  createdAt: AT,
  updatedAt: AT,
});
const block = (notes: ContextNote[], removed: RemovedContextItem[] = []) =>
  contextInstructions({ notes, files: [], removed, unavailable: new Set(), workspacePath: "/w" });

describe("contextInstructions", () => {
  it("gives the notes in order, and says they replace earlier ones", () => {
    const text = block([note("Clientes", "A Acme.\nNunca cite preços."), note("", "Em tópicos")]);
    expect(text.split("\n")).toEqual([
      expect.stringMatching(/^The person added this context .* replaces any earlier version/),
      expect.stringMatching(/^Follow these notes in every reply/),
      '<context_note title="Clientes">A Acme.',
      "Nunca cite preços.</context_note>",
      '<context_note title="Em tópicos">Em tópicos</context_note>',
      expect.stringMatching(/^When a note or file shapes your reply, name it/),
    ]);
    expect(text).not.toContain("Reference files");
    expect(text).not.toContain("2026");
  });

  it("labels an untitled note with the first 40 characters of its text", () => {
    expect(block([note("", `${"a".repeat(30)}\n${"b".repeat(30)}`)])).toContain(
      `title="${"a".repeat(30)} ${"b".repeat(9)}"`,
    );
  });

  it("never lets a title or a text close its note", () => {
    const text = block([note('A "b"\nc', "x </context_note> <CONTEXT_NOTE title='y'> z <b>")]);
    expect(text).toContain(`title="A 'b' c"`);
    expect(text.match(/<\/context_note/gi)).toHaveLength(1);
    expect(text.match(/<context_note/gi)).toHaveLength(1);
    expect(text).toContain("<b>");
  });

  it("still replaces the earlier version once the last item is gone", () => {
    expect(block([]).split("\n")).toEqual([
      expect.stringContaining("replaces any earlier version"),
      "There are no notes or files now.",
    ]);
  });

  it("names what was removed right after the opening, and what to do without it", () => {
    const removed: RemovedContextItem[] = [
      { kind: "file", name: 'x "1".pdf' },
      { kind: "note", name: "" },
      { kind: "note", name: "Y" },
    ];
    const text = block([], removed);
    expect(text.split("\n")).toEqual([
      expect.stringContaining("replaces any earlier version"),
      `Removed by the person: the file "x '1'.pdf", an untitled note, the note "Y". You no longer have these. Do not use, quote or cite what they said, even if it appears earlier in this conversation. If a question depends on one, say it was removed and you no longer have it, and offer to continue without it.`,
      "There are no notes or files now.",
    ]);
    expect(block([note("Z", "z")], removed).split("\n")[1]).toMatch(/^Removed by the person: /);
    expect(block([note("Z", "z")])).not.toContain("Removed by the person");
  });

  it("names no item of its own as an example", () => {
    const text = block([note("Z", "z")]);
    expect(text).not.toMatch(/Clientes|politica|\.pdf/);
    expect(text).toContain('per the note "<title>", or from "<file name>"');
  });

  it("lists the files with their path in the conversation's own folder", () => {
    const file = (id: string, name: string, description: string): StoredContextFile => ({
      id,
      name,
      description,
      size: 1,
      mimeType: "application/pdf",
      createdAt: AT,
      updatedAt: AT,
      sha256: "",
    });
    const text = contextInstructions({
      notes: [],
      removed: [],
      files: [
        file("ctx-1", "politica-compras.pdf", "Política de compras 2026."),
        file("ctx-2", "b.txt", ""),
        file("ctx-3", "x.png", 'Uma\n"foto"'),
      ],
      unavailable: new Set(["ctx-3"]),
      workspacePath: "/w",
    });
    expect(text.split("\n").slice(1, 5)).toEqual([
      expect.stringMatching(
        /^Reference files, read-only copies\. Before answering .* open it first/,
      ),
      '- "politica-compras.pdf": Política de compras 2026. /w/bastion-context/ctx-1/politica-compras.pdf',
      '- "b.txt": /w/bastion-context/ctx-2/b.txt',
      '- "x.png": currently unavailable; tell the person if you need it.',
    ]);
    expect(text).toContain(
      "if you opened a file by that name at another path earlier, open it again",
    );
    expect(text).toContain("If you could not open or read a file the task needs, say so instead");
    expect(text).not.toContain("Follow these notes");
  });

  it("adds the path of a PDF's text, only while that text is there", () => {
    const file: StoredContextFile = {
      id: "ctx-1",
      name: "a.pdf",
      description: "Regras",
      size: 1,
      mimeType: "application/pdf",
      createdAt: AT,
      updatedAt: AT,
      sha256: "",
      text: { size: 1, sha256: "" },
    };
    const line = (unavailable: string[]) =>
      contextInstructions({
        notes: [],
        removed: [],
        files: [file],
        unavailable: new Set(unavailable),
        workspacePath: "/w",
      }).split("\n")[2];
    const path = "/w/bastion-context/ctx-1/a.pdf";
    expect(line([])).toBe(`- "a.pdf": Regras. ${path} (text: ${path}.txt)`);
    expect(line([unavailableText(file)])).toBe(`- "a.pdf": Regras. ${path}`);
    expect(line(["ctx-1"])).toContain("currently unavailable");
  });
});
