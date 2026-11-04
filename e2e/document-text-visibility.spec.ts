import { expect, test, type Page } from './test-fixtures';
import { createHistoricalBookFixtureProject } from '../src/document/fixtures/historicalBookFixtures';

test.use({ browserName: process.env.DESIGN_SPACE_TEST_WEBKIT ? 'webkit' : 'chromium' });

const openBook = async (page: Page) => {
  const fixture = createHistoricalBookFixtureProject();
  const body = fixture.pages[0].bodyContent;
  const image = body.content?.find((node) => node.type === 'documentFlowImage');
  body.content = [
    ...Array.from({ length: 8 }, (_, index) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: `Paragraph ${index}. ${'The translated book text must remain visible while editing. '.repeat(12)}` }],
    })),
    ...(image ? [image] : []),
  ];
  await page.goto('/');
  await page.getByTestId('dashboard-open-file-input').setInputFiles({
    name: 'text-visibility.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture)),
  });
  await expect(page.locator('[data-document-fragment-id]').first()).toBeVisible();
};

test('positions live body text before masking paragraphs in later columns', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openBook(page);
  const layout = page.locator('[data-document-span-layout]');
  for (const index of [0, 3, 5]) {
    await page.locator('[data-document-fragment-id]').nth(index).click();
    await expect(layout).toHaveAttribute('data-active-edit-live-ready', 'true');
    const active = layout.locator('[data-document-active-edit-fragment="true"]');
    await expect(active).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    await expect(page.locator('.document-active-fragment-block')).toHaveCSS('visibility', 'visible');
    await expect.poll(() => layout.evaluate((root) => {
      const data = JSON.parse((root as HTMLElement).dataset.activeEditViewportDiagnostics || '{}');
      const live = data.finalLiveRangeClientRect;
      const viewport = data.viewportClientRect;
      return live && viewport && live.bottom > viewport.top && live.top < viewport.bottom
        && live.right > viewport.left && live.left < viewport.right;
    })).toBe(true);
  }
});

test('keeps composed text visible until the native source can be measured', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openBook(page);
  await page.evaluate(() => {
    const original = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function () {
      const node = this.commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      if (element?.closest('.document-flow-prosemirror')) return new DOMRect();
      return original.call(this);
    };
    (window as unknown as { restoreTextMeasurement: () => void }).restoreTextMeasurement = () => {
      Range.prototype.getBoundingClientRect = original;
    };
  });
  const layout = page.locator('[data-document-span-layout]');
  await page.locator('[data-document-fragment-id]').nth(3).click();
  await expect(layout).toHaveAttribute('data-text-editing', 'true');
  await expect(layout).toHaveAttribute('data-active-edit-live-ready', 'false');
  await expect(layout.locator('[data-document-active-edit-fragment="true"]'))
    .toHaveCSS('color', 'rgb(31, 28, 24)');
  await page.evaluate(() => {
    (window as unknown as { restoreTextMeasurement: () => void }).restoreTextMeasurement();
  });
  await page.keyboard.press('ArrowRight');
  await expect(layout).toHaveAttribute('data-active-edit-live-ready', 'true');
  await expect(layout.locator('[data-document-active-edit-fragment="true"]'))
    .toHaveCSS('color', 'rgba(0, 0, 0, 0)');
});
