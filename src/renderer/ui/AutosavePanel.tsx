import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AutosaveSettings } from '../../shared/autosave';
import type { WorkspaceController } from '../editor/workspace';

export function AutosavePanel({
  controller,
  settings,
}: {
  controller: WorkspaceController;
  settings: AutosaveSettings;
}): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState(settings.mode);
  const [seconds, setSeconds] = useState(String(settings.intervalSeconds));
  const [onSwitch, setOnSwitch] = useState(settings.onSwitch);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  return (
    <dialog
      className="autosave-dialog"
      ref={dialog}
      aria-labelledby="autosave-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) controller.closeAutosave();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (saving) return;
          setSaving(true);
          void controller
            .setAutosave({
              mode,
              onSwitch,
              intervalSeconds: mode === 'timer' ? Number(seconds) : settings.intervalSeconds,
            })
            .catch((reason) => {
              setError(reason instanceof Error ? reason.message : tr('无法保存设置。'));
              setSaving(false);
            });
        }}
      >
        <h2 id="autosave-title">{tr('自动保存')}</h2>
        <p>{tr('仅保存已有路径的文档。历史版本恢复后，首次保存需手动确认。')}</p>
        <fieldset disabled={saving}>
          <legend>{tr('保存时机')}</legend>
          {(
            [
              ['off', tr('关闭')],
              ['timer', tr('定时保存')],
              ['blur', tr('窗口失去焦点时')],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              <input
                type="radio"
                name="autosave"
                checked={mode === key}
                onChange={() => setMode(key)}
              />
              {label}
            </label>
          ))}
          {mode === 'timer' && (
            <label>
              {tr('每')}{' '}
              <input
                aria-label={tr('保存间隔（秒）')}
                type="number"
                required
                min={5}
                max={3600}
                value={seconds}
                onChange={(e) => setSeconds(e.target.value)}
              />{' '}
              {tr('秒保存一次')}
            </label>
          )}
          <label className="autosave-switch">
            <input
              type="checkbox"
              checked={onSwitch}
              onChange={(e) => setOnSwitch(e.target.checked)}
            />
            {tr('切换文档时保存')}
          </label>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={saving} onClick={controller.closeAutosave}>
            {tr('取消')}
          </button>
          <button type="submit" disabled={saving}>
            {saving ? tr('正在应用…') : tr('应用')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export function autosaveLabel(settings: AutosaveSettings) {
  const label =
    settings.mode === 'timer'
      ? settings.intervalSeconds + tr(' 秒')
      : settings.mode === 'blur'
        ? tr('失焦')
        : '';
  return [label, settings.onSwitch ? tr('切换') : ''].filter(Boolean).join(' + ') || tr('关');
}
