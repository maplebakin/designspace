import { expect, test } from './test-fixtures';
import { createHistoricalBookFixtureProject } from '../src/document/fixtures/historicalBookFixtures';

test('places a paragraph in the next available region below a fixed photograph', async ({ page }) => {
  test.slow();
  const fixture = createHistoricalBookFixtureProject();
  const first = fixture.pages[0];
  const photo = first.bodyContent.content?.find((node) => node.type === 'documentFlowImage');
  if (!photo) throw new Error('Historical photograph fixture missing');
  first.columnCount = 2;
  first.suppressTitle = true;
  first.dropCap = { ...first.dropCap, enabled: false };
  first.bodyContent = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Opening above the photograph.' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Continue below the photograph.' }] },
      {
        ...photo,
        attrs: {
          ...photo.attrs,
          widthPx: 350,
          heightPx: 100,
          naturalWidth: 350,
          naturalHeight: 100,
          spanStartColumn: 1,
          spanCount: 1,
          horizontalPlacement: 'left',
          coordinateSpace: 'body-span',
          xOffsetPx: 0,
          yPx: 220,
        },
      },
    ],
  };
  await page.goto('/');
  await page.getByTestId('dashboard-open-file-input').setInputFiles({
    name: 'composition-controls.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture)),
  });
  await expect(page.getByTestId('document-editor-shell')).toBeVisible();
  const layout = page.locator('[data-document-span-layout]');
  const paragraph = layout.locator('[data-document-fragment-id]').filter({
    hasText: 'Continue below the photograph.',
  });
  const photoFrame = layout.locator('.document-span-layout__image-slot .document-image__frame').first();
  await expect(paragraph).toBeVisible();
  const before = await paragraph.boundingBox();
  const photoBefore = await photoFrame.boundingBox();
  expect(before).not.toBeNull();
  expect(photoBefore).not.toBeNull();
  expect(before!.y).toBeLessThan(photoBefore!.y);
  await paragraph.click();
  await page.getByRole('button', { name: 'Start in next text area' }).click();
  await expect(page.locator('.document-flow-prosemirror p').filter({
    hasText: 'Continue below the photograph.',
  })).toHaveAttribute('data-document-region-break-before', 'true');
  await expect.poll(async () => {
    const current = await paragraph.boundingBox();
    const image = await photoFrame.boundingBox();
    return Boolean(current && image && current.y >= image.y + image.height - 1);
  }).toBe(true);
  await expect(paragraph).toHaveAttribute('data-document-fragment-column', '1');
  const photoAfter = await photoFrame.boundingBox();
  expect(photoAfter).not.toBeNull();
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(photoAfter![key] - photoBefore![key])).toBeLessThan(2);
  }
});
