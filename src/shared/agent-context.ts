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
  /** Waiting for the person's answer, per conversation. */
  pendingSuggestions: 5,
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

/** A note an agent suggested. It is not a note until the person accepts it. */
export interface ContextSuggestion {
  id: string;
  /** Where it was suggested, and where its card is. */
  conversationId: string;
  /** Whose note it becomes; fixed when it was suggested. */
  ownerId: string;
  ownerName: string;
  /** May be empty. */
  title: string;
  text: string;
  createdAt: string;
}

/** Each file is judged on its own: the good ones enter. */
export interface AddContextFilesResult {
  added: ContextFile[];
  /** `reason` is a whole sentence, with the file's name. */
  refused: { name: string; reason: string }[];
}

/** What a conversation follows: its own context, or the one of the agent it follows. */
export interface AgentContextBoard {
  conversationId: string;
  /** The agent, or the standalone thread, the notes and files belong to. */
  ownerId: string;
  notes: ContextNote[];
  files: ContextFile[];
  /** The conversation's own, also when it follows an agent. */
  suggestions: ContextSuggestion[];
}

export interface AgentContextDesktopApi {
  get: (conversationId: string) => Promise<AgentContextBoard>;
  addNote: (ownerId: string, note: ContextNoteInput) => Promise<void>;
  updateNote: (ownerId: string, noteId: string, note: ContextNoteInput) => Promise<void>;
  /** The person picks files in a dialog. */
  chooseFiles: (ownerId: string) => Promise<AddContextFilesResult>;
  /** Files dropped on the Context tab. */
  addFiles: (ownerId: string, files: File[]) => Promise<AddContextFilesResult>;
  describeFile: (ownerId: string, fileId: string, description: string) => Promise<void>;
  /** Opens Bastion's copy in its app. */
  openFile: (ownerId: string, fileId: string) => Promise<void>;
  /** Removes a note or a file. */
  remove: (ownerId: string, itemId: string) => Promise<void>;
  /** Saves a suggestion as a note, with the title and text the person left. */
  acceptSuggestion: (suggestionId: string, note: ContextNoteInput) => Promise<void>;
  dismissSuggestion: (suggestionId: string) => Promise<void>;
}

/** The characters a note counts towards the total. */
export function noteLength(note: ContextNoteInput): number {
  return note.title.length + note.text.length;
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

/** Rounded up to a tenth, so a file just over a limit never reads as within it. */
export function formatMegabytes(bytes: number): string {
  return `${formatCount(Math.ceil((bytes / MEGABYTE) * 10) / 10)} MB`;
}
