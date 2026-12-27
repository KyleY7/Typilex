import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';

// MIT-licensed @codemirror/view 6.43.14, checked before this downstream adaptation.
export const codeMirrorViewSha256 =
  '73339f0c64071b55fc2d24e69ad6527a37068c2465b1fec3a50726923f3b7ea5';

export function adaptCodeMirrorWindowsInput(source: string, windowModule: string): string {
  if (createHash('sha256').update(source).digest('hex') !== codeMirrorViewSha256)
    throw new Error('CodeMirror input adapter requires the reviewed 6.43.14 source bytes');
  const replaceOne = (code: string, from: string, to: string, label: string): string => {
    if (code.split(from).length !== 2)
      throw new Error('CodeMirror input adapter marker changed: ' + label);
    return code.replace(from, to);
  };
  let code = source.replaceAll('\r\n', '\n');
  code = replaceOne(
    code,
    'window.EditContext && browser.android && view.constructor.EDIT_CONTEXT !== false',
    'window.EditContext && (browser.android || browser.windows) && view.constructor.EDIT_CONTEXT !== false',
    'Enable upstream EditContext manager in isolated Windows build',
  );
  code = replaceOne(
    code,
    'this.handlers.characterboundsupdate = e => {\n            let rects',
    'this.handlers.characterboundsupdate = e => {\n            this.typilexBoundsRange = {rangeStart: e.rangeStart, rangeEnd: e.rangeEnd};\n            let rects',
    'Retain actual native character geometry request',
  );
  code = replaceOne(
    code,
    'this.measureReq = { read: view => {\n                let sel',
    `this.measureReq = { read: view => {
                if (!view.hasFocus || !view.inView ||
                    !view.visibleRanges.some(range => range.from <= this.from && range.to >= this.to)) return;
                const start = view.domAtPos(this.from), end = view.domAtPos(this.to);
                const windowRange = view.dom.ownerDocument.createRange();
                windowRange.setStart(start.node, start.offset);
                windowRange.setEnd(end.node, end.offset);
                let control = windowRange.getBoundingClientRect();
                if (!control.height) {
                    const caret = view.coordsAtPos(view.state.selection.main.head);
                    if (caret) control = new DOMRect(caret.left, caret.top, Math.max(1, caret.right - caret.left), caret.bottom - caret.top);
                }
                if (control.width || control.height) this.editContext.updateControlBounds(control);
                if (this.typilexBoundsRange) this.handlers.characterboundsupdate(this.typilexBoundsRange);
                let sel`,
    'Measure actual displayed bounded context text, selection, and retained composition geometry',
  );
  code = replaceOne(
    code,
    'this.editContext.updateSelectionBounds(sel.getRangeAt(0).getBoundingClientRect());\n            } };\n    }\n    applyEdits',
    `this.editContext.updateSelectionBounds(sel.getRangeAt(0).getBoundingClientRect());
            } };
        this.typilexView = view;
        this.typilexScroll = () => view.requestMeasure(this.measureReq);
        view.scrollDOM.addEventListener('scroll', this.typilexScroll, {passive: true});
        view.requestMeasure(this.measureReq);
    }
    applyEdits`,
    'Refresh native geometry on actual editor scrolling',
  );
  code = replaceOne(
    code,
    'this.from = Math.max(0, head - 10000 /* CxVp.Margin */);\n        this.to = Math.min(state.doc.length, head + 10000 /* CxVp.Margin */);',
    'const range = typilexBoundedInputWindow(state.doc, head);\n        this.from = range.from;\n        this.to = range.to;',
    'Construct a codepoint-safe source line window using only bounded text reads',
  );
  code = replaceOne(
    code,
    `return !(this.from > 0 && head - this.from < 500 /* CxVp.MinMargin */ ||
            this.to < state.doc.length && this.to - head < 500 /* CxVp.MinMargin */ ||
            this.to - this.from > 10000 /* CxVp.Margin */ * 3);`,
    `if (this.composing) return true;
        if (head < this.from || head > this.to || this.to - this.from > 384) return false;
        if (state.doc.sliceString(this.from, this.to).includes("\\n")) return false;
        return !(this.from > 0 && head - this.from < 16 && state.doc.sliceString(this.from - 1, this.from) != "\\n" ||
                 this.to < state.doc.length && this.to - head < 16 && state.doc.sliceString(this.to, this.to + 1) != "\\n");`,
    'Recenter the bounded context outside composition without resetting an active composition',
  );
  code = replaceOne(
    code,
    '            let diff = findDiff(view.state.sliceDoc(from, to), e.text,',
    `            if (from < this.from) {
                this.from = from;
                if (this.composing && !this.composing.drifted) this.composing.editorBase = from;
            }
            if (to > this.to) this.to = to;
            let diff = findDiff(view.state.sliceDoc(from, to), e.text,`,
    'Rebase both boundaries when a selected replacement extends outside its old window',
  );
  code = replaceOne(
    code,
    'let newLen = this.to - this.from + (change.to - change.from + change.insert.length);',
    'let newLen = this.to - this.from - (change.to - change.from) + change.insert.length;',
    'Use the post-replacement context length when mapping the native caret',
  );
  code = replaceOne(
    code,
    'reset(state) {\n        this.resetRange(state);\n        this.editContext.updateText',
    'reset(state) {\n        this.typilexBoundsRange = null;\n        this.resetRange(state);\n        this.editContext.updateText',
    'Discard character geometry requests belonging to an old text window',
  );
  code = replaceOne(
    code,
    'destroy() {\n        for (let event in this.handlers)\n            this.editContext.removeEventListener(event, this.handlers[event]);\n    }',
    'destroy() {\n        this.typilexView.scrollDOM.removeEventListener("scroll", this.typilexScroll);\n        for (let event in this.handlers)\n            this.editContext.removeEventListener(event, this.handlers[event]);\n    }',
    'Release the probe scroll listener on view destruction',
  );

  return (
    'import { boundedInputWindow as typilexBoundedInputWindow } from ' +
    JSON.stringify(windowModule.replaceAll('\\', '/')) +
    ';\n' +
    code
  );
}

export function codeMirrorWindowsInput(windowModule: string): Plugin {
  return {
    name: 'typilex-codemirror-windows-input',
    enforce: 'pre',
    transform(source, id) {
      const file = id.replaceAll('\\', '/').split('?')[0];
      if (!file.endsWith('/node_modules/@codemirror/view/dist/index.js')) return null;
      return { code: adaptCodeMirrorWindowsInput(source, windowModule), map: null };
    },
  };
}
