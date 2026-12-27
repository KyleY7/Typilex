import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef } from 'react';
import type { ImageCommand } from '../editor/images/commands';

export interface ImageMenuState {
  x: number;
  y: number;
  html: boolean;
  local: boolean;
  editable: boolean;
  loaded: boolean;
  perform: (action: ImageCommand) => Promise<void>;
}
export function ImageMenu({ menu, close }: { menu: ImageMenuState; close: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current!;
    const box = el.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(menu.x, innerWidth - box.width - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(menu.y, innerHeight - box.height - 8)) + 'px';
    const outside = (e: Event) => {
      if (e.target instanceof Node && !el.contains(e.target)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu, close]);
  const action = (key: ImageCommand, label: string, disabled = false) => (
    <button
      role="menuitem"
      type="button"
      disabled={disabled}
      onClick={() => {
        close();
        void menu.perform(key);
      }}
    >
      {label}
    </button>
  );
  return (
    <div
      className="image-menu"
      role="menu"
      aria-label={tr('图片操作')}
      ref={root}
      onContextMenu={(event) => event.preventDefault()}
    >
      {action('copy', tr('复制图片'), !menu.loaded)}
      {action('reload', tr('重新加载全部图片'))}
      {menu.local && action('reveal', tr('打开所在位置'))}
      {menu.editable && (
        <>
          <hr />
          {menu.local && (
            <>
              {action('rename', tr('重命名图片…'))}
              {action('move', tr('移动图片…'))}
              {action('upload', tr('上传图片…'))}
            </>
          )}
          {action('convert', menu.html ? tr('转为 Markdown') : tr('转为 HTML'))}
          <div className="image-scales">
            {action(0.5, '50%', !menu.loaded)}
            {action(1, '100%', !menu.loaded)}
            {action(1.5, '150%', !menu.loaded)}
          </div>
          <hr />
          {action('remove', tr('删除引用'))}
          {menu.local && action('trash', tr('删除引用并移到回收站…'))}
        </>
      )}
    </div>
  );
}
