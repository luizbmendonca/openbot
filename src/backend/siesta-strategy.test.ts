// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ArrayStore,
  DEFAULT_LIMITS,
  MemoryBook,
  type Provenance,
} from "../../vendor/siesta/src/index";
import type { MemoryTurn } from "./memory-strategies";
import { SiestaStore } from "./siesta-store";
import { createSiestaStrategy } from "./siesta-strategy";

let path: string;
let engine: ReturnType<typeof createSiestaStrategy>;
let sources: Map<string, string>;
let turn: MemoryTurn;
beforeEach(() => {
  path = mkdtempSync(join(tmpdir(), "openbot-siesta-"));
  engine = createSiestaStrategy(path);
  sources = new Map();
  turn = {
    conversationId: "first",
    messageId: "current",
    query: "",
    budget: 4096,
    revision: 1,
    target: { provider: "codex" },
    isCurrent: () => true,
    source: (id) => sources.get(id) ?? null,
    sourceAuthor: () => "user",
  };
});
afterEach(() => {
  engine.close?.();
  rmSync(path, { recursive: true, force: true });
});
const run = (command: string, args: unknown = {}, t = turn) => engine.execute!(t, command, args);
const note = async (id: string, claim: string, tag = "decided") => {
  sources.set(id, claim);
  return JSON.parse(
    await run("note", {
      sourceId: id,
      excerpt: claim,
      text: tag === "said" ? '"' + claim + '"' : claim,
      tag,
    }),
  );
};
it("uses the upstream wake even for an independent question, persists notes and opens their sources", async () => {
  expect((await engine.prepare(turn)).text).toContain("siesta v1");
  await note("first-choice", "Escolhi a oficina Girassol.", "said");
  await expect(
    run("note", {
      sourceId: "first-choice",
      excerpt: "Escolhi a oficina Girassol.",
      text: "A compra foi aprovada.",
      tag: "decided",
    }),
  ).rejects.toThrow("fala");
  expect((await engine.prepare({ ...turn, query: "Traduza mapa" })).sourceIds).toEqual([
    "first-choice",
  ]);
  engine.close?.();
  engine = createSiestaStrategy(path);
  expect(await run("recall", { query: "girassol" })).toContain("[#first-choice]");
  expect((await engine.prepare({ ...turn, conversationId: "second" })).text).not.toContain(
    "Girassol",
  );
  await expect(engine.prepare({ ...turn, budget: 100 })).rejects.toThrow("janela");
});
it("refuses to turn a clipped denial or conditional sentence into an operator decision", async () => {
  for (const source of [
    "Não autorizei a compra.",
    "Autorizo a compra. Somente depois da vistoria.",
    "Se a vistoria passar, autorizo a compra.",
  ]) {
    sources.set("quote", source);
    const clipped = source.includes("Autorizo a compra.")
      ? "Autorizo a compra."
      : source.includes("autorizei")
        ? "autorizei a compra."
        : "autorizo a compra.";
    for (const excerpt of [source, clipped]) {
      await expect(
        run("note", { sourceId: "quote", tag: "decided", excerpt, text: clipped }),
      ).rejects.toThrow("fala");
    }
    expect((await engine.prepare(turn)).sourceIds).toEqual([]);
  }
  await note("affirmed", "Não autorizei a compra.");
  expect(await run("recall", { query: "compra" })).toContain("Não autorizei a compra.");
});
it("preserves only the still-authorized statement from the same source after expiry, sweep and restart", async () => {
  const first = "Meu teto é R$ 8000.",
    second = "Meu marcador é MELRO-947.";
  sources.set("one", first + " " + second);
  for (const text of [first, second])
    await run("note", { sourceId: "one", excerpt: text, text, tag: "decided" });
  sources.set("one", first);
  expect((await engine.prepare(turn)).text).toContain(first);
  expect(await run("recall", { query: "MELRO" })).not.toContain("MELRO-947");
  engine.withdraw!({
    conversationId: "first",
    sourceIds: ["one"],
    reason: "erase",
    source: turn.source,
  });
  engine.close?.();
  engine = createSiestaStrategy(path);
  expect((await engine.prepare(turn)).text).toContain(first);
  expect(readFileSync(join(path, "siesta.sqlite")).includes(Buffer.from("MELRO-947"))).toBe(false);
});
it("uses the upstream nap validator, binds its inputs and rechecks selective withdrawal and selection at commit", async () => {
  for (let i = 0; i < 36; i++) await note("id-" + i, "A etiqueta da estante é " + i + ".", "said");
  const next = JSON.parse(await run("nap"));
  const firstId = Number(next.block.split("-")[0]);
  const protectedText = "A etiqueta da estante é " + firstId + ".";
  expect(next.prompt).toContain("Compress memories");
  await expect(
    run("nap", { ...next, text: "Resumo sem a citação obrigatória." }),
  ).rejects.toThrow();
  const nextNote = await note("another", "Selo provisório.");
  expect(nextNote.nextNap.prompt).toContain("etiqueta");
  await expect(run("nap", { ...next, text: '"A etiqueta da estante é 0."' })).rejects.toThrow(
    "venceu",
  );
  const proposal = JSON.parse(await run("nap"));
  const changed = { ...turn, isCurrent: () => false };
  await expect(
    run("nap", { ...proposal, text: '"A etiqueta da estante é 0."' }, changed),
  ).rejects.toThrow("descartado");
  sources.delete("id-" + firstId);
  expect(await run("nap")).not.toContain(protectedText);
  await expect(run("nap", { ...proposal, text: '"A etiqueta da estante é 0."' })).rejects.toThrow();
  const after = await note("further", "Outro fato confirmado.");
  expect(JSON.stringify(after.nextNap)).not.toContain(protectedText);
  sources.set("id-" + firstId, protectedText);
  const final = JSON.parse(await run("nap"));
  const [lo, hi] = final.block.split("-").map(Number);
  const summary =
    "Etiquetas contadas. " +
    Array.from(
      { length: hi - lo + 1 },
      (_, i) => '"A etiqueta da estante é ' + (lo + i) + '."',
    ).join(" ");
  expect(JSON.parse(await run("nap", { ...final, text: summary })).saved).toBe(true);
  expect(await run("zoom", { block: final.block })).toContain("Etiquetas contadas.");
  await run("forget", { block: final.block });
  expect(await run("zoom", { block: final.block })).not.toContain("Etiquetas contadas.");
  sources.set("correction", "Agora o teto é 420.");
  await run("correct", {
    sourceId: "correction",
    id: 0,
    excerpt: "Agora o teto é 420.",
    text: "Agora o teto é 420.",
    tag: "decided",
  });
  expect(await run("recall", { query: "420" })).toContain("correction");
  await run("remove", { id: 0 });
  expect(await run("recall", { query: "420" })).not.toContain("420");
  await expect(
    run("note", {
      sourceId: "correction",
      excerpt: "Agora o teto é 420.",
      text: "Agora o teto é 420.",
      tag: "decided",
    }),
  ).rejects.toThrow("removed");
  expect((await engine.prepare(turn)).text).not.toContain("Agora o teto é 420.");
});

it("withdraws a summary over a corrected entry when only the appended correction loses visibility", async () => {
  for (let i = 0; i < 38; i++) await note("s" + i, "A ficha desta sala é " + i + ".");
  const block = JSON.parse(await run("nap")).block;
  const root = Number(block.split("-")[0]);
  const secret = "O sinal corrigido é MELRO-OCULTO.",
    retained = "O livro azul está guardado.";
  sources.set("later", secret + " " + retained);
  await run("correct", {
    id: root,
    sourceId: "later",
    excerpt: secret,
    text: secret,
    tag: "decided",
  });
  await run("note", { sourceId: "later", excerpt: retained, text: retained, tag: "decided" });
  let summary: string | undefined;
  for (let i = 0; i < 40; i++) {
    const next = JSON.parse(await run("nap"));
    if (!next.block) break;
    const usesCorrection = next.prompt.includes(secret);
    await run("nap", { ...next, text: usesCorrection ? secret : "Fichas numeradas." });
    if (usesCorrection) {
      summary = next.block;
      break;
    }
  }
  expect(summary).toBeDefined();
  expect(await run("zoom", { block: summary })).toContain(secret);
  sources.set("later", retained);
  for (const sweep of [false, true]) {
    if (sweep)
      engine.withdraw!({
        conversationId: "first",
        sourceIds: ["later"],
        reason: "erase",
        source: turn.source,
      });
    expect((await engine.prepare(turn)).text).not.toContain(secret);
    expect(await run("recall", { query: "MELRO" })).not.toContain(secret);
    expect(await run("zoom", { block: summary })).not.toContain(secret);
    expect(await run("recall", { query: "livro azul" })).toContain(retained);
  }
  engine.close?.();
  expect(readFileSync(join(path, "siesta.sqlite")).includes(Buffer.from(secret))).toBe(false);
});

it("compares the host against the upstream book on an identical authorized transcript", async () => {
  const now = new Date("2030-02-12T12:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  try {
    const ref = new MemoryBook({
      store: new ArrayStore(),
      limits: DEFAULT_LIMITS,
      command: "siesta",
    });
    const author = { kind: "person" as const, id: "operator", name: "operador" };
    for (const [id, text, tag] of [
      ["escolha", "Escolhi a Oficina Ipê Roxo.", "decided"],
      ["limite", "Meu teto total é de R$ 800.", "said"],
    ] as const) {
      const input = {
        text: tag === "said" ? '"' + text + '"' : text,
        tag: tag as Provenance,
        author,
        at: now.toISOString(),
        origin: id,
        source: { kind: "conversation" as const, id, label: id },
      };
      const reference = await ref.note(input);
      const actual = await note(id, text, tag);
      expect(actual.id).toEqual(reference.entry.id);
    }
    const wake = () =>
      ref.wake({
        title: turn.conversationId,
        visible: () => true,
        view: "conversa autorizada",
        now,
      });
    expect((await engine.prepare(turn)).text.split("\nUse a ferramenta")[0]).toBe(
      (await wake()).text,
    );
    expect(await run("recall", { query: "ipê roxo" })).toBe(
      await ref.recall({ query: "ipê roxo", visible: () => true }),
    );
    expect(await run("zoom", { block: "0-1" })).toBe(
      await ref.zoom({ block: "0-1", visible: () => true }),
    );
    sources.set("rev", "O teto agora é R$ 650.");
    const replacement = {
      id: 1,
      text: "O teto agora é R$ 650.",
      tag: "decided" as const,
      author,
      at: now.toISOString(),
      source: { kind: "conversation" as const, id: "rev", label: "rev" },
    };
    const fixed = await ref.correct(replacement);
    expect(
      JSON.parse(
        await run("correct", { ...replacement, sourceId: "rev", excerpt: replacement.text }),
      ).id,
    ).toBe(fixed.entry.id);
    expect((await engine.prepare(turn)).text.split("\nUse a ferramenta")[0]).toBe(
      (await wake()).text,
    );
  } finally {
    vi.useRealTimers();
  }
});

it("withdraws indirect notes and an out-of-range nap but preserves a literal sibling of the expired claim", async () => {
  const cap = "O teto autorizado é de R$ 8000.";
  const marker = "O marcador reservado é ARIRAMBA-481.";
  for (let n = 0; n < 34; n++) await note("note-" + n, "Etiqueta azul número " + n + ".");
  sources.set("mixed", cap + " " + marker);
  for (const line of [cap, marker])
    await run("note", { sourceId: "mixed", excerpt: line, text: line, tag: "decided" });
  sources.set("current", "Avalie os fatos disponíveis.");
  await run("note", {
    sourceId: "note-0",
    excerpt: sources.get("note-0"),
    text: "Talvez o caso dependa de ARIRAMBA-481.",
    tag: "inferred",
  });
  await run("note", {
    sourceId: "note-1",
    excerpt: sources.get("note-1"),
    text: "O passo seguinte usa ARIRAMBA-481.",
    tag: "observed",
  });
  const proposal = JSON.parse(await run("nap"));
  expect(proposal.prompt).not.toContain(marker);
  await run("nap", { ...proposal, text: "A opção estudada menciona ARIRAMBA-481." });
  expect(await run("zoom", { block: proposal.block })).toContain("ARIRAMBA-481");
  sources.set("mixed", cap);
  for (const phase of ["before sweep", "after restart", "after sweep"]) {
    if (phase === "after restart") {
      engine.close?.();
      engine = createSiestaStrategy(path);
    }
    if (phase === "after sweep")
      engine.withdraw!({
        conversationId: "first",
        sourceIds: ["mixed"],
        reason: "erase",
        source: turn.source,
      });
    expect((await engine.prepare(turn)).text).not.toContain("ARIRAMBA-481");
    expect(await run("recall", { query: "ARIRAMBA" })).not.toContain("ARIRAMBA-481");
    expect(await run("zoom", { block: proposal.block })).not.toContain("ARIRAMBA-481");
    expect(await run("recall", { query: "8000" })).toContain(cap);
  }
  engine.close?.();
  expect(readFileSync(join(path, "siesta.sqlite")).includes(Buffer.from("ARIRAMBA-481"))).toBe(
    false,
  );
});

it("binds free nap proposals and derivative notes to the current authorized input, including an unnoted source", async () => {
  for (let n = 0; n < 32; n++) await note("plain-" + n, "Ficha de arquivo número " + n + ".");
  const input = "A chave temporária é MARRECA-410.";
  sources.set("current", input);
  const proposal = JSON.parse(await run("nap"));
  await run("note", {
    sourceId: "plain-0",
    excerpt: sources.get("plain-0"),
    text: "A ficha pode conter MARRECA-410.",
    tag: "inferred",
  });
  const fresh = JSON.parse(await run("nap"));
  sources.set("current", "Só a parte pública está autorizada.");
  await expect(run("nap", { ...fresh, text: "A ficha menciona MARRECA-410." })).rejects.toThrow(
    "venceu",
  );
  expect(await run("recall", { query: "MARRECA" })).not.toContain("MARRECA-410");
  engine.withdraw!({
    conversationId: "first",
    sourceIds: ["current"],
    reason: "erase",
    source: turn.source,
  });
  engine.close?.();
  expect(readFileSync(join(path, "siesta.sqlite")).includes(Buffer.from("MARRECA-410"))).toBe(
    false,
  );
  expect(proposal.prompt).not.toContain(input);
});

it("removes free-form descendants transitively and retains independently attested quotations", async () => {
  const signal = "Acompanhamento por SABIÁ-402.";
  const source = await note("label", signal, "said");
  const cap = "O teto vigente é R$ 851.";
  await note("cap", cap);
  await run("note", {
    sourceId: "cap",
    excerpt: cap,
    text: "Talvez use SABIÁ-402.",
    tag: "inferred",
  });
  await run("note", {
    sourceId: "cap",
    excerpt: cap,
    text: "Considerar SABIÁ-402 no plano.",
    tag: "unknown",
  });
  await run("remove", { id: source.id });
  expect(await run("recall", { query: "SABIÁ" })).not.toContain("SABIÁ-402");
  expect(await run("recall", { query: "851" })).toContain(cap);
  engine.close?.();
  expect(readFileSync(join(path, "siesta.sqlite")).includes(Buffer.from("SABIÁ-402"))).toBe(false);
});

it("confirms an idempotent write even if the complete next nap does not fit in the response", async () => {
  for (let n = 0; n < 32; n++) await note("ficha-" + n, "Ficha de biblioteca número " + n + ".");
  const t = { ...turn, budget: 400 };
  const text = "Livro disponível no balcão.";
  sources.set("short", text);
  const args = { sourceId: "short", excerpt: text, text, tag: "decided" };
  const saved = JSON.parse(await run("note", args, t));
  expect(saved).toMatchObject({
    saved: true,
    sourceId: "short",
    nextNap: { block: expect.any(String), bytes: expect.any(Number), reason: expect.any(String) },
  });
  expect(saved.nextNap.bytes).toBeGreaterThan(t.budget);
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThanOrEqual(t.budget);
  const replay = JSON.parse(await run("note", args, t));
  expect(replay.id).toBe(saved.id);
  await expect(run("nap", {}, t)).rejects.toThrow("available tool budget");
  expect(JSON.parse(await run("nap")).prompt).toContain("Compress memories");
});

it("checks 500 sources in two batches per wake and refuses a source lost before delivery", async () => {
  await note("first-choice", "Escolhi a oficina Girassol.", "said");
  const store = new SiestaStore(path);
  try {
    const original = store.read(turn.conversationId);
    const template = original.entries[0]!;
    store.edit(turn.conversationId, original.revision, () => {
      for (let i = 1; i < 500; i++) {
        const id = "arquivo-" + i,
          excerpt = "Observação de caixa " + i + ".";
        sources.set(id, excerpt);
        store.putEntry(
          turn.conversationId,
          {
            ...template,
            id: i,
            tag: "observed",
            text: excerpt,
            source: { kind: "conversation", id, label: id },
            origin: id,
          },
          excerpt,
        );
      }
    });
  } finally {
    store.close();
  }
  let expire = false,
    calls = 0;
  const source = vi.fn(turn.source);
  const readSources = vi.fn((ids: readonly string[]) => {
    expect(new Set(ids).size).toBe(ids.length);
    if (++calls === 2 && expire) sources.delete("first-choice");
    return new Map(ids.filter((id) => sources.has(id)).map((id) => [id, sources.get(id)!]));
  });
  const input = { ...turn, source, readSources };
  expect((await engine.prepare(input)).text).toContain("siesta v1");
  expect(calls).toBe(2);
  expect(readSources.mock.calls[0]![0]).toHaveLength(501);
  calls = 0;
  expire = true;
  await expect(engine.prepare(input)).rejects.toThrow("Source changed");
  expect(calls).toBe(2);
  expect(source).not.toHaveBeenCalled();
});

it("renders an upstream wake again when C/500 exceeds 8192 bytes by 14 after withdrawal", async () => {
  const conversationId = "escala-piloto";
  const input = {
    ...turn,
    conversationId,
    messageId: "88888888-8888-4888-8888-888888888888",
    budget: 8192,
  };
  const store = new SiestaStore(path);
  try {
    store.edit(conversationId, 0, () => {
      for (let i = 0; i <= 500; i++) {
        const source = i === 0 ? "fonte-teto" : "arquivo-" + (i - 1);
        const prefix =
          "Observação: arquivo " +
          String(i - 1).padStart(4, "0") +
          ": caixa identificada na estante norte. ";
        const text = prefix + "x".repeat(128 - Buffer.byteLength(prefix));
        store.putEntry(
          conversationId,
          {
            id: i,
            origin: source,
            text,
            source: { kind: "conversation", id: source, label: source },
            tag: "observed",
            pins: [],
            at: "2026-12-10T12:00:00Z",
            author: { kind: "agent", id: "inspection", name: "agente" },
          },
          text,
        );
        // Withdrawing the original ceiling invalidates summaries but preserves the other 500 observations.
        if (i > 0) sources.set(source, text);
      }
    });
  } finally {
    store.close();
  }
  const rendered: string[] = [];
  const upstream = MemoryBook.prototype.wake;
  const spy = vi.spyOn(MemoryBook.prototype, "wake").mockImplementation(async function (
    this: MemoryBook,
    options,
  ) {
    const value = await upstream.call(this, options);
    rendered.push(value.text);
    return value;
  });
  const readSources = vi.fn(
    (ids: readonly string[]) =>
      new Map(ids.filter((id) => sources.has(id)).map((id) => [id, sources.get(id)!])),
  );
  try {
    const result = await engine.prepare({ ...input, readSources });
    const accepted = rendered.at(-1)!;
    expect(result.text.startsWith(accepted + "\n")).toBe(true);
    const footer = result.text.slice(accepted.length);
    expect(Buffer.byteLength(rendered[0]! + footer)).toBe(8206);
    expect(rendered.length).toBeGreaterThan(1);
    expect(rendered.length).toBeLessThanOrEqual(16);
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(input.budget);
    expect(result.text).toContain("[#arquivo-499]");
    expect(readSources).toHaveBeenCalledTimes(2);
    await expect(engine.prepare({ ...input, budget: 100 })).rejects.toThrow(
      /\d+ bytes com o menor orçamento upstream; 100 bytes disponíveis/,
    );
  } finally {
    spy.mockRestore();
  }
});
