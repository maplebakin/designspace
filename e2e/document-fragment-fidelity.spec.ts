import { expect, test } from './test-fixtures';
import { createHistoricalBookFixtureProject } from '../src/document/fixtures/historicalBookFixtures';

test('matches painted character positions when editing a continued paragraph', async ({ page }) => {
  test.slow();
  const fixture = createHistoricalBookFixtureProject();
  const first = fixture.pages[0];
  const photo = first.bodyContent.content?.find((node) => node.type === 'documentFlowImage');
  if (!photo) throw new Error('Missing historical photograph');
  first.suppressTitle = true;
  first.dropCap = { ...first.dropCap, enabled: false };
  first.bodyContent = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        attrs: { documentStyleId: 'body' },
        content: [{
          type: 'text',
          text: 'A long paragraph with varied word lengths must retain the same line breaks while it is edited. '.repeat(45),
        }],
      },
      photo,
    ],
  };
  await page.goto('/');
  await page.getByTestId('dashboard-open-file-input').setInputFiles({
    name: 'continuation-fidelity.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture)),
  });
  await expect(page.getByTestId('document-editor-shell')).toBeVisible();
  const layout = page.locator('[data-document-span-layout]');
  const fragment = layout.locator(
    '[data-document-fragment-id][data-document-continuation="true"][data-document-fragment-column="2"]'
  ).first();
  await expect(fragment).toBeVisible();
  const fragmentId = await fragment.getAttribute('data-document-fragment-id');
  await fragment.click({ position: { x: 15, y: 10 } });
  await expect(layout).toHaveAttribute('data-active-edit-fragment-id', fragmentId!);
  await expect(page.locator('.document-active-fragment-line-boundary').first()).toBeAttached();

  const geometry = await page.evaluate(() => {
    const layout = document.querySelector<HTMLElement>('[data-document-span-layout]');
    const canonical = Array.from(layout?.querySelectorAll<HTMLElement>('[data-document-fragment-id]') || [])
      .find((element) => element.dataset.documentFragmentId === layout?.dataset.activeEditFragmentId);
    const live = document.querySelector<HTMLElement>('.document-flow-prosemirror > .document-active-fragment-block');
    if (!canonical || !live) throw new Error('Active fragment geometry unavailable');
    const offset = Number(canonical.dataset.documentFrom) - Number(canonical.dataset.documentBlockFrom);
    const positions = (element: HTMLElement, start: number, length: number) => {
      const result: Array<{ char: string; x: number; y: number }> = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let index = 0;
      let node = walker.nextNode();
      while (node && index < start + length) {
        const text = node.textContent || '';
        for (let i = 0; i < text.length; i += 1, index += 1) {
          if (index < start || index >= start + length || !text[i].trim()) continue;
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getBoundingClientRect();
          if (rect.width && rect.height) result.push({ char: text[i], x: rect.left, y: rect.top });
        }
        node = walker.nextNode();
      }
      return result;
    };
    const length = Math.min(100, (canonical.textContent || '').length);
    return {
      expected: positions(canonical, 0, length),
      actual: positions(live, offset, length),
    };
  });
  expect(geometry.expected.length).toBeGreaterThan(20);
  expect(geometry.actual.map((point) => point.char)).toEqual(geometry.expected.map((point) => point.char));
  expect(new Set(geometry.expected.map((point) => Math.round(point.y))).size).toBeGreaterThan(1);
  // Compare line wrapping and relative character positions, not merely the
  // outer rectangle of the editable fragment.
  const origin = geometry.expected[0];
  const liveOrigin = geometry.actual[0];
  for (const [index, expected] of geometry.expected.entries()) {
    const actual = geometry.actual[index];
    expect(Math.abs((actual.y - liveOrigin.y) - (expected.y - origin.y))).toBeLessThan(4);
    expect(Math.abs((actual.x - liveOrigin.x) - (expected.x - origin.x))).toBeLessThan(4);
  }
  await expect(page.locator('.document-flow-prosemirror')).toBeFocused();
  await page.keyboard.type('Edited ');
  await expect(page.locator('.document-flow-prosemirror')).toContainText('Edited');
});
