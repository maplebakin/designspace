import { expect, test, type Page } from './test-fixtures';
import { createScannedReferenceFixture } from './fixtures/scanned-reference-page';

const PHOTO_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAABmJLR0QA/wD/AP+gvaeTAAABa0lEQVRogeWZS5LDIAxEJXyK3GauNadnNuPQzceQbN8KVeJuBNJTlZN8/fzWkhEla7T1LL6+0q2/v77UrZ69jp7NiMwa9/ps6rHqPA7x63XrPVQ3xlX85vn0vrvcMiNKiRolIu41IyKj/q8a13fcNKu4il/tPMY9ZrrVHrN8+vg0txLSAadVX9+s3/KuOvrZrur5QW5lkU8fv3VjOz+19nkL7hJYH2y+xz637mAb7FrhidxbBwC513wKknvzBXJvuCK5t3yA3E9mAI37YQawuJ/MABr36gvkXn2HDmBwr75A7hvCXQdwuG/dWZDcq47IvemQ3JsXkHu7ECT36kXk3jsAyf1yBjC4f5gBEO7XM4DB/cMMoHBvM4DHvRURyb34FST3mgOReysWknvX8bi330CR3FsM5H4yA3Dc9zOAxb2dk8m9+gK5t9yg3OsePO7b/6Dhr8Mc7u9OlxlA4t4uCsp90yC5Vy8i9+r1B7Q45ELbjS61AAAAAElFTkSuQmCC';

const bodyCopy = [
  'The reconstructed page keeps the upper article readable while photographs remain independently positioned below the columns.',
  'Typing in the body should remain immediate even when the canonical structured compositor has expensive image and reference work to reconcile.',
].join(' ').repeat(12);

const openStructuredReconstruction = async (page: Page) => {
  await page.goto('/');
  await page.getByTestId('dashboard-new-document').click();
  await page.getByTestId('document-project-name').fill('Live structured typing performance');
  await page.getByRole('button', { name: '3 columns' }).click();
  await page.locator('.document-flow-prosemirror').fill(bodyCopy);

  const reference = await createScannedReferenceFixture();
  await page.getByTestId('document-reference-file-input').setInputFiles({
    name: 'typing-reference.pdf',
    mimeType: 'application/pdf',
    buffer: reference.pdf,
  });
  await expect(page.getByTestId('document-reference-layer'))
    .toHaveAttribute('data-reference-image-state', 'loaded', { timeout: 20_000 });
};

const addPhoto = async (page: Page, name: string) => {
  await page.getByTestId('document-image-file-input').setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(PHOTO_PNG_BASE64, 'base64'),
  });
  const sourceImage = page.locator('.document-image-node').last();
  await expect(sourceImage).toBeAttached();
  const imageId = await sourceImage.getAttribute('data-image-id');
  if (!imageId) throw new Error(`Photo ${name} has no persistent image ID`);
  if (await sourceImage.isVisible()) {
    await sourceImage.click();
  } else {
    await page.locator(
      `[data-layout-role="flow-image-hit-target"][data-image-id="${imageId}"]`
    ).click();
  }
  await expect(page.getByTestId('document-image-wrap')).toBeVisible();
  return imageId;
};

const configureSelectedPhoto = async (page: Page, span: 'span-2' | 'span-3') => {
  await page.getByTestId('document-image-wrap').selectOption(span);
  await page.getByTestId('document-image-vertical-anchor')
    .selectOption('page-position');
  await expect(page.getByTestId('document-image-vertical-anchor'))
    .toHaveValue('page-position');
};

const enterStructuredTextEditing = async (page: Page) => {
  const textBand = page.locator(
    '[data-document-span-layout] [data-document-region-id]'
  ).first();
  await expect(textBand).toBeVisible();
  await textBand.click();
  await expect(page.locator('.document-flow-editor__content--structured-text-editing'))
    .toBeVisible();
  const presentation = await page.locator('.document-flow-prosemirror').evaluate(
    (element) => ({
      color: getComputedStyle(element).color,
      caretColor: getComputedStyle(element).caretColor,
      text: element.textContent || '',
    })
  );
  expect(presentation.color).not.toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
  expect(presentation.caretColor).not.toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
  expect(presentation.text).toContain('The reconstructed page');
  expect(await page.locator('.document-flow-prosemirror').evaluate(
    (element) => getComputedStyle(element).columnCount
  )).toBe('1');
};

const leaveStructuredTextEditing = async (page: Page) => {
  await page.locator(
    '.document-span-layout__image-slot .document-image__frame'
  ).first().click({ force: true });
  await expect(page.locator('[data-document-span-layout]'))
    .toHaveAttribute('data-text-editing', 'false');
};

const readTypingDiagnostics = async (page: Page) => page.locator(
  '[data-document-span-layout]'
).evaluate((element) => ({
  inputCount: Number(element.closest('[data-testid="document-flow-editor"]')
    ?.getAttribute('data-typing-input-count')),
  visibleUpdateCount: Number(element.closest('[data-testid="document-flow-editor"]')
    ?.getAttribute('data-typing-visible-update-count')),
  lastInputToVisibleMs: Number(element.closest('[data-testid="document-flow-editor"]')
    ?.getAttribute('data-typing-last-input-to-visible-ms')),
  modelBuildCount: Number(element.getAttribute('data-layout-model-build-count')),
  lastModelBuildDurationMs: Number(
    element.getAttribute('data-last-layout-build-duration-ms')
  ),
  totalModelBuildDurationMs: Number(
    element.getAttribute('data-total-layout-build-duration-ms')
  ),
  measurementCount: Number(
    element.getAttribute('data-structured-measurement-count')
  ),
  measurementDurationMs: Number(
    element.getAttribute('data-structured-measurement-duration-ms')
  ),
  totalMeasurementCount: Number(
    element.getAttribute('data-total-structured-measurement-count')
  ),
  totalMeasurementDurationMs: Number(
    element.getAttribute('data-total-structured-measurement-duration-ms')
  ),
}));

const readStateChurnDiagnostics = async (page: Page) => page.getByTestId(
  'document-editor-shell'
).evaluate((element) => {
  const number = (name: string) => Number(element.getAttribute(name) || 0);
  return {
    shellRenders: number('data-state-churn-shell-renders'),
    projectSubscriberUpdates: number('data-state-churn-project-subscriber-updates'),
    projectReplacements: number('data-state-churn-project-replacements'),
    projectChangeNotifications: number('data-state-churn-project-change-notifications'),
    updatePage: number('data-state-churn-update-page-count'),
    updateBodyContent: number('data-state-churn-update-body-count'),
    updateTitleContent: number('data-state-churn-update-title-count'),
    normalize: number('data-state-churn-normalize-count'),
    equivalence: number('data-state-churn-equivalence-count'),
    omitMetadata: number('data-state-churn-omit-count'),
    groupCollect: number('data-state-churn-group-collect-count'),
    groupRepair: number('data-state-churn-group-repair-count'),
    authoredDiff: number('data-state-churn-diff-count'),
    authoredProjection: number('data-state-churn-projection-count'),
    toolbar: number('data-state-churn-toolbar-count'),
    draftFlushes: number('data-state-churn-draft-flushes'),
    fastTextCommits: number('data-state-churn-fast-text-commits'),
    overflowMeasures: number('data-state-churn-overflow-count'),
    overflowMeasureMs: number('data-state-churn-overflow-ms'),
    proseMirrorMs: number('data-state-churn-prosemirror-ms'),
    shellUpdateMs: number('data-state-churn-shell-update-ms'),
    updatePageMs: number('data-state-churn-update-page-ms'),
    normalizeMs: number('data-state-churn-normalize-ms'),
    equivalenceMs: number('data-state-churn-equivalence-ms'),
    omitMetadataMs: number('data-state-churn-omit-ms'),
    groupRepairMs: number('data-state-churn-group-repair-ms'),
    authoredProjectionMs: number('data-state-churn-projection-ms'),
    toolbarMs: number('data-state-churn-toolbar-ms'),
  };
});

const startLatencyDiagnostics = async (page: Page) => {
  await page.evaluate(() => {
    const diagnostics = (window as Window & {
      __designSpaceTypingLatencyDiagnostics?: {
        start: (root: HTMLElement) => void;
      };
    }).__designSpaceTypingLatencyDiagnostics;
    const root = document.querySelector<HTMLElement>('.document-flow-prosemirror');
    if (!diagnostics || !root) throw new Error('Typing latency diagnostics unavailable');
    diagnostics.start(root);
  });
};

const readLatencyDiagnostics = async (page: Page) => page.evaluate(() => {
  const diagnostics = (window as Window & {
    __designSpaceTypingLatencyDiagnostics?: { get: () => unknown };
  }).__designSpaceTypingLatencyDiagnostics;
  if (!diagnostics) throw new Error('Typing latency diagnostics unavailable');
  return diagnostics.get() as {
    counters: {
      lifecycleUiNotifications: number;
      lifecycleSubscriberInvocations: number;
      unifiedBridgeRenders: number;
      unifiedSessionRenders: number;
    };
  };
});

test.describe('structured live typing performance', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test('keeps live typing immediate while bounding structured composition', async ({ page }) => {
    test.slow();
    await openStructuredReconstruction(page);
    await addPhoto(page, 'typing-photo-a.png');
    await configureSelectedPhoto(page, 'span-2');
    await page.getByTestId('document-image-caption').fill('Photo A');
    await addPhoto(page, 'typing-photo-b.png');
    await configureSelectedPhoto(page, 'span-2');
    await page.getByTestId('document-image-caption').fill('Photo B');

    await enterStructuredTextEditing(page);
    await startLatencyDiagnostics(page);

    const before = await readTypingDiagnostics(page);
    const beforeStateChurn = await readStateChurnDiagnostics(page);
    const beforeLatency = await readLatencyDiagnostics(page);
    const sentence = ' Immediate structured typing feedback must stay responsive.';
    await page.locator('.document-flow-prosemirror').type(sentence, { delay: 45 });
    await expect.poll(async () => (await readTypingDiagnostics(page)).inputCount)
      .toBeGreaterThanOrEqual(sentence.length);
    await page.waitForTimeout(250);
    const after = await readTypingDiagnostics(page);
    const afterStateChurn = await readStateChurnDiagnostics(page);
    const afterLatency = await readLatencyDiagnostics(page);
    console.log('structured typing diagnostics', {
      before,
      after,
      beforeStateChurn,
      afterStateChurn,
      inputToVisibleMs: after.lastInputToVisibleMs,
      modelBuildsDuringBurst: after.modelBuildCount - before.modelBuildCount,
      lifecycleNotificationsDuringBurst:
        afterLatency.counters.lifecycleUiNotifications
        - beforeLatency.counters.lifecycleUiNotifications,
      bridgeRendersDuringBurst:
        afterLatency.counters.unifiedBridgeRenders
        - beforeLatency.counters.unifiedBridgeRenders,
    });

    expect(after.inputCount - before.inputCount).toBe(sentence.length);
    expect(after.modelBuildCount - before.modelBuildCount)
      .toBeLessThan(sentence.length / 2);
    expect(after.visibleUpdateCount).toBeGreaterThan(before.visibleUpdateCount);
    expect(afterStateChurn.projectReplacements - beforeStateChurn.projectReplacements)
      .toBeLessThanOrEqual(1);
    expect(afterStateChurn.updatePage - beforeStateChurn.updatePage).toBe(0);
    expect(afterStateChurn.normalize - beforeStateChurn.normalize).toBeLessThanOrEqual(1);
    expect(afterStateChurn.equivalence - beforeStateChurn.equivalence).toBe(0);
    expect(afterStateChurn.groupRepair - beforeStateChurn.groupRepair).toBe(0);
    expect(afterLatency.counters.lifecycleUiNotifications
      - beforeLatency.counters.lifecycleUiNotifications).toBeLessThanOrEqual(2);
    expect(afterLatency.counters.lifecycleSubscriberInvocations
      - beforeLatency.counters.lifecycleSubscriberInvocations).toBeLessThanOrEqual(2);

    // The final composition must contain all text, whether the last live
    // refresh already completed or leaving the editor flushes pending work.
    await leaveStructuredTextEditing(page);
    await expect.poll(async () => (
      await page.locator('[data-document-span-layout] [data-document-fragment-id]').allTextContents()
    ).join('')).toContain(sentence.trim());
    await expect(page.locator('.document-flow-prosemirror'))
      .toContainText(sentence);
  });

  test('keeps a five-second burst responsive and postpones autosave while bounding composition', async ({ page }) => {
    test.slow();
    await openStructuredReconstruction(page);
    await addPhoto(page, 'long-typing-photo-a.png');
    await configureSelectedPhoto(page, 'span-2');
    await page.getByTestId('document-image-caption').fill('Photo A');
    await addPhoto(page, 'long-typing-photo-b.png');
    await configureSelectedPhoto(page, 'span-2');
    await page.getByTestId('document-image-caption').fill('Photo B');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('document-save-status')).toHaveText(/saved/i);
    await enterStructuredTextEditing(page);

    const layout = await readTypingDiagnostics(page);
    const beforeStateChurn = await readStateChurnDiagnostics(page);
    const baselineAutosaves = Number(
      await page.getByTestId('unified-project-header')
        .getAttribute('data-autosave-invocations')
    );
    const burst = 'The editor must keep every character visible while the historical page remains composed. ';
    await page.locator('.document-flow-prosemirror').type(burst, { delay: 55 });
    const duringBurst = await readTypingDiagnostics(page);
    const duringBurstStateChurn = await readStateChurnDiagnostics(page);
    expect(duringBurst.inputCount - layout.inputCount).toBe(burst.length);
    expect(duringBurst.modelBuildCount - layout.modelBuildCount)
      .toBeLessThan(burst.length / 2);
    expect(duringBurstStateChurn.projectReplacements)
      .toBe(beforeStateChurn.projectReplacements);
    expect(duringBurstStateChurn.updatePage)
      .toBe(beforeStateChurn.updatePage);
    expect(duringBurstStateChurn.normalize)
      .toBe(beforeStateChurn.normalize);
    expect(duringBurstStateChurn.equivalence)
      .toBe(beforeStateChurn.equivalence);
    expect(duringBurstStateChurn.groupRepair)
      .toBe(beforeStateChurn.groupRepair);
    expect(Number(
      await page.getByTestId('unified-project-header')
        .getAttribute('data-autosave-invocations')
    )).toBe(baselineAutosaves);
    await expect(page.locator('.document-flow-prosemirror'))
      .toContainText(burst);
    console.log('structured five-second typing diagnostics', {
      duringBurst,
      beforeStateChurn,
      duringBurstStateChurn,
      baselineAutosaves,
      typedCharacters: burst.length,
    });

    await leaveStructuredTextEditing(page);
    await expect.poll(async () => (
      await page.locator('[data-document-span-layout] [data-document-fragment-id]').allTextContents()
    ).join('')).toContain(burst.trim());
    await expect.poll(async () => Number(
      await page.getByTestId('unified-project-header')
        .getAttribute('data-autosave-invocations')
    ), { timeout: 6_000 }).toBe(baselineAutosaves + 1);
  });
  test('recomposes wrapped text during an editing pause without leaving the editor', async ({ page }) => {
    test.slow();
    await openStructuredReconstruction(page);
    await addPhoto(page, 'idle-reflow-photo.png');
    await configureSelectedPhoto(page, 'span-2');
    await page.getByTestId('document-image-caption').fill('Reflow reference photo');
    await enterStructuredTextEditing(page);

    const layout = page.locator('[data-document-span-layout]');
    const body = page.locator('.document-flow-prosemirror');
    await body.press('ControlOrMeta+Home');
    const before = await readTypingDiagnostics(page);
    const frame = page.locator('.document-span-layout__image-slot .document-image__frame').first();
    const photoBefore = await frame.boundingBox();
    expect(photoBefore).not.toBeNull();

    await body.type('ReflowProbe ', { delay: 20 });
    await expect(body).toContainText('ReflowProbe');
    const caret = await layout.getAttribute('data-document-selection-from');
    await expect.poll(async () => (await readTypingDiagnostics(page)).modelBuildCount, {
      timeout: 10_000,
    }).toBeGreaterThan(before.modelBuildCount);
    await expect.poll(async () => (
      await layout.locator('[data-document-fragment-id]').allTextContents()
    ).join(''), { timeout: 10_000 }).toContain('ReflowProbe');
    await expect(layout).toHaveAttribute('data-text-editing', 'true');
    await expect(layout).toHaveAttribute('data-document-selection-from', caret!);
    await expect(body).toBeFocused();
    const photoAfter = await frame.boundingBox();
    expect(photoAfter).not.toBeNull();
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(photoAfter![key] - photoBefore![key])).toBeLessThan(2);
    }
    await page.keyboard.type('Continued');
    await expect(body).toContainText('ReflowProbe Continued');
  });

  test('updates canonical text before a sustained typing burst ends', async ({ page }) => {
    test.slow();
    await openStructuredReconstruction(page);
    await addPhoto(page, 'continuous-reflow-photo.png');
    await configureSelectedPhoto(page, 'span-2');
    await enterStructuredTextEditing(page);

    const layout = page.locator('[data-document-span-layout]');
    const body = page.locator('.document-flow-prosemirror');
    await body.press('ControlOrMeta+Home');
    const frame = page.locator('.document-span-layout__image-slot .document-image__frame').first();
    const photoBefore = await frame.boundingBox();
    expect(photoBefore).not.toBeNull();

    // Observe the real composed page throughout the keyboard burst, without
    // introducing an idle gap by polling between groups of keystrokes.
    await layout.evaluate((root) => {
      const host = root.closest('[data-testid="document-flow-editor"]')!;
      const baseline = Number(host.getAttribute('data-typing-input-count'));
      const observer = new MutationObserver(() => {
        const count = Number(host.getAttribute('data-typing-input-count')) - baseline;
        const painted = Array.from(root.querySelectorAll('[data-document-fragment-id]'))
          .map((fragment) => fragment.textContent || '').join('');
        if (count > 8 && count < 75 && painted.includes('LiveFlowProbe')
          && root.getAttribute('data-text-editing') === 'true') {
          root.setAttribute('data-test-live-reflow-observed', 'true');
          observer.disconnect();
        }
      });
      observer.observe(root, { childList: true, subtree: true, characterData: true });
    });
    const before = await readTypingDiagnostics(page);
    const burst = 'LiveFlowProbe The surrounding columns must update before the author finishes this sentence. ';
    await page.keyboard.type(burst, { delay: 45 });
    const after = await readTypingDiagnostics(page);
    expect(after.inputCount - before.inputCount).toBe(burst.length);
    await expect(layout).toHaveAttribute('data-test-live-reflow-observed', 'true');
    expect(after.modelBuildCount).toBeGreaterThan(before.modelBuildCount);
    expect(after.modelBuildCount - before.modelBuildCount).toBeLessThan(burst.length / 2);
    await expect(body).toBeFocused();
    await expect(layout).toHaveAttribute('data-text-editing', 'true');
    await expect.poll(async () => (
      await layout.locator('[data-document-fragment-id]').allTextContents()
    ).join(''), { timeout: 10_000 }).toContain(burst.trim());
    const photoAfter = await frame.boundingBox();
    expect(photoAfter).not.toBeNull();
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(photoAfter![key] - photoBefore![key])).toBeLessThan(2);
    }
    await page.keyboard.type('StillEditing');
    await expect(body).toContainText('StillEditing');
  });

});
