import { tr } from '../../shared/i18n';
import type { DiagramServiceApi, DiagramServiceRequest } from '../../shared/diagram-contracts';
declare global {
  interface Window {
    diagramService: DiagramServiceApi;
  }
}
const bridge = window.diagramService;
const stage = document.getElementById('diagram-stage');
if (!stage) throw new Error('Diagram staging root missing');
const { nonce } = await bridge.bootstrap();
// Only this unprivileged service document is modified. Styles produced through
// d3's public DOM calls receive the same nonce as every application style.
const createElement = document.createElement.bind(document),
  createElementNS = document.createElementNS.bind(document);
document.createElement = ((name: string, options?: ElementCreationOptions) => {
  const element = createElement(name, options);
  if (element.localName === 'style') element.setAttribute('nonce', nonce);
  return element;
}) as Document['createElement'];
document.createElementNS = ((
  namespace: string | null,
  name: string,
  options?: ElementCreationOptions,
) => {
  const element = createElementNS(namespace, name, options);
  if (element.localName === 'style') element.setAttribute('nonce', nonce);
  return element;
}) as Document['createElementNS'];
// Chromium hides nonce attributes during HTML serialization. Mermaid serializes
// its staging SVG before DOMPurify parses a clone; restore only our own nonce in
// that service-local serialization so the clone retains the original policy.
const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
Object.defineProperty(Element.prototype, 'innerHTML', {
  ...innerHTML,
  get(this: Element) {
    const serialized: string = innerHTML.get!.call(this);
    if (!stage!.contains(this)) return serialized;
    const styles = Array.from(this.querySelectorAll('style'));
    let index = 0;
    return serialized.replace(/<style\b[^>]*>/gi, (tag) => {
      const style = styles[index++];
      if (!style || style.nonce !== nonce) return tag;
      return tag.replace(/\snonce=(?:"[^"]*"|'[^']*')/gi, '').replace(/>$/, ` nonce="${nonce}">`);
    });
  },
});
const violations: string[] = [];
document.addEventListener('securitypolicyviolation', (event) =>
  violations.push(event.effectiveDirective),
);
let engine: Promise<typeof import('mermaid')> | undefined,
  serial = Promise.resolve();
const loadedTypes = new Set<string>();
function describe(error: unknown): string {
  return error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message.slice(0, 500)
    : String(error).slice(0, 500);
}
async function render(request: DiagramServiceRequest): Promise<void> {
  const start = performance.now(),
    engineCold = !engine;
  violations.length = 0;
  try {
    engine ??= import('mermaid');
    const mermaid = (await engine).default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      htmlLabels: false,
      theme: 'default',
      fontFamily: 'Microsoft YaHei UI, Microsoft YaHei, Arial, sans-serif',
      maxTextSize: 50_000,
      maxEdges: 500,
      flowchart: { htmlLabels: false },
      class: { htmlLabels: false },
      dompurifyConfig: { ADD_ATTR: ['nonce'] },
      secure: [
        'secure',
        'securityLevel',
        'startOnLoad',
        'suppressErrorRendering',
        'maxTextSize',
        'maxEdges',
        'htmlLabels',
        'fontFamily',
        'themeCSS',
        'themeVariables',
        'flowchart',
        'class',
        'dompurifyConfig',
      ],
    });
    let svg: string, diagramType: string;
    if (/^\s*zenuml\b/i.test(request.source)) {
      const { renderToSvg } = await import('@zenuml/core');
      const result = renderToSvg(request.source.replace(/^\s*zenuml\b/i, ''));
      diagramType = 'zenuml';
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${result.viewBox}" width="${result.width}" height="${result.height}">${result.innerSvg}</svg>`;
    } else {
      const result = await mermaid.render(`diagram_service_${request.id}`, request.source, stage!);
      svg = result.svg;
      diagramType = result.diagramType;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (violations.length)
      throw new Error(tr('图表请求了受限制的资源或样式：') + [...new Set(violations)].join(', '));
    bridge.respond({
      id: request.id,
      ok: true,
      svg,
      durationMs: performance.now() - start,
      cold: engineCold || !loadedTypes.has(diagramType),
    });
    loadedTypes.add(diagramType);
  } catch (error) {
    bridge.respond({ id: request.id, ok: false, error: describe(error) });
  } finally {
    stage!.replaceChildren();
  }
}
bridge.onRequest((request) => {
  serial = serial.then(() => render(request));
});
bridge.ready();
