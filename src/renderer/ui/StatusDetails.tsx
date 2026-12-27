import { tr } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import type { WorkspaceController } from '../editor/workspace';
import { countDocument, type DocumentCount } from '../../shared/document-count';
import { OutlinePanel } from './OutlinePanel';

interface Props {
  showCount?: boolean;
  controller: WorkspaceController;
  documentId: string;
  revision: number;
}

function Statistics({ controller, documentId, revision, compact }: Props & { compact?: boolean }) {
  const [value, setValue] = useState<{ revision: number; count: DocumentCount }>();
  useEffect(() => {
    const source = controller.documentForCount(documentId, revision);
    if (!source) return;
    const task = countDocument(source);
    let timer: number;
    function step() {
      const next = task.next();
      if (next.done) setValue({ revision, count: next.value });
      else timer = window.setTimeout(step, 0);
    }
    timer = window.setTimeout(step, compact ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [controller, documentId, revision, compact]);
  if (compact)
    return (
      <span title={tr('不含空白的字符数')}>
        {value?.count.nonWhitespace ?? '…'} {tr('字')}
      </span>
    );
  if (value?.revision !== revision) return <p>{tr('正在统计…')}</p>;
  const { words, han, characters, nonWhitespace, lines } = value.count;
  return (
    <>
      <strong>{tr('文档统计')}</strong>
      <dl>
        <dt>{tr('词数')}</dt>
        <dd>{words}</dd>
        <dt>{tr('汉字')}</dt>
        <dd>{han}</dd>
        <dt>{tr('字符')}</dt>
        <dd>{characters}</dd>
        <dt>{tr('不含空白')}</dt>
        <dd>{nonWhitespace}</dd>
        <dt>{tr('行数')}</dt>
        <dd>{lines}</dd>
      </dl>
      <small>{tr('按 Markdown 源码统计，词以空白分隔，换行计一个字符。')}</small>
    </>
  );
}

export function StatusDetails(props: Props) {
  const [panel, setPanel] = useState<'统计' | '大纲' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setPanel(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      root.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus();
      setPanel(null);
    }
    document.addEventListener('keydown', escape, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [panel]);
  return (
    <div ref={root} className="status-details">
      {props.showCount && <Statistics key={props.documentId} {...props} compact />}
      {(['统计', '大纲'] as const).map((label) => (
        <button
          key={tr(label)}
          type="button"
          className="versions-button"
          aria-label={label === '统计' ? tr('文档统计') : tr('快速大纲')}
          aria-expanded={panel === label}
          aria-haspopup="dialog"
          onClick={() => setPanel(panel === label ? null : label)}
        >
          {tr(label)}
        </button>
      ))}
      {panel && (
        <div
          className="status-popup"
          role="dialog"
          aria-label={panel === '统计' ? tr('文档统计') : tr('快速大纲')}
        >
          {panel === '统计' ? (
            <Statistics {...props} />
          ) : (
            <OutlinePanel {...props} onNavigate={() => setPanel(null)} />
          )}
        </div>
      )}
    </div>
  );
}
