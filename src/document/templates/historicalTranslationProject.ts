import { v4 as uuidv4 } from 'uuid';
import {
  normalizeDesignSpaceProjectPayload,
  type DocumentProjectPayload,
} from '../../editor/project/projectSchema';
import type { DocumentContentJson } from '../types/documentProject';
import {
  createHistoricalBookFixtureProject,
  HISTORICAL_BOOK_FIXTURE_ASSET_IDS,
} from '../fixtures/historicalBookFixtures';

const blankParagraph = (): DocumentContentJson => ({
  type: 'paragraph',
  attrs: { documentStyleId: 'body' },
});

const blankStory = (): DocumentContentJson => ({
  type: 'doc',
  content: [blankParagraph()],
});

/**
 * An authoring starter, not a transcription. Reuse only the established page
 * geometry and the two source photographs; no sample prose or fake imagery
 * may enter an actual historical document.
 */
export const createHistoricalTranslationProject = (): DocumentProjectPayload => {
  const layout = createHistoricalBookFixtureProject();
  const projectId = uuidv4();
  const projectName = 'Historical Article Translation';
  const now = new Date().toISOString();
  const retainedAssetIds = [
    HISTORICAL_BOOK_FIXTURE_ASSET_IDS.page50Left,
    HISTORICAL_BOOK_FIXTURE_ASSET_IDS.page50Right,
  ];
  for (const id of retainedAssetIds) {
    if (!layout.assets?.[id] || !layout.assetMetadata?.[id]) {
      throw new Error('The historical source photographs are unavailable.');
    }
  }
  const pages = layout.pages.map((page, index) => {
    const sourcePhotos = index === 1
      ? (page.bodyContent.content ?? []).filter((node) =>
        node.type === 'documentFlowImage'
        && retainedAssetIds.some((id) => node.attrs?.assetId === id))
      : [];
    return {
      ...page,
      id: uuidv4(),
      name: `Page ${49 + index}`,
      language: 'en',
      titleContent: blankStory(),
      suppressTitle: index !== 0,
      bodyContent: {
        type: 'doc',
        content: [blankParagraph(), ...sourcePhotos, ...(sourcePhotos.length ? [blankParagraph()] : [])],
      },
      imageGroups: index === 1 ? page.imageGroups : [],
    };
  });

  return normalizeDesignSpaceProjectPayload({
    ...layout,
    projectId,
    projectName,
    metadata: { ...layout.metadata, name: projectName },
    createdAt: now,
    updatedAt: now,
    lastUpdated: now,
    document: { ...layout.document, language: 'en' },
    pages,
    assets: Object.fromEntries(retainedAssetIds.map((id) => [id, layout.assets?.[id]])),
    assetMetadata: Object.fromEntries(retainedAssetIds.map((id) => [id, layout.assetMetadata?.[id]])),
    activePageIndex: 0,
  }, { editorMode: 'document', projectId, projectName, now }) as DocumentProjectPayload;
};
