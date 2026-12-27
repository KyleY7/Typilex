import { tr } from '../../../shared/i18n';
import { mathjax } from '@mathjax/src/js/mathjax.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import { SVG } from '@mathjax/src/js/output/svg.js';
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import { STATE } from '@mathjax/src/js/core/MathItem.js';
import { SerializedMmlVisitor } from '@mathjax/src/js/core/MmlTree/SerializedMmlVisitor.js';
import type { MmlNode } from '@mathjax/src/js/core/MmlTree/MmlNode.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js';
import {
  mathMarkup,
  sanitizeMath,
  type MathRequest,
  type MathResult,
} from '../../../shared/markdown/math-render';

// Vite emits local chunks for the fixed installed font. Arbitrary TeX packages,
// URLs and the MathJax component loader are deliberately absent.
const fonts = import.meta.glob(
  '../../../../node_modules/@mathjax/mathjax-newcm-font/mjs/svg/dynamic/*.js',
);
let fontFailure: string | undefined;
mathjax.asyncLoad = (name: string) => {
  const match = /^@mathjax\/mathjax-newcm-font\/js\/svg\/dynamic\/([a-z0-9-]+)\.js$/.exec(name);
  const load =
    match &&
    fonts[`../../../../node_modules/@mathjax/mathjax-newcm-font/mjs/svg/dynamic/${match[1]}.js`];
  if (!load) return Promise.reject(new Error(tr('此公式所需字体未打包')));
  return load().catch((error) => {
    fontFailure = tr('字体 {0}：{1}', match![1], String(error));
    throw error;
  });
};
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const visitor = new SerializedMmlVisitor();
async function convert(request: MathRequest): Promise<MathResult> {
  // A fresh input jax prevents \gdef and equation labels leaking between files.
  const input = new TeX({
    packages: ['base', 'ams', 'newcommand'],
    tags: 'none',
    maxBuffer: 32_768,
    maxMacros: 1000,
    formatError: (_jax: unknown, error: Error) => {
      throw error;
    },
  });
  const document = mathjax.document('', {
    InputJax: input,
    OutputJax: new SVG({ fontCache: 'none' }),
    compileError: (_document: unknown, _math: unknown, error: Error) => {
      throw error;
    },
    typesetError: (_document: unknown, _math: unknown, error: Error) => {
      throw error;
    },
  });
  const root = document.convert(request.tex, {
    display: request.display,
    end: STATE.COMPILED,
  }) as MmlNode;
  const mathml = mathMarkup(sanitizeMath(visitor.visitTree(root)));
  input.reset();
  const output = await document.convertPromise(request.tex, {
    display: request.display,
    em: 16,
    ex: 8,
    containerWidth: 960,
  });
  const nodes = sanitizeMath(adaptor.outerHTML(output));
  return { ok: true, nodes, mathml };
}
export async function render(request: MathRequest): Promise<MathResult> {
  fontFailure = undefined;
  try {
    return await convert(request);
  } catch (error) {
    if (fontFailure) throw new Error(fontFailure, { cause: error });
    throw error;
  }
}
