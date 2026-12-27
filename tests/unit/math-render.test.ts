import { describe, expect, it } from 'vitest';
import {
  mathLimits,
  mathMarkup,
  sanitizeMath,
  type MathEngine,
} from '../../src/shared/markdown/math-render';
import { renderMath } from '../../src/renderer/editor/math/render';

describe('inert math output', () => {
  it('keeps MathML and SVG but removes executable/resource/foreign content', () => {
    const result = mathMarkup(
      sanitizeMath(
        '<span class="katex" onclick="run()" style="height:1em;color:red;background-image:url(https://bad);position:relative"><script>bad</script><img src="https://bad"><iframe srcdoc="bad"></iframe><math><mi>x</mi><annotation encoding="application/x-tex">&lt;img&gt;</annotation><annotation-xml><script>bad</script></annotation-xml></math><svg viewBox="0 0 2 2"><g transform="scale(1,-1)"><path d="M0 0L1 1" fill="currentColor"/><image href="https://bad"/><foreignObject><span>bad</span></foreignObject><use href="#x"/></g></svg></span>',
      ),
    );
    expect(result).toContain('<mi>x</mi>');
    expect(result).toContain('&lt;img&gt;');
    expect(result).toContain('viewBox="0 0 2 2"');
    expect(result).toContain('transform="scale(1,-1)"');
    expect(result).not.toMatch(/script|onclick|https:|src|href|foreignObject|<use|<image|<img/);
  });
  it('rejects oversized and excessively deep output', () => {
    expect(() => sanitizeMath('x'.repeat(mathLimits.output + 1))).toThrow();
    expect(() => sanitizeMath('<span>'.repeat(90) + 'x' + '</span>'.repeat(90))).toThrow();
  });
  it('escapes attribute and annotation text when serializing copy MathML', () => {
    expect(mathMarkup(sanitizeMath('<math><mtext>&lt;script&gt;&amp;</mtext></math>'))).toContain(
      '&lt;script&gt;&amp;',
    );
  });
});
for (const engine of ['katex', 'mathjax'] satisfies MathEngine[])
  describe(engine, () => {
    it.each([
      'x^2+1',
      '\\frac{a}{b}',
      '\\sum_{i=1}^n i',
      '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}',
      '\\mathbb{R}\\subseteq\\mathbb{C}',
      '\\sqrt[3]{x}',
    ])('renders offline TeX %s with copyable MathML', async (tex) => {
      const result = await renderMath({ engine, tex, display: true });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      if (!result.ok) return;
      const markup = mathMarkup(result.nodes);
      expect(markup).toContain(engine === 'mathjax' ? '<svg' : 'katex');
      expect(result.mathml).toContain('<math');
      expect(result.mathml).not.toMatch(/<script|\shref=|\ssrc=/);
    });
    it('keeps readable Chinese text in the rendered formula, including SVG fallback text', async () => {
      const result = await renderMath({ engine, tex: '\\text{中文}+x', display: false });
      expect(result.ok).toBe(true);
      if (result.ok) expect(mathMarkup(result.nodes)).toContain('中文');
    });
    it('reports invalid TeX without swallowing source', async () => {
      const result = await renderMath({ engine, tex: '\\frac{', display: false });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toBe('[object Object]');
        expect(result.error).toMatch(/brace|frac|argument|end|EOF/i);
      }
    });
    it('does not carry macro definitions from one expression to another', async () => {
      await renderMath({ engine, tex: '\\gdef\\privateMacro{123}\\privateMacro', display: false });
      expect((await renderMath({ engine, tex: '\\privateMacro', display: false })).ok).toBe(false);
    });
    it.each([
      '\\href{https://example.com}{x}',
      '\\includegraphics{https://example.com/x.svg}',
      '\\htmlClass{unsafe}{x}',
      '\\require{html}',
    ])('never emits a resource or active link from %s', async (tex) => {
      const result = await renderMath({ engine, tex, display: false });
      if (result.ok)
        expect(mathMarkup(result.nodes)).not.toMatch(/\shref=|\ssrc=|class="unsafe"|<a[ >]|<img/);
    });
    it('limits expansion and refuses oversized source without truncating', async () => {
      expect((await renderMath({ engine, tex: '\\def\\x{\\x}\\x', display: false })).ok).toBe(
        false,
      );
      expect(
        (await renderMath({ engine, tex: 'x'.repeat(mathLimits.source + 1), display: false })).ok,
      ).toBe(false);
    });
  });
