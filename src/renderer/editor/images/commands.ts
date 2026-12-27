import { tr } from '../../../shared/i18n';
import type { EditorView } from '@codemirror/view';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { buildReferenceIndex } from '../../../shared/markdown/references';
import { htmlMarkup, markdownMarkup } from '../../../shared/markdown/image-markup';
import { imageSource } from '../../../shared/markdown/image-source';
import { htmlImage, type ImageMarkup } from '../../../shared/markdown/image-markup';
import { referenceState } from '../reference-state';
import { imageDocumentState } from '../image-context';

export interface ImageSelection {
  from: number;
  to: number;
  html: boolean;
  image: ImageMarkup;
  node: HTMLElement;
}
export function selectedImage(view: EditorView, node: HTMLElement): ImageSelection | undefined {
  if (!view.contentDOM.contains(node)) return;
  const inline = node.closest<HTMLElement>('.cm-md-inline-image');
  const block = node.closest<HTMLElement>('.cm-md-block');
  const span = node.closest<HTMLElement>('[data-source-relative-from]');
  const state = view.state;
  let from: number, to: number;
  if (inline) {
    from = view.posAtDOM(inline, 0);
    to = from + Number(inline.dataset.inlineSourceLength);
  } else if (block && span) {
    const base = view.posAtDOM(block, 0);
    from = base + Number(span.dataset.sourceRelativeFrom);
    to = base + Number(span.dataset.sourceRelativeTo);
  } else return;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to <= from ||
    to > state.doc.length
  )
    return;
  const html = htmlImage(state.sliceDoc(from, to));
  if (html && html.source === node.dataset.imageSource)
    return { from, to, html: true, image: html, node };
  let part = syntaxTree(state).resolveInner(from, 1);
  while (part.name !== 'Image' && part.parent) part = part.parent;
  if (part.name !== 'Image' || part.from !== from || part.to !== to) return;
  const image = imageSource(state.doc, part, state.field(referenceState).index);
  if (!image || image.source !== node.dataset.imageSource || !state.field(imageDocumentState))
    return;
  return { from, to, html: false, image, node };
}
export async function imagePixels(node: HTMLElement) {
  const img = node.querySelector('img');
  if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight)
    throw Error(tr('请等待图片加载完成后再复制。'));
  if (img.naturalWidth * img.naturalHeight > 16777216) throw Error(tr('图片像素过多，无法复制。'));
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw Error(tr('无法读取图片。'));
  context.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw Error(tr('无法复制图片。'));
  return new Uint8Array(await blob.arrayBuffer());
}
export type ImageCommand =
  | 'copy'
  | 'reload'
  | 'convert'
  | 'remove'
  | 'trash'
  | 'rename'
  | 'move'
  | 'reveal'
  | 'upload'
  | number;

export type SourceImage = Omit<ImageSelection, 'node'>;
export function localImages(state: EditorState) {
  const { doc } = state,
    tree = ensureSyntaxTree(state, doc.length, 500);
  if (!tree) throw Error(tr('文档仍在解析，请稍后再试。'));
  const refs = buildReferenceIndex(doc, tree);
  const result: SourceImage[] = [];
  tree.iterate({
    enter({ name, node, from, to }) {
      if (
        name === 'FencedCode' ||
        name === 'CodeBlock' ||
        name === 'InlineCode' ||
        name === 'CommentBlock'
      )
        return false;
      if (!['Image', 'HTMLTag', 'HTMLBlock'].includes(name)) return;
      const html = name !== 'Image';
      const image = html ? htmlImage(doc.sliceString(from, to)) : imageSource(doc, node, refs);
      if (image?.source && !/^(?:https?:|data:|\/\/)/i.test(image.source))
        result.push({ from, to, html, image });
      return false;
    },
  });
  return result;
}
export function replaceImageSource(state: EditorState, item: SourceImage, source: string) {
  const { from, to, html, image } = item;
  if (!html) {
    let node = syntaxTree(state).resolveInner(from, 1);
    while (node.name !== 'Image' && node.parent) node = node.parent;
    const url = node.getChild('URL');
    if (node.name === 'Image' && node.from === from && node.to === to && url) {
      return {
        from: url.from,
        to: url.to,
        insert: source.replaceAll('&', '&amp;').replaceAll('(', '%28').replaceAll(')', '%29'),
      };
    }
  }
  return { from, to, insert: (html ? htmlMarkup : markdownMarkup)({ ...image, source }) };
}
