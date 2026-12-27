import { tr } from '../../shared/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DocumentTabSnapshot, WorkspaceController } from '../editor/workspace';
import { versionEncodings, type VersionList, type VersionPreview } from '../../shared/versions';

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function VersionPanel({
  controller,
  active,
}: {
  controller: WorkspaceController;
  active: DocumentTabSnapshot;
}): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const [target] = useState(active);
  const [list, setList] = useState<VersionList>();
  const [id, setId] = useState('');
  const [encoding, setEncoding] = useState('');
  const [preview, setPreview] = useState<VersionPreview>();
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  useEffect(() => {
    let cancelled = false;
    void window.desktop
      .listVersions(target.id)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setList(result.value);
        setId(result.value.entries[0]?.id ?? '');
      })
      .catch(() => {
        if (!cancelled) setError(tr('无法读取历史版本。'));
      });
    return () => {
      cancelled = true;
    };
  }, [target.id]);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void window.desktop
      .previewVersion({ id: target.id, versionId: id, encoding: encoding || undefined })
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setPreview(result.value);
        else setError(result.error.message);
      })
      .catch(() => {
        if (!cancelled) setError(tr('无法打开此版本。'));
      });
    return () => {
      cancelled = true;
    };
  }, [target.id, id, encoding]);
  function choose(next: string, codec = '') {
    if (id === next && encoding === codec) return;
    setPreview(undefined);
    setError('');
    setId(next);
    setEncoding(codec);
  }
  return (
    <dialog
      ref={dialog}
      className="versions"
      aria-labelledby="version-title"
      onCancel={(event) => {
        event.preventDefault();
        controller.closeVersions();
      }}
    >
      <header>
        <h2 id="version-title">{tr('历史版本')}</h2>
        <span title={target.path ?? undefined}>{target.name}</span>
        <button onClick={controller.closeVersions} aria-label={tr('关闭历史版本')}>
          ×
        </button>
      </header>
      <div className="version-body">
        <nav aria-label={tr('保存前的版本')}>
          {list?.entries.map((entry, index) => (
            <button key={entry.id} aria-pressed={id === entry.id} onClick={() => choose(entry.id)}>
              <time dateTime={new Date(entry.timestamp).toISOString()}>
                {dateFormat.format(entry.timestamp)}
              </time>
              <span>
                {index === 0 ? tr('最近一次 · ') : ''}
                {entry.bytes.toLocaleString('zh-CN')} {tr('字节')}
              </span>
            </button>
          ))}
          {list?.invalid ? (
            <p role="alert">
              {list.invalid} {tr('份记录不完整，已保留原文件。')}
            </p>
          ) : null}
        </nav>
        <section aria-label={tr('历史内容')}>
          {id && (
            <label>
              {tr('预览编码')}
              <select value={encoding} onChange={(e) => choose(id, e.target.value)}>
                <option value="">{tr('原编码或自动检测')}</option>
                {versionEncodings.map((codec) => (
                  <option key={codec}>{codec}</option>
                ))}
              </select>
              {preview && (
                <span>
                  {preview.encoding}
                  {preview.bom ? ' BOM' : ''}
                </span>
              )}
            </label>
          )}
          {error ? (
            <p role="alert">{error}</p>
          ) : preview ? (
            <>
              {preview.warnings.map((message) => (
                <p key={message}>{message}</p>
              ))}
              <pre key={id + encoding} tabIndex={0} aria-label={tr('版本预览')}>
                {preview.text}
              </pre>
            </>
          ) : (
            <p role="status">
              {list && !id
                ? tr('暂无可用版本。下次保存修改时会保留原文件，最多保留 30 份。')
                : tr('正在读取…')}
            </p>
          )}
        </section>
      </div>
      <footer>
        <span>{tr('恢复正文和换行，保留当前编码。可撤销，保存后才写入磁盘。')}</span>
        <button onClick={controller.closeVersions}>{tr('取消')}</button>
        <button
          className="version-restore"
          disabled={!preview || !!error || preview.entry.id !== id}
          onClick={() => {
            if (preview) controller.restoreVersion(target, preview);
          }}
        >
          {tr('恢复到编辑器')}
        </button>
      </footer>
    </dialog>
  );
}
