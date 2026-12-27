import { renderMath } from './render';
import type { MathRequest } from '../../../shared/markdown/math-render';
// Serialize jobs: MathJax's internal retry queue belongs to one expression.
let queue = Promise.resolve();
self.onmessage = (event: MessageEvent<{ id: number; request: MathRequest }>) => {
  const { id, request } = event.data;
  queue = queue.then(async () => {
    self.postMessage({ id, result: await renderMath(request) });
  });
};
