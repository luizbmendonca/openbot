import { randomUUID } from "node:crypto";
import type {
  ConnectionAppScope,
  ConnectionPreview,
  ConnectionPreviewItem,
  ConnectionPreviewRejection,
  ConnectionTestRead,
  DirectAddSnapshot,
  McpConnection,
  OriginDefinitionReference,
  OriginDiscovery,
  OriginEntry,
  OriginPlugin,
  OriginSummary,
  OriginsSnapshot,
} from "../../shared/ipc";
import { isRecord } from "../protocol";
import {
  type CodexOriginBridge,
  checkArguments,
  findApp,
  isAggregator,
  isCodexInternalServer,
  type OriginServer,
  type OriginTool,
  OriginUnavailableError,
  scopedTools,
  toConnectionTool,
} from "./codex-origin";
import type { ConnectionsService } from "./connections-service";
import { classifyDirectError } from "./direct-errors";
import { targetCarriesSecret } from "./direct-flow";
import {
  type ClassifiedEntry,
  definitionDisplay,
  definitionFingerprint,
  definitionReview,
  definitionText,
  type OriginDefinition,
  programEntryKey,
} from "./origins/classify";
import { definitionTarget, originConnectionLabel } from "./origins/origin-definitions";
import type { ProgramOrigins } from "./origins/program-origins";
import { findCredentialArgument, redactError, redactSecrets, redactText } from "./redact";
import { hasWriteName, MAX_TEST_CANDIDATES, pickTestCandidates } from "./test-candidates";

export const CODEX_ORIGIN_ID = "codex";
export const CODEX_ORIGIN_LABEL = "Codex";
export const VIA_CODEX = "Through origin: Codex App Server";
/** Test reads of a confirmed batch run this many at a time. */
export const TEST_CONCURRENCY = 3;

/** Who opened the current preview: the setup assistant or the Connections screen. */
export type ProposalSource = "assistant" | "screen";

/** One proposed item: what the assistant (or the screen) asks Bastion to link. */
export type ProposalRequest = Record<string, unknown>;

export interface BuiltProposal {
  items: ConnectionPreviewItem[];
  rejected: ConnectionPreviewRejection[];
  /** Why Bastion replaced a test read the request chose, per item name. */
  notes: Array<{ name: string; note: string }>;
}

const STALE_PREVIEW =
  "This preview is no longer current. Link it again, or ask the assistant for a new one.";

/** One command or address of a program origin the person is reviewing. Never leaves main. */
interface PendingDefinition {
  entry: ClassifiedEntry;
  definition: OriginDefinition;
  fingerprint: string;
  /** What the person reviews: the full command with its plain values, or the address. */
  display: string;
  /** What the link stores: plain values named only. */
  stored: string;
}

/** What a program-origin proposal keeps besides its preview (in memory only). */
interface ProgramProposal {
  originId: string;
  label: string;
  program: OriginDefinitionReference["program"];
  source: string;
  pending: PendingDefinition[];
  /** Set for a Review of a linked connection whose origin changed. */
  reviewOf: string | null;
  /** Temporary pool clients started to list tools; closed on confirm, cancel or replace. */
  temporary: string[];
  /** The reference each preview item saves. */
  references: Map<string, OriginDefinitionReference>;
  /** Set while confirmCommands starts the commands (cancel still stops them). */
  starting?: boolean;
}

interface Proposal {
  preview: ConnectionPreview;
  source: ProposalSource;
  /** Set while a confirm saves this preview, so a second confirm cannot save it again. */
  claimed: boolean;
  program?: ProgramProposal;
}

const REVIEW_FIRST = "Review the commands first: nothing runs until you continue.";

export interface ConnectionProposalsOptions {
  bridge: CodexOriginBridge;
  connections: ConnectionsService;
  /** Where Codex reads its configuration (for the addresses of declared servers). */
  cwd: string;
  /** Other programs whose MCP configuration Bastion reads (Claude Desktop, Cursor…). */
  programs?: ProgramOrigins;
}

/**
 * The one current connection preview, shared by the Connections screen and the setup assistant,
 * so both build the same items (buildItem: same checks, risks and Bastion-picked test reads) and
 * save the same connection records. It does not depend on the assistant's chat: a preview the
 * screen opens works with the chat closed. Nothing is saved until confirm.
 */
export class ConnectionProposals {
  readonly #options: ConnectionProposalsOptions;
  #proposal: Proposal | null = null;
  readonly #listeners = new Set<(preview: ConnectionPreview | null) => void>();
  #tests: Promise<McpConnection[]> = Promise.resolve([]);

  constructor(options: ConnectionProposalsOptions) {
    this.#options = options;
  }

  /** Calls the listener whenever the current preview changes; returns an unsubscribe. */
  onChanged(listener: (preview: ConnectionPreview | null) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  current(): ConnectionPreview | null {
    return this.#proposal ? structuredClone(this.#proposal.preview) : null;
  }

  get source(): ProposalSource | null {
    return this.#proposal?.source ?? null;
  }

  /**
   * Checks each request like a single proposal against what Codex lists. Valid items are returned
   * for a preview; invalid ones are named with their reason; duplicates are left out. `single`
   * requires a test read (a single proposal cannot be saved without one).
   */
  async buildCodex(
    requests: readonly ProposalRequest[],
    options: { single?: boolean; servers?: OriginServer[] } = {},
  ): Promise<BuiltProposal> {
    const servers = options.servers ?? (await this.#options.bridge.listServers());
    const items: ConnectionPreviewItem[] = [];
    const rejected: ConnectionPreviewRejection[] = [];
    const notes: BuiltProposal["notes"] = [];
    const seen = new Set<string>();
    for (const request of requests) {
      const record = isRecord(request) ? request : {};
      const built = buildItem(record, servers, options.single === true);
      if ("error" in built) {
        rejected.push({ name: options.single ? "" : itemLabel(record), reason: built.error });
        continue;
      }
      const key = `${built.item.server}\u0000${built.item.app?.id ?? ""}`;
      if (seen.has(key)) {
        rejected.push({
          name: itemLabel(record),
          reason: "Duplicate of an earlier item in this list.",
        });
        continue;
      }
      seen.add(key);
      items.push(built.item);
      if (built.note) notes.push({ name: built.item.name, note: built.note });
    }
    return { items, rejected, notes };
  }

  /** Replaces the current preview (a new proposal always replaces the previous one). */
  show(
    items: ConnectionPreviewItem[],
    rejected: ConnectionPreviewRejection[],
    source: ProposalSource,
  ): ConnectionPreview {
    this.#replace({
      preview: {
        proposalId: `proposal_${randomUUID()}`,
        origin: "codex",
        via: VIA_CODEX,
        items,
        // Labels and reasons are already masked where untrusted text enters them (itemLabel,
        // buildItem): masking Bastion's own wording would hide words such as "credentials".
        rejected: rejected.map((item) => ({
          name: item.name.slice(0, 120),
          reason: item.reason.slice(0, 500),
        })),
      },
      source,
      claimed: false,
    });
    return this.current() as ConnectionPreview;
  }

  /** Makes a proposal current; the one it replaces stops any temporary process it started. */
  #replace(proposal: Proposal | null): void {
    const previous = this.#proposal;
    this.#proposal = proposal;
    if (previous && previous !== proposal) this.#closeTemporary(previous);
    this.#emit();
  }

  #closeTemporary(proposal: Proposal): void {
    const ids = proposal.program?.temporary.splice(0) ?? [];
    const pool = this.#options.connections.pool;
    for (const id of ids) void pool?.close(id).catch(() => undefined);
  }

  /** Every origin and what it offers that is not linked yet: Codex, then the known programs. */
  async listOrigins(): Promise<OriginsSnapshot> {
    // A linked entry whose origin file changed shows so now, not only at its next Retest.
    await this.#options.connections.recheckOriginLinks().catch(() => 0);
    const [codex, programs] = await Promise.all([
      this.#codexOrigin(),
      this.#options.programs?.summaries() ?? Promise.resolve([]),
    ]);
    const connections = this.#options.connections.list();
    return {
      origins: [
        codex,
        ...programs.map((origin) => {
          const linked = linkedProgramKeys(connections, origin.originId);
          return {
            ...origin,
            entries: origin.entries.filter((entry) => !linked.has(entry.key)),
            linked: origin.entries.filter((entry) => linked.has(entry.key)).length,
          };
        }),
      ],
    };
  }

  /**
   * "Look in other programs": reads each known program's usual file; the ones that declare MCP
   * servers become known origins. Returns where it looked and the new list of origins.
   */
  async discoverOrigins(): Promise<OriginDiscovery> {
    const programs = this.#options.programs;
    if (!programs) throw new Error("This build of Bastion cannot read other programs.");
    const searched = await programs.discover();
    return { searched, snapshot: await this.listOrigins() };
  }

  get programs(): ProgramOrigins | null {
    return this.#options.programs ?? null;
  }

  async #codexOrigin(): Promise<OriginSummary> {
    const base = {
      originId: CODEX_ORIGIN_ID,
      label: CODEX_ORIGIN_LABEL,
      kind: "codex" as const,
    };
    let servers: OriginServer[];
    try {
      servers = await this.#options.bridge.listServers();
    } catch (error) {
      return {
        ...base,
        status: "unavailable",
        reason: originUnavailableReason(error),
        entries: [],
        linked: 0,
        plugins: {},
      };
    }
    const urls = await this.#declaredUrls(servers);
    const { entries, linked, plugins } = codexEntries(
      servers,
      this.#options.connections.list(),
      urls,
    );
    return { ...base, status: "ok", reason: null, entries, linked, plugins };
  }

  async #declaredUrls(servers: OriginServer[]): Promise<Map<string, string>> {
    // Only servers that need sign-in offer "Set up directly"; skip the read when none does.
    if (!servers.some((server) => server.needsSignIn)) return new Map();
    const urls = await this.#options.bridge.declaredServerUrls(this.#options.cwd);
    for (const [name, url] of urls) if (targetCarriesSecret(url)) urls.delete(name);
    return urls;
  }

  /**
   * Opens a preview from the Connections screen for an origin's entries: the ones named by key,
   * or every entry that can be linked now when keys is omitted ("Link all"). Entries already
   * linked, that need sign-in at the origin or that Bastion cannot test are not offered.
   */
  async previewOrigin(originId: string, keys?: readonly string[]): Promise<ConnectionPreview> {
    if (originId !== CODEX_ORIGIN_ID) return this.#previewProgram(originId, keys);
    let servers: OriginServer[];
    try {
      servers = await this.#options.bridge.listServers();
    } catch (error) {
      throw new Error(originUnavailableReason(error));
    }
    const { entries } = codexEntries(servers, this.#options.connections.list(), new Map());
    const rejected: ConnectionPreviewRejection[] = [];
    let chosen: OriginEntry[];
    if (keys) {
      chosen = [];
      for (const key of keys) {
        const entry = entries.find((candidate) => candidate.key === key);
        if (!entry) {
          rejected.push({
            name: entryKeyLabel(key),
            reason: "Codex no longer offers it, or it is already linked.",
          });
        } else if (entry.action !== "link") {
          rejected.push({ name: entry.name, reason: entry.reason ?? "It cannot be linked now." });
        } else chosen.push(entry);
      }
    } else {
      chosen = entries.filter((entry) => entry.action === "link");
    }
    const built = await this.buildCodex(
      chosen.map((entry) => ({
        server: entry.server,
        ...(entry.app ? { app: entry.app.id } : {}),
      })),
      { servers },
    );
    if (!built.items.length) {
      const reasons = [...rejected, ...built.rejected];
      throw new Error(
        reasons.length
          ? `Nothing to link: ${reasons.map((item) => `${item.name}: ${item.reason}`).join(" ")}`
          : "Nothing to link: Codex offers no server that can be linked now.",
      );
    }
    return this.show(built.items, [...rejected, ...built.rejected], "screen");
  }

  /**
   * Opens the add dialog prefilled with the address Codex declares for an entry that needs
   * sign-in, so the person can set it up directly in Bastion instead.
   */
  async directFromOrigin(originId: string, key: string): Promise<DirectAddSnapshot> {
    if (originId !== CODEX_ORIGIN_ID) {
      const programs = this.#options.programs;
      if (!programs) throw new Error("Bastion does not know this origin.");
      // The target names the secrets only; the person enters their values in the secure field,
      // and the connection is saved as configured directly in Bastion.
      const { target, headerNames } = await programs.directTarget(originId, key);
      if (targetCarriesSecret(target)) {
        throw new Error("Bastion cannot separate this server's secrets from its definition.");
      }
      return this.#options.connections.direct.start(target, null, {
        confirmLocal: true,
        headerNames,
      });
    }
    // Only an entry Codex lists now, that is not linked nor part of Codex itself, that needs
    // sign-in there and whose address Codex declares.
    let servers: OriginServer[];
    try {
      servers = await this.#options.bridge.listServers();
    } catch (error) {
      throw new Error(originUnavailableReason(error));
    }
    const urls = await this.#declaredUrls(servers);
    const { entries } = codexEntries(servers, this.#options.connections.list(), urls);
    const entry = entries.find((candidate) => candidate.key === key);
    if (!entry) throw new Error("Codex no longer offers this server, or it is already linked.");
    if (entry.action !== "sign-in" || !entry.canSetUpDirectly) {
      throw new Error("Bastion sets up directly only a Codex server that needs sign-in there.");
    }
    const url = urls.get(entry.server);
    if (!url || targetCarriesSecret(url)) {
      throw new Error("Codex declares no address Bastion can use for this server.");
    }
    return this.#options.connections.direct.start(url, null, { confirmLocal: true });
  }

  /**
   * Saves the selected preview items (all when itemIds is omitted). Only the UI calls this, after
   * the person confirms. It returns once every item is stored in the "testing" state; the test
   * reads then run TEST_CONCURRENCY at a time and each lands its own state (see testsSettled).
   */
  async confirm(proposalId: string, itemIds?: readonly string[]): Promise<McpConnection[]> {
    const proposal = this.#proposal;
    if (!proposal || proposal.preview.proposalId !== proposalId) throw new Error(STALE_PREVIEW);
    if (proposal.claimed) throw new Error("This preview is already being saved.");
    if (proposal.preview.phase === "review-commands") throw new Error(REVIEW_FIRST);
    const { items } = proposal.preview;
    const wanted = itemIds ? new Set(itemIds) : null;
    if (wanted && [...wanted].some((id) => !items.some((item) => item.itemId === id))) {
      throw new Error(STALE_PREVIEW);
    }
    const selected = wanted ? items.filter((item) => wanted.has(item.itemId)) : items;
    if (!selected.length) throw new Error("Select at least one connection to save.");
    // Claimed before the first await, so a concurrent confirm is refused. The proposal stays until
    // every connection is stored, so a failed save releases it for a retry (saving is an upsert:
    // items saved before the failure keep their id).
    proposal.claimed = true;
    const saved: McpConnection[] = [];
    try {
      for (const item of selected) {
        const reference = proposal.program?.references.get(item.itemId);
        saved.push(
          reference
            ? await this.#options.connections.addOrigin({
                name: item.name,
                reference,
                tools: item.tools,
                testRead: item.testRead,
                testCandidates: item.testCandidates,
              })
            : await this.#options.connections.add({
                name: item.name,
                server: item.server,
                app: item.app,
                tools: item.tools,
                testRead: item.testRead,
                testCandidates: item.testCandidates,
              }),
        );
      }
    } catch (error) {
      proposal.claimed = false;
      throw error;
    }
    if (this.#proposal === proposal) this.#replace(null);
    else this.#closeTemporary(proposal);
    this.#tests = runLimited(
      saved.map((connection, index) => ({
        key: selected[index]?.server ?? connection.id,
        run: () => this.#options.connections.test(connection.id),
      })),
      TEST_CONCURRENCY,
    );
    return saved;
  }

  /** The test reads started by the last confirm, each settled with its own state. */
  testsSettled(): Promise<McpConnection[]> {
    return this.#tests;
  }

  /**
   * Drops the current preview without saving anything: the one named, or any one when proposalId
   * is omitted. With `source`, only a preview that source opened.
   */
  cancel(proposalId?: string, source?: ProposalSource): void {
    const proposal = this.#proposal;
    if (!proposal || proposal.claimed) return;
    if (proposalId && proposal.preview.proposalId !== proposalId) return;
    if (source && proposal.source !== source) return;
    this.#replace(null);
  }

  /**
   * Step 1 of linking a program origin's entries: the commands and addresses the person reviews.
   * Nothing runs or is contacted here; confirmCommands starts them only after the person agrees.
   */
  async #previewProgram(originId: string, keys?: readonly string[]): Promise<ConnectionPreview> {
    const programs = this.#options.programs;
    if (!programs) throw new Error("Bastion does not know this origin.");
    const read = await programs.read(originId);
    if (read.status !== "ok") throw new Error(read.reason ?? "This origin cannot be read now.");
    const label = read.origin.label;
    const linked = linkedProgramKeys(this.#options.connections.list(), originId);
    const offered = read.entries.filter((entry) => !linked.has(entry.entry.key));
    const rejected: ConnectionPreviewRejection[] = [];
    let chosen: ClassifiedEntry[];
    if (keys) {
      chosen = [];
      for (const key of keys) {
        const entry = offered.find((candidate) => candidate.entry.key === key);
        if (!entry) {
          rejected.push({
            name: "?",
            reason: `${label} no longer declares it, or it is already linked.`,
          });
        } else chosen.push(entry);
      }
    } else {
      // Link all leaves out a plugin turned off at the origin; it can still be linked by itself.
      chosen = offered.filter(
        (entry) => entry.entry.action === "link" && !entry.entry.pluginDisabled,
      );
    }
    const pending: PendingDefinition[] = [];
    for (const entry of chosen) {
      const problem = linkProblem(entry);
      if (problem) {
        rejected.push({ name: entry.entry.name, reason: problem });
        continue;
      }
      const definition = entry.definition as OriginDefinition;
      pending.push({
        entry,
        definition,
        fingerprint: definitionFingerprint(definition),
        display: definitionText(definition),
        stored: definitionDisplay(definition),
      });
    }
    if (!pending.length) {
      throw new Error(
        rejected.length
          ? `Nothing to link: ${rejected.map((item) => `${item.name}: ${item.reason}`).join(" ")}`
          : `Nothing to link: ${label} declares no server Bastion can link now.`,
      );
    }
    return this.#showReview(
      {
        originId,
        label,
        program: read.origin.program,
        source: read.origin.path,
        pending,
        reviewOf: null,
        temporary: [],
        references: new Map(),
      },
      rejected,
    );
  }

  /** A path as the screen shows it: ~/… inside the home folder. */
  #shown(path: string): string {
    return this.#options.programs?.shown(path) ?? path;
  }

  #showReview(program: ProgramProposal, rejected: ConnectionPreviewRejection[]): ConnectionPreview {
    this.#replace({
      preview: {
        proposalId: `proposal_${randomUUID()}`,
        origin: "program",
        via: viaProgram(program.label),
        phase: "review-commands",
        commands: program.pending.map((pending) => {
          const cwd = definitionReview(pending.definition);
          const entry = pending.entry.entry;
          return {
            name: entry.name,
            transport: pending.definition.transport,
            command: pending.display,
            source: this.#shown(pending.entry.source ?? program.source),
            scope: entry.plugin ? null : (entry.scope ?? null),
            ...(cwd ? { cwd: this.#shown(cwd) } : {}),
            ...(entry.plugin ? { plugin: entry.plugin } : {}),
          };
        }),
        ...(program.reviewOf ? { reviewOf: program.reviewOf } : {}),
        items: [],
        rejected,
      },
      source: "screen",
      claimed: false,
      program,
    });
    return this.current() as ConnectionPreview;
  }

  /**
   * Review of a linked program entry whose command or address changed at its origin: the person
   * sees the new definition; confirmCommands keeps it and tests the connection again.
   */
  async reviewOrigin(connectionId: string): Promise<ConnectionPreview> {
    const connection = this.#options.connections.get(connectionId);
    if (connection?.reference.kind !== "origin-definition") {
      throw new Error("Only a connection linked from another program is reviewed here.");
    }
    const programs = this.#options.programs;
    if (!programs) throw new Error("Bastion does not know this origin.");
    const reference = connection.reference;
    const { read, entry } = await programs.entry(
      reference.originId,
      programEntryKey(reference.scope ?? null, reference.server),
    );
    if (!entry) throw new Error(`${read.origin.label} no longer declares ${reference.server}.`);
    const problem = linkProblem(entry);
    if (problem) throw new Error(problem);
    const definition = entry.definition as OriginDefinition;
    return this.#showReview(
      {
        originId: reference.originId,
        label: read.origin.label,
        program: read.origin.program,
        source: read.origin.path,
        pending: [
          {
            entry,
            definition,
            fingerprint: definitionFingerprint(definition),
            display: definitionText(definition),
            stored: definitionDisplay(definition),
          },
        ],
        reviewOf: connectionId,
        temporary: [],
        references: new Map(),
      },
      [],
    );
  }

  /**
   * Step 2, after the person reviewed every command and address: Bastion reads the origin again
   * (anything changed since the review is left out), starts each one under a temporary id to list
   * its tools and picks a test read, then shows the preview to save. A Review saves the reviewed
   * definition and retests the connection instead (returns null).
   */
  async confirmCommands(proposalId: string): Promise<ConnectionPreview | null> {
    const proposal = this.#proposal;
    if (!proposal || proposal.preview.proposalId !== proposalId) throw new Error(STALE_PREVIEW);
    const program = proposal.program;
    if (!program || proposal.preview.phase !== "review-commands") {
      throw new Error("This preview has no commands to review.");
    }
    if (program.starting) throw new Error("Bastion is already starting these commands.");
    const programs = this.#options.programs;
    const pool = this.#options.connections.pool;
    if (!programs || !pool) throw new Error("This build of Bastion cannot run these commands.");
    program.starting = true;
    try {
      return await this.#startCommands(proposal, program);
    } finally {
      // Released whatever happens (a failed read or save leaves the review to retry or cancel).
      program.starting = false;
    }
  }

  async #startCommands(
    proposal: Proposal,
    program: ProgramProposal,
  ): Promise<ConnectionPreview | null> {
    const programs = this.#options.programs as ProgramOrigins;
    const pool = this.#options.connections.pool as NonNullable<ConnectionsService["pool"]>;
    const rejected = [...proposal.preview.rejected];
    const current: PendingDefinition[] = [];
    const read = await programs.read(program.originId, { probe: "none" });
    if (read.status !== "ok") throw new Error(read.reason ?? "This origin cannot be read now.");
    for (const pending of program.pending) {
      const now = read.entries.find((entry) => entry.entry.key === pending.entry.entry.key);
      if (!now?.definition || definitionFingerprint(now.definition) !== pending.fingerprint) {
        rejected.push({
          name: pending.entry.entry.name,
          reason: `${program.label} changed it after you reviewed it. Link it again to review the new command.`,
        });
      } else current.push(pending);
    }
    if (this.#proposal !== proposal) throw new Error(STALE_PREVIEW);
    if (program.reviewOf) {
      const pending = current[0];
      if (!pending) {
        this.#replace(null);
        throw new Error(rejected.map((item) => item.reason).join(" "));
      }
      const id = program.reviewOf;
      await this.#options.connections.reviewedOrigin(id, {
        display: pending.stored,
        fingerprint: pending.fingerprint,
      });
      if (this.#proposal === proposal) this.#replace(null);
      this.#tests = this.#options.connections.test(id).then((connection) => [connection]);
      return null;
    }
    const items: ConnectionPreviewItem[] = [];
    for (const pending of current) {
      if (this.#proposal !== proposal) break;
      const entry = pending.entry.entry;
      const label = originConnectionLabel(
        { server: entry.server, program: program.program },
        program.label,
      );
      const temporary = `review_${randomUUID()}`;
      program.temporary.push(temporary);
      let tools: OriginTool[];
      try {
        // No vault value: a linked entry runs with its plain values only.
        tools = (
          await pool.listTools(temporary, definitionTarget(pending.definition), { secret: null })
        ).tools;
      } catch (error) {
        rejected.push({
          name: entry.name,
          reason: classifyDirectError(error, label).reason ?? "It could not start.",
        });
        continue;
      }
      const picked = pickTestCandidates(tools);
      if (!picked.length) {
        rejected.push({
          name: entry.name,
          reason:
            'Bastion can\'t pick a safe test read for it (no read-only tool that needs no input). Use "Set up directly" to add it with a test read you choose.',
        });
        continue;
      }
      const risk = itemRisk({ name: entry.server, title: null }, null);
      const itemId = `item_${randomUUID()}`;
      const writeTools = tools
        .filter((tool) => tool.writes || hasWriteName(tool.name))
        .map((tool) => redactText(tool.name));
      items.push({
        itemId,
        name: entry.name,
        server: entry.server,
        app: null,
        tools: redactSecrets(tools.map(toConnectionTool)),
        testRead: picked[0] ?? null,
        testCandidates: picked,
        testReadSource: "bastion",
        needsSignIn: false,
        originLabel: program.label,
        ...(entry.plugin ? { plugin: entry.plugin } : {}),
        defaultSelected: risk === null && !entry.pluginDisabled,
        ...(risk ? { risk } : {}),
        ...(writeTools.length ? { writeTools } : {}),
      });
      program.references.set(itemId, {
        kind: "origin-definition",
        originId: program.originId,
        program: program.program,
        source: program.source,
        ...(entry.scope ? { scope: entry.scope } : {}),
        ...(entry.plugin ? { plugin: entry.plugin } : {}),
        server: entry.server,
        transport: pending.definition.transport,
        display: pending.stored,
        fingerprint: pending.fingerprint,
      });
    }
    // Cancelled while the commands started: #replace already stopped them.
    if (this.#proposal !== proposal) throw new Error(STALE_PREVIEW);
    if (!items.length) {
      this.#replace(null);
      throw new Error(
        `Nothing to link: ${rejected.map((item) => `${item.name}: ${item.reason}`).join(" ")}`,
      );
    }
    proposal.preview = {
      ...proposal.preview,
      phase: "ready",
      commands: undefined,
      items,
      rejected: rejected.map((item) => ({
        name: item.name.slice(0, 120),
        reason: item.reason.slice(0, 500),
      })),
    };
    delete proposal.preview.commands;
    this.#emit();
    return this.current();
  }

  #emit(): void {
    const preview = this.current();
    for (const listener of this.#listeners) listener(preview);
  }
}

function viaProgram(label: string): string {
  return `Through origin: ${label}'s configuration (Bastion runs the command or contacts the address it declares, re-read at every use)`;
}

/** The keys of a program origin's entries that are already linked. */
function linkedProgramKeys(connections: readonly McpConnection[], originId: string): Set<string> {
  const keys = new Set<string>();
  for (const connection of connections) {
    const reference = connection.reference;
    if (reference.kind !== "origin-definition" || reference.originId !== originId) continue;
    keys.add(programEntryKey(reference.scope ?? null, reference.server));
  }
  return keys;
}

/** Why a program entry cannot be linked by reference, or null when it can. */
function linkProblem(entry: ClassifiedEntry): string | null {
  if (!entry.definition) return entry.entry.reason ?? "Bastion cannot link it.";
  if (entry.entry.action !== "link") {
    return entry.entry.reason ?? "Bastion cannot link it: set it up directly.";
  }
  // The stored reference names the entry as the file does: a name that looks like a secret is
  // never stored, so it is not linked by reference.
  if (programEntryKey(entry.entry.scope ?? null, entry.entry.server) !== entry.entry.key) {
    return "Its name looks like a secret, so Bastion does not keep a link to it.";
  }
  return null;
}

function originUnavailableReason(error: unknown): string {
  if (error instanceof OriginUnavailableError && error.outcome.reason) return error.outcome.reason;
  return `Codex could not be reached: ${redactError(error)}`;
}

/** Entry keys are opaque to the renderer: the server and, for a bundle server, the app id. */
export function entryKey(server: string, app: ConnectionAppScope | null): string {
  return JSON.stringify(app ? [server, app.id] : [server]);
}

function parseEntryKey(key: string): { server: string; appId: string | null } | null {
  try {
    const value: unknown = JSON.parse(key);
    if (!Array.isArray(value) || typeof value[0] !== "string") return null;
    return { server: value[0], appId: typeof value[1] === "string" ? value[1] : null };
  } catch {
    return null;
  }
}

function entryKeyLabel(key: string): string {
  const parsed = parseEntryKey(key);
  if (!parsed) return "?";
  return redactText(parsed.appId ? `${parsed.server} · ${parsed.appId}` : parsed.server);
}

/** A Codex plugin id ("github@openai-curated") as a label: its name before the marketplace. */
export function codexPlugin(pluginId: string | null): OriginPlugin | null {
  const id = pluginId?.trim();
  if (!id) return null;
  const name = id.split("@")[0]?.trim() || id;
  return { id, name };
}

function isLinked(
  connections: readonly McpConnection[],
  server: string,
  app: ConnectionAppScope | null,
): boolean {
  return connections.some(
    (connection) =>
      connection.origin === "codex" &&
      connection.reference.kind === "origin-app-server" &&
      connection.reference.server === server &&
      (connection.reference.app?.id ?? null) === (app?.id ?? null),
  );
}

/**
 * What Codex offers, one entry per server and one per app of a server that bundles apps. Codex's
 * own runtime servers are never listed; already linked entries are counted, not offered again.
 */
export function codexEntries(
  servers: readonly OriginServer[],
  connections: readonly McpConnection[],
  urls: ReadonlyMap<string, string>,
): { entries: OriginEntry[]; linked: number; plugins: Record<string, OriginPlugin> } {
  const entries: OriginEntry[] = [];
  const plugins: Record<string, OriginPlugin> = {};
  let linked = 0;
  for (const server of servers) {
    if (isCodexInternalServer(server)) continue;
    const plugin = codexPlugin(server.pluginId);
    if (plugin) plugins[server.name] = plugin;
    const scopes: Array<ConnectionAppScope | null> = isAggregator(server)
      ? server.apps.map((app) => ({ id: app.id, name: app.name }))
      : [null];
    for (const app of scopes) {
      if (isLinked(connections, server.name, app)) {
        linked += 1;
        continue;
      }
      entries.push(codexEntry(server, app, plugin, urls));
    }
  }
  return { entries, linked, plugins };
}

function codexEntry(
  server: OriginServer,
  app: ConnectionAppScope | null,
  plugin: OriginPlugin | null,
  urls: ReadonlyMap<string, string>,
): OriginEntry {
  const tools = scopedTools(server.tools, app);
  const risk = itemRisk(server, app);
  let action: OriginEntry["action"] = "link";
  let reason: string | null = null;
  if (server.needsSignIn) {
    action = "sign-in";
    reason = plugin
      ? `It comes with the ${redactText(plugin.name)} plugin of Codex, which reports it needs sign-in. Sign in at Codex (open the plugin there and sign in), then link it here.${urls.has(server.name) ? ' Or use "Set up directly" with the address Codex declares.' : " Codex declares no address Bastion could use to set it up directly."}`
      : `Codex reports it needs sign-in. Sign in at Codex (for example \`codex mcp login ${redactText(server.name)}\`), then link it here.`;
  } else if (server.toolsError) {
    action = "explain";
    reason = `Codex could not list its tools: ${server.toolsError}`;
  } else if (!pickTestCandidates(tools).length) {
    action = "explain";
    reason =
      "Bastion can't pick a safe test read for it (no read-only tool that needs no input). Use Configure to ask the assistant to choose one.";
  }
  return {
    key: entryKey(server.name, app),
    ...redactSecrets({
      name: (app?.name ?? server.title ?? server.name).slice(0, 120),
      server: server.name,
    }),
    app: app ? { id: app.id, name: redactText(app.name) } : null,
    plugin: plugin ? { id: plugin.id, name: redactText(plugin.name) } : null,
    action,
    reason,
    canSetUpDirectly: action === "sign-in" && urls.has(server.name),
    ...(risk ? { risk } : {}),
    tools: tools.length,
  };
}

/** Lists server names for an error text, masked. */
export function listNames(servers: OriginServer[]): string {
  return servers.length
    ? servers.map((server) => redactText(server.name)).join(", ")
    : "no servers";
}

function appNames(server: OriginServer): string {
  return (
    server.apps
      .map((app) => redactText(app.id === app.name ? app.id : `${app.name} (${app.id})`))
      .join(", ") || "none"
  );
}

function mask(value: string): string {
  return redactText(value);
}
type BuiltItem = { item: ConnectionPreviewItem; note?: string } | { error: string };

/**
 * Checks one proposed connection against what Codex lists: the server (and app) exists, a bundle
 * server is scoped to one app, the test tool is in scope and read-only, and its arguments match
 * its schema without credential-looking values. A batch item may leave out the test tool.
 */
function buildItem(
  args: Record<string, unknown>,
  servers: OriginServer[],
  requireTestTool: boolean,
): BuiltItem {
  const serverName = typeof args.server === "string" ? args.server.trim() : "";
  const testTool = typeof args.testTool === "string" ? args.testTool.trim() : "";
  const appQuery = typeof args.app === "string" ? args.app.trim() : "";
  // Error texts are Bastion's own wording; only the values they quote (from the model or the
  // server) are masked, so words such as "credentials" in the wording stay readable.
  const internal = servers.find(
    (candidate) => candidate.name === serverName && isCodexInternalServer(candidate),
  );
  if (internal) return { error: `${internalServerError(internal)} Nothing was saved.` };
  const offered = servers.filter((candidate) => !isCodexInternalServer(candidate));
  const server = offered.find((candidate) => candidate.name === serverName);
  if (!server) {
    return {
      error: `Codex has no MCP server named "${mask(serverName)}". Codex App Server lists: ${listNames(offered)}. Nothing was saved.`,
    };
  }
  const serverLabel = mask(server.name);
  const app = appQuery ? findApp(server, appQuery) : null;
  if (appQuery && !app) {
    return {
      error: `${serverLabel} has no app "${mask(appQuery)}". Its apps: ${appNames(server)}.`,
    };
  }
  if (!app && isAggregator(server)) {
    return {
      error: `${serverLabel} bundles apps. Pass app with the one the user asked for, so the connection covers only that app's tools. Its apps: ${appNames(server)}.`,
    };
  }
  const tools = scopedTools(server.tools, app);
  const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
  const scope = app ? `${serverLabel} (${mask(app.name)})` : serverLabel;
  const picked = pickTestCandidates(tools);
  let chosen: ConnectionTestRead | null = null;
  let note: string | undefined;
  if (testTool) {
    const testArguments = isRecord(args.testArguments) ? args.testArguments : {};
    // A credential in the arguments is always refused: it must never reach the preview or disk.
    const credential = findCredentialArgument(testArguments);
    if (credential) {
      return {
        error: `The test argument "${mask(credential)}" looks like a credential. Bastion never stores credentials: Codex keeps the sign-in. Propose the test read again without credential arguments.`,
      };
    }
    const problem = testReadProblem(tools, testTool, testArguments, scope, serverLabel);
    if (!problem) {
      // Test arguments are functional values (ids, queries, limits): kept verbatim, never masked.
      chosen = { tool: testTool, arguments: structuredClone(testArguments) };
    } else if (picked[0]) {
      note = `Bastion will pick ${mask(picked[0].tool)} instead because ${problem.reason}.`;
    } else {
      return { error: problem.error };
    }
  } else if (requireTestTool && !picked.length) {
    return {
      error: `${scope} has no read-only tool that needs no input, so Bastion cannot pick a test read. Pass testTool with testArguments built from its inputSchema. Its tools: ${tools.map((candidate) => mask(candidate.name)).join(", ") || "none"}.`,
    };
  }
  const testCandidates = [
    ...(chosen ? [chosen] : []),
    ...picked.filter((candidate) => candidate.tool !== chosen?.tool),
  ].slice(0, MAX_TEST_CANDIDATES);
  const testRead = testCandidates[0] ?? null;
  const risk = itemRisk(server, app);
  const plugin = codexPlugin(server.pluginId);
  // The app scope is an identifier Bastion matches on, so it is not pattern-masked.
  return {
    item: {
      itemId: `item_${randomUUID()}`,
      ...redactSecrets({
        name: (name ?? app?.name ?? server.title ?? server.name).slice(0, 120),
        server: server.name,
        tools: tools.map(toConnectionTool),
      }),
      app: app ? { id: app.id, name: redactText(app.name) } : null,
      testRead,
      testCandidates,
      testReadSource: chosen ? "assistant" : testRead ? "bastion" : null,
      needsSignIn: server.needsSignIn,
      originLabel: CODEX_ORIGIN_LABEL,
      ...(plugin ? { plugin: { id: plugin.id, name: redactText(plugin.name) } } : {}),
      defaultSelected: risk === null,
      ...(risk ? { risk } : {}),
    },
    ...(note ? { note } : {}),
  };
}

/**
 * Why the assistant's test read cannot be used, or null when it can: the tool must be in scope,
 * never write (by annotation or by name) and get arguments that satisfy its schema, including
 * anyOf/oneOf groups. `error` is the full message when Bastion has nothing to pick instead;
 * `reason` completes "Bastion will pick … instead because …".
 */
function testReadProblem(
  tools: readonly OriginTool[],
  testTool: string,
  testArguments: Record<string, unknown>,
  scope: string,
  serverLabel: string,
): { error: string; reason: string } | null {
  const tool = tools.find((candidate) => candidate.name === testTool);
  if (!tool) {
    return {
      error: `${scope} has no tool named "${mask(testTool)}". Its tools: ${tools.map((candidate) => mask(candidate.name)).join(", ") || "none"}.`,
      reason: `${scope} has no tool named "${mask(testTool)}"`,
    };
  }
  if (tool.writes) {
    return {
      error: `${mask(testTool)} is marked by ${serverLabel} as a tool that changes or deletes data. Choose a read-only tool (one that lists, gets, reads or searches) for the test read.`,
      reason: `${mask(testTool)} is marked as a tool that changes or deletes data`,
    };
  }
  if (hasWriteName(testTool)) {
    return {
      error: `${mask(testTool)} looks by its name like a tool that changes data. Choose a read-only tool (one that lists, gets, reads or searches) for the test read.`,
      reason: `${mask(testTool)} looks by its name like a tool that changes data`,
    };
  }
  const check = checkArguments(tool.inputSchema, testArguments);
  if (check.missing.length || check.unknown.length || check.alternatives.length) {
    const problems = [
      check.missing.length ? `missing required ${mask(check.missing.join(", "))}` : "",
      check.unknown.length ? `unknown ${mask(check.unknown.join(", "))}` : "",
      ...check.alternatives.map((keys) => `needs one of ${mask(keys.join(", "))}`),
    ].filter(Boolean);
    const mismatch = `the test arguments don't match ${mask(testTool)}'s inputSchema: ${problems.join("; ")}`;
    return {
      error: `The test arguments don't match ${mask(testTool)}'s inputSchema: ${problems.join("; ")}. Its properties: ${mask(check.expected.join(", ")) || "none"}. Propose again with corrected testArguments.`,
      reason: mismatch,
    };
  }
  return null;
}

export function internalServerError(server: OriginServer): string {
  return `${redactText(server.name)} is part of Codex itself: it runs code or controls this computer, so Bastion does not offer it as a connection.`;
}

/**
 * Keywords that make a preview item risky, so the batch preview leaves it unchecked (the user can
 * still check it). Each keyword matches whole words of the server name, title, app id and app
 * name (case-insensitive; snake_case, kebab-case and camelCase split into words), alone or with a
 * plural "s"; a keyword with a space matches consecutive words. The first group that matches
 * gives the reason shown next to the item.
 */
export const RISK_KEYWORDS: ReadonlyArray<{ reason: string; keywords: readonly string[] }> = [
  {
    reason: "Payments or finance",
    keywords: [
      "pay",
      "payment",
      "picpay",
      "paypal",
      "stripe",
      "pix",
      "bank",
      "banking",
      "invest",
      "investment",
      "wallet",
      "card",
      "finance",
      "booking",
      "crypto",
      "broker",
    ],
  },
  {
    reason: "Runs code or controls the device",
    keywords: ["repl", "shell", "terminal", "computer use", "browser use", "remote control"],
  },
  {
    reason: "Changes safety settings",
    keywords: ["safety settings", "parental", "parental controls"],
  },
];

function words(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function hasKeyword(tokens: readonly string[], keyword: string): boolean {
  const parts = keyword.split(" ");
  const last = parts.length - 1;
  for (let start = 0; start + last < tokens.length; start += 1) {
    const match = parts.every((part, index) => {
      const token = tokens[start + index];
      return token === part || (index === last && token === `${part}s`);
    });
    if (match) return true;
  }
  return false;
}

/** Why a preview item is risky (see RISK_KEYWORDS), or null. */
export function itemRisk(
  server: Pick<OriginServer, "name" | "title">,
  app: ConnectionAppScope | null,
): string | null {
  // Each source is split on its own, so a phrase never spans two of them.
  const sources = (app ? [app.id, app.name] : [server.name, server.title ?? ""]).map(words);
  for (const group of RISK_KEYWORDS) {
    if (group.keywords.some((keyword) => sources.some((tokens) => hasKeyword(tokens, keyword)))) {
      return group.reason;
    }
  }
  return null;
}

function itemLabel(args: Record<string, unknown>): string {
  const server = typeof args.server === "string" && args.server.trim() ? args.server.trim() : "?";
  const app = typeof args.app === "string" && args.app.trim() ? ` · ${args.app.trim()}` : "";
  const name = typeof args.name === "string" && args.name.trim() ? `${args.name.trim()} ` : "";
  return redactText(name ? `${name}(${server}${app})` : `${server}${app}`);
}

/**
 * Runs tasks at most `limit` at a time; a failed task never stops the others. Tasks that share a
 * key (a server) run one after another in one slot, so a slot never idles waiting on a server
 * that another slot is testing (ConnectionsService runs one test read per server at a time).
 */
async function runLimited<T>(
  tasks: Array<{ key: string; run: () => Promise<T> }>,
  limit: number,
): Promise<T[]> {
  const results: T[] = [];
  const groups = new Map<string, number[]>();
  tasks.forEach((task, index) => {
    const group = groups.get(task.key);
    if (group) group.push(index);
    else groups.set(task.key, [index]);
  });
  const queue = [...groups.values()];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length) {
      for (const index of queue[next++] ?? []) {
        try {
          results[index] = await tasks[index].run();
        } catch (error) {
          console.warn(`Bastion connection test failed: ${redactError(error)}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
  return results.filter((result) => result !== undefined);
}
