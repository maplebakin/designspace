import { expect, test } from './test-fixtures';

test('opens a clean historical translation starter directly from the dashboard', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('dashboard-new-historical-translation').click();
  await expect(page.getByTestId('document-editor-shell')).toBeVisible();
  await expect(page.getByTestId('document-page-navigation').getByRole('tab')).toHaveCount(4);
  await expect(page.getByTestId('document-starting-folio')).toHaveValue('49');
  await expect(page.locator('.document-flow-prosemirror')).not.toContainText('beispielhaften');
  await page.getByTestId('document-page-tab-1').click();
  await expect(page.locator('[data-image-group-count="1"]')).toHaveCount(1);
  await expect(page.locator('[data-layout-role="occupied-columns"] .document-image__media')).toHaveCount(2);
});

test('edits and reopens page 50 without moving the source photographs', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('dashboard-new-historical-translation').click();
  await page.getByTestId('document-page-tab-1').click();

  const layout = page.locator('[data-document-span-layout]');
  const media = layout.locator('[data-layout-role="occupied-columns"] .document-image__media');
  await expect(media).toHaveCount(2);
  const photoGeometry = () => media.evaluateAll((nodes) => nodes.map((node) => {
    const root = node.closest('[data-document-span-layout]')!.getBoundingClientRect();
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x - root.x, y - root.y, width, height];
  }));
  const before = await photoGeometry();
  await layout.locator('[data-document-region-id]').first().click({
    position: { x: 8, y: 8 },
  });

  const body = page.locator('.document-flow-prosemirror');
  await expect(body).toBeFocused();
  const sample = 'The travellers continued across the plain. The photographs remain in place.';
  await page.keyboard.type(sample, { delay: 25 });
  await expect.poll(async () => (
    await layout.locator('[data-document-fragment-id]').allTextContents()
  ).join('')).toContain(sample);
  await expect(body).toBeFocused();
  await expect(body.locator('p').first()).toHaveText(sample);
  const after = await photoGeometry();
  after.forEach((position, imageIndex) => position.forEach((value, coordinateIndex) => {
    expect(Math.abs(value - before[imageIndex][coordinateIndex])).toBeLessThan(2);
  }));

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
  await page.getByRole('button', { name: 'Back to projects' }).click();
  await page.getByTestId('dashboard-project-card')
    .filter({ hasText: 'Historical Article Translation' })
    .getByRole('button', { name: /open/i }).click();
  await page.getByTestId('document-page-tab-1').click();
  await expect(body.locator('p').first()).toHaveText(sample);
  await expect(media).toHaveCount(2);
});

test('paints only one copy of the active text on the zoomed landscape page', async ({ page }) => {
  await page.setViewportSize({ width: 1220, height: 850 });
  await page.goto('/');
  await page.getByTestId('dashboard-new-historical-translation').click();
  await page.getByTestId('document-page-tab-1').click();
  await page.getByRole('button', { name: 'Landscape orientation' }).click();
  const zoom = page.getByTestId('document-zoom-indicator');
  for (let i = 0; i < 8 && Number.parseInt((await zoom.textContent()) || '0', 10) > 55; i += 1) {
    await page.getByRole('button', { name: 'Zoom out' }).click();
  }
  expect(Number.parseInt((await zoom.textContent()) || '100', 10)).toBeLessThanOrEqual(55);
  const layout = page.locator('[data-document-span-layout]');
  const photos = layout.locator('[data-layout-role="occupied-columns"] .document-image__media');
  await expect(photos).toHaveCount(2);
  await layout.locator('[data-document-region-id]').first().click({ position: { x: 7, y: 6 } });
  const body = page.locator('.document-flow-prosemirror');
  await expect(body).toBeFocused();
  await page.keyboard.type('The two photographs stay in place as I type.', { delay: 15 });
  const masked = layout.locator('[data-document-active-edit-fragment="true"]');
  const live = page.locator('[data-document-live-viewport-ready="true"]');
  await expect(live).toHaveCSS('opacity', '1');
  await expect.poll(() => layout.evaluate((root) => {
    const viewport = root.parentElement!.querySelector<HTMLElement>(
      '[data-document-live-viewport-ready="true"]'
    )!;
    const painted = viewport.dataset.documentLiveTextPaint === 'true';
    const hidden = root.querySelectorAll('[data-document-active-edit-fragment="true"]');
    const body = viewport.querySelector('.document-flow-prosemirror')!;
    return painted
      ? hidden.length === 1 && getComputedStyle(hidden[0]).opacity === '0'
      : hidden.length === 0 && getComputedStyle(body).webkitTextFillColor === 'rgba(0, 0, 0, 0)';
  })).toBe(true);
  await expect(body).toContainText('The two photographs stay in place as I type.');
  await expect(photos.first()).toBeVisible();

  await layout.locator('.document-span-layout__image-slot .document-image__frame').first().click({ force: true });
  await expect(layout).toHaveAttribute('data-text-editing', 'false');
  await expect(live).toHaveCount(0);
  await expect(masked).toHaveCount(0);
  const printed = layout.locator('[data-document-fragment-id]')
    .filter({ hasText: 'The two photographs stay in place as I type.' });
  await expect(printed).toHaveCSS('opacity', '1');
});

test('clicking existing text keeps it painted before any keystroke', async ({ page }) => {
  await page.setViewportSize({ width: 1220, height: 850 });
  await page.goto('/');
  await page.getByTestId('dashboard-new-historical-translation').click();
  await page.getByTestId('document-page-tab-1').click();
  await page.getByRole('button', { name: 'Landscape orientation' }).click();
  const zoom = page.getByTestId('document-zoom-indicator');
  for (let i = 0; i < 8 && Number.parseInt((await zoom.textContent()) || '0', 10) > 55; i += 1) {
    await page.getByRole('button', { name: 'Zoom out' }).click();
  }
  const layout = page.locator('[data-document-span-layout]');
  const body = page.locator('.document-flow-prosemirror');
  const photo = layout.locator('.document-span-layout__image-slot .document-image__frame').first();
  const sample = 'This text must stay visible when I click.';
  await layout.locator('[data-document-region-id]').first().click({ position: { x: 7, y: 6 } });
  await expect(body).toBeFocused();
  await page.keyboard.insertText(sample);
  await photo.click({ force: true });
  await expect(layout).toHaveAttribute('data-text-editing', 'false');
  const fragment = layout.locator('[data-document-fragment-id]').filter({ hasText: sample });
  await expect(fragment).toHaveText(sample);
  await fragment.click({ position: { x: 12, y: 5 } });
  await expect(body).toBeFocused();
  await expect(page.locator('[data-document-live-viewport-ready="true"]')).toHaveCount(1);
  await expect(fragment).toHaveCSS('opacity', '1');
  await expect(fragment).toHaveCSS('color', 'rgb(31, 28, 24)');
  await expect(body).toHaveCSS('-webkit-text-fill-color', 'rgba(0, 0, 0, 0)');
  await expect(body).toHaveCSS('caret-color', 'rgb(63, 81, 181)');
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Still editable.');
  await expect(body).toContainText(sample + ' Still editable.');
  await photo.click({ force: true });
  await expect(fragment).toHaveText(sample + ' Still editable.');
});
