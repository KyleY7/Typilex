import katex from 'katex';
import {
  mathML,
  sanitizeMath,
  type MathRequest,
  type MathResult,
} from '../../../shared/markdown/math-render';
export function render(request: MathRequest): MathResult {
  const nodes = sanitizeMath(
    katex.renderToString(request.tex, {
      displayMode: request.display,
      output: 'htmlAndMathml',
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxExpand: 1000,
      maxSize: 100,
      macros: {},
    }),
  );
  return { ok: true, nodes, mathml: mathML(nodes) };
}
