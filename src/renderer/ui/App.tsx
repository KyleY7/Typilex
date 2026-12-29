import holly from '../../shared/holly.json';
import { tr } from '../../shared/i18n';
import { useEffect, useRef, useSyncExternalStore, useState, useCallback } from 'react';
import { ImageMenu, type ImageMenuState } from './ImageMenu';
import type { ReactNode } from 'react';
import { WorkspaceController } from '../editor/workspace';
import { reopenEncodings } from '../../shared/disk-change';
import { getAppearance, setAppearance, subscribeAppearance, restoreAppearance } from './appearance';
import { ThemePanel } from './ThemePanel';
import { PreferencesPanel } from './PreferencesPanel';
import { ShortcutPanel } from './ShortcutPanel';
import { QuickOpen } from './QuickOpen';
import { RecoveryPanel } from './RecoveryPanel';
import { VersionPanel } from './VersionPanel';
import { ConflictPanel } from './ConflictPanel';
import { AutosavePanel, autosaveLabel } from './AutosavePanel';
import { ExportPanel } from './ExportPanel';
import { PathDialog } from './PathDialog';
import { FileTree } from './FileTree';
import { OutlinePanel } from './OutlinePanel';
import { StatusDetails } from './StatusDetails';
import { WritingMenu } from './WritingMenu';
import { FindPanel } from './FindPanel';
import { formatActions, type FormatCommand } from '../../shared/markdown/format-actions';
import { SearchPanel } from './SearchPanel';

function Icon({
  name,
}: {
  name:
    | FormatCommand
    | 'sidebar'
    | 'detach'
    | 'new'
    | 'open'
    | 'save'
    | 'saveAs'
    | 'document'
    | 'leaf'
    | 'code'
    | 'sun'
    | 'moon'
    | 'system';
}): ReactNode {
  const paths = {
    sidebar: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M9 4v16" />
      </>
    ),
    'format.bold': <path strokeWidth="2.5" d="M7 12h7a4 4 0 0 0 0-8H7v16h8a4 4 0 0 0 0-8h-1" />,
    'format.italic': <path strokeWidth="1.9" d="M10 4h9M5 20h9M15 4 9 20" />,
    'format.underline': <path strokeWidth="1.8" d="M6 4v7a6 6 0 0 0 12 0V4M4 21h16" />,
    'format.link': (
      <path d="m10 13 4-4m-4.5.5 4-4a4.3 4.3 0 0 1 6 6l-3 3M14.5 14.5l-4 4a4.3 4.3 0 0 1-6-6l3-3" />
    ),
    'format.fence': <path d="m8 7-5 5 5 5m8-10 5 5-5 5" />,
    'format.math': <path d="M19 7V4H5l8 8-8 8h14v-3" />,
    'format.table': (
      <>
        <rect x="3" y="4" width="18" height="16" rx="1" />
        <path d="M3 9h18M3 14.5h18M9 9v11" />
      </>
    ),
    detach: (
      <path d="M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5M14 4h6v6m0-6L10 14" />
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
      </>
    ),
    moon: <path d="M20 14.2A8.5 8.5 0 0 1 9.8 4 8.5 8.5 0 1 0 20 14.2Z" />,
    system: (
      <>
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8m-4-4v4" />
      </>
    ),
    new: (
      <>
        <path d="M12 5v14M5 12h14" />
      </>
    ),
    open: (
      <>
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2" />
        <path d="m4 10 1 9h14l3-9H4Z" />
      </>
    ),
    save: (
      <>
        <path d="M5 3h12l4 4v14H3V3h2Z" />
        <path d="M7 3v6h10V3M7 21v-8h10v8" />
      </>
    ),
    saveAs: (
      <>
        <path d="M12 21H3V3h14l4 4v4M7 3v6h10V3M7 21v-8h6" />
        <path d="m15 19 5-5 2 2-5 5-3 1 1-3Z" />
      </>
    ),
    document: (
      <>
        <path d="M6 3h8l4 4v14H6V3Z" />
        <path d="M14 3v5h4M9 12h6M9 16h5" />
      </>
    ),
    leaf: (
      <svg
        viewBox="210 205 850 850"
        width="24"
        height="24"
        stroke="none"
        fill="currentColor"
        fillRule="evenodd"
      >
        <path
          d={
            holly.leaf +
            ' M562 554a30 37 0 1 0 60 0a30 37 0 1 0 -60 0 M738 554a30 37 0 1 0 60 0a30 37 0 1 0 -60 0 M638 589 C658 619 702 619 722 589 Q733 565 700 572 Q680 596 660 572 Q627 565 638 589'
          }
        />
        <path d={holly.smallNib} />
      </svg>
    ),
    code: (
      <>
        <path d="m8 6-6 6 6 6M16 6l6 6-6 6M14 4l-4 16" />
      </>
    ),
  };
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

export function App({ controller }: { controller: WorkspaceController }): ReactNode {
  const [toolsOpen, setToolsOpen] = useState(false);
  const [imageMenu, setImageMenu] = useState<ImageMenuState>();
  const closeImage = useCallback(() => setImageMenu(undefined), []);
  const appearance = useSyncExternalStore(subscribeAppearance, getAppearance);
  useEffect(controller.measureAppearance, [controller, appearance]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const shortcut = (id: string, fallback: string) =>
    (snapshot.bootstrap?.shortcuts?.rows.find((row) => row.id === id)?.key ?? fallback).replace(
      'CmdOrCtrl',
      snapshot.bootstrap?.platform === 'darwin' ? 'Cmd' : 'Ctrl',
    );
  const hint = (label: string, id: string, fallback: string) => {
    const key = shortcut(id, fallback);
    return key ? label + ' (' + key + ')' : label;
  };
  useEffect(
    () => restoreAppearance(snapshot.bootstrap?.appearance),
    [snapshot.bootstrap?.appearance],
  );
  const active = snapshot.tabs.find((tab) => tab.id === snapshot.activeId);
  const dirty = active?.dirty ?? false;
  const sidebar = snapshot.sidebarPanel;
  const sidebarAction = tr(snapshot.sidebarVisible ? '收起侧栏' : '展开侧栏');
  const draggingTab = useRef<string | null>(null);
  const dropMarker = useRef<HTMLElement | null>(null);
  function clearMarker() {
    if (dropMarker.current) delete dropMarker.current.dataset.drop;
    dropMarker.current = null;
  }
  useEffect(() => {
    if (snapshot.activeId)
      document
        .getElementById('tab-' + snapshot.activeId)
        ?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [snapshot.activeId]);

  useEffect(() => {
    void controller.initialize();
    window.addEventListener('keydown', controller.handleGlobalKey);
    window.addEventListener('keydown', controller.interceptShortcut, true);
    function wheel(e: WheelEvent) {
      if (
        !e.ctrlKey ||
        !e.deltaY ||
        !(e.target instanceof Element) ||
        !e.target.closest('.editor-host')
      )
        return;
      e.preventDefault();
      controller.setZoom(controller.getSnapshot().zoom - Math.sign(e.deltaY) * 10);
    }
    window.addEventListener('wheel', wheel, { passive: false, capture: true });
    return () => {
      window.removeEventListener('wheel', wheel, true);
      window.removeEventListener('keydown', controller.handleGlobalKey);
      window.removeEventListener('keydown', controller.interceptShortcut, true);
      controller.dispose();
    };
  }, [controller]);

  useEffect(() => {
    document.title = `${active ? `${dirty ? '• ' : ''}${active.title ? active.title + ' · ' : ''}${active.name} — ` : ''}Typilex`;
  }, [active?.name, active?.title, dirty]);

  return (
    <div
      className="workspace"
      data-milestone={snapshot.bootstrap?.milestone}
      data-mode={snapshot.sourceMode ? 'source' : 'preview'}
      data-focus={snapshot.modes.focus}
      data-typewriter={snapshot.modes.typewriter}
      data-toolbar={snapshot.modes.toolbar}
      data-sidebar={snapshot.sidebarVisible}
      data-tools={toolsOpen}
      style={
        {
          '--writing-size':
            ((appearance.settings.size || (snapshot.sourceMode ? 15 : 16)) * snapshot.zoom) / 100 +
            'px',
        } as React.CSSProperties
      }
      data-ready={snapshot.ready}
      onDragOver={(event) => {
        if (!draggingTab.current || (event.target as HTMLElement).closest('.tab-strip')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }}
      onDrop={(event) => {
        const id = draggingTab.current;
        if (!id || (event.target as HTMLElement).closest('.tab-strip')) return;
        event.preventDefault();
        draggingTab.current = null;
        clearMarker();
        void controller.detachTab(id);
      }}
      data-platform={snapshot.bootstrap?.platform}
    >
      <aside
        id="document-sidebar"
        className="sidebar"
        hidden={!snapshot.sidebarVisible}
        aria-label={tr('文档侧栏')}
      >
        <div className="brand">
          <span className="brand-symbol">
            <Icon name="leaf" />
          </span>
          <div>
            <strong>Typilex</strong>
          </div>
        </div>
        <div className="sidebar-panels" role="group" aria-label={tr('侧栏面板')}>
          <button
            type="button"
            aria-pressed={sidebar === 'documents'}
            onClick={() => void controller.run('view.documents')}
          >
            {tr('文档列表')}
          </button>
          <button
            type="button"
            aria-pressed={sidebar === 'files'}
            onClick={() => void controller.run('view.files')}
          >
            {tr('文件树')}
          </button>
          <button
            type="button"
            aria-pressed={sidebar === 'outline'}
            onClick={() => void controller.run('view.outline')}
          >
            {tr('大纲')}
          </button>
          <button
            type="button"
            aria-pressed={sidebar === 'search'}
            onClick={() => void controller.run('view.search')}
          >
            {tr('搜索')}
          </button>
        </div>
        {sidebar === 'search' ? (
          <SearchPanel
            readOnly={snapshot.modes.readOnly}
            key={(snapshot.folderRoot?.id ?? 'no-folder') + ':' + snapshot.treeVersion}
            controller={controller}
            root={snapshot.folderRoot}
            windows={snapshot.bootstrap?.platform === 'win32'}
            paused={snapshot.quickOpen}
          />
        ) : sidebar === 'outline' ? (
          <OutlinePanel
            key={snapshot.activeId ?? 'no-document'}
            controller={controller}
            documentId={snapshot.activeId}
            revision={active?.revision ?? -1}
          />
        ) : sidebar === 'files' ? (
          <FileTree
            key={snapshot.folderRoot?.id ?? 'no-folder'}
            version={snapshot.treeVersion}
            controller={controller}
            root={snapshot.folderRoot}
          />
        ) : (
          <>
            <div className="sidebar-heading">
              <span>{tr('工作文档')}</span>
              <span className="document-count">
                {snapshot.tabs.length.toString().padStart(2, '0')}
              </span>
            </div>
            <nav className="document-list" aria-label={tr('已打开文档')}>
              <button
                type="button"
                className="document-item quick-open-trigger"
                onClick={() => void controller.run('file.quickOpen')}
                title={hint(tr('快速打开'), 'file.quickOpen', 'Ctrl+P')}
              >
                <Icon name="open" />
                <span>{tr('快速打开')}</span>
                <kbd>{shortcut('file.quickOpen', 'Ctrl+P').replaceAll('+', ' ')}</kbd>
              </button>
              {snapshot.tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`document-item ${tab.id === snapshot.activeId ? 'active' : ''}`}
                  aria-current={tab.id === snapshot.activeId ? 'page' : undefined}
                  onClick={() => controller.activate(tab.id)}
                  title={tab.path ?? tab.name}
                >
                  <Icon name="document" />
                  <span className="document-item-name">{tab.name}</span>
                  {tab.dirty && <span className="dirty-dot" aria-label={tr('有未保存修改')} />}
                </button>
              ))}
              {!snapshot.tabs.length && <p className="sidebar-empty">{tr('文档会显示在这里')}</p>}
            </nav>
          </>
        )}
        <div className="sidebar-bottom">
          <button
            type="button"
            className="appearance-label"
            aria-label={tr('主题与字体')}
            onClick={() => void controller.run('view.appearance')}
          >
            {tr('外观')}
            <span>
              {appearance.warning || appearance.list.warnings.length ? '⚠ ' : ''}
              {appearance.custom ? appearance.name : tr(appearance.name)} ›
            </span>
          </button>
          <div className="appearance-switch" role="group" aria-label={tr('外观模式')}>
            {(
              [
                ['light', 'sun', tr('白天')],
                ['dark', 'moon', tr('夜间')],
                ['system', 'system', tr('跟随系统')],
              ] as const
            ).map(([value, icon, label]) => (
              <button
                key={value}
                type="button"
                aria-label={label}
                title={tr(label)}
                aria-pressed={appearance.settings.mode === value}
                onClick={() => setAppearance(value)}
              >
                <Icon name={icon} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>

      <main className="main-workspace">
        <header className="workspace-toolbar">
          <button
            type="button"
            className="sidebar-toggle"
            data-hint={sidebarAction}
            aria-label={sidebarAction}
            aria-expanded={snapshot.sidebarVisible}
            aria-controls="document-sidebar"
            onMouseDown={(event) => event.preventDefault()}
            onClick={controller.toggleSidebar}
          >
            <Icon name="sidebar" />
          </button>
          <div className="file-actions" aria-label={tr('文件操作')}>
            <button
              type="button"
              className="toolbar-button new-document"
              data-hint={hint(tr('新建文档'), 'file.new', 'CmdOrCtrl+N')}
              aria-label={tr('新建')}
              disabled={!snapshot.ready || snapshot.closing}
              onClick={() => {
                void controller.run('file.new');
              }}
            >
              <Icon name="new" />
            </button>
            <button
              type="button"
              className="toolbar-button"
              data-hint={hint(tr('打开文档'), 'file.open', 'CmdOrCtrl+O')}
              aria-label={tr('打开')}
              disabled={!snapshot.ready || snapshot.closing}
              onClick={() => {
                void controller.run('file.open');
              }}
            >
              <Icon name="open" />
            </button>
            <button
              type="button"
              className="toolbar-button"
              data-hint={hint(tr('保存文档'), 'file.save', 'CmdOrCtrl+S')}
              aria-label={tr('保存')}
              disabled={!active || active.saving || snapshot.closing}
              onClick={() => {
                void controller.run('file.save');
              }}
            >
              <Icon name="save" />
            </button>
            <button
              type="button"
              className="toolbar-button"
              data-hint={hint(tr('另存为'), 'file.saveAs', 'CmdOrCtrl+Shift+S')}
              aria-label={tr('另存为')}
              disabled={!active || active.saving || snapshot.closing}
              onClick={() => {
                void controller.run('file.saveAs');
              }}
            >
              <Icon name="saveAs" />
            </button>
          </div>
          <div className="format-actions" role="group" aria-label={tr('常用格式')}>
            {formatActions.map(([id, label, , accelerator]) => (
              <button
                type="button"
                key={id}
                aria-label={tr('插入') + tr(label)}
                data-hint={hint(tr(label), id, accelerator)}
                disabled={snapshot.modes.readOnly || !active || snapshot.closing}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void controller.run(id)}
              >
                <Icon name={id} />
              </button>
            ))}
          </div>
          <div className="writing-controls">
            {snapshot.modes.toolbar && active && (
              <button
                type="button"
                className="writing-toggle tools-toggle"
                aria-expanded={toolsOpen}
                aria-label={tr('编辑工具')}
                data-hint={tr('编辑工具')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setToolsOpen(!toolsOpen)}
              >
                <svg
                  viewBox="0 0 20 20"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  aria-hidden="true"
                >
                  <path d="M2 6h4m4 0h8M2 14h8m4 0h4" />
                  <circle cx="8" cy="6" r="2" />
                  <circle cx="12" cy="14" r="2" />
                </svg>
              </button>
            )}
            <WritingMenu
              controller={controller}
              modes={snapshot.modes}
              pinned={snapshot.pinned}
              fullscreen={snapshot.fullscreen}
            />
            <button
              type="button"
              className="source-badge"
              aria-label={tr('源码模式')}
              aria-pressed={snapshot.sourceMode}
              disabled={!active || snapshot.closing}
              data-hint={hint(tr('切换源码模式'), 'view.source', 'CmdOrCtrl+/')}
              onClick={() => {
                void controller.run('view.source');
              }}
            >
              <Icon name="code" />
            </button>
          </div>
        </header>

        <div
          className="tab-strip"
          role="tablist"
          aria-label={tr('文档标签')}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearMarker();
          }}
        >
          {snapshot.tabs.map((tab, position) => (
            <div
              className={`tab-group ${tab.id === snapshot.activeId ? 'active' : ''}`}
              key={tab.id}
              onDragOver={(event) => {
                const source = draggingTab.current;
                if (!source) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const from = snapshot.tabs.findIndex((candidate) => candidate.id === source);
                clearMarker();
                if (from < 0 || from === position) return;
                const group = event.currentTarget;
                dropMarker.current = group;
                group.dataset.drop = from < position ? 'after' : 'before';
                const strip = group.parentElement!;
                const bounds = strip.getBoundingClientRect();
                if (event.clientX > bounds.right - 28) strip.scrollLeft += 24;
                if (event.clientX < bounds.left + 28) strip.scrollLeft -= 24;
              }}
              onDrop={(event) => {
                const source = draggingTab.current;
                if (!source) return;
                event.preventDefault();
                draggingTab.current = null;
                clearMarker();
                controller.moveTab(source, position);
              }}
            >
              <button
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={tab.id === snapshot.activeId}
                aria-controls="editor-panel"
                tabIndex={tab.id === snapshot.activeId ? 0 : -1}
                className="document-tab"
                onContextMenu={(event) => {
                  if (tab.path) {
                    event.preventDefault();
                    void controller.pathOperation({ documentId: tab.id });
                  }
                }}
                draggable={!snapshot.closing && !tab.moving}
                aria-busy={!!tab.moving}
                aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
                onDragStart={(event) => {
                  draggingTab.current = tab.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-typilex-tab', 'move');
                }}
                onDragEnd={(event) => {
                  const id = draggingTab.current;
                  draggingTab.current = null;
                  clearMarker();
                  if (
                    id &&
                    (event.clientX < 0 ||
                      event.clientY < 0 ||
                      event.clientX > window.innerWidth ||
                      event.clientY > window.innerHeight)
                  )
                    void controller.detachTab(id);
                }}
                data-document-id={tab.id}
                data-dirty={tab.dirty}
                data-revision={tab.revision}
                data-saved-revision={tab.savedRevision}
                title={tab.path ?? tab.name}
                onClick={() => controller.activate(tab.id)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (
                    event.shiftKey &&
                    event.altKey &&
                    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
                  ) {
                    event.preventDefault();
                    const button = event.currentTarget;
                    controller.moveTab(tab.id, position + (event.key === 'ArrowLeft' ? -1 : 1));
                    requestAnimationFrame(() => {
                      if (button.isConnected) {
                        button.focus();
                        button.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                      }
                    });
                    return;
                  }
                  if (
                    event.key !== 'ArrowLeft' &&
                    event.key !== 'ArrowRight' &&
                    event.key !== 'Home' &&
                    event.key !== 'End'
                  )
                    return;
                  event.preventDefault();
                  const index = snapshot.tabs.findIndex((candidate) => candidate.id === tab.id);
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? snapshot.tabs.length - 1
                        : (index + (event.key === 'ArrowRight' ? 1 : -1) + snapshot.tabs.length) %
                          snapshot.tabs.length;
                  const target = snapshot.tabs[next];
                  if (target) {
                    controller.activate(target.id);
                    document.getElementById(`tab-${target.id}`)?.focus();
                  }
                }}
              >
                <Icon name="document" />
                <span>
                  {tab.name}
                  {tab.dirty ? ' •' : ''}
                </span>
              </button>
              <button
                type="button"
                className="tab-detach"
                title={hint(tr('移到新窗口'), 'file.detach', 'Ctrl+Shift+N')}
                aria-label={tr('将 {0} 移到新窗口', tab.name)}
                disabled={snapshot.closing || tab.saving || tab.moving}
                onClick={() => void controller.detachTab(tab.id)}
              >
                <Icon name="detach" />
              </button>
              <button
                type="button"
                className="tab-close"
                aria-label={tr('关闭 {0}', tab.name)}
                title={hint(tr('关闭文档'), 'file.close', 'Ctrl+W')}
                disabled={snapshot.closing || tab.moving}
                onClick={() => {
                  void controller.closeTab(tab.id);
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>

        {active?.external?.deferred && (
          <div className="notice" role="alert">
            <span>
              {active.external.version
                ? tr('检测到外部修改，自动保存已暂停。')
                : tr('文件已移动或删除，当前内容仍保留在编辑器中。')}
            </span>
            <button className="resolve-conflict" onClick={() => controller.resolveExternal('show')}>
              {tr('处理')}
            </button>
          </div>
        )}
        {snapshot.uploadProgress && (
          <div className="notice info" role="status">
            <span>
              {tr('正在上传图片')} {snapshot.uploadProgress}
            </span>
            <button type="button" onClick={() => void window.desktop.cancelUpload()}>
              {tr('取消上传')}
            </button>
          </div>
        )}
        {snapshot.notice && (
          <div className={`notice ${snapshot.notice.kind}`} role="alert">
            <span>{snapshot.notice.message}</span>
            <button type="button" aria-label={tr('关闭提示')} onClick={controller.dismissNotice}>
              ×
            </button>
          </div>
        )}

        {active && snapshot.find && (
          <FindPanel
            key={active.id}
            controller={controller}
            session={snapshot.find}
            revision={active.revision}
            readOnly={snapshot.modes.readOnly}
          />
        )}
        <section
          className="writing-surface"
          role="tabpanel"
          id="editor-panel"
          aria-labelledby={active ? `tab-${active.id}` : undefined}
        >
          {active && (
            <div
              className="document-heading"
              data-metadata={!!(active.title || active.copyImagesTo)}
            >
              <h1 title={active.path ?? active.name}>{active.title ?? active.name}</h1>
              {active.copyImagesTo && (
                <span className="image-destination" title={active.copyImagesTo}>
                  {tr('图片目录 ·')} {active.copyImagesTo}
                </span>
              )}
            </div>
          )}
          <div
            className={`editor-host ${!active ? 'hidden' : ''}`}
            ref={controller.attachEditor}
            onMouseDownCapture={(e) => {
              if (e.button === 2 && e.target instanceof Element && e.target.closest('.cm-image')) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onContextMenuCapture={(e) => {
              const target =
                e.target instanceof Element ? e.target.closest<HTMLElement>('.cm-image') : null;
              if (!target) return;
              e.preventDefault();
              e.stopPropagation();
              setImageMenu(controller.imageMenu(target, e.clientX, e.clientY));
            }}
            {...(active?.moving ? { inert: '' } : {})}
          />
          {!active && (
            <div className="empty-state">
              <span className="empty-leaf">
                <Icon name="leaf" />
              </span>
              <h1>
                {snapshot.bootstrap ? tr('留一页，给新的想法。') : tr('正在准备你的书写空间')}
              </h1>
              <p>
                {snapshot.bootstrap
                  ? tr('新建一份文档，或打开已有的 Markdown 文件。')
                  : tr('连接安全的本地文件服务…')}
              </p>
              {snapshot.ready && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => {
                    void controller.run('file.new');
                  }}
                >
                  <Icon name="new" />
                  {tr('新建文档')}
                  <span>{shortcut('file.new', 'Ctrl+N').replaceAll('+', ' ')}</span>
                </button>
              )}
            </div>
          )}
        </section>

        <footer
          hidden={!snapshot.modes.statusbar}
          className="statusbar"
          data-testid="document-status"
          data-revision={active?.revision ?? 0}
          data-saved-revision={active?.savedRevision ?? 0}
          data-dirty={dirty}
        >
          <span className="statusbar-left">
            {active ? (
              <>
                <span className="status-dot" />
                {active.saving
                  ? tr('正在保存…')
                  : dirty
                    ? active.requiresExplicitSave
                      ? tr('请手动保存')
                      : tr('有未保存的修改')
                    : active.path
                      ? tr('所有修改已保存')
                      : tr('准备就绪')}
              </>
            ) : (
              tr('Typilex · Markdown 编辑器')
            )}
          </span>
          <div className="statusbar-right" key={active?.id}>
            {active && (
              <StatusDetails
                showCount={snapshot.bootstrap?.editor?.showCount}
                controller={controller}
                documentId={active.id}
                revision={active.revision}
              />
            )}
            <button
              className="versions-button"
              type="button"
              disabled={snapshot.closing || !snapshot.ready}
              onClick={() => void controller.run('file.autosave')}
            >
              {tr('自动保存 ·')} {autosaveLabel(snapshot.autosave)}
            </button>
            {active?.path && (
              <button
                className="versions-button"
                type="button"
                disabled={active.saving || snapshot.closing}
                onClick={() => void controller.run('file.versions')}
              >
                {tr('历史版本')}
              </button>
            )}
            {active && (
              <>
                <span>
                  {tr('行')} {snapshot.cursorLine}
                  {tr('，列')} {snapshot.cursorColumn}
                </span>
                <span className="statusbar-separator" />
                <label className="status-choice" title={tr('转换全文换行方式，可撤销')}>
                  {active.defaultLineEnding}
                  <select
                    aria-label={tr('转换全文换行方式')}
                    value=""
                    disabled={
                      snapshot.modes.readOnly || active.saving || snapshot.closing || active.moving
                    }
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === 'LF' || value === 'CRLF') controller.convertEndings(value);
                    }}
                  >
                    <option value="" disabled>
                      {tr('转换全文换行方式')}
                    </option>
                    <option value="LF">LF</option>
                    <option value="CRLF">CRLF</option>
                  </select>
                </label>
                <label
                  className="status-choice"
                  title={`${active.encoding}${active.bom ? tr('，含 BOM') : tr('，无 BOM')} · ${active.path ? tr('选择编码重新打开') : tr('请先保存文档')}`}
                >
                  {active.encoding.toUpperCase()}
                  {active.bom ? ' BOM' : ''}
                  <select
                    aria-label={tr('选择编码重新打开')}
                    value=""
                    disabled={!active.path || active.saving || snapshot.closing || active.moving}
                    onChange={(e) => void controller.reopenEncoding(e.target.value)}
                  >
                    <option value="" disabled>
                      {tr('选择编码重新打开')}
                    </option>
                    {reopenEncodings.map((e) => (
                      <option key={e} value={e}>
                        {e}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label className="status-choice">
              {snapshot.zoom}%
              <select
                aria-label={tr('文档缩放')}
                value={snapshot.zoom}
                onChange={(e) => controller.setZoom(Number(e.target.value))}
              >
                {Array.from({ length: 15 }, (_, i) => 60 + 10 * i).map((n) => (
                  <option key={n} value={n}>
                    {n}%
                  </option>
                ))}
              </select>
            </label>
          </div>
        </footer>
      </main>
      {snapshot.quickOpen && <QuickOpen controller={controller} snapshot={snapshot} />}
      {snapshot.recovery && <RecoveryPanel controller={controller} list={snapshot.recovery} />}
      {snapshot.pathPrompt && <PathDialog controller={controller} prompt={snapshot.pathPrompt} />}
      {snapshot.themeOpen && <ThemePanel controller={controller} />}
      {imageMenu && <ImageMenu menu={imageMenu} close={closeImage} />}
      {snapshot.preferencesOpen && <PreferencesPanel controller={controller} />}
      {snapshot.shortcutsOpen && snapshot.bootstrap?.shortcuts && (
        <ShortcutPanel controller={controller} settings={snapshot.bootstrap.shortcuts} />
      )}
      {snapshot.exportOpen && <ExportPanel controller={controller} />}
      {snapshot.autosaveOpen && (
        <AutosavePanel controller={controller} settings={snapshot.autosave} />
      )}
      {snapshot.versionsOpen && active && <VersionPanel controller={controller} active={active} />}
      {snapshot.conflictOpen && active && <ConflictPanel controller={controller} active={active} />}
    </div>
  );
}
