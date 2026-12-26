import type { MemoryEvent } from "../../src/backend/memory/events";

/*
 * What a memory tool's answer holds of the record, apart from what Bastion writes around it: a
 * number that is only in a date, an entry's number or a closing line is no fact that was found.
 */

/** An entry a memory tool returned, with the part of its text that the answer shows. */
export interface ReturnedEntry {
  id: number;
  text: string;
}

/** `#12 [2026-01-12 10:05 Mon] person: The gate is Gate 14.`, without the brackets' content. */
const ENTRY_LINE = /^#(\d+) \[[^\]]*\] (.*)$/;
/** What `open` writes before the text of its entry, which may have any lines in it. */
const TEXT_LINE = /^--- text of #(\d+), characters (\d+) to (\d+) of \d+ ---$/;
/** How an entry ended, written before its excerpt. */
const TAG =
  /^(?:\[recovered(?:, approximate time)?\] (?:\[error\] )?|\[(?:interrupted|failed|error)\] )/;

/** The entries of an answer, in its order. `events` is the record the answer was made from. */
export function returnedEntries(
  answer: string,
  events: ReadonlyMap<number, Pick<MemoryEvent, "kind" | "text">>,
): ReturnedEntry[] {
  const entries: ReturnedEntry[] = [];
  let at = 0;
  while (at < answer.length) {
    const end = answer.indexOf("\n", at);
    const line = answer.slice(at, end === -1 ? undefined : end);
    at = end === -1 ? answer.length : end + 1;
    const opened = TEXT_LINE.exec(line);
    if (opened) {
      const [id, from, to] = opened.slice(1).map(Number);
      const entry = entries.find((known) => known.id === id);
      // Counted in characters, as the tool counts them: the text may repeat any of its lines.
      const text = [...answer.slice(at)].slice(0, to - from).join("");
      if (entry && events.get(id)?.kind !== "marker") entry.text = text;
      // Every entry is listed before the text of the opened one.
      break;
    }
    const listed = ENTRY_LINE.exec(line);
    if (!listed) continue;
    const id = Number(listed[1]);
    const event = events.get(id);
    // A session mark is an entry in Bastion's own words: nobody said what it holds.
    const said = event && event.kind !== "marker" ? shownText(listed[2], event.text) : "";
    entries.push({ id, text: said });
  }
  return entries;
}

/**
 * The part of `text` that a line shows after `<who>: `. A name may hold a colon too, and Bastion
 * adds a tag before the excerpt and `…` where it was cut, so what is taken is the longest end of
 * the line that the entry really holds.
 */
function shownText(line: string, text: string): string {
  const whole = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  for (let at = line.indexOf(": "); at !== -1; at = line.indexOf(": ", at + 1)) {
    const body = line.slice(at + 2);
    for (const shown of [body, body.replace(TAG, "")]) {
      const uncut = [shown, shown.replace(/^…/, ""), shown.replace(/…$/, "")];
      uncut.push(uncut[1].replace(/…$/, ""));
      const held = uncut.find((candidate) => candidate && whole.includes(candidate));
      if (held) return held;
    }
  }
  return "";
}
