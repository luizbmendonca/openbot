import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { getDocumentProxy } from "unpdf";

/**
 * Runs in its own thread, started by agent-context-pdf.ts: posts the text of one PDF, or null when
 * it has none. It is an entry of the build and imports none of Bastion's modules, so tests can
 * run it as it is.
 */
const { path, maxLength } = workerData as { path: string; maxLength: number };

// pdf.js reads only the bytes given to it; without fetch it could not reach the network either.
Reflect.deleteProperty(globalThis, "fetch");

const pdf = await getDocumentProxy(new Uint8Array(await readFile(path)), {
  verbosity: 0,
  useSystemFonts: false,
  disableFontFace: true,
  useWorkerFetch: false,
  useWasm: false,
});
let text = "";
let found = false;
for (let number = 1; number <= pdf.numPages && text.length <= maxLength; number += 1) {
  const page = await pdf.getPage(number);
  const { items } = await page.getTextContent();
  const pageText = items
    .map((item) => ("str" in item ? `${item.str}${item.hasEOL ? "\n" : ""}` : ""))
    .join("")
    .replaceAll("\0", "")
    .trim();
  page.cleanup();
  if (pageText) found = true;
  text += `--- page ${number} ---\n${pageText || "(no text on this page)"}\n\n`;
}
if (text.length > maxLength) {
  // Half of a character that takes two units is left out.
  const kept = text.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
  text = `${kept}\n\n--- cut here: only the first ${maxLength} characters of this ${pdf.numPages}-page PDF were kept ---\n`;
}
parentPort?.postMessage(found ? text : null);
