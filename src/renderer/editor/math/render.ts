import { tr } from '../../../shared/i18n';
import {
  mathLimits,
  type MathRequest,
  type MathResult,
} from '../../../shared/markdown/math-render';
/** Only the requested engine module is imported in this worker's lifetime. */
export async function renderMath(request: MathRequest): Promise<MathResult> {
  if (!request.tex.trim() || request.tex.length > mathLimits.source)
    return {
      ok: false,
      error:
        request.tex.length > mathLimits.source
          ? tr('公式超过 32768 个字符，请拆分公式')
          : tr('公式为空'),
    };
  try {
    const engine =
      request.engine === 'mathjax'
        ? await import('./mathjax-engine')
        : await import('./katex-engine');
    return await engine.render(request);
  } catch (error) {
    const message =
      error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
        ? error.message
        : String(error);
    return {
      ok: false,
      error: message.slice(0, 500),
    };
  }
}
