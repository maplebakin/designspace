import { expect, test, type Page } from './test-fixtures';
import { createHistoricalBookFixtureProject } from '../src/document/fixtures/historicalBookFixtures';

const openBook = async (page: Page) => {
  await page.goto('/');
  await page.getByTestId('dashboard-open-file-input').setInputFiles({
    name: 'book-interaction-repair.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(createHistoricalBookFixtureProject())),
  });
  await expect(page.locator('[data-document-span-layout]')).toBeVisible();
};

const expectVisibleCaret = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => {
    const viewport = document.querySelector(
      '.document-flow-editor__active-fragment-viewport',
    )?.getBoundingClientRect();
    const selection = window.getSelection();
    if (!viewport || !selection?.rangeCount || !selection.isCollapsed) return false;
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    return caret.height > 0
      && caret.left >= viewport.left - 1
      && caret.right <= viewport.right + 1
      && caret.top >= viewport.top - 1
      && caret.bottom <= viewport.bottom + 1;
  })).toBe(true);
};

const startFirstParagraph = async (page: Page) => {
  const point = await page.locator('[data-document-fragment-id]').first().evaluate((element) => {
    const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    if (!node) throw new Error('Missing paragraph text');
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expectVisibleCaret(page);
};

test.describe('book text and picture handoffs', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test('keeps growing typed and pasted translations visible, undoable, and saved', async ({ page }) => {
    await openBook(page);
    await startFirstParagraph(page);
    const layout = page.locator('[data-document-span-layout]');
    const builds = await layout.getAttribute('data-layout-model-build-count');
    const photo = page.locator('[data-layout-role="occupied-columns"][data-image-id="historical-image-49"]');
    const photoBefore = await photo.boundingBox();
    const body = page.locator('.document-flow-prosemirror');
    const shell = page.getByTestId('document-editor-shell');
    const flushes = Number(await shell.getAttribute('data-state-churn-draft-flushes'));
    const typed = 'Added text for the translation. '.repeat(8) + 'TYPED_MARKER';
    await page.keyboard.type(typed);
    await expectVisibleCaret(page);
    await expect(body).toContainText(typed);
    await expect.poll(async () => Number(
      await shell.getAttribute('data-state-churn-draft-flushes'),
    )).toBeGreaterThan(flushes);
    // Draft-store renders must not bring the old paragraph back underneath
    // the native text. Only the live replacement paints this fragment.
    await expect(layout.locator('[data-document-active-edit-fragment="true"]'))
      .toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    await expect(layout).toHaveAttribute('data-layout-model-build-count', builds!);
    expect(await photo.boundingBox()).toEqual(photoBefore);

    await page.keyboard.press('Control+Shift+ArrowLeft');
    const pasted = 'Longer translated passage. '.repeat(40) + 'PASTED_MARKER';
    await page.keyboard.insertText(pasted);
    await expectVisibleCaret(page);
    await expect(body).toContainText(pasted);
    await expect(body).not.toContainText('TYPED_MARKER');
    await expect(layout).toHaveAttribute('data-layout-model-build-count', builds!);
    // Hand a still-live translation draft directly to picture conversion.
    await photo.click();
    await page.getByTestId('document-image-wrap').selectOption('front');
    await expect(page.getByTestId('document-image-wrap')).toHaveValue('front');
    await page.getByTestId('document-image-wrap').selectOption('span-2');
    await expect(page.getByTestId('document-editor-shell'))
      .toHaveAttribute('data-document-selection-mode', 'image');
    await expect(body).toContainText(pasted);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);

    await page.getByRole('button', { name: 'Back to projects' }).click();
    await page.getByTestId('dashboard-project-card')
      .filter({ hasText: 'Historical Book Pages 49' }).getByRole('button').first().click();
    await expect(body).toContainText(pasted);
    await startFirstParagraph(page);
    await page.keyboard.type('UNDO_THIS_TRANSLATION ');
    await expectVisibleCaret(page);
    await page.keyboard.press('Control+z');
    await expect(body).not.toContainText('UNDO_THIS_TRANSLATION');
    await expect(body).toContainText(pasted);
  });

  test('retains picture selection and frame across front, behind, and span conversions', async ({ page }) => {
    await openBook(page);
    const shell = page.getByTestId('document-editor-shell');
    const picture = () => page.locator(
      '[data-document-visible-image-id="historical-image-49"] .document-image__frame',
    );
    const before = await picture().boundingBox();
    expect(before).not.toBeNull();
    await picture().click();
    const mode = page.getByTestId('document-image-wrap');
    for (const placement of ['front', 'behind', 'span-2', 'front', 'span-2']) {
      await mode.selectOption(placement);
      await expect(mode).toBeVisible();
      await expect(mode).toHaveValue(placement);
      await expect(shell).toHaveAttribute(
        'data-document-selection-mode', placement.startsWith('span') ? 'image' : 'overlay',
      );
      const frame = placement.startsWith('span')
        ? picture()
        : page.locator('[data-document-overlay-id="historical-image-49"] .document-image__frame');
      const actual = await frame.boundingBox();
      expect(actual).not.toBeNull();
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(actual![key] - before![key])).toBeLessThan(1);
      }
    }
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
    await page.getByRole('button', { name: 'Back to projects' }).click();
    await page.getByTestId('dashboard-project-card')
      .filter({ hasText: 'Historical Book Pages 49' }).getByRole('button').first().click();
    const reopened = await picture().boundingBox();
    expect(reopened).not.toBeNull();
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(reopened![key] - before![key])).toBeLessThan(1);
    }
  });
});
