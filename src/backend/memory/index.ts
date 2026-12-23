/**
 * Agent memory: a per-agent, append-only record of the conversation (the "registro") that can be
 * searched, opened and listed by period.
 *
 * Importing this file loads node:sqlite, which the bun pinned by this repository cannot load: no
 * file reached by a bun-run script may import it. `./events`, `./clock` and `./history-import` are
 * pure and can be imported on their own.
 */
export * from "./clock";
export * from "./events";
export * from "./history-import";
export * from "./profile";
export {
  MEMORY_INDEXED_CHARS,
  MEMORY_NEIGHBOUR_EXCERPT_CHARS,
  MEMORY_OPEN_CHARS,
  MEMORY_OPEN_NEIGHBOURS,
  MEMORY_OPEN_NEIGHBOURS_MAX,
  MEMORY_QUERY_CHARS,
  MEMORY_QUERY_TERMS,
  MEMORY_SEARCH_EXCERPT_CHARS,
  MEMORY_SEARCH_LIMIT,
  MEMORY_SEARCH_LIMIT_MAX,
  MEMORY_TIMELINE_EXCERPT_CHARS,
  MEMORY_TIMELINE_LIMIT,
  MEMORY_TIMELINE_LIMIT_MAX,
  type MemoryAppendResult,
  type MemoryEventFilter,
  type MemoryOpened,
  type MemoryOpenRequest,
  type MemoryPeriod,
  type MemoryRemoval,
  type MemorySearchQuery,
  type MemorySearchResult,
  MemoryStore,
  type MemorySummary,
  type MemoryTimelinePage,
  type MemoryTimelineQuery,
  type MemoryUnavailableCode,
  MemoryUnavailableError,
  type Registro,
  registroPath,
} from "./registro";
