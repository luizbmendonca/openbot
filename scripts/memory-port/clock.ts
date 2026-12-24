import { parseMemoryDate } from "../../src/backend/memory/clock";

/**
 * The clock the scenario gives Bastion's memory: the real one until the script sets it, and from
 * then on one that runs at real speed from where it was set. It never goes back once the script set
 * it, or something was said or recorded at its time.
 */
export class PortClock {
  #offset = 0;
  /** The latest time something happened at; null while nothing did. */
  #used: number | null = null;
  /** The scenario has a time of its own: until then it can be set to any time after `#used`. */
  #running = false;
  readonly #real: () => number;

  constructor(real: () => number = Date.now) {
    this.#real = real;
  }

  readonly now = (): number => this.#real() + this.#offset;

  /** Something was recorded at this time, now or in the past: the clock can no longer be before it. */
  use(at?: number): void {
    if (at === undefined) this.#running = true;
    else this.#used = Math.max(this.#used ?? at, at);
  }

  /** False when that time is already past: the clock then stays where it is. */
  set(at: number): boolean {
    if (this.#running ? at < this.now() : this.#used !== null && at < this.#used) return false;
    this.#offset = at - this.#real();
    this.#running = true;
    return true;
  }

  advance(by: number): void {
    this.#offset += by;
    this.#running = true;
  }
}

/**
 * The instant a script's date stands for: epoch milliseconds, a date with its own offset, or a
 * local `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm` in the scenario's time zone. Null when it is none.
 */
export function scriptTime(value: string | number, zone: string): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (/T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const at = Date.parse(value);
    return Number.isFinite(at) && at >= 0 ? at : null;
  }
  const local = /^(.*T\d{2}:\d{2}):(\d{2})$/.exec(value);
  const at = parseMemoryDate(local ? local[1] : value, zone, "from");
  return at === null ? null : at + (local ? Number(local[2]) * 1_000 : 0);
}
