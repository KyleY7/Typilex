import { tr } from '../../shared/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RecoveryList, RecoveryPreview } from '../../shared/recovery';
import type { WorkspaceController } from '../editor/workspace';

export function RecoveryPanel({
  controller,
  list,
}: {
  controller: WorkspaceController;
  list: RecoveryList;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, select] = useState('');
  const item = list.items.find((entry) => entry.id === id) ?? list.items[0];
  const [preview, setPreview] = useState<{ id: string; data: RecoveryPreview }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [disk, setDisk] = useState(false);
  const data = preview && preview.id === item?.id ? preview.data : undefined;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      node.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  useEffect(() => {
    setConfirm(false);
    setDisk(false);
    setError('');
    setPreview(undefined);
    if (!item) return;
    let cancelled = false;
    const { id, digest } = item;
    void window.desktop
      .previewDraft({ id, digest })
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setPreview({ id, data: result.value });
        else setError(result.error.message);
      })
      .catch(() => {
        if (!cancelled) setError(tr('无法预览此草稿。'));
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  async function resolve(discard: boolean) {
    if (!item || !data || busy) return;
    if (discard && !confirm) {
      setConfirm(true);
      return;
    }
    const { id, digest } = item;
    setBusy(true);
    try {
      const result = discard
        ? await window.desktop.discardDraft({ id, digest })
        : await window.desktop.restoreDraft({ id, digest });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      controller.resolvedDraft(id, result.value ?? undefined);
    } catch {
      setError(tr('未能处理草稿，请稍后再试。'));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  const later = () => {
    if (!busy) controller.closeRecovery();
  };
  return (
    <dialog
      ref={dialog}
      className="versions"
      aria-labelledby="recovery-title"
      onCancel={(event) => {
        event.preventDefault();
        later();
      }}
    >
      <header>
        <h2 id="recovery-title">{tr('恢复未保存的文档')}</h2>
        <span title={item?.path ?? undefined}>{item?.path ?? item?.name}</span>
        <button onClick={later} disabled={busy} aria-label={tr('关闭恢复面板')}>
          ×
        </button>
      </header>
      <div className="version-body">
        <nav aria-label={tr('未保存的草稿')}>
          {list.items.map((entry) => (
            <button
              key={entry.id}
              disabled={busy}
              aria-pressed={entry.id === item?.id}
              onClick={() => select(entry.id)}
            >
              <span title={entry.path ?? entry.name}>{entry.name}</span>
              <time>{new Date(entry.updatedAt).toLocaleString('zh-CN')}</time>
            </button>
          ))}
          {list.damaged > 0 && (
            <p role="alert">
              {list.damaged} {tr('份记录不完整或损坏，已保留原件。')}
            </p>
          )}
        </nav>
        <section aria-label={tr('草稿内容')}>
          {error && <p role="alert">{error}</p>}
          {!item ? (
            <p>{tr('暂无待恢复的草稿。')}</p>
          ) : data ? (
            <>
              {data.disk === 'missing' && <p>{tr('找不到原文件，将恢复为未命名文档。')}</p>}
              {data.disk === 'changed' && (
                <label>
                  {tr('原文件有变化')}
                  <select
                    aria-label={tr('查看内容')}
                    value={disk ? 'disk' : 'draft'}
                    onChange={(e) => setDisk(e.target.value === 'disk')}
                  >
                    <option value="draft">{tr('未保存的草稿')}</option>
                    <option value="disk">{tr('磁盘版本')}</option>
                  </select>
                </label>
              )}
              <pre
                key={item.id + disk}
                tabIndex={0}
                aria-label={disk ? tr('磁盘预览') : tr('草稿预览')}
              >
                {disk ? data.diskText : data.text}
              </pre>
            </>
          ) : (
            !error && <p>{tr('正在读取…')}</p>
          )}
        </section>
      </div>
      <footer>
        <span>
          {confirm
            ? tr('丢弃后无法找回此草稿。')
            : tr('恢复后需手动保存。稍后可从文件菜单重新打开。')}
        </span>
        <button disabled={busy} onClick={confirm ? () => setConfirm(false) : later}>
          {confirm ? tr('取消') : tr('稍后')}
        </button>
        {item && (
          <button disabled={busy || !data} onClick={() => void resolve(true)}>
            {confirm ? tr('确认丢弃') : tr('丢弃')}
          </button>
        )}
        {item && !confirm && (
          <button
            className="version-restore"
            disabled={busy || !data}
            onClick={() => void resolve(false)}
          >
            {tr('恢复草稿')}
          </button>
        )}
      </footer>
    </dialog>
  );
}
