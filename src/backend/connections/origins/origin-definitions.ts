import type { OriginDefinitionReference } from "../../../shared/ipc";
import type { ConnectionOutcome } from "../codex-origin";
import type { DirectPoolTarget } from "../direct-client";
import { commandLabel } from "../direct-flow";
import { normalizeTarget } from "../direct-url";
import { redactError } from "../redact";
import {
  type ClassifiedEntry,
  definitionFingerprint,
  type OriginDefinition,
  programEntryKey,
} from "./classify";
import { PROGRAM_LABELS } from "./paths";
import type { OriginRead, ProgramOrigins } from "./program-origins";

/** How a linked program entry is reached now, or why it must not run. */
export type OriginResolution =
  | {
      kind: "ok";
      target: DirectPoolTarget;
      definition: OriginDefinition;
      entry: ClassifiedEntry;
      /** "<server> at <program>", for reasons. */
      label: string;
    }
  | {
      kind: "blocked";
      outcome: ConnectionOutcome;
      /**
       * The origin could not be read or parsed now (missing, unreadable, mid-save): says nothing
       * about the entry itself, so a file-only recheck leaves the link's state alone.
       */
      readFailed?: true;
    };

/** "<server> at <program>": how a linked program entry is named in reasons and results. */
export function originConnectionLabel(
  reference: Pick<OriginDefinitionReference, "server" | "program">,
  programLabel?: string,
): string {
  return `${reference.server} at ${programLabel ?? PROGRAM_LABELS[reference.program]}`;
}

/** The pool target of a secret-free definition: a command with plain values, or an open address. */
export function definitionTarget(definition: OriginDefinition): DirectPoolTarget {
  if (definition.transport === "stdio") {
    return {
      transport: "stdio",
      command: definition.command,
      args: [...definition.args],
      envNames: [],
      label: commandLabel(definition),
      ...(Object.keys(definition.env).length ? { env: { ...definition.env } } : {}),
      ...(definition.cwd ? { cwd: definition.cwd } : {}),
    };
  }
  const target = normalizeTarget(definition.url);
  return {
    transport: definition.transport,
    url: definition.url,
    auth: "open",
    local: target.kind === "http" ? target.local : false,
  };
}

export const REVIEW_HINT = "Open Connections and use Review to check it again.";

/**
 * Re-reads a linked entry at every test and call: the origin file, the entry, its classification
 * and the fingerprint of what the person reviewed. Only an unchanged, still secret-free entry runs.
 */
export class OriginDefinitions {
  readonly #programs: ProgramOrigins;

  constructor(programs: ProgramOrigins) {
    this.#programs = programs;
  }

  get programs(): ProgramOrigins {
    return this.#programs;
  }

  /**
   * `fileOnly` reads the origin file and nothing else (no address probe): the Connections screen
   * uses it to show a changed origin before anything runs. The outcome does not depend on the
   * probe: it only decides whether an address entry is offered, never its definition.
   */
  async resolve(
    reference: OriginDefinitionReference,
    options: { fileOnly?: boolean } = {},
  ): Promise<OriginResolution> {
    let found: Awaited<ReturnType<ProgramOrigins["entry"]>>;
    try {
      found = await this.#programs.entry(
        reference.originId,
        programEntryKey(reference.scope ?? null, reference.server),
        options.fileOnly ? { probe: false } : {},
      );
    } catch (error) {
      return readFailure(reference, error);
    }
    return evaluate(reference, found);
  }

  /**
   * File-only resolution of many links: each origin file is read once per call, whatever the
   * number of links to it. Results come in the order of `references`.
   */
  async resolveFileOnly(
    references: readonly OriginDefinitionReference[],
  ): Promise<OriginResolution[]> {
    const reads = new Map<string, Promise<OriginRead>>();
    for (const reference of references) {
      if (!reads.has(reference.originId)) {
        reads.set(reference.originId, this.#programs.read(reference.originId, { probe: "none" }));
      }
    }
    return Promise.all(
      references.map(async (reference) => {
        let read: OriginRead;
        try {
          read = await (reads.get(reference.originId) as Promise<OriginRead>);
        } catch (error) {
          return readFailure(reference, error);
        }
        if (read.status !== "ok") {
          return readFailure(
            reference,
            new Error(read.reason ?? "This origin cannot be read now."),
          );
        }
        const key = programEntryKey(reference.scope ?? null, reference.server);
        return evaluate(reference, {
          read,
          entry: read.entries.find((candidate) => candidate.entry.key === key) ?? null,
        });
      }),
    );
  }
}

function readFailure(reference: OriginDefinitionReference, error: unknown): OriginResolution {
  return {
    kind: "blocked",
    readFailed: true,
    outcome: {
      state: "unavailable",
      failure: "not-found",
      reason: `${originConnectionLabel(reference)}: ${redactError(error)}`,
    },
  };
}

function evaluate(
  reference: OriginDefinitionReference,
  found: { read: OriginRead; entry: ClassifiedEntry | null },
): OriginResolution {
  const program = found.read.origin.label;
  const label = originConnectionLabel(reference, program);
  const entry = found.entry;
  if (!entry) {
    return {
      kind: "blocked",
      outcome: {
        state: "unavailable",
        failure: "not-found",
        reason: `${program} no longer declares ${reference.server}.`,
      },
    };
  }
  if (!entry.definition) {
    const secrets = entry.entry.secretNames?.length ?? 0;
    return {
      kind: "blocked",
      outcome: {
        state: "unavailable",
        failure: "authorization",
        reason: secrets
          ? `${program} now keeps a secret for ${reference.server} (${entry.entry.secretNames?.join(", ")}). Bastion never copies secrets: link it again directly with "Set up directly".`
          : `${program} changed ${reference.server} so Bastion can no longer link it: ${entry.entry.reason ?? "it cannot run from Bastion"}. Link it again directly with "Set up directly".`,
      },
    };
  }
  if (definitionFingerprint(entry.definition) !== reference.fingerprint) {
    return {
      kind: "blocked",
      outcome: {
        state: "unavailable",
        failure: "origin-changed",
        reason: `${program} changed the command or address of ${reference.server}. Bastion runs nothing until you review it. ${REVIEW_HINT}`,
      },
    };
  }
  return {
    kind: "ok",
    target: definitionTarget(entry.definition),
    definition: entry.definition,
    entry,
    label,
  };
}
