import { tr } from '../../shared/i18n';
import type { DesktopApi } from '../../shared/contracts';
import type { EditorSnapshot } from '../../shared/recovery';
import type { DocumentTab } from './workspace';
import { captureEditor } from './session-snapshot';

function key(tab: DocumentTab) {
  return { id: tab.id, revision: tab.revision, ownershipEpoch: tab.ownershipEpoch ?? 0 };
}
export class DraftSampler {
  private timer?: ReturnType<typeof setInterval>;
  private busy = new WeakMap<DocumentTab, Promise<void>>();
  private persisted = new WeakMap<
    DocumentTab,
    { revision: number; source: WeakRef<DocumentTab['state']>; scroll: string }
  >();
  private protectedTabs = new WeakSet<DocumentTab>();
  constructor(
    private desktop: DesktopApi,
    private report: (message: string) => void,
  ) {}

  start(sample: () => void) {
    this.stop();
    this.timer = setInterval(sample, 5000);
  }
  stop() {
    clearInterval(this.timer);
  }
  recovered(tab: DocumentTab) {
    this.protectedTabs.add(tab);
  }
  saved(tab: DocumentTab, revision: number) {
    if (tab.revision === revision) {
      this.persisted.delete(tab);
      this.protectedTabs.delete(tab);
    }
  }

  sample(tab: DocumentTab, dirty: boolean, scroll: EditorSnapshot['scroll']) {
    if (this.busy.has(tab)) return;
    const previous = this.persisted.get(tab);
    if (!dirty && !this.protectedTabs.has(tab)) return;
    const mark = {
      revision: tab.revision,
      source: new WeakRef(tab.state),
      scroll: JSON.stringify(scroll),
    };
    if (
      dirty &&
      previous &&
      previous.source.deref() === tab.state &&
      previous.scroll === mark.scroll &&
      previous.revision === mark.revision
    )
      return;
    const operation = (async () => {
      if (!dirty) {
        await this.remove(tab);
        return;
      }
      const snapshot = captureEditor(key(tab), tab.state, scroll);
      this.protectedTabs.add(tab);
      const result = await this.desktop.snapshotDraft(snapshot);
      if (!result.ok) {
        if (tab.savedRevision < mark.revision || tab.recovered)
          this.report(tr('无法写入恢复快照，请手动保存。') + result.error.message);
        return;
      }
      if (
        result.value.revision === mark.revision &&
        result.value.ownershipEpoch === snapshot.ownershipEpoch
      )
        this.persisted.set(tab, mark);
    })()
      .catch((error: unknown) =>
        this.report(tr('无法写入恢复快照，请及时手动保存。') + String(error)),
      )
      .finally(() => this.busy.delete(tab));
    this.busy.set(tab, operation);
  }

  private async remove(tab: DocumentTab) {
    if (!this.protectedTabs.has(tab)) return true;
    const result = await this.desktop.clearDraft(key(tab));
    if (!result.ok || !result.value) {
      this.report(tr('未能清理恢复记录，已保留文档。'));
      return false;
    }
    this.protectedTabs.delete(tab);
    this.persisted.delete(tab);
    return true;
  }

  async settle(tab: DocumentTab) {
    await this.busy.get(tab);
  }
  async closing(tab: DocumentTab) {
    await this.busy.get(tab);
    return this.remove(tab);
  }
}
