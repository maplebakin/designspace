import { expect, test, type Page } from './test-fixtures';
import { createHistoricalBookFixtureProject } from '../src/document/fixtures/historicalBookFixtures';

const diagnostics = (page: Page) => page.locator('[data-document-span-layout]').evaluate((root) => ({
  builds: Number(root.getAttribute('data-layout-model-build-count')),
  renders: Number(root.getAttribute('data-layout-render-count')),
  measurementMs: Number(root.getAttribute('data-total-layout-build-duration-ms')),
}));

test('previews dragging and resizing a dense book page without recomposing its text', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const fixture = createHistoricalBookFixtureProject();
  const body = fixture.pages[0].bodyContent;
  const image = body.content?.find((node) => node.type === 'documentFlowImage');
  body.content = [
    ...Array.from({ length: 18 }, (_, index) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: `Paragraph ${index + 1}. ${'A translated passage flows around the independent photographs. '.repeat(8)}` }],
    })),
    ...(image ? [image] : []),
  ];
  await page.goto('/');
  await page.getByTestId('dashboard-open-file-input').setInputFiles({
    name: 'dense-book-transform.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture)),
  });
  const layout = page.locator('[data-document-span-layout]');
  const slot = layout.locator('[data-layout-role="occupied-columns"]').first();
  const frame = slot.locator('.document-image__frame');
  await expect(frame).toBeVisible();
  await frame.click();
  const moveSteps = async (x: number, y: number, deltaX: number, deltaY: number) => {
    const durations: number[] = [];
    for (let step = 1; step <= 12; step += 1) {
      const start = Date.now();
      await page.mouse.move(x + deltaX * step, y + deltaY * step);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      durations.push(Date.now() - start);
    }
    return { medianMs: [...durations].sort((a, b) => a - b)[6], maxMs: Math.max(...durations) };
  };

  const initial = await frame.boundingBox();
  expect(initial).not.toBeNull();
  const drag = { x: initial!.x + initial!.width / 2, y: initial!.y + initial!.height / 2 };
  await page.mouse.move(drag.x, drag.y);
  await page.mouse.down();
  const dragBefore = await diagnostics(page);
  const dragTiming = await moveSteps(drag.x, drag.y, -2, -2);
  const dragDuring = await diagnostics(page);
  await page.mouse.up();
  await expect(slot).toHaveAttribute('data-image-dragging', 'false');
  expect(dragDuring.builds).toBe(dragBefore.builds);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
  const shell = page.getByTestId('document-editor-shell');
  const historyBefore = Number(await shell.getAttribute('data-document-history-index'));

  const handle = slot.getByRole('button', { name: 'Resize image' });
  const handleBox = await handle.boundingBox();
  expect(handleBox).not.toBeNull();
  const point = { x: handleBox!.x + handleBox!.width / 2, y: handleBox!.y + handleBox!.height / 2 };
  const before = await frame.boundingBox();
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  const resizeBefore = await diagnostics(page);
  const resizeTiming = await moveSteps(point.x, point.y, -3, 0);
  const resizeDuring = await diagnostics(page);
  const preview = await frame.boundingBox();
  expect(preview!.width).toBeLessThan(before!.width - 10);
  expect(Number(await shell.getAttribute('data-document-history-index'))).toBe(historyBefore);
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
  // A save-status render must not reset the transient picture frame while
  // the pointer is still held. Persistence continues to use committed state.
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
  await expect.poll(async () => (await frame.boundingBox())?.width)
    .toBeCloseTo(preview!.width, 0);
  console.log('dense book transform work', {
    dragTiming,
    dragBuilds: dragDuring.builds - dragBefore.builds,
    resizeTiming,
    resizeBuilds: resizeDuring.builds - resizeBefore.builds,
    resizeLayoutMs: resizeDuring.measurementMs - resizeBefore.measurementMs,
  });
  await page.mouse.up();
  await expect.poll(async () => (await frame.boundingBox())?.width)
    .toBeCloseTo(preview!.width, 0);
  expect(resizeDuring.builds).toBe(resizeBefore.builds);
  expect(resizeDuring.renders - resizeBefore.renders).toBeLessThan(3);
  await expect.poll(async () => Number(await shell.getAttribute('data-document-history-index')))
    .toBe(historyBefore + 1);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
  const committed = await frame.boundingBox();
  const cancelBox = await handle.boundingBox();
  await page.mouse.move(cancelBox!.x + cancelBox!.width / 2, cancelBox!.y + cancelBox!.height / 2);
  await page.mouse.down();
  await moveSteps(cancelBox!.x + cancelBox!.width / 2, cancelBox!.y + cancelBox!.height / 2, -2, 0);
  await handle.dispatchEvent('pointercancel', { pointerId: 1 });
  await page.mouse.up();
  await expect.poll(async () => (await frame.boundingBox())?.width)
    .toBeCloseTo(committed!.width, 0);
  expect(Number(await shell.getAttribute('data-document-history-index'))).toBe(historyBefore + 1);
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
});

test('previews the actual floated picture and its handles together without rebuilding columns', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  await page.getByTestId('dashboard-open-file-input').setInputFiles({
    name: 'mixed-book-transform.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(createHistoricalBookFixtureProject())),
  });
  await page.getByTestId('document-image-file-input')
    .setInputFiles('public/historical-book/page50-left.jpg');
  await expect(page.locator('.document-image-node')).toHaveCount(2);
  const imageId = await page.locator('.document-image-node').evaluateAll((nodes) => (
    nodes.map((node) => node.getAttribute('data-image-id'))
      .find((id) => id && id !== 'historical-image-49')
  ));
  const layout = page.locator('[data-document-span-layout]');
  const target = layout.locator(`[data-layout-role="flow-image-hit-target"][data-image-id="${imageId}"]`);
  await target.click();
  const picture = layout.locator(`[data-document-structured-flow-image="true"][data-image-id="${imageId}"] .document-image__frame`);
  await expect(picture).toBeVisible();
  const before = await picture.boundingBox();
  const handle = target.getByRole('button', { name: 'Resize image' });
  const box = await handle.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  const baseline = await diagnostics(page);
  await page.mouse.move(box!.x + box!.width / 2 - 25, box!.y + box!.height / 2);
  await expect.poll(async () => (await picture.boundingBox())?.width).toBeLessThan(before!.width - 10);
  const preview = await picture.boundingBox();
  const chrome = await target.locator('[data-document-image-frame-chrome="true"]').boundingBox();
  expect(chrome!.width).toBeCloseTo(preview!.width, 0);
  expect((await diagnostics(page)).builds).toBe(baseline.builds);
  await page.mouse.up();
  await expect.poll(async () => (await picture.boundingBox())?.width).toBeCloseTo(preview!.width, 0);
});

for (const [pageIndex, kind] of [[1, 'row'], [2, 'stack']] as const) {
  test(`keeps a fitted book photo ${kind} at its preview geometry when the resize is committed`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/');
    await page.getByTestId('dashboard-open-file-input').setInputFiles({
      name: 'grouped-book-transform.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(createHistoricalBookFixtureProject())),
    });
    await page.getByTestId(`document-page-tab-${pageIndex}`).click();
    const layout = page.locator('[data-document-span-layout]');
    const slots = layout.locator('[data-layout-role="occupied-columns"]');
    await slots.first().click();
    const handle = slots.first().getByRole('button', { name: 'Resize image' });
    const box = await handle.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    const before = await diagnostics(page);
    await page.mouse.move(box!.x + box!.width / 2 + 36, box!.y + box!.height / 2, { steps: 8 });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    const frames = () => slots.locator('.document-image__frame').evaluateAll((elements) => elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }));
    const preview = await frames();
    expect((await diagnostics(page)).builds).toBe(before.builds);
    await page.mouse.up();
    await expect.poll(async () => {
      const actual = await frames();
      return Math.max(...actual.flatMap((frame, index) => (
        (['x', 'y', 'width', 'height'] as const).map((key) => Math.abs(frame[key] - preview[index][key]))
      )));
    }).toBeLessThan(1);
});
}
