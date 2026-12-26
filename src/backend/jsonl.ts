import { StringDecoder } from "node:string_decoder";
import { isRpcMessage, type RpcMessage } from "./protocol";

export class JsonLineDecoder {
  readonly #decoder = new StringDecoder("utf8");
  /** Pieces of the unfinished line, joined once when it ends: a line can be many megabytes long. */
  #pieces: string[] = [];
  /** Text after a malformed line, left for the next call. Empty otherwise. */
  #unread = "";

  push(chunk: Uint8Array | string): RpcMessage[] {
    return this.#readLines(this.#decode(chunk));
  }

  end(chunk?: Uint8Array | string): RpcMessage[] {
    const text = chunk ? this.#decode(chunk) : "";
    const messages = this.#readLines(text + this.#decoder.end());
    const trailing = this.#takeLine();
    if (trailing) messages.push(this.#parseLine(trailing));

    return messages;
  }

  #decode(chunk: Uint8Array | string): string {
    return typeof chunk === "string" ? chunk : this.#decoder.write(Buffer.from(chunk));
  }

  /** Searches only the new text for line ends, so the cost does not grow with the unfinished line. */
  #readLines(newText: string): RpcMessage[] {
    const text = this.#unread + newText;
    this.#unread = "";
    const messages: RpcMessage[] = [];
    let start = 0;
    let newlineIndex = text.indexOf("\n");

    while (newlineIndex >= 0) {
      this.#pieces.push(text.slice(start, newlineIndex));
      start = newlineIndex + 1;
      const line = this.#takeLine();
      try {
        if (line) messages.push(this.#parseLine(line));
      } catch (error) {
        this.#unread = text.slice(start);
        throw error;
      }
      newlineIndex = text.indexOf("\n", start);
    }

    if (start < text.length) this.#pieces.push(text.slice(start));
    return messages;
  }

  #takeLine(): string {
    const line = this.#pieces.join("").trim();
    this.#pieces = [];
    return line;
  }

  #parseLine(line: string): RpcMessage {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSONL from Codex App Server: ${String(error)}`);
    }

    if (!isRpcMessage(parsed)) {
      throw new Error("Invalid JSON-RPC message from Codex App Server.");
    }

    return parsed;
  }
}
