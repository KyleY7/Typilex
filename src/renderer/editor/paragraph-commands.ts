import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { IterMode, type SyntaxNode, type Tree } from '@lezer/common';
import { generationOptions } from './generation-options';
import { syntaxOptions } from './syntax-options';
import { expandSourcePrefix, sourceContinuationPrefix } from './source-prefix';
import type { ParagraphCommand } from '../../shared/markdown/generation-options';

interface Edit {
  from: number;
  to: number;
  insert: string;
  prefix?: boolean;
}
interface Target {
  from: number;
  to: number;
  node?: SyntaxNode;
  item?: SyntaxNode;
}
const opaque = new Set([
  'FencedCode',
  'CodeBlock',
  'BlockMath',
  'Frontmatter',
  'HTMLBlock',
  'Table',
  'LinkReference',
  'HorizontalRule',
]);
const isHeading = (name: string) => /^(?:ATX|Setext)Heading[1-6]$/.test(name);
const isLeaf = (name: string) =>
  isHeading(name) || name === 'Paragraph' || name === 'Task' || name === 'TableOfContents';
function child(node: SyntaxNode, name: string) {
  return node.getChild(name);
}
function columns(text: string, tabSize: number) {
  let count = 0;
  for (const c of text) count += c === '\t' ? tabSize - (count % tabSize) : 1;
  return count;
}
function findTarget(
  state: EditorState,
  tree: Tree,
  position: number,
  lineNumber: number,
): Target | false {
  const line = state.doc.line(lineNumber);
  let leaf: SyntaxNode | undefined, item: SyntaxNode | undefined, container: SyntaxNode | undefined;
  for (
    let node: SyntaxNode | null = tree.resolveInner(position, position === line.to ? -1 : 1);
    node;
    node = node.parent
  ) {
    if (opaque.has(node.name)) return false;
    if (!leaf && isLeaf(node.name)) leaf = node;
    if (!item && node.name === 'ListItem') item = node;
    if (!container && ['ListItem', 'Blockquote', 'FootnoteDefinition'].includes(node.name))
      container = node;
  }
  if (!leaf && container) {
    const seek = (node: SyntaxNode): SyntaxNode | undefined => {
      if (node.from > line.to || node.to < line.from) return;
      if (opaque.has(node.name)) return;
      if (isLeaf(node.name)) return node;
      for (let current = node.firstChild; current; current = current.nextSibling) {
        const found = seek(current);
        if (found) return found;
      }
    };
    leaf = seek(container);
  }
  if (leaf) return { from: leaf.from, to: leaf.to, node: leaf, item };
  if (!/^[\s>+*\d.)-]*$/.test(line.text)) return false;
  const mark = item?.getChild('ListMark');
  let from = mark ? mark.to : line.from;
  tree.iterate({
    from: line.from,
    to: line.to,
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (node.name === 'QuoteMark') from = Math.max(from, node.to);
    },
  });
  if (from > line.from && state.doc.sliceString(from, from + 1) === ' ') from++;
  return { from, to: line.to, item };
}
function targets(state: EditorState, tree: Tree): Target[] | false {
  const found = new Map<string, Target>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from),
      last = state.doc.lineAt(range.empty ? range.to : range.to - 1);
    for (let number = first.number; number <= last.number; number++) {
      const line = state.doc.line(number);
      if (!range.empty && !line.text.trim()) continue;
      const at = range.empty
        ? range.head
        : Math.max(
            line.from,
            Math.min(line.to, line.from + (line.text.match(/^\s*/)?.[0].length ?? 0)),
          );
      const target = findTarget(state, tree, at, number);
      if (!target) return false;
      found.set(`${target.from}:${target.to}`, target);
    }
  }
  return [...found.values()].sort((a, b) => a.from - b.from || a.to - b.to);
}
function continuationPrefix(state: EditorState, target: Target) {
  return sourceContinuationPrefix(state, target.node ?? target.item, target.from);
}
function continuationStart(
  state: EditorState,
  tree: Tree,
  lineNumber: number,
  targetColumn: number,
) {
  const line = state.doc.line(lineNumber),
    quotes = new Set<number>();
  tree.iterate({
    from: line.from,
    to: line.to,
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (node.name === 'QuoteMark') quotes.add(node.from);
    },
  });
  let offset = 0,
    column = 0;
  while (offset < line.length && column < targetColumn) {
    const char = line.text[offset]!;
    if (!/[ \t]/.test(char) && !quotes.has(line.from + offset)) break;
    const width = char === '\t' ? state.tabSize - (column % state.tabSize) : 1;
    if (column + width > targetColumn) break;
    column += width;
    offset++;
  }
  return line.from + offset;
}
function headingBody(state: EditorState, target: Target) {
  const node = target.node;
  let from = target.from,
    to = target.to;
  if (!node) return { from, to, prefixEnd: target.to, suffixFrom: target.to };
  if (node.name === 'Task') {
    const task = child(node, 'TaskMarker');
    if (task) {
      from = task.to;
      while (from < to && /[ \t]/.test(state.doc.sliceString(from, from + 1))) from++;
    }
  } else if (isHeading(node.name)) {
    const marks = node.getChildren('HeaderMark');
    if (node.name.startsWith('Setext')) {
      const underline = marks.at(-1)!;
      to = state.doc.lineAt(underline.from).from - 1;
    } else {
      from = marks[0]!.to;
      while (from < to && /[ \t]/.test(state.doc.sliceString(from, from + 1))) from++;
      if (marks.length > 1) {
        to = marks.at(-1)!.from;
        while (to > from && /[ \t]/.test(state.doc.sliceString(to - 1, to))) to--;
      }
    }
  }
  return { from, to, prefixEnd: from, suffixFrom: to };
}
function headingEdits(state: EditorState, tree: Tree, selected: Target[], level: number): Edit[] {
  const edits: Edit[] = [];
  for (const target of selected) {
    if (!level && !target.node?.name.includes('Heading')) continue;
    const body = headingBody(state, target),
      prefix = continuationPrefix(state, target);
    const setext =
      level > 0 &&
      level <= 2 &&
      state.facet(generationOptions).headingStyle === 'setext' &&
      body.to > body.from;
    edits.push({
      from: target.from,
      to: body.prefixEnd,
      insert: !level || setext ? '' : '#'.repeat(level) + ' ',
      prefix: true,
    });
    const last = state.doc.lineAt(body.to).number;
    if (level && !setext)
      for (let number = state.doc.lineAt(body.from).number; number < last; number++) {
        const line = state.doc.line(number);
        edits.push({
          from: line.to,
          to: continuationStart(state, tree, number + 1, columns(prefix, state.tabSize)),
          insert: ' ',
        });
      }
    edits.push({
      from: body.suffixFrom,
      to: target.to,
      insert: setext ? '\n' + prefix + (level === 1 ? '===' : '---') : '',
    });
  }
  return edits;
}
function listEdits(
  state: EditorState,
  tree: Tree,
  selected: Target[],
  command: ParagraphCommand,
): Edit[] | false {
  if (command === 'paragraph.task' && !state.facet(syntaxOptions).tasks) return false;
  const options = state.facet(generationOptions),
    edits: Edit[] = [],
    items = new Set<number>();
  const next = new Map<string, number>(),
    shifts = new Map<number, Array<{ base: number; delta: number; minimum: number }>>();
  for (const target of selected) {
    const item = target.item,
      mark = item?.getChild('ListMark');
    if (item && items.has(item.from)) continue;
    if (item) items.add(item.from);
    const prefix = continuationPrefix(state, target);
    let outer = target.node?.parent ?? target.item?.parent;
    while (outer && !['Blockquote', 'ListItem', 'FootnoteDefinition'].includes(outer.name))
      outer = outer.parent;
    if (outer && outer === item) outer = outer.parent;
    const group = outer ? `${outer.name}:${outer.from}` : 'root';
    const raw = mark ? state.doc.sliceString(mark.from, mark.to) : '';
    const number = next.get(group) ?? (/^\d/.test(raw) ? Number.parseInt(raw, 10) : 1);
    const boundedNumber = number > 999_999_999 ? 1 : number;
    next.set(group, boundedNumber + 1);
    const marker =
      command === 'paragraph.ordered'
        ? `${options.orderedStyle === 'one' ? 1 : boundedNumber}.`
        : options.bulletMarker;
    const markerPrefix = marker + ' ';
    if (item && mark) {
      const line = state.doc.lineAt(mark.from),
        before = state.doc.sliceString(line.from, mark.from);
      const space = state.doc.sliceString(mark.to, line.to).match(/^[ \t]*/)?.[0] ?? '';
      const markEndColumn = columns(before + raw, state.tabSize),
        width = columns(before + raw + space, state.tabSize) - markEndColumn;
      const padding = width > 4 ? (space[0] ?? '') : space;
      const contentStart = mark.to + padding.length;
      let end = contentStart,
        task: SyntaxNode | null = null;
      const first = item.getChild('Task');
      if (first) task = first.getChild('TaskMarker');
      if (task && task.from === contentStart) {
        end = task.to;
        while (end < line.to && /[ \t]/.test(state.doc.sliceString(end, end + 1))) end++;
      }
      const taskText =
        command === 'paragraph.task'
          ? (task ? state.doc.sliceString(task.from, task.to) : '[ ]') + ' '
          : '';
      edits.push({ from: mark.from, to: end, insert: markerPrefix + taskText, prefix: true });
      const oldIndent =
        raw.length + (padding ? columns(before + raw + padding, state.tabSize) - markEndColumn : 1);
      const delta = markerPrefix.length - oldIndent,
        base = sourceContinuationPrefix(state, item, mark.from).length;
      if (delta)
        for (
          let n = line.number + 1, last = state.doc.lineAt(Math.max(item.from, item.to - 1)).number;
          n <= last;
          n++
        ) {
          const changes = shifts.get(n) ?? [];
          changes.push({ base, delta, minimum: base + oldIndent });
          shifts.set(n, changes);
        }
    } else {
      const body = headingBody(state, target);
      edits.push({
        from: target.from,
        to: body.prefixEnd,
        insert: markerPrefix + (command === 'paragraph.task' ? '[ ] ' : ''),
        prefix: true,
      });
      edits.push({ from: body.suffixFrom, to: target.to, insert: '' });
      for (
        let n = state.doc.lineAt(body.from).number + 1, last = state.doc.lineAt(body.to).number;
        n <= last;
        n++
      ) {
        const start = continuationStart(state, tree, n, prefix.length);
        edits.push({
          from: start,
          to: start,
          insert: ' '.repeat(markerPrefix.length),
          prefix: true,
        });
      }
    }
  }
  for (const [number, changes] of shifts) {
    const line = state.doc.line(number),
      originalEnd = continuationStart(state, tree, number, Number.MAX_SAFE_INTEGER);
    const original = state.doc.sliceString(line.from, originalEnd),
      expandedPrefix = expandSourcePrefix(original, state.tabSize);
    let result = expandedPrefix;
    for (const change of changes.sort((a, b) => b.base - a.base)) {
      if (expandedPrefix.length < change.minimum) continue;
      if (change.delta < 0 && !/^ *$/.test(result.slice(change.base, change.base - change.delta)))
        return false;
      result =
        result.slice(0, change.base) +
        (change.delta > 0
          ? ' '.repeat(change.delta) + result.slice(change.base)
          : result.slice(change.base - change.delta));
    }
    if (result !== expandedPrefix)
      edits.push({ from: line.from, to: originalEnd, insert: result, prefix: true });
  }
  return edits;
}
/** One explicit structural edit; preferences alone never rewrite existing source. */
export function paragraphTransaction(
  state: EditorState,
  command: ParagraphCommand,
): TransactionSpec | false {
  if (state.readOnly) return false;
  const through = Math.max(...state.selection.ranges.map((range) => state.doc.lineAt(range.to).to));
  const tree = ensureSyntaxTree(state, through, 50);
  if (!tree) return false;
  const selected = targets(state, tree);
  if (!selected || !selected.length) return false;
  const planned =
    command === 'paragraph.text' || /^paragraph\.h[1-6]$/.test(command)
      ? headingEdits(
          state,
          tree,
          selected,
          command === 'paragraph.text' ? 0 : Number(command.at(-1)),
        )
      : listEdits(state, tree, selected, command);
  if (!planned) return false;
  const unique = new Map<string, Edit>();
  for (const edit of planned) {
    if (state.doc.sliceString(edit.from, edit.to) === edit.insert) continue;
    const key = `${edit.from}:${edit.to}`,
      previous = unique.get(key);
    if (previous && previous.insert !== edit.insert) return false;
    unique.set(key, edit);
  }
  const edits = [...unique.values()].sort((a, b) => a.from - b.from || a.to - b.to);
  if (!edits.length) return {};
  if (edits.some((edit, index) => index > 0 && edits[index - 1]!.to > edit.from)) return false;
  const changes = state.changes(edits),
    map = (position: number) =>
      changes.mapPos(
        position,
        edits.some((edit) => edit.prefix && position >= edit.from && position <= edit.to) ? 1 : -1,
      );
  return {
    changes,
    selection: EditorSelection.create(
      state.selection.ranges.map((range) =>
        EditorSelection.range(map(range.anchor), map(range.head)),
      ),
      state.selection.mainIndex,
    ),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.paragraph',
    scrollIntoView: true,
  };
}
