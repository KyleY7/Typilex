import { describe, it, expect } from 'vitest';
import { semanticHtml, type Resource } from '../../src/shared/markdown/export-html';
import { defaultSyntaxOptions } from '../../src/shared/markdown/syntax-options';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';
const render = (source: string, resource?: Parameters<typeof semanticHtml>[4]) =>
  semanticHtml(source, defaultSyntaxOptions, defaultFormattingOptions, 'off', resource);
describe('standalone semantic output', () => {
  it('distinguishes adjacent destinations and preserves nested styles', () => {
    expect(render('[**a**b](one)[c](two)')).toBe(
      '<p><a href="one"><strong>a</strong>b</a><a href="two">c</a></p>',
    );
  });
  it('does not emit raw HTML or active links', () => {
    const html = render(
      '<script>alert(1)</script>\n\n<u onclick="evil()">safe</u> [bad](javascript:alert) [share](//bad) <img src=x onerror=alert()>\n\n<!-- secret -->',
    );
    expect(html).not.toMatch(/<script|<img| href=|secret|<u onclick/);
    expect(html).toContain('<u>safe</u>');
  });
  it('keeps image indices and TeX', () => {
    const jobs: Resource[] = [];
    render('![](one)![二](two) $x$\n\n$$\ny\n$$', (job, fallback) => {
      jobs.push(job);
      return fallback;
    });
    expect(jobs).toMatchObject([
      { kind: 'image', image: { source: 'one', alt: '' } },
      { kind: 'image', image: { source: 'two', alt: '二' } },
      { kind: 'math', source: 'x', block: false },
      { kind: 'math', block: true },
    ]);
  });
  it('keeps repeated note targets and unique anchors', () => {
    const html = render('[TOC]\n\n# A\n\n# A\n\nX[^a][^a]\n\n[^a]: 内容');
    expect(html).toContain('href="#heading-a-1"');
    expect(html).toContain('id="heading-a-1"');
    expect(html).toContain('href="#ref-1-2"');
    expect(html.match(/内容/g)).toHaveLength(1);
  });
  it('preserves list start, task state, table alignment and math fallback', () => {
    const html = render('3. a\n4. b\n\n- [x] yes\n\n|A|B|\n|---|---:|\n|$x$|2|');
    expect(html).toContain('<ol start="3">');
    expect(html).toContain('☑ yes');
    expect(html).toContain('<td>$x$</td><td align="right">2</td>');
  });
});
