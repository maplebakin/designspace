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
