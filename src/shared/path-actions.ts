import type { DocumentMetadata } from './contracts';
import type { FolderReference, FolderRoot } from './folders';

export type PathTarget = { entry: FolderReference } | { documentId: string };
export type PathAction =
  'newFile' | 'newFolder' | 'rename' | 'move' | 'trash' | 'reveal' | 'copyPath';
export interface PathCommand {
  target: PathTarget;
  action: PathAction;
  name?: string;
}
export interface PathPrompt {
  target: PathTarget;
  action: 'newFile' | 'newFolder' | 'rename';
  initial: string;
}
export interface PathNotice {
  updates: { metadata: DocumentMetadata; removed: boolean }[];
  root?: FolderRoot | null;
  refresh: boolean;
  warning?: string;
}
export interface PathResult {
  created?: import('./contracts').OpenedDocument;
  warning?: string;
}
export const pathChannels = {
  menu: 'paths:menu',
  perform: 'paths:perform',
  changed: 'paths:changed',
} as const;
