import { EditorView } from '@codemirror/view';
import { defaultHighlightStyle, HighlightStyle } from '@codemirror/language';

const darkSyntax: Record<string, string> = {
  '#404740': '#a6aea6',
  '#708': '#d6a2df',
  '#219': '#b4adf5',
  '#164': '#9bc9a8',
  '#a11': '#e9aaa3',
  '#e40': '#eab38c',
  '#00f': '#a0bbf5',
  '#30a': '#baaaf2',
  '#085': '#8ccbb1',
  '#167': '#98c8d0',
  '#256': '#9abecb',
  '#00c': '#a0bbf5',
  '#940': '#c9b28d',
  '#f00': '#ffaaa1',
};
export const sourceHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) =>
    spec.color
      ? { ...spec, color: `light-dark(${spec.color}, ${darkSyntax[spec.color] ?? '#cccccc'})` }
      : spec,
  ),
);

export const sourceTheme = EditorView.theme({
  '&': {
    color: 'var(--ink)',
    backgroundColor: 'transparent',
    height: '100%',
    fontSize: '15px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily:
      'var(--font-mono,"Cascadia Code", "Microsoft YaHei UI", "Microsoft YaHei", monospace)',
    lineHeight: '1.85',
    overflow: 'auto',
    overscrollBehavior: 'contain',
  },
  '.cm-content': {
    padding: '44px max(40px, calc((100% - var(--reading-width,780px)) / 2)) 30vh',
    minHeight: '100%',
    caretColor: 'var(--accent)',
    tabSize: '4',
  },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--selection) !important',
  },
  '.cm-activeLine': { backgroundColor: 'var(--subtle)' },
  '.cm-gutters': { display: 'none' },
  '.cm-placeholder': { color: 'var(--muted)' },
  '.cm-panels': {
    backgroundColor: 'var(--subtle)',
    color: 'var(--secondary)',
    borderColor: 'var(--line)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--paper)',
    color: 'var(--ink)',
    borderColor: 'var(--border)',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent)',
    color: 'var(--inverse)',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--subtle)',
    color: 'var(--ink)',
    borderColor: 'var(--border)',
  },
  '.cm-textfield': {
    backgroundColor: 'var(--paper)',
    color: 'var(--ink)',
    borderColor: 'var(--border)',
  },
});
