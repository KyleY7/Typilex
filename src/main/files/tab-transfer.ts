import { tr } from '../../shared/i18n';
import { createHash, randomUUID } from 'node:crypto';
import { DocumentError } from '../../shared/contracts';
import type { TransferRequest, IncomingTab, TransferAck } from '../../shared/transfer';
import type { EditorSnapshot } from '../../shared/recovery';
import { validateSnapshot, type RecoveryStore } from './recovery';
import type { FileService } from './file-service';

export interface WindowTarget {
  id: number;
  show(): void;
  destroy(): void;
}
interface Pending {
  incoming: IncomingTab;
  digest: string;
  source: number;
  target: WindowTarget;
  timer: ReturnType<typeof setTimeout>;
  reservation: Awaited<ReturnType<FileService['reserveTransfer']>>;
  resolve: () => void;
  reject: (error: Error) => void;
}

function digest(snapshot: EditorSnapshot) {
  // Ignore property insertion order across structured clone and the CM JSON round trip.
  return createHash('sha256')
    .update(
      JSON.stringify(snapshot, (_key, value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        );
      }),
    )
    .digest('hex');
}
function invalid(): never {
  throw new DocumentError('INVALID_TRANSFER', tr('移窗请求无效或已过期。'));
}

export class TabTransfer {
  private readonly moving = new Set<string>();
  private readonly pending = new Map<number, Pending>();
  constructor(
    private files: FileService,
    private drafts: RecoveryStore,
    private launch: (bind: (target: WindowTarget) => void) => Promise<void>,
    private moved: (source: number, target: number, doc: IncomingTab['document']) => void,
  ) {}

  async detach(request: TransferRequest, source: number) {
    const id = request?.snapshot?.id;
    if (!id || this.moving.has(id)) invalid();
    this.moving.add(id);
    try {
      return await this.begin(request, source);
    } finally {
      this.moving.delete(id);
    }
  }
  private async begin(request: TransferRequest, source: number) {
    if (!request || typeof request !== 'object') invalid();
    const { snapshot, dirty, missing, recovered, requiresExplicitSave, savedRevision, external } =
      request;
    validateSnapshot(snapshot);
    if (
      ![dirty, missing, recovered, requiresExplicitSave].every((v) => typeof v === 'boolean') ||
      !Number.isSafeInteger(savedRevision) ||
      savedRevision < -1 ||
      savedRevision > snapshot.revision ||
      (external &&
        (typeof external.deferred !== 'boolean' ||
          (external.version !== null && typeof external.version !== 'string')))
    )
      invalid();
    const grant = this.files.grant(snapshot.id, source);
    if (grant.ownershipEpoch !== snapshot.ownershipEpoch) invalid();
    if (dirty) await this.drafts.persist(snapshot, source);
    else if (!(await this.drafts.clear(snapshot, source))) invalid();
    const reservation = await this.files.reserveTransfer(snapshot, source);
    try {
      const incoming: IncomingTab = {
        snapshot,
        dirty,
        missing,
        recovered,
        requiresExplicitSave,
        savedRevision,
        external,
        token: randomUUID(),
        document: reservation.document,
      };
      const hash = digest(snapshot);
      await new Promise<void>((resolve, reject) => {
        let bound: number | undefined;
        void this.launch((target) => {
          bound = target.id;
          const timer = setTimeout(() => this.cancel(target.id), 15000);
          this.pending.set(target.id, {
            target,
            source,
            incoming,
            digest: hash,
            timer,
            resolve,
            reject,
            reservation,
          });
        }).catch((error) => {
          if (bound !== undefined) this.cancel(bound);
          else reject(error);
        });
      });
      return null;
    } catch (error) {
      reservation.cancel();
      throw error;
    }
  }
  bootstrap(target: number) {
    return this.pending.get(target)?.incoming;
  }
  accept(target: number, ack: TransferAck) {
    const transfer = this.pending.get(target);
    if (!transfer || !ack || transfer.incoming.token !== ack.token) invalid();
    try {
      validateSnapshot(ack.snapshot);
      if (ack.dirty !== transfer.incoming.dirty || digest(ack.snapshot) !== transfer.digest)
        throw new DocumentError('TRANSFER_MISMATCH', tr('新窗口重建的内容与原文档不一致。'));
      const { source, reservation, incoming } = transfer;
      transfer.target.show();
      const epoch = reservation.commit(target);
      this.pending.delete(target);
      clearTimeout(transfer.timer);
      transfer.resolve();
      this.moved(source, target, incoming.document);
      return epoch;
    } catch (error) {
      this.cancel(target);
      throw error;
    }
  }
  reject(target: number, token: unknown) {
    const transfer = this.pending.get(target);
    if (!transfer || transfer.incoming.token !== token) invalid();
    this.cancel(target);
    return null;
  }
  closed(owner: number) {
    for (const [id, transfer] of this.pending)
      if (id === owner || transfer.source === owner) this.cancel(id);
  }
  private cancel(target: number) {
    const transfer = this.pending.get(target);
    if (!transfer) return;
    this.pending.delete(target);
    clearTimeout(transfer.timer);
    transfer.reservation.cancel();
    transfer.reject(new DocumentError('TRANSFER_CANCELLED', tr('未能移到新窗口，已保留原标签。')));
    transfer.target.destroy();
  }
}
