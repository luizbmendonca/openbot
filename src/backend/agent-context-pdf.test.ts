// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pdfTextReader } from "./agent-context-pdf";
import { pdfFixture } from "./pdf-fixture";

const worker = new URL("./agent-context-pdf-worker.ts", import.meta.url);
const execArgv = ["--experimental-strip-types", "--no-warnings"];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-context-pdf-"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function read(
  content: Buffer | string,
  options: { timeoutMs?: number; maxLength?: number; growthBytes?: number } = {},
): Promise<string | null> {
  const path = join(root, "a.pdf");
  await writeFile(path, content);
  return pdfTextReader(worker, { execArgv, ...options })(path);
}

describe("pdfTextReader", () => {
  it("reads a compressed PDF page by page, accents included", async () => {
    const pdf = pdfFixture([
      ["Política de compras", "Contratos acima de 12 meses exigem duas cotações."],
      [],
      ["Exceção (única): aprovação da diretoria."],
    ]);
    expect(pdf.includes("Contratos")).toBe(false);
    expect(await read(pdf)).toBe(
      "--- page 1 ---\nPolítica de compras\nContratos acima de 12 meses exigem duas cotações.\n\n" +
        "--- page 2 ---\n(no text on this page)\n\n" +
        "--- page 3 ---\nExceção (única): aprovação da diretoria.\n\n",
    );
    expect(console.error).not.toHaveBeenCalled();
  });

  it("has no text for a scanned, locked, corrupt, empty or missing PDF", async () => {
    expect(await read(pdfFixture([[], []]))).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
    expect(await read(pdfFixture([["Segredo"]], { locked: true }))).toBeNull();
    expect(console.error).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.stringMatching(/password/i),
    );
    expect(await read("%PDF-1.4\nnot really")).toBeNull();
    expect(await read("")).toBeNull();
    expect(await pdfTextReader(worker, { execArgv })(join(root, "none.pdf"))).toBeNull();
  });

  it("says where a long text was cut", async () => {
    const text = await read(pdfFixture([["a".repeat(80)], ["b"]]), { maxLength: 50 });
    expect(text).toBe(
      `--- page 1 ---\n${"a".repeat(35)}\n\n--- cut here: only the first 50 characters of this 2-page PDF were kept ---\n`,
    );
  });

  it("stops a reader that takes too long", async () => {
    expect(await read(pdfFixture([["a"]]), { timeoutMs: 1 })).toBeNull();
    expect(console.error).toHaveBeenLastCalledWith(expect.any(String), "It took too long.");
  });

  it("stops a small PDF that unpacks into too much memory", async () => {
    const pdf = pdfFixture([[" ".repeat(150 * 1024 * 1024)]]);
    expect(pdf.length).toBeLessThan(1024 * 1024);
    expect(await read(pdf, { growthBytes: 32 * 1024 * 1024 })).toBeNull();
    expect(console.error).toHaveBeenLastCalledWith(expect.any(String), "It took too much memory.");
  });
});
