import { test, expect } from './m2-editor-fixture';

test.use({ trace: 'off' });

test('caret stays visible while typing and resumes blinking after idle or blur', async ({
  editor,
}) => {
  const { page } = editor;
  const input = page.locator('.cm-content');
  const layer = page.locator('.cm-cursorLayer');
  await input.focus();
  await page.keyboard.type('abc');
  if (process.platform !== 'win32') {
    await expect(page.locator('.steady-caret')).toHaveCount(0);
    return;
  }
  await expect(layer).toHaveCSS('animation-name', 'none');
  await expect(layer).toHaveCSS('opacity', '1');
  await expect(layer.locator('.cm-cursor-primary')).toBeVisible();
  await expect(layer).toHaveCSS('animation-name', /^cm-blink2?$/);
  await page.keyboard.press('ArrowLeft');
  await expect(layer).toHaveCSS('animation-name', 'none');
  await input.blur();
  await expect(page.locator('.steady-caret')).toHaveCount(0);
  await input.focus();
  await expect(layer).toHaveCSS('animation-name', /^cm-blink2?$/);
});
