import { test, expect } from './m2-editor-fixture';
import { editorSnapshot } from './m2-editor-fixture';
test.use({ trace: 'off' });
test('isolated service renders all required diagram families as inert SVG and stays hidden', async ({
  editor,
}) => {
  const requests: string[] = [],
    policies: string[] = [];
  editor.app.context().on('request', (request) => requests.push(request.url()));
  editor.app.context().on('response', async (response) => {
    if (/^myeditor:\/\/diagram\/.*\/diagram\.html$/.test(response.url()))
      policies.push((await response.allHeaders())['content-security-policy'] ?? '');
  });
  const fixtures = [
    ['flowchart', 'flowchart TD\nA[中文😀] --> B[完成]', '中文'],
    ['sequence', 'sequenceDiagram\nAlice->>Bob: Hello', 'Hello'],
    ['class', 'classDiagram\nAnimal <|-- Dog', 'Animal'],
    ['state', 'stateDiagram-v2\n[*] --> Ready\nReady --> [*]', 'Ready'],
    [
      'gantt',
      'gantt\n title Demo\n dateFormat YYYY-MM-DD\n section Work\n Task :a1,2026-10-19,2d',
      'Task',
    ],
    ['pie', 'pie title Demo\n "中文" : 4\n "Other" : 6', '中文'],
    ['zenuml', 'zenuml\nAlice->Bob: Hello', 'Hello'],
  ];
  const evidence: unknown[] = [];
  for (const [name, source, label] of fixtures) {
    const result = await editor.page.evaluate(
      (source) => window.desktop.renderDiagram(source!),
      source,
    );
    evidence.push({ name, result });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { ok: true } });
    if (!result.ok || !result.value.ok) continue;
    const serialized = JSON.stringify(result.value.svg.root);
    expect(serialized).toContain(label!);
    expect(serialized).not.toContain('foreignObject');
  }
  const windows = await editor.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      url: window.webContents.getURL(),
      visible: window.isVisible(),
      processId: window.webContents.getOSProcessId(),
    })),
  );
  const service = windows.filter((window) => window.url.startsWith('myeditor://diagram/'));
  expect(service).toEqual([expect.objectContaining({ visible: false })]);
  expect(service[0]!.processId).not.toBe(
    windows.find((window) => window.url.startsWith('myeditor://app/'))!.processId,
  );
  const servicePage = editor.app
    .context()
    .pages()
    .find((page) => page.url().startsWith('myeditor://diagram/'))!;
  expect(
    await servicePage.evaluate(() => ({
      require: typeof (window as unknown as { require?: unknown }).require,
      desktop: typeof (window as unknown as { desktop?: unknown }).desktop,
    })),
  ).toEqual({ require: 'undefined', desktop: 'undefined' });
  expect(requests.filter((url) => /^https?:/.test(url))).toEqual([]);
  expect(policies).toHaveLength(1);
  expect(policies[0]).toContain("script-src 'self'");
  expect(policies[0]).toMatch(/style-src 'self' 'nonce-[^']+'/);
  expect(policies[0]).toContain("connect-src 'none'");
  expect(policies[0]).toContain("img-src 'none'");
  expect(policies[0]).not.toContain('unsafe-eval');
  await test.info().attach('diagram-service-families', {
    body: JSON.stringify({ evidence, windows, requests, policies }),
    contentType: 'application/json',
  });
});
test('diagram service rejects nontext, oversized and malformed source without editing the document', async ({
  editor,
}) => {
  const before = await editorSnapshot(editor.page);
  for (const source of [null, {}, 'x'.repeat(50_001), 'flowchart TD\nA[broken']) {
    const result = await editor.page.evaluate(
      (source) => window.desktop.renderDiagram(source as string),
      source,
    );
    expect(result.ok && result.value.ok).toBe(false);
  }
  expect(await editorSnapshot(editor.page)).toEqual(before);
  expect(
    await editor.page.evaluate(() =>
      window.desktop.renderDiagram('flowchart TD\nA[Recovered]-->B'),
    ),
  ).toMatchObject({ ok: true, value: { ok: true } });
});
