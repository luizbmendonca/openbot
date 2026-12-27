/** Notes and files the person adds to an agent's (or a standalone thread's) context. */

export const MEGABYTE = 1024 * 1024;

export const CONTEXT_LIMITS = {
  notes: 20,
  noteTitle: 80,
  noteText: 2_000,
  /** Titles and texts of every note, in characters. */
  notesTotal: 8_000,
  files: 20,
  fileBytes: 25 * MEGABYTE,
  filesTotalBytes: 100 * MEGABYTE,
  fileDescription: 200,
} as const;

export interface ContextNote {
  id: string;
  /** May be empty. */
  title: string;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContextFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  /** May be empty. */
  description: string;
  createdAt: string;
  updatedAt: string;
  /** Bastion's copy is gone or was changed outside Bastion. Computed, never stored. */
  missing?: true;
}

export interface ContextNoteInput {
  title: string;
  text: string;
}

/** What a conversation follows: its own context, or the one of the agent it follows. */
export interface AgentContextBoard {
  conversationId: string;
  /** The agent, or the standalone thread, the notes and files belong to. */
  ownerId: string;
  notes: ContextNote[];
  files: ContextFile[];
}

export interface AgentContextDesktopApi {
  get: (conversationId: string) => Promise<AgentContextBoard>;
  addNote: (ownerId: string, note: ContextNoteInput) => Promise<void>;
  updateNote: (ownerId: string, noteId: string, note: ContextNoteInput) => Promise<void>;
  /** Removes a note or a file. */
  remove: (ownerId: string, itemId: string) => Promise<void>;
}

/** The characters a note counts towards the total. */
export function noteLength(note: ContextNoteInput): number {
  return note.title.length + note.text.length;
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}
