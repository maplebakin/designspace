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
