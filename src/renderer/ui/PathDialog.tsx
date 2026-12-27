import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import type { PathPrompt } from '../../shared/path-actions';
import type { WorkspaceController } from '../editor/workspace';

export function PathDialog({
  controller,
  prompt,
}: {
  controller: WorkspaceController;
  prompt: PathPrompt;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!,
      field = input.current!;
    node.showModal();
    field.focus();
    const dot = field.value.lastIndexOf('.');
    field.setSelectionRange(0, dot > 0 && prompt.action !== 'newFolder' ? dot : field.value.length);
    return () => {
      node.close();
    };
  }, [prompt]);
  const title =
    prompt.action === 'rename'
      ? tr('重命名')
      : prompt.action === 'newFile'
        ? tr('新建 Markdown 文件')
        : tr('新建文件夹');
  return (
    <dialog
      ref={dialog}
      className="path-dialog"
      aria-labelledby="path-heading"
      onCancel={(event) => {
        event.preventDefault();
        controller.cancelPath();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !input.current) return;
          setBusy(true);
          void controller.submitPath(input.current.value).then((message) => {
            if (message) {
              setError(message);
              setBusy(false);
              requestAnimationFrame(() => input.current?.focus());
            }
          });
        }}
      >
        <h2 id="path-heading">{title}</h2>
        <input
          ref={input}
          defaultValue={prompt.initial}
          required
          maxLength={255}
          aria-label={tr('名称')}
          autoComplete="off"
          disabled={busy}
          onChange={() => setError('')}
        />
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={controller.cancelPath}>
            {tr('取消')}
          </button>
          <button type="submit" disabled={busy}>
            {prompt.action === 'rename' ? tr('重命名') : tr('创建')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
