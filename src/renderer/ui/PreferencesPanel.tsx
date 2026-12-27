import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { editorDefaults, type EditorSettings } from '../../shared/editor-settings';
import type { AppCommand } from '../../shared/contracts';
import { preference } from '../editor/document-copy';
import { Licenses } from './Licenses';
import type { WorkspaceController } from '../editor/workspace';

const pages = ['通用', '编辑器', 'Markdown', '更多设置', '关于'];
export function PreferencesPanel({ controller }: { controller: WorkspaceController }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const snapshot = controller.getSnapshot();
  const [section, setSection] = useState(snapshot.aboutOpen ? 4 : 0);
  const [draft, setDraft] = useState(snapshot.bootstrap?.editor ?? editorDefaults);
  const [copy, setCopy] = useState(preference);
  const [center, setCenter] = useState(snapshot.modes.typewriter);
  const [busy, setBusy] = useState(false);
  const [detection, setDetection] = useState('');
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      el.close();
      controller.dialogDismissed();
    };
  }, [controller]);
  function check(key: keyof EditorSettings, label: string) {
    return (
      <label>
        <input
          type="checkbox"
          checked={Boolean(draft[key])}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })}
        />
        {label}
      </label>
    );
  }
  function choice(key: keyof EditorSettings, label: string, items: Record<string, string>) {
    return (
      <label>
        {label}
        <select
          value={String(draft[key])}
          onChange={(e) =>
            setDraft({
              ...draft,
              [key]:
                key === 'indent'
                  ? Number(e.target.value)
                  : key === 'classic'
                    ? e.target.value === 'true'
                    : e.target.value,
            })
          }
        >
          {Object.entries(items).map(([id, name]) => (
            <option key={id} value={id}>
              {tr(name)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  async function save(command?: AppCommand) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await window.desktop.saveEditor(draft);
      if (!result.ok) throw Error(result.error.message);
      if (preference() !== copy) localStorage.setItem('typilex.copy', copy);
      if (controller.getSnapshot().modes.typewriter !== center) controller.toggleMode('typewriter');
      controller.closeTheme();
      if (command) await controller.run(command);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  const link = (label: string, cmd: AppCommand) => (
    <button type="button" disabled={busy} onClick={() => void save(cmd)}>
      {label} ›
    </button>
  );
  return (
    <dialog
      ref={dialog}
      className="autosave-dialog preferences-dialog"
      data-about={section === 4}
      aria-labelledby="preferences-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) controller.closeTheme();
      }}
    >
      <h2 id="preferences-title">{tr('偏好设置')}</h2>
      <nav>
        {pages.map((name, i) => (
          <button
            key={tr(name)}
            type="button"
            aria-pressed={section === i}
            onClick={() => setSection(i)}
          >
            {tr(name)}
          </button>
        ))}
      </nav>
      <fieldset disabled={busy}>
        {section === 0 && (
          <>
            {choice('locale', tr('界面语言'), {
              'zh-CN': '简体中文',
              'zh-TW': '繁體中文',
              en: 'English',
            })}
            {choice('classic', tr('窗口样式（新窗口生效）'), {
              false: tr('无缝'),
              true: tr('经典'),
            })}
            {choice('sidebar', tr('默认侧边栏'), {
              documents: tr('文档列表'),
              files: tr('文件树'),
              outline: tr('大纲'),
              search: tr('搜索'),
            })}
            {check('showCount', tr('状态栏常显字数'))}
            <p>{tr('以下入口会先应用当前设置。')}</p>
            {link(tr('主题与字体'), 'view.appearance')}{' '}
            {link(tr('自动保存与文件切换'), 'file.autosave')}
          </>
        )}
        {section === 1 && (
          <>
            {choice('indent', tr('缩进宽度'), { 2: tr('2 格'), 4: tr('4 格'), 8: tr('8 格') })}
            <label>
              {tr('默认复制格式')}
              <select
                value={copy}
                onChange={(e) =>
                  setCopy(e.target.value === 'copyRich' ? 'copyRich' : 'copyMarkdown')
                }
              >
                <option value="copyRich">{tr('富文本')}</option>
                <option value="copyMarkdown">Markdown</option>
              </select>
            </label>
            {check('emojiAutomatic', tr('自动提示 Emoji'))}
            {check('bracketPairs', tr('自动配对括号和引号'))}
            {check('markdownPairs', tr('自动配对 Markdown 标记'))}
            {check('listAssist', tr('列表续写与缩进'))}
            {check('reveal', tr('聚焦时显示块源码'))}
            <label>
              <input
                type="checkbox"
                checked={center}
                onChange={(e) => setCenter(e.target.checked)}
              />
              {tr('打字机模式下光标居中')}
            </label>
          </>
        )}
        {section === 2 && (
          <>
            {choice('headingStyle', tr('标题样式'), {
              atx: tr('井号标题'),
              setext: tr('下划线标题'),
            })}
            {choice('bulletMarker', tr('无序列表符号'), { '-': tr('短横线'), '*': tr('星号') })}
            {choice('orderedStyle', tr('有序列表编号'), {
              increment: tr('递增'),
              one: tr('固定为 1'),
            })}
            <div className="preference-grid">
              {check('strict', tr('严格模式'))}
              {check('inlineMath', tr('行内公式'))}
              {check('superscript', tr('上标'))}
              {check('subscript', tr('下标'))}
              {check('highlight', tr('高亮'))}
              {check('diagrams', tr('图表'))}
              {check('lineNumbers', tr('代码围栏行号'))}
              {check('numbering', tr('公式自动编号'))}
            </div>
          </>
        )}
        {section === 3 && (
          <>
            {check('relativeImages', tr('插入图片时尽可能使用相对路径'))}
            {check('copyImages', tr('将拖入的图片复制到图片目录'))}
            <label>
              {tr('图片目录')}
              <input
                type="text"
                className="license-search"
                value={draft.imageFolder}
                onChange={(e) => setDraft({ ...draft, imageFolder: e.target.value })}
              />
            </label>
            <p>{tr('剪贴板位图会写入此目录。文档中的 typora-copy-images-to 优先。')}</p>
            {choice('uploader', tr('图片上传方式'), {
              picgo: 'PicGo / PicList',
              command: tr('自定义程序'),
            })}
            {draft.uploader === 'command' ? (
              <>
                <label>
                  {tr('程序绝对路径')}
                  <input
                    type="text"
                    className="license-search"
                    value={draft.uploadProgram}
                    onChange={(e) => setDraft({ ...draft, uploadProgram: e.target.value })}
                  />
                </label>
                <label>
                  {tr('参数模板')}
                  <input
                    type="text"
                    className="license-search"
                    value={draft.uploadArgs}
                    onChange={(e) => setDraft({ ...draft, uploadArgs: e.target.value })}
                  />
                </label>
                <p>
                  {tr('使用 JSON 数组，将')} {'{file}'}{' '}
                  {tr('作为独立参数。程序每次处理一张图片，向标准输出写入图片网址。')}
                </p>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    setDetection(tr('正在检测…'));
                    const result = await window.desktop.detectUploader();
                    setDetection(
                      result.ok
                        ? (result.value.live
                            ? tr('本地上传服务在线')
                            : tr('未检测到本地上传服务')) +
                            ' · ' +
                            (result.value.names.join('、') || tr('常用位置未发现桌面版'))
                        : result.error.message,
                    );
                  }}
                >
                  {tr('检测 PicGo / PicList')}
                </button>
                <p role="status">{detection || tr('本地服务 127.0.0.1:36677')}</p>
              </>
            )}
            <p>{tr('打开下列页面时会先应用当前设置。')}</p>
            {link(tr('快捷键'), 'view.shortcuts')} {link(tr('导出与页面设置'), 'file.export')}
            <p>Typilex {snapshot.bootstrap?.version} · MIT</p>
          </>
        )}
        {section === 4 && (
          <>
            <strong>Typilex {snapshot.bootstrap?.version} · MIT</strong>
            <Licenses />
          </>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button
          disabled={busy}
          type="button"
          onClick={() => {
            setDraft(editorDefaults);
            setCopy('copyRich');
            setCenter(false);
          }}
        >
          {tr('恢复默认')}
        </button>
        <button disabled={busy} type="button" onClick={controller.closeTheme}>
          {tr('取消')}
        </button>
        <button disabled={busy} type="submit" onClick={() => void save()}>
          {tr('应用')}
        </button>
      </footer>
    </dialog>
  );
}
