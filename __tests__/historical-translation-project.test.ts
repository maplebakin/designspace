import { describe, expect, it } from 'vitest';
import { createHistoricalTranslationProject } from '../src/document/templates/historicalTranslationProject';
import { normalizeDesignSpaceProjectPayload } from '../src/editor/project/projectSchema';

describe('historical translation starter', () => {
  it('retains the physical layout but never carries representative prose or photos', () => {
    const project = createHistoricalTranslationProject();
    expect(project.document.language).toBe('en');
    expect(project.document.folios).toMatchObject({ startingNumber: 49, visible: true });
    expect(project.pages.map((page) => page.columnCount)).toEqual([3, 3, 3, 3]);
    expect(project.pages.map((page) => page.suppressTitle ?? false)).toEqual([false, true, true, true]);
    expect(project.pages[0].dropCap.enabled).toBe(true);
    expect(project.pages.every((page) => page.language === 'en')).toBe(true);
    for (const page of project.pages) {
      expect(page.titleContent.content?.every((node) => !node.content?.length)).toBe(true);
      expect(page.bodyContent.content?.filter((node) => node.type === 'paragraph')
        .every((node) => !node.content?.length)).toBe(true);
    }
    expect(Object.keys(project.assets).sort()).toEqual(['historical-photo-50-left', 'historical-photo-50-right']);
    expect(Object.keys(project.assetMetadata).sort()).toEqual(Object.keys(project.assets).sort());
    expect(project.pages.map((page) => page.imageGroups.length)).toEqual([0, 1, 0, 0]);
    expect(project.pages[1].bodyContent.content?.filter((node) => node.type === 'documentFlowImage')).toHaveLength(2);
  });

  it('creates independent projects and survives normalization', () => {
    const first = createHistoricalTranslationProject();
    const second = createHistoricalTranslationProject();
    expect(first.projectId).not.toBe(second.projectId);
    expect(first.pages[0].id).not.toBe(second.pages[0].id);
    expect(normalizeDesignSpaceProjectPayload(JSON.parse(JSON.stringify(first)), { editorMode: 'document' }).pages)
      .toEqual(first.pages);
  });
});
