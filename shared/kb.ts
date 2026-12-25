import { z } from 'zod';

import type { KbFileKind } from './kb-file-types.js';

export interface KbView {
  id: string;
  label: string;
  // Owning team. Persisted per KB; a legacy KB with no stored team reads as the
  // default team. The sidebar filters KBs to the current working team by this.
  teamId: string;
}

export const KbCreateRequest = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1),
  path: z.string().trim().min(1),
  teamId: z.string().trim().min(1),
});

export type KbCreateRequest = z.infer<typeof KbCreateRequest>;

export const KbRenameRequest = z.object({
  label: z.string().trim().min(1),
});

export type KbRenameRequest = z.infer<typeof KbRenameRequest>;

// Create a new subdirectory under `parent` (an absolute path inside the browse
// root; omit to target the home root). `name` is a single path segment.
export const KbMkdirRequest = z.object({
  parent: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1),
});

export type KbMkdirRequest = z.infer<typeof KbMkdirRequest>;

export interface KbTreeNode {
  name: string;
  path: string; // repo-relative POSIX
  type: 'dir' | 'file';
  // Last modification, ISO 8601 UTC. Paged directory entries omit directory mtimes.
  mtime?: string;
  title?: string; // written in the document, or in the folder's own page
  page?: string; // path of a folder's README, the page the folder opens
  date?: string; // the date in its name, YYYY-MM-DD or YYYY-MM
  agents?: true; // an agent's own folder, or the folder that holds them
  other?: true; // neither a document nor a folder holding one
  children?: KbTreeNode[];
}

// A document with the folders above it, outermost first.
export interface KbDocument extends KbTreeNode {
  trail: KbTreeNode[];
}

export interface RecentDocuments {
  documents: KbDocument[]; // newest first
}

export interface KbRecent extends RecentDocuments {
  kb: KbView;
}

// One folder of documents: in a Knowledge base, or in an agent's home.
export interface DocumentFolderPage {
  path: string; // root-relative POSIX; empty string is the root
  page?: string; // the folder's own page, left out of `entries`
  byDate?: true; // mostly dated documents, newest first
  entries: KbTreeNode[]; // immediate children only
  nextCursor?: string;
}

export interface KbDirectoryPage extends DocumentFolderPage {
  kb: KbView;
}

export interface DocumentSearch {
  query: string;
  // Documents by title, name or path, then other files by name or path. Searched in their text, each with the words around it.
  matches: Array<KbTreeNode & Partial<KbDocument> & { snippet?: string }>;
  scanned: number;
  truncated: boolean;
}

export interface KbSearchResult extends DocumentSearch {
  kb: KbView;
}

export interface KbFile {
  kbId: string;
  path: string; // repo-relative POSIX
  name: string;
  kind: KbFileKind;
  size: number;
  mtime?: string; // last modification, ISO 8601 UTC
  title?: string;
  trail?: KbTreeNode[]; // the folders above it, outermost first
  language?: string; // syntax-highlight hint for `code`
  content?: string; // utf8 text for text-ish kinds within the inline cap
  truncated?: boolean; // text exceeded the inline cap — use the raw route instead
}

// The same payload for a file in an agent's home; the route says whose it is.
export type AgentHomeFile = Omit<KbFile, 'kbId'>;
