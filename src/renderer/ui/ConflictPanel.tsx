import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { WorkspaceController, DocumentTabSnapshot } from '../editor/workspace';

export function ConflictPanel({
  controller,
  active,
}: {
  controller: WorkspaceController;
  active: DocumentTabSnapshot;
}): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  const missing = !active.external?.version;
  const choose = controller.resolveExternal;
  return (
    <dialog
      className="autosave-dialog conflict-dialog"
      ref={dialog}
      aria-labelledby="conflict-title"
      onCancel={(event) => {
        event.preventDefault();
        choose('later');
      }}
    >
      <h2 id="conflict-title">{missing ? tr('文件已移动或删除') : tr('检测到外部修改')}</h2>
      <p title={active.path ?? undefined}>
        “{active.name}”
        {missing
          ? tr(' 在原路径已找不到。编辑器保留了当前内容，可以另存到其他位置。')
          : tr(' 在磁盘上有新版本。保留本地修改后，手动保存才会覆盖磁盘版本。载入磁盘版本可撤销。')}
      </p>
      <footer>
        <button type="button" onClick={() => choose('later')}>
          {tr('稍后处理')}
        </button>
        {missing ? (
          <button type="submit" onClick={() => choose('saveAs')}>
            {tr('另存为…')}
          </button>
        ) : (
          <>
            <button type="button" onClick={() => choose('disk')}>
              {tr('载入磁盘版本')}
            </button>
            <button type="submit" onClick={() => choose('local')}>
              {tr('保留本地修改')}
            </button>
          </>
        )}
      </footer>
    </dialog>
  );
}
