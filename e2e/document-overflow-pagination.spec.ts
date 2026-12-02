import { expect, test } from './test-fixtures';

const sampleParagraph = 'The travellers continued across the plain, following the low hills and the river. ';
const longText = (repetitions: number) => 'StartWitness ' + sampleParagraph.repeat(repetitions) + 'EndWitness';

test('a long body paragraph creates continuation pages and keeps the typing caret', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('dashboard-new-document').click();
  const nav = page.getByTestId('document-page-navigation');
  const body = page.locator('.document-flow-prosemirror');
  await body.focus();
  await expect(body).toBeFocused();
  const text = longText(200);
  await page.keyboard.insertText(text);
  await expect.poll(() => nav.getByRole('tab').count()).toBeGreaterThanOrEqual(3);
  await expect(body).toContainText('EndWitness');
  await expect(body).toBeFocused();
  await expect(page.getByTestId('document-overflow-warning')).toHaveCount(0);
  await page.keyboard.type(' KeptTyping');
  await expect(body).toContainText('EndWitness KeptTyping');
  const count = await nav.getByRole('tab').count();
  expect(count).toBeGreaterThanOrEqual(3);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
  await page.getByRole('button', { name: 'Back to projects' }).click();
  await page.getByTestId('dashboard-project-card').first()
    .getByRole('button', { name: /open/i }).click();
  const chunks: string[] = [];
  for (let i = 0; i < count; i += 1) {
    await page.getByTestId(`document-page-tab-${i}`).click();
    await expect(body.locator('p')).toHaveCount(1);
    chunks.push(await body.locator('p').textContent() || '');
  }
  expect(chunks.join('')).toBe(text + ' KeptTyping');
});

test('page 50 spills text onto a new page without moving its photos or replacing the next original page', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('dashboard-new-historical-translation').click();
  await page.getByTestId('document-page-tab-2').click();
  const originalNextId = await page.getByTestId('document-export-root').getAttribute('data-page-id');
  expect(originalNextId).toBeTruthy();
  await page.getByTestId('document-page-tab-1').click();

  const layout = page.locator('[data-document-span-layout]');
  const photoGeometry = () => layout.locator('[data-layout-role="occupied-columns"] .document-image__media')
    .evaluateAll((nodes) => nodes.map((node) => {
      const pageBox = node.closest('[data-document-span-layout]')!.getBoundingClientRect();
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x - pageBox.x, y - pageBox.y, width, height];
    }));
  await expect.poll(async () => (await photoGeometry()).length).toBe(2);
  const originalPhotos = await photoGeometry();
  await layout.locator('[data-document-region-id]').first().click({ position: { x: 8, y: 8 } });
  const body = page.locator('.document-flow-prosemirror');
  await expect(body).toBeFocused();
  const text = longText(65);
  await page.keyboard.insertText(text);

  const tabs = page.getByTestId('document-page-navigation').getByRole('tab');
  await expect(tabs).not.toHaveCount(4);
  await expect(body).toContainText('EndWitness');
  await expect(body).toBeFocused();
  await expect(page.getByTestId('document-overflow-warning')).toHaveCount(0);
  expect(await layout.count()).toBe(0);
  const count = await tabs.count();
  await page.getByTestId(`document-page-tab-${2 + count - 4}`).click();
  await expect(page.getByTestId('document-export-root')).toHaveAttribute('data-page-id', originalNextId!);

  const chunks: string[] = [];
  for (let i = 1; i < 2 + count - 4; i += 1) {
    await page.getByTestId(`document-page-tab-${i}`).click();
    chunks.push(await body.locator('p').first().textContent() || '');
    if (i === 1) {
      await expect.poll(async () => (await photoGeometry()).length).toBe(2);
      const after = await photoGeometry();
      after.forEach((photo, index) => photo.forEach((coordinate, axis) => {
        expect(Math.abs(coordinate - originalPhotos[index][axis])).toBeLessThan(2);
      }));
    }
  }
  expect(chunks.join('')).toBe(text);
});
