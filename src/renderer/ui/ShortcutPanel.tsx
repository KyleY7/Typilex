import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { bind, overrides, type Shortcuts } from '../../shared/shortcuts';
import type { WorkspaceController } from '../editor/workspace';

export function ShortcutPanel({
  controller,
  settings,
}: {
  controller: WorkspaceController;
  settings: Shortcuts;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(() =>
    JSON.stringify(overrides(settings.rows.map((r) => ({ ...r, label: tr(r.label) }))), null, 2),
  );
  const [error, setError] = useState(settings.warning ?? '');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  const apply = async () => {
    try {
      setBusy(true);
      const config = overrides(bind(settings.rows, JSON.parse(value)));
      const result = await window.desktop.saveShortcuts(config);
      if (!result.ok) throw Error(result.error.message);
      controller.closeTheme();
    } catch (err) {
      setError(
        err instanceof SyntaxError
          ? tr('请检查 JSON 格式，标签和按键需要用双引号括起。')
          : String(err),
      );
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className="autosave-dialog shortcuts-dialog"
      aria-labelledby="shortcuts-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) controller.closeTheme();
      }}
    >
      <h2 id="shortcuts-title">{tr('快捷键')}</h2>
      <p>{tr('按菜单名称配置 JSON。留空字符串可解除绑定，删除条目可恢复默认。')}</p>
      <div className="shortcut-grid">
        <section>
          <input
            type="search"
            aria-label={tr('搜索菜单')}
            placeholder={tr('搜索菜单或按键')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="shortcut-list">
            {settings.rows
              .filter((r) => (tr(r.label) + r.key).toLowerCase().includes(search.toLowerCase()))
              .map((row) => (
                <button
                  type="button"
                  key={row.id}
                  disabled={busy}
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(value);
                      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                        throw Error();
                      setValue(JSON.stringify({ [tr(row.label)]: row.key, ...parsed }, null, 2));
                      setError('');
                    } catch {
                      setError(tr('请先修正 JSON 格式。'));
                    }
                  }}
                >
                  <span>{tr(row.label)}</span>
                  <kbd>{row.key.replace('CmdOrCtrl', 'Ctrl') || '—'}</kbd>
                </button>
              ))}
          </div>
        </section>
        <section>
          <p>{tr('点击左侧条目添加设置')}</p>
          <textarea
            aria-label={tr('快捷键 JSON')}
            spellCheck={false}
            disabled={busy}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError('');
            }}
          />
          <p>{tr('示例  {"粗体": "Ctrl+Alt+B"}')}</p>
        </section>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setValue('{}');
            setError('');
          }}
        >
          {tr('恢复默认')}
        </button>
        <button type="button" disabled={busy} onClick={controller.closeTheme}>
          {tr('取消')}
        </button>
        <button type="submit" disabled={busy} onClick={() => void apply()}>
          {tr('应用')}
        </button>
      </footer>
    </dialog>
  );
}
