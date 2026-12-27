import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { builtins, defaults, families, type Appearance } from '../../shared/appearance';
import type { WorkspaceController } from '../editor/workspace';
import { getAppearance, refreshThemes, saveAppearance, subscribeAppearance } from './appearance';

export function ThemePanel({ controller }: { controller: WorkspaceController }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { settings, list, warning } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const [draft, setDraft] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    void refreshThemes(false);
    return () => {
      element.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  const options = [...builtins, ...list.themes];
  return (
    <dialog
      ref={dialog}
      className="autosave-dialog theme-dialog"
      aria-labelledby="theme-panel-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) controller.closeTheme();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          void saveAppearance(draft)
            .then(controller.closeTheme)
            .catch((reason) => {
              setBusy(false);
              setError(String(reason));
            });
        }}
      >
        <h2 id="theme-panel-title">{tr('主题与字体')}</h2>
        <div className="theme-fields">
          <label className="full">
            {tr('外观模式')}
            <select
              value={draft.mode}
              onChange={(e) => setDraft({ ...draft, mode: e.target.value as Appearance })}
            >
              <option value="system">{tr('跟随系统')}</option>
              <option value="light">{tr('白天')}</option>
              <option value="dark">{tr('夜间')}</option>
            </select>
          </label>
          {(['light', 'dark'] as const).map((mode) => (
            <label key={mode}>
              {mode === 'light' ? tr('白天主题') : tr('夜间主题')}
              <select
                value={draft[mode]}
                onChange={(e) => setDraft({ ...draft, [mode]: e.target.value })}
              >
                {!options.some((t) => t.id === draft[mode]) && (
                  <option value={draft[mode]}>{tr('文件缺失，暂用默认主题')}</option>
                )}
                {options
                  .filter((t) => t.mode === mode)
                  .map((t) => (
                    <option value={t.id} key={t.id}>
                      {'css' in t ? t.name : tr(t.name)}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          {families.map((family, i) => (
            <label key={family}>
              {[tr('标准字体'), tr('衬线字体'), tr('无衬线字体'), tr('等宽字体')][i]}
              <input
                type="text"
                maxLength={80}
                placeholder={[tr('跟随衬线字体'), 'Georgia', 'Segoe UI', 'Cascadia Code'][i]}
                value={draft.fonts[family]}
                onChange={(e) =>
                  setDraft({ ...draft, fonts: { ...draft.fonts, [family]: e.target.value } })
                }
              />
            </label>
          ))}
          <label>
            {tr('正文字号（像素）')}
            <input
              type="number"
              min={11}
              max={36}
              placeholder={tr('自动')}
              value={draft.size || ''}
              onChange={(e) => setDraft({ ...draft, size: Number(e.target.value) })}
            />
          </label>
          <label>
            {tr('正文宽度（像素）')}
            <input
              type="number"
              min={480}
              max={1440}
              required
              value={draft.width || ''}
              onChange={(e) => setDraft({ ...draft, width: Number(e.target.value) })}
            />
          </label>
        </div>
        <p className="theme-help">
          {tr('字体留空使用默认值。将 CSS 放入主题文件夹即可热更新，夜间主题以 .dark.css 结尾。')}
        </p>
        <button type="button" onClick={() => void refreshThemes(true)}>
          {tr('打开主题文件夹')}
        </button>
        {(error || warning || list.warnings.length > 0) && (
          <p role="alert">{error || warning || list.warnings.join(' / ')}</p>
        )}
        <footer>
          <button type="button" disabled={busy} onClick={() => setDraft(defaults)}>
            {tr('恢复默认')}
          </button>
          <button type="button" disabled={busy} onClick={controller.closeTheme}>
            {tr('取消')}
          </button>
          <button type="submit" disabled={busy}>
            {tr('应用')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
