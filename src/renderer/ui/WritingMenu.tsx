import { tr } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import { formatActions } from '../../shared/markdown/format-actions';
import { modeNames, type Mode, type Modes } from '../editor/writing-modes';
import type { WorkspaceController } from '../editor/workspace';

export function WritingMenu({
  controller,
  modes,
  pinned,
  fullscreen,
}: {
  controller: WorkspaceController;
  modes: Modes;
  pinned: boolean;
  fullscreen: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        setOpen(false);
        root.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  return (
    <div className="writing-menu" ref={root}>
      <button
        type="button"
        aria-label={tr('视图设置')}
        data-hint={modes.readOnly ? tr('视图设置') + ' · ' + tr('只读') : tr('视图设置')}
        className="writing-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {modes.readOnly ? (
            <>
              <rect x="5" y="10" width="14" height="11" rx="2" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
            </>
          ) : (
            <>
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="3" />
            </>
          )}
        </svg>
      </button>
      {open && (
        <div role="group" aria-label={tr('编辑与窗口')} className="writing-options">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void controller.run('view.preferences');
            }}
          >
            {tr('偏好设置…')}
          </button>
          <button
            type="button"
            disabled={modes.readOnly}
            onClick={() => {
              setOpen(false);
              void controller.run('file.upload');
            }}
          >
            {tr('上传全部本地图片…')}
          </button>
          {(Object.keys(modeNames) as Mode[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={modes[key]}
              onClick={() => {
                setOpen(false);
                controller.toggleMode(key);
              }}
            >
              {tr(modeNames[key])}
              <span aria-hidden="true">{modes[key] ? '✓' : ''}</span>
            </button>
          ))}
          <button
            type="button"
            aria-pressed={pinned}
            onClick={() => {
              setOpen(false);
              void controller.run('view.pin');
            }}
          >
            {tr('窗口置顶')}
            <span aria-hidden="true">{pinned ? '✓' : ''}</span>
          </button>
          <button
            type="button"
            aria-pressed={fullscreen}
            onClick={() => {
              setOpen(false);
              void controller.run('view.fullscreen');
            }}
          >
            {tr('全屏')}
            <span aria-hidden="true">{fullscreen ? '✓' : ''}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void controller.run('view.shortcuts');
            }}
          >
            {tr('快捷键…')}
          </button>
          {modes.toolbar && (
            <div className="compact-format">
              {formatActions.map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  disabled={modes.readOnly}
                  onClick={() => {
                    setOpen(false);
                    void controller.run(id);
                  }}
                >
                  {tr(label)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
