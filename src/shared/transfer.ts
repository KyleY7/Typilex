import type { OpenedDocument } from './contracts';
import type { EditorSnapshot } from './recovery';

export interface TransferRequest {
  snapshot: EditorSnapshot;
  dirty: boolean;
  recovered: boolean;
  missing: boolean;
  requiresExplicitSave: boolean;
  savedRevision: number;
  external?: { version: string | null; deferred: boolean };
}
export interface IncomingTab extends TransferRequest {
  document: OpenedDocument;
  token: string;
}
export interface TransferAck {
  token: string;
  snapshot: EditorSnapshot;
  dirty: boolean;
}
