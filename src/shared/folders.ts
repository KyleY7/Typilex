export interface FolderRoot {
  id: string;
  name: string;
  path: string;
}

export interface FolderReference {
  rootId: string;
  segments: string[];
}

export type FolderFilter = { mode: 'normal' | 'all' } | { mode: 'glob'; pattern: string };
export interface FolderReadRequest extends FolderReference {
  filter: FolderFilter;
}

export interface FolderEntry {
  name: string;
  segments: string[];
  kind: 'file' | 'directory' | 'other';
  hidden: boolean;
  accessible: boolean;
  link: boolean;
}

export interface FolderListing {
  entries: FolderEntry[];
  truncated: boolean;
}

export const folderChannels = {
  open: 'folders:open',
  read: 'folders:read',
  openDocument: 'folders:openDocument',
} as const;
