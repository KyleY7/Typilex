import { tr } from '../../shared/i18n';
import { useState, useRef, useLayoutEffect } from 'react';
import type { WorkspaceController } from '../editor/workspace';
import {
  labels,
  isPandoc,
  validPage,
  validArgs,
  type ExportFormat,
  type PageSettings,
} from '../../shared/export-contracts';
import { readSettings, remember } from '../export/settings';
export function ExportPanel({ controller }: { controller: WorkspaceController }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, set] = useState(() => readSettings(readSettings().format));
  const { format, page, args } = settings;
  const [error, fail] = useState('');
  const update = (patch: Partial<PageSettings>) =>
    set({ ...settings, page: { ...page, ...patch } });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  function save(run: boolean) {
    if (!validPage(page) || !validArgs(args)) {
      fail(tr('请检查数值范围和附加参数。'));
      return;
    }
    if (!remember(settings)) {
      fail(tr('无法保存导出设置。'));
      return;
    }
    controller.closeExport();
    if (run) void controller.exportFile(settings);
  }
  return (
    <dialog
      ref={dialog}
      className="autosave-dialog export-dialog"
      aria-labelledby="export-title"
      onCancel={(e) => {
        e.preventDefault();
        controller.closeExport();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(true);
        }}
      >
        <h2 id="export-title">{tr('导出与页面设置')}</h2>
        <label>
          {tr('输出格式')}
          <select
            value={format}
            onChange={(e) => {
              fail('');
              set(readSettings(e.target.value as ExportFormat));
            }}
          >
            {Object.entries(labels).map(([id, label]) => (
              <option key={id} value={id}>
                {tr(label)}
              </option>
            ))}
          </select>
        </label>
        {format === 'pdf' || format === 'print' ? (
          <>
            <label>
              {tr('纸张')}
              <select
                value={page.paper}
                onChange={(e) => update({ paper: e.target.value as PageSettings['paper'] })}
              >
                {['A4', 'A5', 'Letter'].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              {tr('四边页边距（毫米）')}
              <input
                type="number"
                min={0}
                max={40}
                required
                value={page.margin}
                onChange={(e) => update({ margin: e.target.valueAsNumber })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={page.background}
                onChange={(e) => update({ background: e.target.checked })}
              />
              {tr('打印背景')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={page.landscape}
                onChange={(e) => update({ landscape: e.target.checked })}
              />
              {tr('横向排版')}
            </label>
          </>
        ) : format === 'png' ? (
          <>
            <label>
              {tr('宽度（像素）')}
              <input
                type="number"
                min={480}
                max={2000}
                required
                value={page.width}
                onChange={(e) => update({ width: e.target.valueAsNumber })}
              />
            </label>
            <p>{tr('最大高度 30,000 像素，最多 2,400 万像素。超长文档可改用分页 PDF。')}</p>
          </>
        ) : isPandoc(format) ? (
          <>
            <label>
              {tr('附加参数')}
              <input
                type="text"
                value={args}
                maxLength={512}
                placeholder="--standalone --toc"
                onChange={(e) => set({ ...settings, args: e.target.value })}
              />
            </label>
            <p>
              {tr(
                '使用本机 Pandoc 3 或以上版本。可用参数包括 --standalone、--toc、--number-sections、--toc-depth=1 至 6、--wrap=auto、--wrap=none、--wrap=preserve 和 --columns=80。以空格分隔。',
              )}
            </p>
          </>
        ) : (
          <p>
            {format === 'html'
              ? tr('使用当前外观并内嵌主题。')
              : tr('保留语义结构，省略主题样式。')}
            {tr('图片与图表嵌入文件。')}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={() => controller.closeExport()}>
            {tr('取消')}
          </button>
          <button type="button" onClick={() => save(false)}>
            {tr('保存设置')}
          </button>
          <button type="submit">{format === 'print' ? tr('打印…') : tr('导出…')}</button>
        </footer>
      </form>
    </dialog>
  );
}
