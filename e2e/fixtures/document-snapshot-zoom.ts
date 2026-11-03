import { expect, type Page } from '../test-fixtures';

/** Compare page artwork at the reviewed scale, independent of toolbar height. */
export const useDocumentSnapshotZoom = async (page: Page) => {
  // Disable fit mode through its ordinary manual-zoom transition first.
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.evaluate(async () => {
    const modulePath = '/src/document/state/documentStore.ts';
    const { useDocumentStore } = await import(modulePath);
    // Historical Letter baselines were reviewed with a 798px-tall sheet.
    const state = useDocumentStore.getState();
    const project = state.project;
    const heightIn = project.pages[project.activePageIndex || 0].size.heightIn;
    state.setZoom(798 / (heightIn * 96));
  });
  await expect.poll(async () => (
    await page.getByTestId('document-page').boundingBox()
  )?.height).toBeCloseTo(798, 3);
};
