import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { ReplaceStep } from '@tiptap/pm/transform';
import { splitDocumentOverflow } from '../services/documentOverflowPagination';
import { PublishingPanel } from './PublishingPanel';
import { DocumentReview } from './DocumentReview';
import { deliverFile } from '../../editor/services/fileDeliveryService';
import { sanitizeExportBaseName } from '../../editor/utils/exportFileName';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Editor, JSONContent } from '@tiptap/core';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { v4 as uuidv4 } from 'uuid';
import { useDocumentStore } from '../state/documentStore';
import {
  createDocumentIdleMode,
  createTextEditingMode,
  createPhotoManipulationMode,
} from '../../editor/session/interactionMode';
import type { AuthoredRevisionEvent } from '../../editor/session/authoredRevision';
import type {
  DocumentImageGroup,
  DocumentFlowImageWrap,
  DocumentOverlayImage,
  ScanReference,
} from '../types/documentProject';
import {
  findDocumentImageGroupForImage,
  normalizeDocumentImageGroupGapPx,
  removeDocumentImageIdsFromGroups,
  removeDocumentImageGroup,
} from '../model/documentImageGroups';
import { findMissingDocumentAssetIds } from '../model/documentAssets';
import {
  ingestDocumentImage,
  isSafeDocumentImageSource,
  type DocumentAsset,
} from '../services/documentAssetService';
import { ingestImageFromClipboardEvent } from '../services/documentClipboardService';
import {
  DocumentReferenceError,
  ingestDocumentReference,
} from '../services/documentReferenceService';
import {
  documentExportService,
  type DocumentExportDiagnostics,
} from '../services/documentExportService';
import {
  getDeliverySuccessLocation,
  type FileBatchDeliveryResult,
  type FileDeliveryResult,
} from '../../editor/services/fileDeliveryService';
import { isTauriRecoveryAvailable } from '../../editor/recovery/recoveryClient';
import {
  canMoveSelectedStructuredImage,
  clampDocumentImageXOffset,
  DOCUMENT_IMAGE_NODE_NAMES,
  findDocumentImagePositionById,
  findDocumentImagePositions,
  getDocumentImageSpanDimensions,
  normalizeDocumentImageAttributes,
  type DocumentImageAttributes,
  type DocumentImageMoveDirection,
  type DocumentImageReplaceRequest,
} from '../extensions/DocumentImageExtension';
import {
  documentPixelsToPoints,
  documentPointsToPixels,
  normalizeDocumentFontSize,
} from '../extensions/DocumentTextStyleExtension';
import {
  normalizeDocumentBlockStyleId,
  type DocumentBlockStyleId,
} from '../extensions/DocumentBlockStyleExtension';
import type {
  DocumentFlowControl,
} from '../extensions/DocumentFlowControlExtension';
import {
  commitStructuredDocumentImagePosition,
  commitStructuredDocumentImageBatch,
  DOCUMENT_IMAGE_GROUPS_TRANSACTION_META,
  DOCUMENT_IMAGE_GEOMETRY_TRANSACTION_META,
  DOCUMENT_IMAGE_CONTENT_TRANSACTION_META,
  FlowEditor,
  getDocumentImageById,
  getSelectedDocumentImage,
  type DocumentDropContext,
  type SelectedDocumentImage,
} from './FlowEditor';
import {
  buildMultiDocumentSpanLayoutModel,
  measureDocumentPagePositionOriginOffsetPx,
  moveRectangleWithoutCollisions,
} from './StructuredDocumentSpanLayout';
import {
  TitleEditor,
  type DocumentEditorRegion,
} from './TitleEditor';
import { DocumentPageView } from './DocumentPageView';
import { DocumentPageNavigation } from './DocumentPageNavigation';
import {
  mountCommittedDocumentExportPages,
} from './DocumentProjectExportRenderer';
import {
  DocumentToolbar,
  type DocumentImageLayoutMode,
  type DocumentImageInspectorValue,
  type DocumentTextFormatState,
} from './DocumentToolbar';
import { DocumentTopBar } from './DocumentTopBar';
import { DocumentSidebar } from './DocumentSidebar';
import { DocumentZoomControls } from './DocumentZoomControls';
import { calculateFitPageZoom } from '../utils/documentViewport';
import {
  constrainDocumentPageMargins,
  updateDocumentPagePaper,
  type DocumentPageOrientation,
} from '../utils/documentPageOrientation';
import { DEFAULT_DOCUMENT_PAPER_COLOR } from '../utils/documentColor';
import {
  getDocumentFolioNumber,
  resolveDocumentPhysicalMargins,
} from '../layout/pageGeometry';
import {
  getDocumentTypographyCssVariables,
} from '../typography/documentTypographyCss';
import type {
  DocumentNamedStyleRegistry,
} from '../typography/documentTypography';
import {
  getDocumentLiveTextDiagnostics,
  measureDocumentLiveTextMetric,
  recordDocumentDraftFlush,
  recordDocumentProjectChangeNotification,
  recordDocumentProjectSubscriberUpdate,
  recordDocumentShellRender,
} from '../services/documentLiveTextDiagnostics';
import {
  measureDocumentTypingLatency,
  recordDocumentTypingLatencyCounter,
} from '../services/documentTypingLatencyDiagnostics';
import type { SelectionEvent } from '../../editor/session/projectSession';
import type { PageAssetEffect } from '../../editor/session/projectMutation';
import {
  EMPTY_DOCUMENT_SELECTION_PROJECTION,
  documentSelectionProjectionsAreEqual,
  projectDocumentImageSelection,
  projectDocumentOverlaySelection,
  projectDocumentTextSelection,
  type DocumentSelectionProjection,
} from '../state/documentSelectionProjection';
import {
  createDocumentLiveDraftScope,
  flushDocumentLiveDrafts,
  type DocumentLiveDraftScope,
} from '../services/documentLiveDraft';
import {
  createDocumentHistory,
  type DocumentHistory,
  type DocumentHistoryState,
} from '../state/documentHistory';
import '../styles/document-page.css';
import '../styles/document-print.css';

type DocumentEditorShellProps = {
  onBackToDashboard?: () => void;
  onSelectionEvent?: (event: SelectionEvent) => void;
  /** Records history replay as an authored lifecycle revision. */
  onAuthoredMutation?: (event?: AuthoredRevisionEvent) => void;
  useSharedChrome?: boolean;
  onRegisterFitPage?: (fitPage: (() => void) | null) => void;
  /** Optional for standalone legacy mounts; required by the routed lifecycle adapter. */
  onCommittedMutation?: (mutation: DocumentCommittedMutation) => void;
};

export type DocumentCommittedMutation =
  | Readonly<{
      action: 'modify-structured-title-content' | 'modify-structured-body-content';
      pageId: string;
    }>
  | Readonly<{
      action: 'add-page' | 'duplicate-page' | 'remove-page' | 'reorder-page';
      pageId: string;
    }>
  | Readonly<{
      action: 'modify-document-style-metadata';
      pageId: string;
    }>
  | Readonly<{
      action: 'modify-document-metadata';
      pageId: string;
    }>
  | Readonly<{
      action: 'modify-document-reference';
      pageId: string;
      assetEffect?: PageAssetEffect;
    }>
  | Readonly<{
      action: 'modify-structured-image-metadata';
      pageId: string;
      imageId: string;
      assetEffect?: PageAssetEffect;
    }>
  | Readonly<{
      action: 'modify-structured-image-layout';
      pageId: string;
      imageId?: string;
    }>
  | Readonly<{
      action: 'modify-structured-image-group';
      pageId: string;
      groupId: string;
    }>
  | Readonly<{
      action: 'modify-structured-geometry';
      overlayId: string;
    }>
  | Readonly<{
      action: 'modify-page-metadata';
      pageId: string;
    }>
  | Readonly<{
      action: 'add-structured-overlay' | 'remove-structured-overlay';
      overlayId: string;
      assetEffect: PageAssetEffect;
    }>
  | Readonly<{
      action:
        | 'add-structured-flow-image'
        | 'remove-structured-flow-image'
        | 'remove-structured-inline-image';
      pageId: string;
      flowImageId: string;
      assetEffect: PageAssetEffect;
    }>;

const notifyCommittedMutation = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  mutation: DocumentCommittedMutation
) => {
  recordDocumentProjectChangeNotification();
  if (!callback) return;
  try {
    callback(mutation);
  } catch (error) {
    // The shared route depends on this committed observation. Preserve the
    // engine action while exposing a delivery failure to the host console.
    console.error(
      '[project-lifecycle] Document committed observation callback failed.',
      error,
    );
  }
};

const notifyCommittedOverlayGeometry = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  overlayId: string
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-structured-geometry',
    overlayId,
  });
};

const notifyCommittedOverlayLifecycle = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  action: 'add-structured-overlay' | 'remove-structured-overlay',
  overlayId: string,
  assetEffect: PageAssetEffect
) => {
  notifyCommittedMutation(callback, {
    action,
    overlayId,
    assetEffect,
  });
};

const notifyCommittedPageMetadata = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-page-metadata',
    pageId,
  });
};

const notifyCommittedPageCommand = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  action: 'add-page' | 'duplicate-page' | 'remove-page' | 'reorder-page',
  pageId: string
) => {
  if (!pageId) return;
  notifyCommittedMutation(callback, { action, pageId });
};

const notifyCommittedStructuredContent = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  action: 'modify-structured-title-content' | 'modify-structured-body-content',
  pageId: string
) => {
  notifyCommittedMutation(callback, { action, pageId });
};

const isDocumentImageNodeName = (name: string) => (
  DOCUMENT_IMAGE_NODE_NAMES.some((candidate) => candidate === name)
);

const notifyCommittedDocumentStyleMetadata = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-document-style-metadata',
    pageId,
  });
};

const notifyCommittedDocumentMetadata = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-document-metadata',
    pageId,
  });
};

const notifyCommittedDocumentReference = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string,
  assetEffect?: PageAssetEffect
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-document-reference',
    pageId,
    ...(assetEffect ? { assetEffect } : {}),
  });
};

const notifyCommittedStructuredImageMetadata = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string,
  imageId: string,
  assetEffect?: PageAssetEffect
) => {
  if (!pageId || !imageId) return;
  notifyCommittedMutation(callback, {
    action: 'modify-structured-image-metadata',
    pageId,
    imageId,
    ...(assetEffect ? { assetEffect } : {}),
  });
};

const notifyCommittedStructuredImageLayout = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string,
  imageId?: string
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-structured-image-layout',
    pageId,
    ...(imageId ? { imageId } : {}),
  });
};

const notifyCommittedStructuredImageGroup = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  pageId: string,
  groupId: string
) => {
  notifyCommittedMutation(callback, {
    action: 'modify-structured-image-group',
    pageId,
    groupId,
  });
};

const findDocumentFlowImagePositions = (
  editor: Editor,
  imageId: string
) => findDocumentImagePositions(editor, imageId, 'documentFlowImage');

const getActiveDocumentPageId = () => {
  const project = useDocumentStore.getState().project;
  return project?.pages.find(
    (_page, index) => index === project.activePageIndex
  )?.id;
};

type DocumentImageOperationContext = Readonly<{
  sessionIdentity: string;
  projectIdentity: string | null;
  pageId: string;
  position?: number;
  imageId?: string;
}>;

const captureDocumentImageOperationContext = ({
  position,
  imageId,
}: Pick<DocumentImageOperationContext, 'position' | 'imageId'> = {}): DocumentImageOperationContext | null => {
  const state = useDocumentStore.getState();
  const activePageIndex = state.project
    ? Math.max(0, Math.min(
        state.project.pages.length - 1,
        Math.trunc(state.project.activePageIndex ?? 0)
      ))
    : 0;
  const pageId = state.project?.pages[activePageIndex]?.id;
  if (!pageId) return null;
  return {
    sessionIdentity: state.sessionIdentity,
    projectIdentity: state.currentLibraryProjectId || null,
    pageId,
    ...(position === undefined ? {} : { position }),
    ...(imageId ? { imageId } : {}),
  };
};

const ownsDocumentImageOperation = (context: DocumentImageOperationContext) => {
  const state = useDocumentStore.getState();
  const activePageIndex = state.project
    ? Math.max(0, Math.min(
        state.project.pages.length - 1,
        Math.trunc(state.project.activePageIndex ?? 0)
      ))
    : 0;
  const activePageId = state.project?.pages[activePageIndex]?.id;
  return state.sessionIdentity === context.sessionIdentity
    && (state.currentLibraryProjectId || null) === context.projectIdentity
    && activePageId === context.pageId;
};

const notifyCommittedFlowImageLifecycle = (
  callback: DocumentEditorShellProps['onCommittedMutation'],
  action:
    | 'add-structured-flow-image'
    | 'remove-structured-flow-image'
    | 'remove-structured-inline-image',
  pageId: string,
  flowImageId: string,
  assetEffect: PageAssetEffect
) => {
  notifyCommittedMutation(callback, {
    action,
    pageId,
    flowImageId,
    assetEffect,
  });
};

const isImageClipboardPaste = (event: ClipboardEvent) => {
  const data = event.clipboardData;
  if (!data) return false;
  if (Array.from(data.items || []).some(
    (item) => item.kind === 'file' && item.type.startsWith('image/')
  )) {
    return true;
  }
  const html = data.getData('text/html');
  if (!html || typeof DOMParser === 'undefined') return false;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(parsed.querySelectorAll('img[src]')).some((image) =>
    isSafeDocumentImageSource(image.getAttribute('src')?.trim() || '')
  );
};

const getInitialImageWidth = (
  asset: DocumentAsset,
  availableColumnWidth: number
) => Math.max(80, Math.min(asset.naturalWidth, availableColumnWidth * 0.82, 340));

const DEFAULT_TEXT_FORMAT_STATE: DocumentTextFormatState = {
  bold: false,
  italic: false,
  underline: false,
  alignment: 'left',
  fontSizePt: documentPixelsToPoints(14),
  blockStyleId: 'body',
  columnBreakBefore: false,
  regionBreakBefore: false,
  keepWithNext: false,
  keepLinesTogether: false,
};

const textFormatStatesAreEqual = (
  left: DocumentTextFormatState,
  right: DocumentTextFormatState
) => (
  left.bold === right.bold
  && left.italic === right.italic
  && left.underline === right.underline
  && left.alignment === right.alignment
  && left.fontSizePt === right.fontSizePt
  && left.blockStyleId === right.blockStyleId
  && left.columnBreakBefore === right.columnBreakBefore
  && left.regionBreakBefore === right.regionBreakBefore
  && left.keepWithNext === right.keepWithNext
  && left.keepLinesTogether === right.keepLinesTogether
);

const readSelectionFontSize = (
  editor: Editor,
  defaultFontSizePx: number
): number | 'mixed' => {
  const { selection, storedMarks } = editor.state;
  if (selection.empty) {
    const activeAttributes = editor.getAttributes('documentTextStyle');
    const activeFontSizePx = normalizeDocumentFontSize(
      activeAttributes.fontSizePx
    );
    if (activeFontSizePx !== null) {
      return documentPixelsToPoints(activeFontSizePx);
    }
    const cursorMark = (storedMarks || selection.$from.marks())
      .find((mark) => mark.type.name === 'documentTextStyle');
    const cursorFontSizePx = normalizeDocumentFontSize(
      cursorMark?.attrs.fontSizePx
    );
    return documentPixelsToPoints(cursorFontSizePx ?? defaultFontSizePx);
  }

  const fontSizes = new Set<number>();
  editor.state.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (!node.isText) return;
    const mark = node.marks.find(
      (candidate) => candidate.type.name === 'documentTextStyle'
    );
    const fontSizePx = normalizeDocumentFontSize(mark?.attrs.fontSizePx);
    fontSizes.add(documentPixelsToPoints(fontSizePx ?? defaultFontSizePx));
  });
  if (fontSizes.size > 1) return 'mixed';
  return fontSizes.values().next().value
    ?? documentPixelsToPoints(defaultFontSizePx);
};

const readTextFormatState = (
  editor: Editor,
  styles: DocumentNamedStyleRegistry,
  defaultBlockStyleId: DocumentBlockStyleId
): DocumentTextFormatState => {
  const paragraphAttributes = editor.getAttributes('paragraph');
  const blockStyleId = normalizeDocumentBlockStyleId(
    paragraphAttributes.documentStyleId,
    defaultBlockStyleId
  );
  const paragraphAlignment = paragraphAttributes.textAlign;
  const alignment =
    paragraphAlignment === 'left'
    || paragraphAlignment === 'center'
    || paragraphAlignment === 'right'
    || paragraphAlignment === 'justify'
      ? paragraphAlignment
      : styles[blockStyleId].alignment;
  return {
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    underline: editor.isActive('underline'),
    alignment,
    fontSizePt: readSelectionFontSize(
      editor,
      styles[blockStyleId].fontSizePx
    ),
    blockStyleId,
    columnBreakBefore: paragraphAttributes.documentColumnBreakBefore === true,
    regionBreakBefore: paragraphAttributes.documentRegionBreakBefore === true,
    keepWithNext: paragraphAttributes.documentKeepWithNext === true,
    keepLinesTogether: paragraphAttributes.documentKeepLinesTogether === true,
  };
};

export const DocumentEditorShell: React.FC<DocumentEditorShellProps> = ({
  onBackToDashboard,
  onSelectionEvent,
  onAuthoredMutation,
  useSharedChrome = false,
  onRegisterFitPage,
  onCommittedMutation,
}) => {
  recordDocumentShellRender();
  recordDocumentTypingLatencyCounter('documentShellRenders');
  const project = useDocumentStore((state) => state.project);
  const sessionIdentity = useDocumentStore((state) => state.sessionIdentity);
  const saveStatus = useDocumentStore((state) => state.saveStatus);
  const zoom = useDocumentStore((state) => state.zoom);
  const interactionMode = useDocumentStore((state) => state.interactionMode);
  const isReferenceAdjustMode = interactionMode.kind === 'reference-adjustment';
  // Store selection fields remain compatibility state for older adapters. The
  // render tree below consumes the editor selection projection instead.
  const selectedOverlayStoreId = useDocumentStore(
    (state) => state.selectedOverlayId
  );
  const selectedFlowImageStoreId = useDocumentStore(
    (state) => state.selectedFlowImageId
  );
  const isOverflowing = useDocumentStore((state) => state.isOverflowing);
  const toastMessage = useDocumentStore((state) => state.toastMessage);
  const updatePage = useDocumentStore((state) => state.updatePage);
  const updateDocumentBackground = useDocumentStore(
    (state) => state.updateDocumentBackground
  );
  const updateDocumentLanguage = useDocumentStore(
    (state) => state.updateDocumentLanguage
  );
  const updateDocumentStyle = useDocumentStore(
    (state) => state.updateDocumentStyle
  );
  const updatePageLanguage = useDocumentStore(
    (state) => state.updatePageLanguage
  );
  const updateDropCap = useDocumentStore((state) => state.updateDropCap);
  const updateFolioSettings = useDocumentStore(
    (state) => state.updateFolioSettings
  );
  const selectPage = useDocumentStore((state) => state.selectPage);
  const addPage = useDocumentStore((state) => state.addPage);
  const duplicatePage = useDocumentStore((state) => state.duplicatePage);
  const removePage = useDocumentStore((state) => state.removePage);
  const reorderPages = useDocumentStore((state) => state.reorderPages);
  const commitTitleContentSnapshot = useDocumentStore(
    (state) => state.commitTitleContentSnapshot
  );
  const commitBodyContentSnapshot = useDocumentStore(
    (state) => state.commitBodyContentSnapshot
  );
  const commitPageImageState = useDocumentStore(
    (state) => state.commitPageImageState
  );
  const updateImageGroups = useDocumentStore((state) => state.updateImageGroups);
  const addAsset = useDocumentStore((state) => state.addAsset);
  const addOverlay = useDocumentStore((state) => state.addOverlay);
  const updateOverlay = useDocumentStore((state) => state.updateOverlay);
  const commitOverlayGeometry = useDocumentStore(
    (state) => state.commitOverlayGeometry
  );
  const nudgeOverlay = useDocumentStore((state) => state.nudgeOverlay);
  const removeOverlay = useDocumentStore((state) => state.removeOverlay);
  const setReference = useDocumentStore((state) => state.setReference);
  const setZoom = useDocumentStore((state) => state.setZoom);
  const setInteractionMode = useDocumentStore((state) => state.setInteractionMode);
  const setReferenceAdjustMode = useDocumentStore((state) => state.setReferenceAdjustMode);
  const setSelectedOverlayStoreId = useDocumentStore(
    (state) => state.setSelectedOverlayId
  );
  const setSelectedFlowImageId = useDocumentStore((state) => state.setSelectedFlowImageId);
  const setOverflowing = useDocumentStore((state) => state.setOverflowing);
  const setToastMessage = useDocumentStore((state) => state.setToastMessage);
  const renameProject = useDocumentStore((state) => state.renameProject);
  const saveProject = useDocumentStore((state) => state.saveProjectWithAcknowledgement);
  const downloadProjectFile = useDocumentStore(
    (state) => state.downloadProjectFileWithAcknowledgement
  );

  const titleEditorRef = useRef<Editor | null>(null);
  const bodyEditorRef = useRef<Editor | null>(null);
  const [bodyEditorForInspector, setBodyEditorForInspector] = useState<Editor | null>(null);
  const paginationCandidateRef = useRef<ProseMirrorNode | null>(null);
  const continuationFocusRef = useRef<{
    pageId: string;
    from: number;
    to: number;
  } | null>(null);
  const handleBodyEditorReady = useCallback((editor: Editor | null) => {
    bodyEditorRef.current = editor;
    setBodyEditorForInspector(editor);
    const pending = continuationFocusRef.current;
    if (!editor || !pending) return;
    // EditorContent can still be reparenting ProseMirror's view when its
    // editor-ready callback runs. Restore the caret after that DOM commit.
    window.requestAnimationFrame(() => {
      if (
        editor.isDestroyed
        || bodyEditorRef.current !== editor
        || continuationFocusRef.current !== pending
        || editor.view.dom.closest<HTMLElement>('[data-page-id]')?.dataset.pageId !== pending.pageId
      ) return;
      continuationFocusRef.current = null;
      paginationCandidateRef.current = editor.state.doc;
      const max = Math.max(1, editor.state.doc.content.size - 1);
      editor.commands.setTextSelection({
        from: Math.max(1, Math.min(pending.from, max)),
        to: Math.max(1, Math.min(pending.to, max)),
      });
      editor.view.dom.focus({ preventScroll: true });
      editor.view.focus();
    });
  }, []);
  const [publishingGrayscale, setPublishingGrayscale] = useState(false);
  const [reviewProject, setReviewProject] = useState<import('../../editor/project/projectSchema').DocumentProjectPayload | null>(null);
  const documentHistoryRef = useRef<DocumentHistory | null>(null);
  if (!documentHistoryRef.current) {
    documentHistoryRef.current = createDocumentHistory();
  }
  const documentHistory = documentHistoryRef.current;
  const [documentHistoryState, setDocumentHistoryState] =
    useState<DocumentHistoryState>(() => documentHistory.getState());
  const exportRootRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const nodeReplaceInputRef = useRef<HTMLInputElement | null>(null);
  const pendingNodeReplaceRef = useRef<DocumentImageReplaceRequest | null>(null);
  const liveDraftScopeRef = useRef<DocumentLiveDraftScope | null>(null);
  const liveDraftLifecycleGenerationRef = useRef(0);
  const pendingTextDraftsRef = useRef(new Map<
    string,
    {
      pageId: string;
      region: DocumentEditorRegion;
      content: JSONContent | null;
    }
  >());
  const draftFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (!liveDraftScopeRef.current) {
    liveDraftScopeRef.current = createDocumentLiveDraftScope();
  }
  const [activeTextRegion, setActiveTextRegion] =
    useState<DocumentEditorRegion>('body');
  const [selectionProjection, setSelectionProjection] =
    useState<DocumentSelectionProjection>(EMPTY_DOCUMENT_SELECTION_PROJECTION);
  const setSelectionProjectionIfChanged = useCallback((
    update:
      | DocumentSelectionProjection
      | ((current: DocumentSelectionProjection) => DocumentSelectionProjection)
  ) => {
    setSelectionProjection((current) => {
      const next = typeof update === 'function'
        ? update(current)
        : update;
      return documentSelectionProjectionsAreEqual(current, next)
        ? current
        : next;
    });
  }, []);
  const selectedStructuredImageIds = selectionProjection.imageIds;
  const selectedImageGroupId = selectionProjection.groupId;
  const focusedTextRegion = selectionProjection.textRegion;
  const selectedOverlayId = selectionProjection.overlayId;
  const [isExporting, setIsExporting] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [fitMode, setFitMode] = useState(true);
  const [textFormatState, setTextFormatState] =
    useState<DocumentTextFormatState>(DEFAULT_TEXT_FORMAT_STATE);
  const toolbarTextRegion = focusedTextRegion || activeTextRegion;

  const activePageIndex = project
    ? Math.max(
        0,
        Math.min(
          project.pages.length - 1,
          Math.trunc(project.activePageIndex ?? 0)
        )
      )
    : 0;
  const page = project?.pages[activePageIndex];
  const paperColor = project?.document.background?.value
    || DEFAULT_DOCUMENT_PAPER_COLOR;
  const folios = project?.document.folios;
  const folioNumber = folios
    ? getDocumentFolioNumber(folios.startingNumber, activePageIndex)
    : activePageIndex + 1;
  const physicalMargins = page
    ? resolveDocumentPhysicalMargins(page.margins, folioNumber)
    : null;
  const previousPageIdRef = useRef(page?.id);
  const assetSources = useMemo(() => project?.assets || {}, [project?.assets]);
  const missingAssetIds = useMemo(
    () => project
      ? findMissingDocumentAssetIds(project.pages, project.assets)
      : [],
    [project]
  );
  const typographyStyle = useMemo(
    () => (
      project && page
        ? getDocumentTypographyCssVariables(
            project.document.styles,
            page.dropCap
          )
        : {}
    ),
    [page, project]
  );

  // Selection is projected once for the shell and all document chrome. The
  // image object below is deliberately re-read from the current PM document
  // by stable ID on every render; its position is never a targeting authority.
  const selectedFlowImage = selectionProjection.primaryImageId
    && bodyEditorRef.current
    ? getDocumentImageById(
        bodyEditorRef.current,
        selectionProjection.primaryImageId
      )
    : null;

  const setSelectedStructuredImageIds = useCallback((
    update: readonly string[]
      | ((current: readonly string[]) => readonly string[])
  ) => {
    setSelectionProjectionIfChanged((current) => {
      const requested = typeof update === 'function'
        ? update(current.imageIds)
        : update;
      const nextImageIds = [...new Set(requested)];
      const primaryImageId = current.primaryImageId
        && nextImageIds.includes(current.primaryImageId)
        ? current.primaryImageId
        : nextImageIds[0] || null;
      const groupId = nextImageIds.length > 1 ? current.groupId : null;
      const mode = groupId
        ? 'image-group'
        : nextImageIds.length > 0
          ? 'image'
          : current.textRegion
            ? 'text'
            : current.overlayId
              ? 'overlay'
              : 'none';
      return {
        ...current,
        pageId: page?.id || current.pageId,
        imageIds: nextImageIds,
        primaryImageId,
        groupId,
        mode,
      };
    });
  }, [page?.id, setSelectionProjectionIfChanged]);

  const setSelectedImageGroupId = useCallback((groupId: string | null) => {
    setSelectionProjectionIfChanged((current) => ({
      ...current,
      pageId: page?.id || current.pageId,
      groupId,
      mode: groupId
        ? 'image-group'
        : current.imageIds.length > 0
          ? 'image'
          : current.textRegion
            ? 'text'
            : current.overlayId
              ? 'overlay'
              : 'none',
    }));
  }, [page?.id, setSelectionProjectionIfChanged]);

  const setImageSelectionProjection = useCallback((
    imageIds: readonly string[],
    primaryImageId: string,
    groupId: string | null = null
  ) => {
    if (page?.id) {
      setInteractionMode(createPhotoManipulationMode(
        sessionIdentity,
        page.id,
        { imageIds, primaryImageId, groupId },
      ));
    }
    setSelectionProjectionIfChanged(
      projectDocumentImageSelection({
        pageId: page?.id || '',
        imageIds,
        primaryImageId,
        groupId,
      })
    );
  }, [page?.id, sessionIdentity, setInteractionMode, setSelectionProjectionIfChanged]);

  const setSelectedFlowImage = useCallback((
    selection: SelectedDocumentImage | null
  ) => {
    if (!selection) {
      // Keep store transitions outside the React state updater. React may
      // evaluate an updater more than once in development; a mode transition
      // inside it could replay a stale cleanup after a newer mode wins.
      // Only the photo owner may be cleared by this compatibility helper. A
      // delayed image cleanup must not steal ownership from an overlay,
      // reference, or text interaction that has already won the transition.
      if (useDocumentStore.getState().interactionMode.kind === 'photo-manipulation') {
        setInteractionMode(createDocumentIdleMode(sessionIdentity, page?.id || null));
      }
      setSelectionProjectionIfChanged((current) => ({
        ...current,
        mode: current.textRegion
          ? 'text'
          : current.overlayId ? 'overlay' : 'none',
        imageIds: [],
        primaryImageId: null,
        groupId: null,
      }));
      return;
    }

    const imageId = selection.attributes.id;
    const imageIds = selectionProjection.imageIds.length > 1
      && selectionProjection.imageIds.includes(imageId)
      ? selectionProjection.imageIds
      : [imageId];
    const groupId = imageIds.length > 1 ? selectionProjection.groupId : null;
    if (page?.id) {
      setInteractionMode(createPhotoManipulationMode(
        sessionIdentity,
        page.id,
        { imageIds, primaryImageId: imageId, groupId },
      ));
    }
    setSelectionProjectionIfChanged((current) => ({
      ...current,
      mode: groupId ? 'image-group' : 'image',
      pageId: page?.id || current.pageId,
      textRegion: null,
      imageIds,
      primaryImageId: imageId,
      groupId,
      overlayId: null,
    }));
  }, [
    page?.id,
    selectionProjection.groupId,
    selectionProjection.imageIds,
    sessionIdentity,
    setInteractionMode,
    setSelectionProjectionIfChanged,
  ]);

  const setTextSelectionRegion = useCallback((
    region: DocumentEditorRegion | null
  ) => {
    if (region && page?.id) {
      setInteractionMode(createTextEditingMode(sessionIdentity, page.id, region));
    } else if (useDocumentStore.getState().interactionMode.kind === 'text-editing') {
      // Blur cleanup only releases text ownership. It must not overwrite a
      // newer overlay/reference/photo transition caused by the same pointer.
      setInteractionMode(createDocumentIdleMode(sessionIdentity, page?.id || null));
    }
    setSelectionProjectionIfChanged((current) => ({
      ...current,
      mode: region ? 'text' : 'none',
      pageId: page?.id || current.pageId,
      textRegion: region,
      imageIds: [],
      primaryImageId: null,
      groupId: null,
      overlayId: null,
    }));
  }, [page?.id, sessionIdentity, setInteractionMode, setSelectionProjectionIfChanged]);

  const setSelectedOverlayId = useCallback((overlayId: string | null) => {
    setSelectedOverlayStoreId(overlayId);
    setSelectionProjectionIfChanged((current) => ({
      ...current,
      mode: overlayId
        ? 'overlay'
        : current.groupId && current.imageIds.length > 1
          ? 'image-group'
          : current.imageIds.length > 0
            ? 'image'
            : current.textRegion ? 'text' : 'none',
      pageId: page?.id || current.pageId,
      textRegion: overlayId ? null : current.textRegion,
      imageIds: overlayId ? [] : current.imageIds,
      primaryImageId: overlayId ? null : current.primaryImageId,
      groupId: overlayId ? null : current.groupId,
      overlayId,
    }));
  }, [page?.id, setSelectedOverlayStoreId, setSelectionProjectionIfChanged]);

  useEffect(() => {
    recordDocumentProjectSubscriberUpdate();
  }, [project]);

  useEffect(() => {
    const history = documentHistory;
    const current = useDocumentStore.getState();
    history.reset(current.project, current.sessionIdentity);
    const unsubscribeStore = useDocumentStore.subscribe((state, previous) => {
      history.observeTransition(
        previous.project,
        state.project,
        {
          previousSessionIdentity: previous.sessionIdentity,
          sessionIdentity: state.sessionIdentity,
        }
      );
    });
    const unsubscribeHistory = history.subscribe(setDocumentHistoryState);
    return () => {
      unsubscribeStore();
      unsubscribeHistory();
    };
  }, [documentHistory]);

  /**
   * Reconcile compatibility selection mirrors with the authoritative editor
   * selection. Older store callers can still seed an overlay selection, while
   * a ProseMirror NodeSelection remains the only source allowed to identify a
   * document image. Normal pointer paths update the projection directly; this
   * bridge only handles programmatic/legacy setters and mount ordering.
   */
  useEffect(() => {
    if (!page) return;
    const editor = bodyEditorRef.current;
    const selectedImage = editor && !editor.isDestroyed
      ? getSelectedDocumentImage(editor)
      : null;
    if (selectedImage) {
      const imageId = selectedImage.attributes.id;
      const currentImageSelection = selectionProjection.imageIds.length > 1
        && selectionProjection.imageIds.includes(imageId)
        ? selectionProjection.imageIds
        : null;
      const imageIds = currentImageSelection
        ? currentImageSelection
        : [imageId];
      const currentGroup = currentImageSelection
        ? selectionProjection.groupId
        : null;
      const nextMode = imageIds.length > 1 && currentGroup
        ? 'image-group'
        : 'image';
      setSelectionProjectionIfChanged((current) => {
        if (
          current.mode === nextMode
          && current.pageId === page.id
          && current.textRegion === null
          && current.primaryImageId === imageId
          && current.groupId === currentGroup
          && current.overlayId === null
          && current.imageIds.length === imageIds.length
          && current.imageIds.every((id, index) => id === imageIds[index])
        ) {
          return current;
        }
        return projectDocumentImageSelection({
          pageId: page.id,
          imageIds,
          primaryImageId: imageId,
          groupId: currentGroup,
        });
      });
      if (selectedFlowImageStoreId !== imageId) {
        setSelectedFlowImageId(imageId);
      }
      if (selectedOverlayStoreId !== null) {
        setSelectedOverlayStoreId(null);
      }
      return;
    }

    const selectedOverlay = selectedOverlayStoreId
      ? page.overlayObjects.find((candidate) => candidate.id === selectedOverlayStoreId)
      : null;
    if (selectedOverlay) {
      setSelectionProjectionIfChanged((current) => {
        if (
          current.mode === 'overlay'
          && current.pageId === page.id
          && current.overlayId === selectedOverlay.id
          && current.textRegion === null
          && current.imageIds.length === 0
          && current.primaryImageId === null
          && current.groupId === null
        ) {
          return current;
        }
        return projectDocumentOverlaySelection(page.id, selectedOverlay.id);
      });
      return;
    }

    if (
      selectionProjection.overlayId !== null
      && selectionProjection.overlayId !== selectedOverlayStoreId
    ) {
      setSelectionProjectionIfChanged(
        editor?.isFocused
        && editor.state.selection instanceof TextSelection
          ? projectDocumentTextSelection(page.id, 'body')
          : {
              ...EMPTY_DOCUMENT_SELECTION_PROJECTION,
              pageId: page.id,
            }
      );
      return;
    }

    if (
      editor
      && !editor.isDestroyed
      && editor.isFocused
      && editor.state.selection instanceof TextSelection
      && (
        selectionProjection.mode === 'image'
        || selectionProjection.mode === 'image-group'
        || selectionProjection.mode === 'overlay'
        || selectionProjection.primaryImageId !== null
        || selectionProjection.overlayId !== null
      )
    ) {
      setSelectionProjectionIfChanged((current) => ({
        ...current,
        mode: 'text',
        pageId: page.id,
        textRegion: 'body',
        imageIds: [],
        primaryImageId: null,
        groupId: null,
        overlayId: null,
      }));
      if (selectedFlowImageStoreId !== null) setSelectedFlowImageId(null);
      if (selectedOverlayStoreId !== null) setSelectedOverlayStoreId(null);
    }
  }, [
    page,
    selectedFlowImageStoreId,
    selectedOverlayStoreId,
    selectionProjection,
    setSelectedFlowImageId,
    setSelectedOverlayStoreId,
    setSelectionProjectionIfChanged,
  ]);

  const liveTextDiagnostics = getDocumentLiveTextDiagnostics();

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 4500);
    return () => window.clearTimeout(timer);
  }, [setToastMessage, toastMessage]);

  useEffect(() => {
    if (previousPageIdRef.current === page?.id) return;
    previousPageIdRef.current = page?.id;
    titleEditorRef.current = null;
    bodyEditorRef.current = null;
    setSelectionProjectionIfChanged({
      ...EMPTY_DOCUMENT_SELECTION_PROJECTION,
      pageId: page?.id || null,
    });
    setSelectedFlowImageId(null);
    setSelectedOverlayId(null);
    setReferenceAdjustMode(false);
    setTextFormatState(DEFAULT_TEXT_FORMAT_STATE);
  }, [
    page?.id,
    setSelectedOverlayId,
    setReferenceAdjustMode,
    setSelectedFlowImageId,
    setSelectionProjectionIfChanged,
  ]);

  useEffect(() => {
    if (!page || !onSelectionEvent) return;
    if (focusedTextRegion) {
      onSelectionEvent({
        source: 'document',
        pageId: page.id,
        target: {
          kind: 'structured-text',
          pageId: page.id,
          editor: focusedTextRegion,
        },
        isFocused: true,
        isEditing: true,
      });
      return;
    }
    if (selectedImageGroupId) {
      onSelectionEvent({
        source: 'document',
        pageId: page.id,
        target: {
          kind: 'structured-group',
          pageId: page.id,
          groupId: selectedImageGroupId,
        },
        isFocused: true,
        isEditing: false,
      });
      return;
    }
    const selectedImageId = selectedFlowImage?.attributes.id
      || selectedStructuredImageIds[0]
      || selectedOverlayId;
    if (selectedImageId) {
      onSelectionEvent({
        source: 'document',
        pageId: page.id,
        target: {
          kind: 'structured-image',
          pageId: page.id,
          imageId: selectedImageId,
        },
        isFocused: true,
        isEditing: false,
      });
      return;
    }
    onSelectionEvent({
      source: 'document',
      pageId: page.id,
      target: { kind: 'none' },
      isFocused: false,
      isEditing: false,
    });
  }, [
    focusedTextRegion,
    onSelectionEvent,
    page,
    selectedFlowImage,
    selectedImageGroupId,
    selectedOverlayId,
    selectedStructuredImageIds,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const editable = target instanceof HTMLElement
        && (
          target.isContentEditable
          || target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT'
        );
      const isMeta = event.metaKey || event.ctrlKey;
      if (isMeta && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveProject();
        return;
      }
      if (
        event.key === 'Escape'
        && (
          selectedFlowImage
          || selectedImageGroupId
          || selectedStructuredImageIds.length > 0
          || selectedOverlayId
          || isReferenceAdjustMode
        )
      ) {
        event.preventDefault();
        if (selectedFlowImage && page) {
          const childGroup = findDocumentImageGroupForImage(
            page.imageGroups,
            selectedFlowImage.attributes.id
          );
          if (childGroup && !selectedImageGroupId) {
            setSelectedImageGroupId(childGroup.id);
            setSelectedStructuredImageIds([...childGroup.childImageIds]);
            return;
          }
        }
        if (selectedImageGroupId) {
          const editor = bodyEditorRef.current;
          if (
            editor
            && !editor.isDestroyed
            && editor.state.selection instanceof NodeSelection
          ) {
            editor.view.dispatch(
              editor.state.tr.setSelection(
                TextSelection.near(
                  editor.state.doc.resolve(editor.state.selection.from),
                  -1
                )
              )
            );
          }
          setSelectedImageGroupId(null);
          setSelectedStructuredImageIds([]);
          setSelectedFlowImage(null);
          setSelectedFlowImageId(null);
          return;
        }
        setSelectedOverlayId(null);
        setSelectedFlowImage(null);
        setSelectedFlowImageId(null);
        setSelectedStructuredImageIds([]);
        setSelectedImageGroupId(null);
        setReferenceAdjustMode(false);
        return;
      }
      if (editable) return;
      if (
        event.shiftKey
        && !isMeta
        && event.key.toLowerCase() === 'r'
        && page?.reference
      ) {
        event.preventDefault();
        setReference({
          ...page.reference,
          visible: !page.reference.visible,
        });
        notifyCommittedDocumentReference(onCommittedMutation, page.id);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedOverlayId) {
        event.preventDefault();
        const committed = removeOverlay(selectedOverlayId, page?.id);
        if (committed) {
          notifyCommittedOverlayLifecycle(
            onCommittedMutation,
            'remove-structured-overlay',
            selectedOverlayId,
            'cleanup-delegated'
          );
        }
        return;
      }
      if (
        selectedOverlayId
        && page
        && (
          event.key === 'ArrowLeft'
          || event.key === 'ArrowRight'
          || event.key === 'ArrowUp'
          || event.key === 'ArrowDown'
        )
      ) {
        const distance = event.shiftKey ? 10 : 1;
        const deltaXPx = event.key === 'ArrowLeft'
          ? -distance
          : event.key === 'ArrowRight' ? distance : 0;
        const deltaYPx = event.key === 'ArrowUp'
          ? -distance
          : event.key === 'ArrowDown' ? distance : 0;
        event.preventDefault();
        const committed = nudgeOverlay(
          page.id,
          selectedOverlayId,
          deltaXPx,
          deltaYPx
        );
        if (committed) {
          notifyCommittedOverlayGeometry(onCommittedMutation, selectedOverlayId);
        }
        return;
      }
      if (
        selectedFlowImage
        && selectedFlowImage.attributes.wrap === 'span-columns'
        && selectedFlowImage.attributes.verticalAnchor === 'page-position'
        && page
        && physicalMargins
        && (
          event.key === 'ArrowLeft'
          || event.key === 'ArrowRight'
          || event.key === 'ArrowUp'
          || event.key === 'ArrowDown'
        )
      ) {
        const editor = bodyEditorRef.current;
        if (!editor || editor.isDestroyed) return;
        const bodyWidthPx = Math.max(
          1,
          (
            page.size.widthIn
            - physicalMargins.leftIn
            - physicalMargins.rightIn
          ) * 96
        );
        const editorRoot = editor.view.dom.closest<HTMLElement>(
          '.document-flow-editor'
        );
        const pagePositionOriginOffsetPx =
          measureDocumentPagePositionOriginOffsetPx(editorRoot, zoom);
        const bodyHeightPx = Math.max(
          1,
          editorRoot?.clientHeight
          || (
            page.size.heightIn
            - physicalMargins.topIn
            - physicalMargins.bottomIn
          ) * 96
        );
        const model = buildMultiDocumentSpanLayoutModel(
          editor,
          page.columnCount,
          page.columnGapPx,
          bodyWidthPx,
          bodyHeightPx,
          {},
          {
            typographyStyle,
            dropCap: page.dropCap,
            language: page.language || project?.document.language,
          },
          [],
          pagePositionOriginOffsetPx,
          page.id
        );
        const image = model?.images.find(
          (candidate) =>
            candidate.imageId === selectedFlowImage.attributes.id
        );
        const start = model?.collisionRectangles.find(
          (candidate) =>
            candidate.imageId === selectedFlowImage.attributes.id
        );
        if (!model || !image || !start) return;
        const distance = event.shiftKey ? 10 : 1;
        const deltaXPx = event.key === 'ArrowLeft'
          ? -distance
          : event.key === 'ArrowRight' ? distance : 0;
        const deltaYPx = event.key === 'ArrowUp'
          ? -distance
          : event.key === 'ArrowDown' ? distance : 0;
        const moved = moveRectangleWithoutCollisions({
          start,
          desiredLeftPx: start.leftPx + deltaXPx,
          desiredTopPx: start.topPx + deltaYPx,
          obstacles: model.collisionRectangles.filter(
            (candidate) => candidate.imageId !== image.imageId
          ),
          bounds: {
            imageId: 'span-bounds',
            leftPx: image.spanLeftPx,
            topPx: image.attributes.wrapPaddingTopPx,
            widthPx: image.spanWidthPx,
            heightPx: Math.max(
              0,
              model.availableHeightPx
                + pagePositionOriginOffsetPx
                - image.attributes.wrapPaddingTopPx
                - image.attributes.wrapPaddingBottomPx
            ),
          },
        });
        event.preventDefault();
        const committed = commitStructuredDocumentImagePosition(
          editor,
          image.imagePosition,
          image.imageId,
          clampDocumentImageXOffset(
            moved.leftPx - image.spanLeftPx,
            image.spanWidthPx,
            image.renderedImageWidthPx
          ),
          moved.topPx + pagePositionOriginOffsetPx
        );
        if (committed) {
          notifyCommittedStructuredImageLayout(
            onCommittedMutation,
            page.id,
            image.imageId
          );
        }
        return;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    nudgeOverlay,
    onCommittedMutation,
    page,
    physicalMargins,
    project?.document.language,
    removeOverlay,
    saveProject,
    selectedFlowImage,
    selectedImageGroupId,
    selectedStructuredImageIds,
    selectedOverlayId,
    isReferenceAdjustMode,
    setReferenceAdjustMode,
    setSelectedFlowImageId,
    setSelectedOverlayId,
    setSelectedStructuredImageIds,
    setReference,
    typographyStyle,
    zoom,
  ]);

  const availableColumnWidth = useMemo(() => {
    if (!page || !physicalMargins) return 320;
    const bodyWidth = (
      page.size.widthIn
      - physicalMargins.leftIn
      - physicalMargins.rightIn
    ) * 96;
    return (
      bodyWidth - page.columnGapPx * (page.columnCount - 1)
    ) / page.columnCount;
  }, [page, physicalMargins]);

  const focusBodyAtPoint = useCallback((clientX: number, clientY: number) => {
    const editor = bodyEditorRef.current;
    if (!editor || editor.isDestroyed) return;
    const coords = editor.view.posAtCoords({ left: clientX, top: clientY });
    if (coords) {
      try {
        const selection = TextSelection.near(
          editor.state.doc.resolve(coords.pos)
        );
        editor.view.dispatch(editor.state.tr.setSelection(selection));
      } catch {
        // Fall through to plain focus below.
      }
    }
    editor.commands.focus();
  }, []);

  const insertAssetIntoBody = useCallback((
    asset: DocumentAsset,
    operation: DocumentImageOperationContext,
    wrap: DocumentFlowImageWrap = 'float-left'
  ): boolean => {
    if (!ownsDocumentImageOperation(operation)) return false;
    const pageId = operation.pageId;
    const editor = bodyEditorRef.current;
    if (!pageId || !editor || editor.isDestroyed) {
      setToastMessage('The document body is still initializing.');
      return false;
    }
    const assetId = addAsset(asset.id, asset.source, {
      mimeType: asset.mimeType,
      naturalWidth: asset.naturalWidth,
      naturalHeight: asset.naturalHeight,
      fileName: asset.fileName,
    });
    const widthPx = getInitialImageWidth(asset, availableColumnWidth);
    const heightPx = widthPx * asset.naturalHeight / asset.naturalWidth;
    const imageId = uuidv4();
    const inserted = editor.commands.insertDocumentImage({
      id: imageId,
      assetId,
      altText: '',
      widthPx,
      heightPx,
      naturalWidth: asset.naturalWidth,
      naturalHeight: asset.naturalHeight,
      wrap,
      wrapPaddingPx: 12,
      caption: '',
      captionAlignment: 'inherit',
      captionItalic: 'inherit',
      captionSpacingPx: 'inherit',
    }, operation.position);
    if (!inserted) return false;
    const imagePositions = findDocumentFlowImagePositions(editor, imageId);
    if (imagePositions.length !== 1) return false;
    editor.chain().focus().setNodeSelection(imagePositions[0]).run();
    notifyCommittedFlowImageLifecycle(
      onCommittedMutation,
      'add-structured-flow-image',
      pageId,
      imageId,
      'retained-reference'
    );
    return true;
  }, [
    addAsset,
    availableColumnWidth,
    onCommittedMutation,
    setToastMessage,
  ]);

  const importImages = useCallback(async (
    files: File[],
    position?: number
  ) => {
    const operation = captureDocumentImageOperationContext({ position });
    if (!operation) {
      setToastMessage('Could not determine the document page for that image.');
      return;
    }
    let nextPosition = position;
    for (const file of files) {
      try {
        const asset = await ingestDocumentImage(file);
        if (!ownsDocumentImageOperation(operation)) return;
        const insertion = nextPosition === undefined
          ? operation
          : { ...operation, position: nextPosition };
        if (insertAssetIntoBody(asset, insertion)) {
          nextPosition = undefined;
        }
      } catch (error) {
        setToastMessage(error instanceof Error ? error.message : 'Could not import that image.');
      }
    }
  }, [insertAssetIntoBody, setToastMessage]);

  const handlePasteDispatch = useCallback((
    event: ClipboardEvent,
    _editor: Editor,
    _region: DocumentEditorRegion
  ) => {
    if (!isImageClipboardPaste(event)) return false;
    const operation = captureDocumentImageOperationContext({
      position: _editor.state.selection.from,
    });
    if (!operation) return true;
    void ingestImageFromClipboardEvent(event)
      .then((result) => {
        if (result.handled) {
          if (ownsDocumentImageOperation(operation)) {
            insertAssetIntoBody(result.asset, operation);
          }
        } else if (result.reason !== 'duplicate') {
          setToastMessage('That clipboard image format is not supported.');
        }
      })
      .catch((error) => {
        setToastMessage(error instanceof Error ? error.message : 'Could not paste that image.');
      });
    return true;
  }, [insertAssetIntoBody, setToastMessage]);

  const handleDropDispatch = useCallback((
    event: DragEvent,
    _editor: Editor,
    context: DocumentDropContext
  ) => {
    if (context.moved) return false;
    const files = Array.from(event.dataTransfer?.files || [])
      .filter((file) => file.type.startsWith('image/'));
    if (files.length === 0) return false;
    void importImages(files, context.position);
    return true;
  }, [importImages]);

  const handleReferenceImport = useCallback(async (file: File) => {
    const referencePageId = page?.id || getActiveDocumentPageId();
    const sessionIdentityAtStart = useDocumentStore.getState().sessionIdentity;
    if (!referencePageId) {
      setToastMessage('Could not determine the document page for this reference.');
      return;
    }
    try {
      const isPdfReference = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      const asset = await ingestDocumentReference(file, {
        onDiagnostics: isPdfReference
          ? (diagnostics) => {
            if (import.meta.env.DEV) {
              console.debug('[document-reference] PDF raster diagnostics', diagnostics);
            }
          }
          : undefined,
      });
      const currentState = useDocumentStore.getState();
      const targetPage = currentState.project?.pages.find(
        (candidate) => candidate.id === referencePageId
      );
      if (
        currentState.sessionIdentity !== sessionIdentityAtStart
        || !targetPage
      ) {
        setToastMessage('Reference import was cancelled because the document changed.');
        return;
      }
      const assetId = addAsset(asset.id, asset.source, {
        mimeType: asset.mimeType,
        naturalWidth: asset.naturalWidth,
        naturalHeight: asset.naturalHeight,
        fileName: asset.fileName,
      });
      setReference({
        assetId,
        sourceType: file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
          ? 'pdf'
          : 'image',
        opacity: 0.35,
        fit: 'contain',
        scale: 1,
        offsetXPx: 0,
        offsetYPx: 0,
        visible: true,
        locked: false,
      }, referencePageId);
      notifyCommittedDocumentReference(
        onCommittedMutation,
        referencePageId,
        'retained-reference'
      );
      setReferenceAdjustMode(false);
      setToastMessage('Reference page added. It will never be included in exports.');
    } catch (error) {
      if (
        error instanceof DocumentReferenceError
        && error.code === 'REFERENCE_PDF_RENDER_EMPTY'
      ) {
        setToastMessage('That PDF page could not be rendered as a visible reference.');
        return;
      }
      setToastMessage(error instanceof Error ? error.message : 'Could not import the reference.');
    }
  }, [
    addAsset,
    onCommittedMutation,
    page?.id,
    setReference,
    setReferenceAdjustMode,
    setToastMessage,
  ]);

  const updateActiveTextFormatState = useCallback((
    editor: Editor,
    region: DocumentEditorRegion
  ) => {
    return measureDocumentTypingLatency(
      'toolbarFormatRead',
      () => measureDocumentLiveTextMetric(
      'updateActiveTextFormatState',
      () => {
        setActiveTextRegion(region);
        if (!project) return;
        const nextState = readTextFormatState(
          editor,
          project.document.styles,
          region === 'title' ? 'article-title' : 'body'
        );
        setTextFormatState((current) => (
          textFormatStatesAreEqual(current, nextState) ? current : nextState
        ));
      }
      )
    );
  }, [project]);

  const applyDocumentHistoryProject = useCallback((nextProject: typeof project) => {
    if (!nextProject) return;
    const currentProject = useDocumentStore.getState().project;
    const replaySessionIdentity = useDocumentStore.getState().sessionIdentity;
    const currentActivePageIndex = currentProject
      ? Math.max(
          0,
          Math.min(
            currentProject.pages.length - 1,
            Math.trunc(currentProject.activePageIndex ?? 0)
          )
        )
      : 0;
    const currentPageId = currentProject?.pages[currentActivePageIndex]?.id;
    const focusedEditor = titleEditorRef.current?.isFocused
      ? {
          region: 'title' as const,
          selection: titleEditorRef.current.state.selection,
        }
      : bodyEditorRef.current?.isFocused
        ? {
            region: 'body' as const,
            selection: bodyEditorRef.current.state.selection,
          }
        : null;
    titleEditorRef.current?.commands.blur();
    bodyEditorRef.current?.commands.blur();
    useDocumentStore.getState().restoreDocumentHistoryProject(nextProject);
    const activeIndex = Math.max(
      0,
      Math.min(
        nextProject.pages.length - 1,
        Math.trunc(nextProject.activePageIndex ?? 0)
      )
    );
    const restoredPage = nextProject.pages[activeIndex];
    if (!restoredPage) return;
    // Selection is view state, not part of an authored history entry. Clear
    // the old image/overlay projection before replay can render a replacement
    // page; a restored text focus will project itself again below.
    setSelectionProjectionIfChanged({
      ...EMPTY_DOCUMENT_SELECTION_PROJECTION,
      pageId: restoredPage.id,
    });
    const restoreSelection = focusedEditor
      && focusedEditor.selection instanceof TextSelection
      && currentPageId === restoredPage.id
      ? {
          region: focusedEditor.region,
          from: focusedEditor.selection.from,
          to: focusedEditor.selection.to,
        }
      : null;
    const syncEditors = () => {
      const current = useDocumentStore.getState();
      const currentProject = current.project;
      const currentPageIndex = currentProject
        ? Math.max(
            0,
            Math.min(
              currentProject.pages.length - 1,
              Math.trunc(currentProject.activePageIndex ?? 0)
            )
          )
        : 0;
      // React may have replaced the route or active page before this queued
      // editor synchronization runs. Never let an old replay write into a
      // replacement session or a newly selected page.
      if (
        current.sessionIdentity !== replaySessionIdentity
        || currentProject?.pages[currentPageIndex]?.id !== restoredPage.id
      ) return;
      const editorBelongsToPage = (editor: Editor) => (
        editor.view.dom.closest<HTMLElement>('[data-page-id]')?.dataset.pageId
          === restoredPage.id
      );
      const titleEditor = titleEditorRef.current;
      if (titleEditor && !titleEditor.isDestroyed && editorBelongsToPage(titleEditor)) {
        titleEditor.commands.setContent(restoredPage.titleContent, {
          emitUpdate: false,
          errorOnInvalidContent: true,
        });
        if (restoreSelection?.region === 'title') {
          const maxPosition = titleEditor.state.doc.content.size;
          titleEditor.commands.setTextSelection({
            from: Math.max(1, Math.min(maxPosition, restoreSelection.from)),
            to: Math.max(1, Math.min(maxPosition, restoreSelection.to)),
          });
          titleEditor.commands.focus();
        } else {
          titleEditor.commands.blur();
        }
      }
      const bodyEditor = bodyEditorRef.current;
      if (bodyEditor && !bodyEditor.isDestroyed && editorBelongsToPage(bodyEditor)) {
        bodyEditor.commands.setContent(restoredPage.bodyContent, {
          emitUpdate: false,
          errorOnInvalidContent: true,
        });
        if (restoreSelection?.region === 'body') {
          const maxPosition = bodyEditor.state.doc.content.size;
          bodyEditor.commands.setTextSelection({
            from: Math.max(1, Math.min(maxPosition, restoreSelection.from)),
            to: Math.max(1, Math.min(maxPosition, restoreSelection.to)),
          });
          bodyEditor.commands.focus();
        } else {
          bodyEditor.commands.blur();
        }
      }
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(syncEditors);
    else window.setTimeout(syncEditors, 0);
  }, [setSelectionProjectionIfChanged]);

  const undoDocument = useCallback(() => {
    flushDocumentLiveDrafts();
    const applied = documentHistory.undo(applyDocumentHistoryProject);
    if (applied) {
      onAuthoredMutation?.({
        kind: 'undo',
        source: 'document',
        pageId: page?.id ?? null,
      });
    }
    return applied;
  }, [applyDocumentHistoryProject, documentHistory, onAuthoredMutation, page?.id]);

  const redoDocument = useCallback(() => {
    flushDocumentLiveDrafts();
    const applied = documentHistory.redo(applyDocumentHistoryProject);
    if (applied) {
      onAuthoredMutation?.({
        kind: 'redo',
        source: 'document',
        pageId: page?.id ?? null,
      });
    }
    return applied;
  }, [applyDocumentHistoryProject, documentHistory, onAuthoredMutation, page?.id]);

  useEffect(() => {
    const handleDocumentHistoryKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      // Let the IME own composition undo/redo.  Intercepting a composing
      // keystroke would make the document journal race the editor's native
      // composition transaction.
      if (event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const insideDocumentEditor = Boolean(
        target?.closest('.document-title-prosemirror, .document-flow-prosemirror')
      );
      const isNativeTextControl = (
        target instanceof HTMLTextAreaElement
        || (
          target instanceof HTMLInputElement
          && !['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']
            .includes(target.type)
        )
        || Boolean(target?.isContentEditable)
      );
      // Keep native undo available for project-name, inspector, and other
      // form fields. The document journal owns ProseMirror editing and
      // non-text interaction surfaces, but it must not steal a field's local
      // editing history.
      if (isNativeTextControl && !insideDocumentEditor) return;
      const key = event.key.toLowerCase();
      const isUndo = key === 'z' && !event.shiftKey;
      const isRedo = (key === 'z' && event.shiftKey) || key === 'y';
      if (!isUndo && !isRedo) return;
      event.preventDefault();
      event.stopPropagation();
      // Undo must be allowed to flush a live text draft before consulting the
      // journal. A draft typed inside the debounce window has no journal entry
      // yet, but it is still an authored action the user can undo now.
      if (isUndo) undoDocument();
      if (isRedo && documentHistory.canRedo()) redoDocument();
    };
    window.addEventListener('keydown', handleDocumentHistoryKeyDown, true);
    return () => window.removeEventListener(
      'keydown',
      handleDocumentHistoryKeyDown,
      true
    );
  }, [documentHistory, redoDocument, undoDocument]);

  const handleFormat = useCallback((
    command:
      | 'bold'
      | 'italic'
      | 'underline'
      | 'undo'
      | 'redo'
      | 'align-left'
      | 'align-center'
      | 'align-right'
      | 'align-justify'
  ) => {
    if (command === 'undo') {
      undoDocument();
      return;
    }
    if (command === 'redo') {
      redoDocument();
      return;
    }
    const editor = activeTextRegion === 'title'
      ? titleEditorRef.current
      : bodyEditorRef.current;
    if (!editor || editor.isDestroyed) return;
    const chain = editor.chain().focus();
    if (command === 'bold') chain.toggleBold().run();
    if (command === 'italic') chain.toggleItalic().run();
    if (command === 'underline') chain.toggleUnderline().run();
    if (command === 'align-left') chain.setDocumentTextAlign('left').run();
    if (command === 'align-center') chain.setDocumentTextAlign('center').run();
    if (command === 'align-right') chain.setDocumentTextAlign('right').run();
    if (command === 'align-justify') chain.setDocumentTextAlign('justify').run();
    if (project) {
      setTextFormatState(readTextFormatState(
        editor,
        project.document.styles,
        activeTextRegion === 'title' ? 'article-title' : 'body'
      ));
    }
  }, [activeTextRegion, project, redoDocument, undoDocument]);

  const handleFontSizeChange = useCallback((fontSizePt: number) => {
    const editor = activeTextRegion === 'title'
      ? titleEditorRef.current
      : bodyEditorRef.current;
    if (!editor || editor.isDestroyed) return;
    editor.chain()
      .focus()
      .setDocumentFontSize(documentPointsToPixels(fontSizePt))
      .run();
    if (project) {
      setTextFormatState(readTextFormatState(
        editor,
        project.document.styles,
        activeTextRegion === 'title' ? 'article-title' : 'body'
      ));
    }
  }, [activeTextRegion, project]);

  const handleBlockStyleChange = useCallback((
    styleId: DocumentBlockStyleId
  ) => {
    const editor = bodyEditorRef.current;
    if (!editor || editor.isDestroyed) return;
    editor.chain().focus().setDocumentBlockStyle(styleId).run();
    if (project) {
      setTextFormatState(readTextFormatState(
        editor,
        project.document.styles,
        styleId
      ));
    }
  }, [project]);

  const handleFlowControl = useCallback((control: DocumentFlowControl) => {
    const editor = bodyEditorRef.current;
    if (!editor || editor.isDestroyed) return;
    const chain = editor.chain().focus();
    if (control === 'column-break') chain.toggleDocumentColumnBreak().run();
    if (control === 'region-break') chain.toggleDocumentRegionBreak().run();
    if (control === 'keep-with-next') chain.toggleDocumentKeepWithNext().run();
    if (control === 'keep-lines-together') {
      chain.toggleDocumentKeepLinesTogether().run();
    }
    if (project) updateActiveTextFormatState(editor, 'body');
  }, [project, updateActiveTextFormatState]);

  const flushPendingTextDrafts = useCallback(() => {
    if (draftFlushTimerRef.current !== null) {
      clearTimeout(draftFlushTimerRef.current);
      draftFlushTimerRef.current = null;
    }
    const drafts = [...pendingTextDraftsRef.current.values()];
    pendingTextDraftsRef.current.clear();
    let flushedDraftCount = 0;
    drafts.forEach((draft) => {
      const bodyEditor = draft.region === 'body'
        ? bodyEditorRef.current
        : null;
      const editorPageId = bodyEditor && !bodyEditor.isDestroyed
        ? bodyEditor.view.dom.closest<HTMLElement>('[data-page-id]')
          ?.dataset.pageId
        : undefined;
      const content = draft.content ?? (
        bodyEditor
        && !bodyEditor.isDestroyed
        && editorPageId === draft.pageId
          ? bodyEditor.getJSON()
          : null
      );
      if (!content) {
        pendingTextDraftsRef.current.set(
          draft.pageId + ':' + draft.region,
          draft
        );
        return;
      }
      if (draft.region === 'title') {
        commitTitleContentSnapshot(draft.pageId, content);
      } else {
        commitBodyContentSnapshot(draft.pageId, content);
      }
      flushedDraftCount += 1;
    });
    if (flushedDraftCount > 0) recordDocumentDraftFlush(flushedDraftCount);
    return flushedDraftCount;
  }, [commitBodyContentSnapshot, commitTitleContentSnapshot]);

  const schedulePendingTextDraftFlush = useCallback(() => {
    if (draftFlushTimerRef.current !== null) {
      clearTimeout(draftFlushTimerRef.current);
    }
    draftFlushTimerRef.current = setTimeout(() => {
      draftFlushTimerRef.current = null;
      flushPendingTextDrafts();
    }, 350);
  }, [flushPendingTextDrafts]);

  const queuePendingTextDraft = useCallback((
    pageId: string,
    region: DocumentEditorRegion,
    content: JSONContent | null
  ) => {
    const key = pageId + ':' + region;
    const isNewDraft = !pendingTextDraftsRef.current.has(key);
    pendingTextDraftsRef.current.set(key, {
      pageId,
      region,
      content,
    });
    if (isNewDraft) {
      onAuthoredMutation?.({
        kind: 'draft-start',
        source: 'document',
        pageId,
      });
    }
    schedulePendingTextDraftFlush();
  }, [onAuthoredMutation, schedulePendingTextDraftFlush]);

  useEffect(() => {
    const scope = liveDraftScopeRef.current;
    const unregister = scope?.register(flushPendingTextDrafts);
    const lifecycleGeneration = (liveDraftLifecycleGenerationRef.current += 1);
    return () => {
      flushPendingTextDrafts();
      unregister?.();
      // React StrictMode probes an effect with cleanup/setup in the same turn.
      // Defer disposal so that probe cleanup cannot permanently invalidate the
      // mounted editor's scoped registration.
      queueMicrotask(() => {
        if (liveDraftLifecycleGenerationRef.current !== lifecycleGeneration) return;
        liveDraftScopeRef.current?.dispose();
      });
    };
  }, [flushPendingTextDrafts]);

  const handleStructuredEditorUpdate = useCallback((
    region: DocumentEditorRegion,
    pageId: string,
    content: JSONContent | null,
    transaction: import('@tiptap/pm/state').Transaction,
  ) => measureDocumentLiveTextMetric(
    'documentEditorShellUpdate',
    () => {
      if (!transaction.docChanged) return;
      const imageGroupsMeta = region === 'body'
        ? transaction.getMeta(DOCUMENT_IMAGE_GROUPS_TRANSACTION_META)
        : undefined;
      const selectedImageNode = transaction.selection instanceof NodeSelection
        && isDocumentImageNodeName(transaction.selection.node.type.name);
      const imageStateTransaction = region === 'body'
        && (
          imageGroupsMeta !== undefined
          || transaction.getMeta(DOCUMENT_IMAGE_GEOMETRY_TRANSACTION_META) !== undefined
          || transaction.getMeta(DOCUMENT_IMAGE_CONTENT_TRANSACTION_META) !== undefined
          || selectedImageNode
        );
      const immediateContent = content ?? (
        imageStateTransaction
          ? bodyEditorRef.current?.getJSON() ?? null
          : null
      );

      if (!imageStateTransaction) {
        if (region === 'body') {
          paginationCandidateRef.current = transaction.steps.some((step) => step instanceof ReplaceStep)
            ? bodyEditorRef.current?.state.doc ?? null
            : null;
        }
        queuePendingTextDraft(pageId, region, content);
        notifyCommittedStructuredContent(
          onCommittedMutation,
          region === 'title'
            ? 'modify-structured-title-content'
            : 'modify-structured-body-content',
          pageId,
        );
        return;
      }

      if (!immediateContent) return;
      flushPendingTextDrafts();
      commitPageImageState(pageId, immediateContent, imageGroupsMeta);
      return;
    }
  ), [
    commitPageImageState,
    flushPendingTextDrafts,
    onCommittedMutation,
    queuePendingTextDraft,
  ]);

  const overflowPageId = page?.id;
  const handleBodyTextOverflow = useCallback((
    editor: Editor,
    measuredDoc: ProseMirrorNode,
    from: number,
  ) => {
    if (
      !overflowPageId
      || !editor.isFocused
      || editor !== bodyEditorRef.current
      || editor.isDestroyed
      || editor.view.composing
      || editor.state.doc !== measuredDoc
      || paginationCandidateRef.current !== measuredDoc
      || !(editor.state.selection instanceof TextSelection)
    ) return;
    const split = splitDocumentOverflow(
      measuredDoc, from, Boolean(titleEditorRef.current?.state.doc.textContent.trim()),
    );
    if (!split) return; // An oversized indivisible block must not create an endless stack.
    const selection = editor.state.selection;
    const nextFrom = split.continuationPosition(selection.from);
    const nextTo = split.continuationPosition(selection.to);
    // Do not disturb a selection that crosses the proposed page boundary.
    if ((nextFrom === null) !== (nextTo === null)) return;
    const follow = nextFrom !== null && nextTo !== null;
    paginationCandidateRef.current = null;
    pendingTextDraftsRef.current.delete(overflowPageId + ':body');
    flushPendingTextDrafts();
    const nextId = useDocumentStore.getState().insertOverflowContinuation(
      overflowPageId, split.before.toJSON(), split.after.toJSON(), follow,
    );
    if (!nextId) return;
    if (follow) {
      continuationFocusRef.current = { pageId: nextId, from: nextFrom, to: nextTo };
    } else {
      const previousMax = Math.max(1, split.before.content.size - 1);
      const tr = editor.state.tr.replaceWith(0, measuredDoc.content.size, split.before.content)
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false);
      tr.setSelection(TextSelection.between(
        tr.doc.resolve(Math.min(selection.anchor, previousMax)),
        tr.doc.resolve(Math.min(selection.head, previousMax)),
      ));
      editor.view.dispatch(tr);
    }
    notifyCommittedPageCommand(onCommittedMutation, 'add-page', nextId);
  }, [flushPendingTextDrafts, onCommittedMutation, overflowPageId]);

  const selectedOverlay = page?.overlayObjects.find(
    (object) => object.id === selectedOverlayId
  ) || null;
  const selectedImageGroup = useMemo(() => {
    if (!page || selectedStructuredImageIds.length < 2) return null;
    const selected = new Set(selectedStructuredImageIds);
    return page.imageGroups.find((group) => (
      (!selectedImageGroupId || group.id === selectedImageGroupId)
      && group.childImageIds.length === selected.size
      && group.childImageIds.every((imageId) => selected.has(imageId))
    )) || null;
  }, [page, selectedImageGroupId, selectedStructuredImageIds]);

  const handleStructuredImageSelectionRequest = useCallback((
    imageId: string,
    additive: boolean
  ): string | null => {
    flushPendingTextDrafts();
    if (!page) return imageId;
    const editor = bodyEditorRef.current;
    if (
      !editor
      || findDocumentImagePositionById(editor, imageId) === null
    ) return null;
    const group = findDocumentImageGroupForImage(page.imageGroups, imageId);
    if (group && !additive) {
      if (group.childImageIds.some(
        (childImageId) => findDocumentImagePositionById(editor, childImageId)
          === null
      )) return null;
      if (selectedImageGroupId === group.id) {
        setImageSelectionProjection([imageId], imageId);
        return imageId;
      }
      setImageSelectionProjection(
        group.childImageIds,
        imageId,
        group.id
      );
      return imageId;
    }
    if (!additive) {
      setImageSelectionProjection([imageId], imageId);
      return imageId;
    }
    const current = selectedStructuredImageIds;
    if (current.includes(imageId)) {
      const remaining = current.filter((candidate) => candidate !== imageId);
      const nextPrimary = remaining[0] || imageId;
      if (findDocumentImagePositionById(editor, nextPrimary) === null) {
        return null;
      }
      setImageSelectionProjection(remaining, nextPrimary);
      return nextPrimary;
    }
    const next = [...current, imageId];
    setImageSelectionProjection(next, imageId);
    return imageId;
  }, [
    flushPendingTextDrafts,
    page,
    selectedImageGroupId,
    selectedStructuredImageIds,
    setImageSelectionProjection,
  ]);

  const getStructuredLayoutModel = useCallback(() => {
    const editor = bodyEditorRef.current;
    if (!editor || editor.isDestroyed || !page || !physicalMargins) return null;
    const bodyWidthPx = Math.max(
      1,
      (
        page.size.widthIn
        - physicalMargins.leftIn
        - physicalMargins.rightIn
      ) * 96
    );
    const editorRoot = editor.view.dom.closest<HTMLElement>(
      '.document-flow-editor'
    );
    const pagePositionOriginOffsetPx =
      measureDocumentPagePositionOriginOffsetPx(editorRoot, zoom);
    const bodyHeightPx = Math.max(
      1,
      editorRoot?.clientHeight
      || (
        page.size.heightIn
        - physicalMargins.topIn
        - physicalMargins.bottomIn
      ) * 96
    );
    return buildMultiDocumentSpanLayoutModel(
      editor,
      page.columnCount,
      page.columnGapPx,
      bodyWidthPx,
      bodyHeightPx,
      {},
      {
        typographyStyle,
        dropCap: page.dropCap,
        language: page.language || project?.document.language,
      },
      page.imageGroups,
      pagePositionOriginOffsetPx,
      page.id
    );
  }, [page, physicalMargins, project?.document.language, typographyStyle, zoom]);

  const arrangeSelectedImages = useCallback((
    kind: DocumentImageGroup['kind']
  ) => {
    if (!page || selectedStructuredImageIds.length < 2) return;
    const editor = bodyEditorRef.current;
    if (!editor || editor.isDestroyed) return;
    const selected = new Set(selectedStructuredImageIds);
    const ordered: string[] = [];
    const updatesByImageId: Record<string, Partial<DocumentImageAttributes>> = {};
    editor.state.doc.descendants((node) => {
        if (
          node.type.name === 'documentFlowImage'
        && selected.has(String(node.attrs.id))
      ) {
        const imageId = String(node.attrs.id);
        ordered.push(imageId);
        updatesByImageId[imageId] = {
          wrap: 'span-columns',
          spanCount: 1,
          spanStartColumn: 1,
          verticalAnchor: 'page-position',
          horizontalPlacement: 'custom',
          xOffsetPx: 0,
          yPx: Number.isFinite(Number(node.attrs.yPx))
            ? Math.max(0, Number(node.attrs.yPx))
            : 24,
        };
      }
      return true;
    });
    if (
      ordered.length < 2
      || ordered.length !== selected.size
      || ordered.some((id) => findDocumentImageGroupForImage(
        page.imageGroups,
        id
      ))
    ) {
      setToastMessage('Select two or more ungrouped flow images.');
      return;
    }
    const group: DocumentImageGroup = {
      id: uuidv4(),
      kind,
      childImageIds: ordered,
      gapPx: 16,
      sharedWidth: false,
    };
    if (!commitStructuredDocumentImageBatch(editor, {
      updatesByImageId,
      selectedImageId: ordered[0],
      imageGroupsMeta: [...page.imageGroups, group],
    })) return;
    notifyCommittedStructuredImageGroup(onCommittedMutation, page.id, group.id);
    setSelectedStructuredImageIds(ordered);
    setSelectedImageGroupId(group.id);
  }, [
    commitStructuredDocumentImageBatch,
    onCommittedMutation,
    page,
    selectedStructuredImageIds,
    setToastMessage,
  ]);

  const updateSelectedImageGroup = useCallback((
    update: Partial<Pick<DocumentImageGroup, 'kind' | 'gapPx' | 'sharedWidth'>>
  ) => {
    if (!page || !selectedImageGroup) return;
    const next = page.imageGroups.map((group) => (
      group.id === selectedImageGroup.id
        ? {
            ...group,
            ...(update.kind ? { kind: update.kind } : {}),
            ...(update.gapPx === undefined
              ? {}
              : { gapPx: normalizeDocumentImageGroupGapPx(
                  update.gapPx,
                  group.gapPx
                ) }),
            ...(update.sharedWidth === undefined
              ? {}
              : { sharedWidth: update.sharedWidth }),
          }
        : group
    ));
    const changed = JSON.stringify(next) !== JSON.stringify(page.imageGroups);
    updateImageGroups(page.id, next);
    if (changed && !Object.prototype.hasOwnProperty.call(update, 'gapPx')) {
      notifyCommittedStructuredImageGroup(
        onCommittedMutation,
        page.id,
        selectedImageGroup.id
      );
    }
  }, [onCommittedMutation, page, selectedImageGroup, updateImageGroups]);

  const ungroupSelectedImages = useCallback(() => {
    if (!page || !selectedImageGroup) return;
    const editor = bodyEditorRef.current;
    const model = getStructuredLayoutModel();
    if (!editor || !model) return;
    const updatesByImageId: Record<string, Partial<DocumentImageAttributes>> = {};
    model.images
      .filter((image) => selectedImageGroup.childImageIds.includes(image.imageId))
      .forEach((image) => {
        updatesByImageId[image.imageId] = {
          widthPx: image.renderedImageWidthPx,
          heightPx: image.renderedImageHeightPx,
          horizontalPlacement: 'custom',
          verticalAnchor: 'page-position',
          xOffsetPx: image.imageLeftPx - image.spanLeftPx,
          yPx: image.imageTopPx,
        };
      });
    const nextGroups = removeDocumentImageGroup(
      page.imageGroups,
      selectedImageGroup.id
    );
    const committed = commitStructuredDocumentImageBatch(editor, {
      updatesByImageId,
      selectedImageId: selectedFlowImage?.attributes.id || null,
      imageGroupsMeta: nextGroups,
    });
    if (committed) {
      notifyCommittedStructuredImageGroup(
        onCommittedMutation,
        page.id,
        selectedImageGroup.id
      );
    }
    setSelectedImageGroupId(null);
  }, [
    commitStructuredDocumentImageBatch,
    getStructuredLayoutModel,
    onCommittedMutation,
    page,
    selectedFlowImage,
    selectedImageGroup,
  ]);

  type SelectedImageAlignment =
    'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

  const commitStructuredSelectionGeometry = useCallback((
    alignment?: SelectedImageAlignment,
    distribution?: 'horizontal' | 'vertical'
  ) => {
    const editor = bodyEditorRef.current;
    const model = getStructuredLayoutModel();
    if (!editor || !model || !page) return;
    const ids = selectedImageGroup
      ? selectedImageGroup.childImageIds
      : selectedStructuredImageIds;
    const images = model.images.filter((image) => ids.includes(image.imageId));
    if (images.length < 2) return;
    if (distribution && selectedImageGroup) {
      setToastMessage('Distribute works on separate selected images.');
      return;
    }
    const bounds = images.reduce((current, image) => ({
      leftPx: Math.min(current.leftPx, image.imageLeftPx),
      topPx: Math.min(current.topPx, image.imageTopPx),
      rightPx: Math.max(
        current.rightPx,
        image.imageLeftPx + image.renderedImageWidthPx
      ),
      bottomPx: Math.max(
        current.bottomPx,
        image.imageTopPx + image.imageRegionHeightPx
      ),
    }), {
      leftPx: Number.POSITIVE_INFINITY,
      topPx: Number.POSITIVE_INFINITY,
      rightPx: Number.NEGATIVE_INFINITY,
      bottomPx: Number.NEGATIVE_INFINITY,
    });
    const offsets = new Map<string, { xPx: number; yPx: number }>();
    if (alignment) {
      const targetX = alignment === 'left'
        ? 0
        : alignment === 'right'
          ? model.availableWidthPx
          : alignment === 'center'
            ? model.availableWidthPx / 2
            : null;
      const targetY = alignment === 'top'
        ? 0
        : alignment === 'bottom'
          ? model.availableHeightPx
          : alignment === 'middle'
            ? model.availableHeightPx / 2
            : null;
      const deltaX = targetX === null
        ? 0
        : alignment === 'left'
          ? targetX - bounds.leftPx
          : alignment === 'right'
            ? targetX - bounds.rightPx
            : targetX - (bounds.leftPx + bounds.rightPx) / 2;
      const deltaY = targetY === null
        ? 0
        : alignment === 'top'
          ? targetY - bounds.topPx
          : alignment === 'bottom'
            ? targetY - bounds.bottomPx
            : targetY - (bounds.topPx + bounds.bottomPx) / 2;
      images.forEach((image) => offsets.set(image.imageId, {
        xPx: image.imageLeftPx + deltaX,
        yPx: image.imageTopPx + deltaY,
      }));
    } else if (distribution) {
      const ordered = [...images].sort((left, right) => (
        distribution === 'horizontal'
          ? left.imageLeftPx - right.imageLeftPx
          : left.imageTopPx - right.imageTopPx
      ));
      const totalSize = ordered.reduce((sum, image) => sum + (
        distribution === 'horizontal'
          ? image.renderedImageWidthPx
          : image.imageRegionHeightPx
      ), 0);
      const available = (distribution === 'horizontal'
        ? bounds.rightPx - bounds.leftPx
        : bounds.bottomPx - bounds.topPx) - totalSize;
      const gap = Math.max(0, available / Math.max(1, ordered.length - 1));
      let cursor = distribution === 'horizontal' ? bounds.leftPx : bounds.topPx;
      ordered.forEach((image) => {
        offsets.set(image.imageId, {
          xPx: distribution === 'horizontal' ? cursor : image.imageLeftPx,
          yPx: distribution === 'vertical' ? cursor : image.imageTopPx,
        });
        cursor += (distribution === 'horizontal'
          ? image.renderedImageWidthPx
          : image.imageRegionHeightPx) + gap;
      });
    }
    const updatesByImageId: Record<string, Partial<DocumentImageAttributes>> = {};
    images.forEach((image) => {
      const offset = offsets.get(image.imageId);
      if (!offset) return;
      updatesByImageId[image.imageId] = {
        horizontalPlacement: 'custom',
        verticalAnchor: 'page-position',
        xOffsetPx: clampDocumentImageXOffset(
          offset.xPx - image.spanLeftPx,
          image.spanWidthPx,
          image.renderedImageWidthPx
        ),
        yPx: Math.max(0, offset.yPx),
      };
    });
    const committed = commitStructuredDocumentImageBatch(editor, {
      updatesByImageId,
      selectedImageId: selectedFlowImage?.attributes.id || images[0].imageId,
    });
    if (committed) {
      notifyCommittedStructuredImageLayout(onCommittedMutation, page.id);
    }
  }, [
    commitStructuredDocumentImageBatch,
    getStructuredLayoutModel,
    onCommittedMutation,
    page,
    selectedFlowImage,
    selectedImageGroup,
    selectedStructuredImageIds,
    setToastMessage,
  ]);

  const alignSelectedImages = useCallback((alignment: SelectedImageAlignment) => {
    commitStructuredSelectionGeometry(alignment);
  }, [commitStructuredSelectionGeometry]);

  const distributeSelectedImages = useCallback((axis: 'horizontal' | 'vertical') => {
    commitStructuredSelectionGeometry(undefined, axis);
  }, [commitStructuredSelectionGeometry]);
  const selectedInspector: DocumentImageInspectorValue | null =
    selectedFlowImage
      ? {
          id: selectedFlowImage.attributes.id,
          kind: 'flow',
          widthPx: selectedFlowImage.attributes.widthPx,
          heightPx: selectedFlowImage.attributes.heightPx,
          wrap: selectedFlowImage.attributes.wrap,
          wrapPaddingPx: selectedFlowImage.attributes.wrapPaddingPx,
          verticalSpacingPx: selectedFlowImage.attributes.verticalSpacingPx,
          wrapPaddingTopPx:
            selectedFlowImage.attributes.wrapPaddingTopPx,
          wrapPaddingRightPx:
            selectedFlowImage.attributes.wrapPaddingRightPx,
          wrapPaddingBottomPx:
            selectedFlowImage.attributes.wrapPaddingBottomPx,
          wrapPaddingLeftPx:
            selectedFlowImage.attributes.wrapPaddingLeftPx,
          verticalAnchor: selectedFlowImage.attributes.verticalAnchor,
          yPx: selectedFlowImage.attributes.yPx,
          horizontalPlacement:
            selectedFlowImage.attributes.horizontalPlacement,
          xOffsetPx: selectedFlowImage.attributes.xOffsetPx,
          spanCount: selectedFlowImage.attributes.spanCount,
          spanStartColumn: selectedFlowImage.attributes.spanStartColumn,
          caption: selectedFlowImage.attributes.caption,
          captionAlignment:
            selectedFlowImage.attributes.captionAlignment,
          captionItalic: selectedFlowImage.attributes.captionItalic,
          captionSpacingPx:
            selectedFlowImage.attributes.captionSpacingPx,
          altText: selectedFlowImage.attributes.altText,
          naturalWidth: selectedFlowImage.attributes.naturalWidth,
          naturalHeight: selectedFlowImage.attributes.naturalHeight,
          cropMode: selectedFlowImage.attributes.cropMode,
          cropFocalX: selectedFlowImage.attributes.cropFocalX,
          cropFocalY: selectedFlowImage.attributes.cropFocalY,
          canMoveEarlier:
            selectedFlowImage.attributes.wrap === 'span-columns'
            && !!bodyEditorRef.current
            && canMoveSelectedStructuredImage(
              bodyEditorRef.current.state,
              'earlier'
            ),
          canMoveLater:
            selectedFlowImage.attributes.wrap === 'span-columns'
            && !!bodyEditorRef.current
            && canMoveSelectedStructuredImage(
              bodyEditorRef.current.state,
              'later'
            ),
        }
      : selectedOverlay
        ? {
            id: selectedOverlay.id,
            kind: 'overlay',
            widthPx: selectedOverlay.widthPx,
            heightPx: selectedOverlay.heightPx,
            xPx: selectedOverlay.xPx,
            yPx: selectedOverlay.yPx,
            wrap: selectedOverlay.placement,
            caption: selectedOverlay.caption || '',
            captionAlignment:
              selectedOverlay.captionAlignment === 'inherit'
              || selectedOverlay.captionAlignment === 'left'
              || selectedOverlay.captionAlignment === 'center'
              || selectedOverlay.captionAlignment === 'right'
                ? selectedOverlay.captionAlignment
                : 'inherit',
            captionItalic:
              typeof selectedOverlay.captionItalic === 'boolean'
              || selectedOverlay.captionItalic === 'inherit'
                ? selectedOverlay.captionItalic
                : 'inherit',
            captionSpacingPx:
              selectedOverlay.captionSpacingPx === 'inherit'
                ? 'inherit'
                : Number.isFinite(selectedOverlay.captionSpacingPx)
                  ? Math.min(
                      96,
                      Math.max(0, Number(selectedOverlay.captionSpacingPx))
                    )
                  : 'inherit',
            altText: selectedOverlay.altText,
            naturalWidth: selectedOverlay.naturalWidth,
            naturalHeight: selectedOverlay.naturalHeight,
            cropMode: selectedOverlay.cropMode || 'fit',
            cropFocalX: selectedOverlay.cropFocalX ?? 0.5,
            cropFocalY: selectedOverlay.cropFocalY ?? 0.5,
          }
        : null;

  const updateSelectedImage = useCallback((
    update: Partial<DocumentImageInspectorValue>
  ): boolean => {
    if (selectedFlowImage) {
      const editor = bodyEditorRef.current;
      if (!editor || editor.isDestroyed) return false;
      const imageId = selectedFlowImage.attributes.id;
      const imagePositions = findDocumentImagePositions(editor, imageId);
      if (imagePositions.length !== 1) return false;
      const imagePosition = imagePositions[0];
      const beforeNode = editor.state.doc.nodeAt(imagePosition);
      if (!beforeNode) return false;
      const currentAttributes = normalizeDocumentImageAttributes(
        beforeNode.attrs as Partial<DocumentImageAttributes>,
        beforeNode.type.name === 'documentInlineImage' ? 'inline' : 'float-left'
      );
      const next: Partial<DocumentImageAttributes> = {
        ...(typeof update.caption === 'string' ? { caption: update.caption } : {}),
        ...(update.captionAlignment === 'inherit'
          || update.captionAlignment === 'left'
          || update.captionAlignment === 'center'
          || update.captionAlignment === 'right'
          ? { captionAlignment: update.captionAlignment }
          : {}),
        ...(typeof update.captionItalic === 'boolean'
          || update.captionItalic === 'inherit'
          ? { captionItalic: update.captionItalic }
          : {}),
        ...(update.captionSpacingPx === 'inherit'
          ? { captionSpacingPx: 'inherit' }
          : typeof update.captionSpacingPx === 'number'
          ? {
              captionSpacingPx: Math.min(
                96,
                Math.max(0, update.captionSpacingPx)
              ),
            }
          : {}),
        ...(typeof update.altText === 'string' ? { altText: update.altText } : {}),
        ...(update.cropMode === 'fit' || update.cropMode === 'fill'
          ? { cropMode: update.cropMode }
          : {}),
        ...(typeof update.cropFocalX === 'number'
          ? { cropFocalX: Math.min(1, Math.max(0, update.cropFocalX)) }
          : {}),
        ...(typeof update.cropFocalY === 'number'
          ? { cropFocalY: Math.min(1, Math.max(0, update.cropFocalY)) }
          : {}),
        ...(typeof update.wrapPaddingPx === 'number'
          ? { wrapPaddingPx: update.wrapPaddingPx }
          : {}),
        ...(typeof update.verticalSpacingPx === 'number'
          ? { verticalSpacingPx: update.verticalSpacingPx }
          : {}),
        ...(typeof update.wrapPaddingTopPx === 'number'
          ? { wrapPaddingTopPx: update.wrapPaddingTopPx }
          : {}),
        ...(typeof update.wrapPaddingRightPx === 'number'
          ? { wrapPaddingRightPx: update.wrapPaddingRightPx }
          : {}),
        ...(typeof update.wrapPaddingBottomPx === 'number'
          ? { wrapPaddingBottomPx: update.wrapPaddingBottomPx }
          : {}),
        ...(typeof update.wrapPaddingLeftPx === 'number'
          ? { wrapPaddingLeftPx: update.wrapPaddingLeftPx }
          : {}),
        ...(update.verticalAnchor === 'flow'
          || update.verticalAnchor === 'page-position'
          ? { verticalAnchor: update.verticalAnchor }
          : {}),
        ...(typeof update.yPx === 'number' ? { yPx: update.yPx } : {}),
        ...(update.horizontalPlacement === 'left'
          || update.horizontalPlacement === 'center'
          || update.horizontalPlacement === 'right'
          || update.horizontalPlacement === 'custom'
          ? { horizontalPlacement: update.horizontalPlacement }
          : {}),
        ...(typeof update.xOffsetPx === 'number'
          ? { xOffsetPx: update.xOffsetPx }
          : {}),
        ...(typeof update.spanStartColumn === 'number'
          ? { spanStartColumn: update.spanStartColumn }
          : {}),
      };
      if (
        update.verticalAnchor === 'page-position'
        && beforeNode.attrs.coordinateSpace !== 'page'
      ) {
        const editorRoot = editor.view.dom.closest<HTMLElement>(
          '.document-flow-editor'
        );
        const pagePositionOriginOffsetPx =
          measureDocumentPagePositionOriginOffsetPx(editorRoot, zoom);
        const currentY = Number(next.yPx ?? beforeNode.attrs.yPx);
        next.coordinateSpace = 'page';
        next.yPx = (
          Number.isFinite(currentY) ? currentY : 0
        ) + pagePositionOriginOffsetPx;
      }
      if (typeof update.widthPx === 'number') {
        const maximumWidth =
          currentAttributes.wrap === 'span-columns' && page
            ? (
                availableColumnWidth * currentAttributes.spanCount
                + page.columnGapPx
                  * (currentAttributes.spanCount - 1)
              )
            : Number.POSITIVE_INFINITY;
        const widthPx = Math.min(update.widthPx, maximumWidth);
        const ratio =
          currentAttributes.naturalHeight
          / Math.max(1, currentAttributes.naturalWidth);
        next.widthPx = widthPx;
        const cropMode = update.cropMode === 'fill'
          || (update.cropMode === undefined
            && currentAttributes.cropMode === 'fill')
          ? 'fill'
          : 'fit';
        if (cropMode === 'fit') next.heightPx = widthPx * ratio;
      } else if (typeof update.heightPx === 'number') {
        const aspectRatio =
          currentAttributes.naturalWidth
          / Math.max(1, currentAttributes.naturalHeight);
        const desiredWidthPx = update.heightPx * aspectRatio;
        const maximumWidth =
          currentAttributes.wrap === 'span-columns' && page
            ? (
                availableColumnWidth * currentAttributes.spanCount
                + page.columnGapPx
                  * (currentAttributes.spanCount - 1)
              )
            : Number.POSITIVE_INFINITY;
        const cropMode = update.cropMode === 'fill'
          || (update.cropMode === undefined
            && currentAttributes.cropMode === 'fill')
          ? 'fill'
          : 'fit';
        if (cropMode === 'fill') {
          next.heightPx = Math.max(1, update.heightPx);
        } else {
          const widthPx = Math.min(desiredWidthPx, maximumWidth);
          next.widthPx = widthPx;
          next.heightPx = widthPx / Math.max(0.0001, aspectRatio);
        }
      }
      const committed = editor.chain()
        .setNodeSelection(imagePosition)
        .updateSelectedDocumentImage(next)
        .run();
      if (!committed) return false;
      const afterPositions = findDocumentImagePositions(editor, imageId);
      const afterNode = afterPositions.length === 1
        ? editor.state.doc.nodeAt(afterPositions[0])
        : null;
      return Boolean(
        afterNode
        && JSON.stringify(beforeNode.attrs) !== JSON.stringify(afterNode.attrs)
      );
    }
    if (!selectedOverlay || !page) return false;
    const beforeOverlay = useDocumentStore.getState().project?.pages
      .find((candidate) => candidate.id === page.id)
      ?.overlayObjects.find((candidate) => candidate.id === selectedOverlay.id);
    if (!beforeOverlay) return false;
    const metadata: Partial<DocumentOverlayImage> = {
      ...(typeof update.caption === 'string' ? { caption: update.caption } : {}),
      ...(update.captionAlignment === 'inherit'
        || update.captionAlignment === 'left'
        || update.captionAlignment === 'center'
        || update.captionAlignment === 'right'
        ? { captionAlignment: update.captionAlignment }
        : {}),
      ...(typeof update.captionItalic === 'boolean'
        || update.captionItalic === 'inherit'
        ? { captionItalic: update.captionItalic }
        : {}),
      ...(update.captionSpacingPx === 'inherit'
        ? { captionSpacingPx: 'inherit' }
        : typeof update.captionSpacingPx === 'number'
        ? {
            captionSpacingPx: Math.min(
              96,
              Math.max(0, update.captionSpacingPx)
            ),
          }
        : {}),
      ...(typeof update.altText === 'string' ? { altText: update.altText } : {}),
      ...(update.cropMode === 'fit' || update.cropMode === 'fill'
        ? { cropMode: update.cropMode }
        : {}),
      ...(typeof update.cropFocalX === 'number'
        ? { cropFocalX: Math.min(1, Math.max(0, update.cropFocalX)) }
        : {}),
      ...(typeof update.cropFocalY === 'number'
        ? { cropFocalY: Math.min(1, Math.max(0, update.cropFocalY)) }
        : {}),
    };
    const geometry: Partial<Pick<
      DocumentOverlayImage,
      'xPx' | 'yPx' | 'widthPx' | 'heightPx'
    >> = {
      ...(typeof update.xPx === 'number' ? { xPx: update.xPx } : {}),
      ...(typeof update.yPx === 'number' ? { yPx: update.yPx } : {}),
    };
    const cropMode = update.cropMode === 'fill'
      || (update.cropMode === undefined && selectedOverlay.cropMode === 'fill')
      ? 'fill'
      : 'fit';
    if (typeof update.widthPx === 'number') {
      const ratio = selectedOverlay.heightPx / Math.max(1, selectedOverlay.widthPx);
      geometry.widthPx = update.widthPx;
      if (cropMode === 'fit') geometry.heightPx = update.widthPx * ratio;
    } else if (typeof update.heightPx === 'number') {
      const ratio = selectedOverlay.widthPx / Math.max(1, selectedOverlay.heightPx);
      if (cropMode === 'fill') {
        geometry.heightPx = update.heightPx;
      } else {
        geometry.widthPx = update.heightPx * ratio;
        geometry.heightPx = update.heightPx;
      }
    }
    if (Object.keys(metadata).length > 0) {
      updateOverlay(selectedOverlay.id, metadata, page.id);
    }
    if (Object.keys(geometry).length > 0) {
      commitOverlayGeometry(page.id, selectedOverlay.id, geometry);
    }
    const afterOverlay = useDocumentStore.getState().project?.pages
      .find((candidate) => candidate.id === page.id)
      ?.overlayObjects.find((candidate) => candidate.id === selectedOverlay.id);
    return Boolean(
      afterOverlay
      && JSON.stringify(beforeOverlay) !== JSON.stringify(afterOverlay)
    );
  }, [
    availableColumnWidth,
    commitOverlayGeometry,
    page,
    selectedFlowImage,
    selectedOverlay,
    updateOverlay,
    zoom,
  ]);

  const handleSelectedImageCommit = useCallback((
    field: string,
    initialValue: string
  ) => {
    if (!page) return;
    const currentFlowImage = selectedFlowImage && bodyEditorRef.current
      ? getSelectedDocumentImage(bodyEditorRef.current)
      : null;
    const currentValue = currentFlowImage
      ? (currentFlowImage.attributes as unknown as Record<string, unknown>)[field]
      : (useDocumentStore.getState().project?.pages.find(
          (candidate) => candidate.id === page.id
        )?.overlayObjects.find((candidate) => candidate.id === selectedOverlay?.id) as Record<string, unknown> | undefined)?.[
          field
        ];
    if (currentValue === undefined || String(currentValue) === initialValue) return;
    const layoutFields = new Set([
      'widthPx',
      'heightPx',
      'xPx',
      'yPx',
      'xOffsetPx',
      'verticalAnchor',
      'horizontalPlacement',
    ]);
    if (layoutFields.has(field)) {
      notifyCommittedStructuredImageLayout(
        onCommittedMutation,
        page.id,
        currentFlowImage?.attributes.id || selectedOverlay?.id
      );
    } else {
      notifyCommittedStructuredImageMetadata(
        onCommittedMutation,
        page.id,
        currentFlowImage?.attributes.id || selectedOverlay?.id || ''
      );
    }
  }, [onCommittedMutation, page, selectedFlowImage, selectedOverlay]);

  const handleSelectedImageChange = useCallback((
    update: Partial<DocumentImageInspectorValue>
  ) => {
    const changed = updateSelectedImage(update);
    if (!changed) return;
    const keys = Object.keys(update);
    const layoutFields = new Set([
      'widthPx',
      'heightPx',
      'xPx',
      'yPx',
      'xOffsetPx',
      'verticalAnchor',
      'horizontalPlacement',
    ]);
    const completedField = keys.find((key) => (
      key === 'cropMode'
      || key === 'captionAlignment'
      || key === 'captionItalic'
      || key === 'verticalAnchor'
      || key === 'horizontalPlacement'
    ));
    if (!completedField || !page) return;
    const imageId = selectedFlowImage?.attributes.id || selectedOverlay?.id;
    if (!imageId) return;
    if (layoutFields.has(completedField)) {
      notifyCommittedStructuredImageLayout(onCommittedMutation, page.id, imageId);
    } else {
      notifyCommittedStructuredImageMetadata(onCommittedMutation, page.id, imageId);
    }
  }, [
    onCommittedMutation,
    page,
    selectedFlowImage,
    selectedOverlay,
    updateSelectedImage,
  ]);

  const convertSelectedFlowToOverlay = useCallback((
    placement: 'front' | 'behind'
  ) => {
    const editor = bodyEditorRef.current;
    if (!selectedFlowImage || !editor || !page) return;
    const attributes = selectedFlowImage.attributes;
    const imagePosition = findDocumentImagePositionById(
      editor,
      attributes.id,
      selectedFlowImage.nodeType
    );
    if (imagePosition === null) return;
    const removed = editor.chain()
      .focus()
      .setNodeSelection(imagePosition)
      .deleteSelection()
      .run();
    if (
      !removed
      || findDocumentImagePositions(editor, attributes.id).length > 0
    ) return;
    const overlayId = attributes.id || uuidv4();
    const committed = addOverlay({
      id: overlayId,
      assetId: attributes.assetId,
      altText: attributes.altText,
      xPx: (physicalMargins?.leftIn ?? page.margins.innerIn) * 96 + 24,
      yPx: page.margins.topIn * 96 + 140,
      widthPx: attributes.widthPx,
      heightPx: attributes.heightPx,
      placement,
      caption: attributes.caption,
      captionAlignment: attributes.captionAlignment,
      captionItalic: attributes.captionItalic,
      captionSpacingPx: attributes.captionSpacingPx,
      naturalWidth: attributes.naturalWidth,
      naturalHeight: attributes.naturalHeight,
      cropMode: attributes.cropMode,
      cropFocalX: attributes.cropFocalX,
      cropFocalY: attributes.cropFocalY,
      locked: false,
    }, page.id);
    if (!committed) return;
    const committedOverlay = useDocumentStore.getState().project?.pages
      .find((candidate) => candidate.id === page.id)
      ?.overlayObjects.find((candidate) => candidate.id === overlayId);
    if (!committedOverlay) return;
    notifyCommittedStructuredImageLayout(onCommittedMutation, page.id, overlayId);
    setSelectedFlowImage(null);
    setSelectedStructuredImageIds([]);
    setSelectedFlowImageId(null);
    // Establish the overlay owner last. Clearing a previous photo selection
    // intentionally returns the interaction mode to document-idle.
    setSelectedOverlayId(overlayId);
  }, [
    addOverlay,
    onCommittedMutation,
    page,
    physicalMargins,
    selectedFlowImage,
    setSelectedFlowImageId,
    setSelectedOverlayId,
  ]);

  const convertOverlayToFlow = useCallback((
    overlay: DocumentOverlayImage,
    wrap: DocumentFlowImageWrap
  ) => {
    const editor = bodyEditorRef.current;
    if (!editor || !page) return;
    const removed = removeOverlay(overlay.id, page.id);
    const remainingOverlay = useDocumentStore.getState().project?.pages
      .find((candidate) => candidate.id === page.id)
      ?.overlayObjects.some((candidate) => candidate.id === overlay.id);
    if (!removed || remainingOverlay) return;
    const inserted = editor.commands.insertDocumentImage({
      id: overlay.id,
      assetId: overlay.assetId,
      altText: overlay.altText,
      widthPx: overlay.widthPx,
      heightPx: overlay.heightPx,
      naturalWidth: overlay.naturalWidth || overlay.widthPx,
      naturalHeight: overlay.naturalHeight || overlay.heightPx,
      wrap,
      wrapPaddingPx: 12,
      caption: overlay.caption || '',
      captionAlignment: overlay.captionAlignment,
      captionItalic: overlay.captionItalic,
      captionSpacingPx: overlay.captionSpacingPx,
      cropMode: overlay.cropMode,
      cropFocalX: overlay.cropFocalX,
      cropFocalY: overlay.cropFocalY,
    });
    if (
      !inserted
      || findDocumentImagePositions(editor, overlay.id).length !== 1
    ) return;
    editor.commands.focus();
    notifyCommittedStructuredImageLayout(onCommittedMutation, page.id, overlay.id);
  }, [onCommittedMutation, page, removeOverlay]);

  const handleLayoutChange = useCallback((
    layout: DocumentImageLayoutMode
  ) => {
    const isSpan = layout === 'span-2' || layout === 'span-3';
    const spanCount = layout === 'span-3' ? 3 : 2;
    const wrap = isSpan ? 'span-columns' : layout;
    if (selectedFlowImage) {
      if (wrap === 'front' || wrap === 'behind') {
        convertSelectedFlowToOverlay(wrap);
        return;
      }
      const editor = bodyEditorRef.current;
      const currentImage = editor
        ? getDocumentImageById(
            editor,
            selectedFlowImage.attributes.id,
            selectedFlowImage.nodeType
          )
        : null;
      if (isSpan && editor && page && currentImage) {
        const beforeAttributes = currentImage.attributes;
        const spanStartColumn =
          spanCount === 2
          && page.columnCount === 3
          && currentImage.attributes.spanStartColumn === 2
            ? 2
            : 1;
        const spanWidthPx = (
          availableColumnWidth * spanCount
          + page.columnGapPx * (spanCount - 1)
        );
        const spanDimensions = getDocumentImageSpanDimensions(
          beforeAttributes,
          spanWidthPx
        );
        const xOffsetPx = clampDocumentImageXOffset(
          beforeAttributes.xOffsetPx,
          spanWidthPx,
          spanDimensions.widthPx
        );
        const committed = editor.chain()
          .focus()
          .setNodeSelection(currentImage.position)
          .updateSelectedDocumentImage({
            wrap: 'span-columns',
            spanCount,
            spanStartColumn,
            ...spanDimensions,
            xOffsetPx,
            verticalAnchor:
              currentImage.attributes.verticalAnchor || 'flow',
          })
          .run();
        const afterImage = getSelectedDocumentImage(editor);
        if (
          committed
          && afterImage
          && JSON.stringify(beforeAttributes)
            !== JSON.stringify(afterImage.attributes)
        ) {
          notifyCommittedStructuredImageLayout(onCommittedMutation, page.id, currentImage.attributes.id);
        }
        return;
      }
      if (!editor || !currentImage) return;
      const beforeAttributes = currentImage.attributes;
      const committed = editor?.chain()
        .focus()
        .setNodeSelection(currentImage.position)
        .setDocumentImageWrap(wrap as DocumentFlowImageWrap)
        .run();
      const afterImage = editor ? getSelectedDocumentImage(editor) : null;
      if (
        committed
        && page
        && afterImage
        && JSON.stringify(beforeAttributes)
          !== JSON.stringify(afterImage.attributes)
      ) {
        notifyCommittedStructuredImageLayout(
          onCommittedMutation,
          page.id,
          currentImage.attributes.id
        );
      }
      return;
    }
    if (!selectedOverlay) return;
    if (wrap === 'front' || wrap === 'behind') {
      const beforePlacement = selectedOverlay.placement;
      updateOverlay(selectedOverlay.id, { placement: wrap }, page?.id);
      const afterPlacement = useDocumentStore.getState().project?.pages
        .find((candidate) => candidate.id === page?.id)
        ?.overlayObjects.find((candidate) => candidate.id === selectedOverlay.id)
        ?.placement;
      if (
        page
        && afterPlacement !== undefined
        && afterPlacement !== beforePlacement
      ) {
        notifyCommittedStructuredImageLayout(onCommittedMutation, page.id, selectedOverlay.id);
      }
    } else if (isSpan && page) {
      const spanWidthPx = (
        availableColumnWidth * spanCount
        + page.columnGapPx * (spanCount - 1)
      );
      const naturalWidth = selectedOverlay.naturalWidth || selectedOverlay.widthPx;
      const naturalHeight = selectedOverlay.naturalHeight || selectedOverlay.heightPx;
      const spanDimensions = getDocumentImageSpanDimensions({
        widthPx: selectedOverlay.widthPx,
        heightPx: selectedOverlay.heightPx,
        cropMode: selectedOverlay.cropMode || 'fit',
        naturalWidth,
        naturalHeight,
      }, spanWidthPx);
      const removed = removeOverlay(selectedOverlay.id, page.id);
      const remainingOverlay = useDocumentStore.getState().project?.pages
        .find((candidate) => candidate.id === page.id)
        ?.overlayObjects.some((candidate) => candidate.id === selectedOverlay.id);
      const editor = bodyEditorRef.current;
      const inserted = removed && !remainingOverlay && editor
        ? editor.commands.insertDocumentImage({
        id: selectedOverlay.id,
        assetId: selectedOverlay.assetId,
        altText: selectedOverlay.altText,
        widthPx: spanDimensions.widthPx,
        heightPx: spanDimensions.heightPx,
        naturalWidth,
        naturalHeight,
        wrap: 'span-columns',
        spanCount,
        spanStartColumn: 1,
        wrapPaddingPx: 12,
        verticalSpacingPx: 12,
        verticalAnchor: 'page-position',
        yPx: Math.max(
          0,
          selectedOverlay.yPx
            - (physicalMargins?.topIn ?? page.margins.topIn) * 96
        ),
        caption: selectedOverlay.caption || '',
        captionAlignment: selectedOverlay.captionAlignment,
        captionItalic: selectedOverlay.captionItalic,
        captionSpacingPx: selectedOverlay.captionSpacingPx,
        cropMode: selectedOverlay.cropMode,
        cropFocalX: selectedOverlay.cropFocalX,
        cropFocalY: selectedOverlay.cropFocalY,
      })
        : false;
      if (
        inserted
        && editor
        && findDocumentImagePositions(editor, selectedOverlay.id).length === 1
      ) {
        editor.commands.focus();
        notifyCommittedStructuredImageLayout(
          onCommittedMutation,
          page.id,
          selectedOverlay.id
        );
      }
    } else {
      convertOverlayToFlow(selectedOverlay, wrap as DocumentFlowImageWrap);
    }
  }, [
    availableColumnWidth,
    convertOverlayToFlow,
    convertSelectedFlowToOverlay,
    page,
    physicalMargins,
    onCommittedMutation,
    removeOverlay,
    selectedFlowImage,
    selectedOverlay,
    updateOverlay,
  ]);

  const handleSpanStartChange = useCallback((spanStartColumn: 1 | 2) => {
    const editor = bodyEditorRef.current;
    if (!selectedFlowImage || !editor) return;
    const currentImage = getDocumentImageById(
      editor,
      selectedFlowImage.attributes.id,
      selectedFlowImage.nodeType
    );
    if (!currentImage) return;
    const beforeAttributes = currentImage.attributes;
    const committed = editor.chain()
      .focus()
      .setNodeSelection(currentImage.position)
      .updateSelectedDocumentImage({ spanStartColumn })
      .run();
    const afterImage = getSelectedDocumentImage(editor);
    if (
      committed
      && page
      && afterImage
      && JSON.stringify(beforeAttributes)
        !== JSON.stringify(afterImage.attributes)
    ) {
      notifyCommittedStructuredImageLayout(
        onCommittedMutation,
        page.id,
        selectedFlowImage.attributes.id
      );
    }
  }, [onCommittedMutation, page, selectedFlowImage]);

  const moveSelectedSpanImage = useCallback((
    direction: DocumentImageMoveDirection
  ) => {
    const editor = bodyEditorRef.current;
    if (
      !selectedFlowImage
      || selectedFlowImage.attributes.wrap !== 'span-columns'
      || !editor
    ) {
      return;
    }
    const currentImage = getDocumentImageById(
      editor,
      selectedFlowImage.attributes.id,
      selectedFlowImage.nodeType
    );
    if (!currentImage) return;
    const beforePosition = currentImage.position;
    const committed = editor.chain()
      .focus()
      .setNodeSelection(currentImage.position)
      .moveSelectedDocumentImage(direction)
      .run();
    const afterPosition = findDocumentImagePositions(
      editor,
      selectedFlowImage.attributes.id,
    )[0];
    if (
      committed
      && page
      && afterPosition !== undefined
      && afterPosition !== beforePosition
    ) {
      notifyCommittedStructuredImageLayout(
        onCommittedMutation,
        page.id,
        selectedFlowImage.attributes.id
      );
    }
  }, [onCommittedMutation, page, selectedFlowImage]);

  const replaceSelectedImage = useCallback(async (file: File) => {
    const selectedImageId = selectedFlowImage?.attributes.id || selectedOverlay?.id;
    const operation = captureDocumentImageOperationContext({ imageId: selectedImageId });
    if (!operation) {
      setToastMessage('Could not determine the document page for that image.');
      return;
    }
    try {
      const asset = await ingestDocumentImage(file);
      if (!ownsDocumentImageOperation(operation)) return;
      const assetId = addAsset(asset.id, asset.source, {
        mimeType: asset.mimeType,
        naturalWidth: asset.naturalWidth,
        naturalHeight: asset.naturalHeight,
        fileName: asset.fileName,
      });
      if (selectedFlowImage) {
        const editor = bodyEditorRef.current;
        const currentImage = editor
          ? getDocumentImageById(
              editor,
              selectedFlowImage.attributes.id,
              selectedFlowImage.nodeType
            )
          : null;
        if (!currentImage || currentImage.attributes.id !== operation.imageId) return;
        const widthPx = currentImage.attributes.widthPx;
        const committed = editor?.chain()
          .focus()
          .setNodeSelection(currentImage.position)
          .updateSelectedDocumentImage({
            assetId,
            naturalWidth: asset.naturalWidth,
            naturalHeight: asset.naturalHeight,
            heightPx: widthPx * asset.naturalHeight / asset.naturalWidth,
          })
          .run();
        const committedImage = editor ? getSelectedDocumentImage(editor) : null;
        if (
          committed
          && page?.id === operation.pageId
          && committedImage?.attributes.id === selectedFlowImage.attributes.id
          && committedImage.attributes.assetId === assetId
        ) {
          notifyCommittedStructuredImageMetadata(
            onCommittedMutation,
            page.id,
            committedImage.attributes.id,
            'retained-reference'
          );
        }
      } else if (selectedOverlay) {
        if (selectedOverlay.id !== operation.imageId) return;
        updateOverlay(selectedOverlay.id, {
          assetId,
          naturalWidth: asset.naturalWidth,
          naturalHeight: asset.naturalHeight,
          heightPx: selectedOverlay.widthPx * asset.naturalHeight / asset.naturalWidth,
        }, operation.pageId);
        const committedOverlay = useDocumentStore.getState().project?.pages.find(
          (candidate) => candidate.id === operation.pageId
        )?.overlayObjects.find((overlay) => overlay.id === selectedOverlay.id);
        if (
          page?.id === operation.pageId
          && committedOverlay?.assetId === assetId
        ) {
          notifyCommittedStructuredImageMetadata(
            onCommittedMutation,
            page.id,
            selectedOverlay.id,
            'retained-reference'
          );
        }
      }
    } catch (error) {
      setToastMessage(error instanceof Error ? error.message : 'Could not replace the image.');
    }
  }, [
    addAsset,
    onCommittedMutation,
    page?.id,
    selectedFlowImage,
    selectedOverlay,
    setToastMessage,
    updateOverlay,
  ]);

  const commitFlowImageRemoval = useCallback((
    editor: Editor,
    flowImageId: string
  ) => {
    const pageId = getActiveDocumentPageId();
    if (!pageId || editor.isDestroyed || !flowImageId) return false;
    const imagePositions = findDocumentImagePositions(editor, flowImageId);
    if (imagePositions.length !== 1) return false;
    const imageNodeType = editor.state.doc.nodeAt(imagePositions[0])?.type.name;
    if (
      imageNodeType !== 'documentFlowImage'
      && imageNodeType !== 'documentInlineImage'
    ) return false;

    const currentPage = useDocumentStore.getState().project?.pages.find(
      (candidate) => candidate.id === pageId
    );
    const group = findDocumentImageGroupForImage(
      currentPage?.imageGroups || [],
      flowImageId
    );
    let committed = false;
    if (group && imageNodeType === 'documentFlowImage') {
      const model = getStructuredLayoutModel();
      const updatesByImageId: Record<string, Partial<DocumentImageAttributes>> = {};
      model?.images
        .filter((image) => (
          group.childImageIds.includes(image.imageId)
          && image.imageId !== flowImageId
        ))
        .forEach((image) => {
          updatesByImageId[image.imageId] = {
            widthPx: image.renderedImageWidthPx,
            heightPx: image.renderedImageHeightPx,
            horizontalPlacement: 'custom',
            verticalAnchor: 'page-position',
            xOffsetPx: image.imageLeftPx - image.spanLeftPx,
            yPx: image.imageTopPx,
          };
      });
      const nextGroups = removeDocumentImageIdsFromGroups(
        currentPage?.imageGroups || [],
        [flowImageId]
      );
      const nextPrimary = group.childImageIds.find(
        (imageId) => imageId !== flowImageId
      ) || null;
      committed = commitStructuredDocumentImageBatch(editor, {
        updatesByImageId,
        deleteImageIds: [flowImageId],
        selectedImageId: nextPrimary,
        imageGroupsMeta: nextGroups,
      });
    } else {
      committed = editor.chain()
        .focus()
        .setNodeSelection(imagePositions[0])
        .deleteSelection()
        .run();
    }
    if (!committed || findDocumentImagePositions(editor, flowImageId).length > 0) {
      return false;
    }
    notifyCommittedFlowImageLifecycle(
      onCommittedMutation,
      imageNodeType === 'documentInlineImage'
        ? 'remove-structured-inline-image'
        : 'remove-structured-flow-image',
      pageId,
      flowImageId,
      'cleanup-delegated'
    );
    return true;
  }, [
    getStructuredLayoutModel,
    onCommittedMutation,
    page,
  ]);

  const deleteSelectedImage = useCallback(() => {
    if (selectedFlowImage) {
      const editor = bodyEditorRef.current;
      if (editor) commitFlowImageRemoval(editor, selectedFlowImage.attributes.id);
      setSelectedFlowImage(null);
      setSelectedStructuredImageIds([]);
      setSelectedFlowImageId(null);
    } else if (selectedOverlay) {
      const committed = removeOverlay(selectedOverlay.id, page?.id);
      if (committed) {
        notifyCommittedOverlayLifecycle(
          onCommittedMutation,
          'remove-structured-overlay',
          selectedOverlay.id,
          'cleanup-delegated'
        );
        setSelectedOverlayId(null);
      }
    }
  }, [
    commitFlowImageRemoval,
    onCommittedMutation,
    removeOverlay,
    selectedFlowImage,
    selectedOverlay,
    setSelectedFlowImageId,
    setSelectedOverlayId,
  ]);

  const resetSelectedImageSize = useCallback(() => {
    const selected = selectedInspector;
    if (!selected?.naturalWidth || !selected.naturalHeight) return;
    const maximumWidth =
      selected.wrap === 'span-columns' && page
        ? (
            availableColumnWidth * (selected.spanCount || 2)
            + page.columnGapPx * ((selected.spanCount || 2) - 1)
          )
        : availableColumnWidth * 0.9;
    const changed = updateSelectedImage({
      widthPx: Math.min(selected.naturalWidth, maximumWidth),
    });
    if (changed && page) {
      notifyCommittedStructuredImageLayout(
        onCommittedMutation,
        page.id,
        selected.id
      );
    }
  }, [availableColumnWidth, onCommittedMutation, page, selectedInspector, updateSelectedImage]);

  const resetSelectedImageCrop = useCallback(() => {
    const changed = updateSelectedImage({
      cropMode: 'fit',
      cropFocalX: 0.5,
      cropFocalY: 0.5,
    });
    if (changed && page && selectedInspector) {
      notifyCommittedStructuredImageMetadata(
        onCommittedMutation,
        page.id,
        selectedInspector.id
      );
    }
  }, [onCommittedMutation, page, selectedInspector, updateSelectedImage]);

  const handleNodeReplaceRequest = useCallback((
    request: DocumentImageReplaceRequest
  ) => {
    pendingNodeReplaceRef.current = request;
    nodeReplaceInputRef.current?.click();
  }, []);

  const handleReferenceAdjustModeChange = useCallback((enabled: boolean) => {
    if (enabled && page?.reference?.locked) {
      setToastMessage('Unlock the reference before adjusting it.');
      return;
    }
    if (
      enabled
      && (
        !page?.reference?.visible
        || !assetSources[page.reference.assetId]
      )
    ) {
      setToastMessage('Show the reference before adjusting it.');
      return;
    }
    if (enabled) {
      setSelectedFlowImage(null);
      setSelectedStructuredImageIds([]);
      setSelectedFlowImageId(null);
      setSelectedOverlayId(null);
      const editor = bodyEditorRef.current;
      if (
        editor
        && !editor.isDestroyed
        && editor.state.selection instanceof NodeSelection
      ) {
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.atStart(editor.state.doc)
          )
        );
      }
    }
    setReferenceAdjustMode(enabled);
  }, [
    assetSources,
    page?.reference?.locked,
    page?.reference?.visible,
    page?.reference?.assetId,
    setReferenceAdjustMode,
    setSelectedFlowImageId,
    setSelectedOverlayId,
    setToastMessage,
  ]);

  const pageWidthIn = page?.size.widthIn || 8.5;
  const pageHeightIn = page?.size.heightIn || 11;

  const applyFitPage = useCallback(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const style = window.getComputedStyle(workspace);
    const fit = calculateFitPageZoom({
      viewportWidth: workspace.clientWidth,
      viewportHeight: workspace.clientHeight,
      pageWidth: pageWidthIn * 96,
      pageHeight: pageHeightIn * 96,
      paddingLeft: Number.parseFloat(style.paddingLeft) || 0,
      paddingRight: Number.parseFloat(style.paddingRight) || 0,
      paddingTop: Number.parseFloat(style.paddingTop) || 0,
      paddingBottom: Number.parseFloat(style.paddingBottom) || 0,
    });
    if (fit === null) return;
    const currentZoom = useDocumentStore.getState().zoom;
    if (Math.abs(currentZoom - fit) > 0.005) setZoom(fit);
  }, [pageHeightIn, pageWidthIn, setZoom]);

  const scheduleFitPage = useCallback(() => {
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(applyFitPage);
    } else {
      window.setTimeout(applyFitPage, 0);
    }
  }, [applyFitPage]);

  const fitPage = useCallback(() => {
    setFitMode(true);
    scheduleFitPage();
  }, [scheduleFitPage]);

  useEffect(() => {
    if (!onRegisterFitPage) return;
    onRegisterFitPage(fitPage);
    return () => onRegisterFitPage(null);
  }, [fitPage, onRegisterFitPage]);

  const handleManualZoomChange = useCallback((nextZoom: number) => {
    setFitMode(false);
    setZoom(nextZoom);
  }, [setZoom]);

  useLayoutEffect(() => {
    if (!fitMode) return;
    const workspace = workspaceRef.current;
    if (!workspace) return;
    scheduleFitPage();

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleFitPage)
      : null;
    observer?.observe(workspace);
    window.addEventListener('resize', scheduleFitPage);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', scheduleFitPage);
    };
  }, [
    fitMode,
    pageHeightIn,
    pageWidthIn,
    scheduleFitPage,
    sidebarCollapsed,
  ]);

  const fitReferenceToPage = useCallback(() => {
    if (!page?.reference) return;
    setReference({
      ...page.reference,
      fit: 'contain',
      scale: 1,
      offsetXPx: 0,
      offsetYPx: 0,
    });
  }, [page, setReference]);

  const exportDocument = useCallback(async (
    format: 'png' | 'pdf' | 'publishing-pdf',
    scope: 'current' | 'all' = 'current'
  ) => {
    if (!page || !project || isExporting) return;
    const formatLabel = format === 'publishing-pdf' ? 'PDF' : format.toUpperCase();
    flushPendingTextDrafts();
    const currentProject = useDocumentStore.getState().project;
    if (!currentProject) return;
    const currentActivePageIndex = Math.max(
      0,
      Math.min(
        currentProject.pages.length - 1,
        Math.trunc(currentProject.activePageIndex ?? 0)
      )
    );
    const currentFolioNumber = getDocumentFolioNumber(
      currentProject.document.folios.startingNumber,
      currentActivePageIndex
    );
    setIsExporting(true);
    setToastMessage(`Preparing ${formatLabel} export…`);
    let cleanupExportPages: (() => void) | undefined;
    try {
      const mounted = await mountCommittedDocumentExportPages(currentProject);
      cleanupExportPages = mounted.cleanup;
      const exportSources = mounted.sources.map((source) => ({
        ...source,
        options: {
          ...source.options,
          grayscale: publishingGrayscale,
          onWarning: (warnings: readonly string[]) => {
            if (warnings.length > 0) setToastMessage(warnings[0]);
          },
          onDiagnostics: (diagnostics: DocumentExportDiagnostics) => {
            if (isTauriRecoveryAvailable() && import.meta.env.DEV) {
              console.info('[Design Space export diagnostics]', diagnostics);
            }
          },
        },
      }));
      let delivery: FileDeliveryResult | FileBatchDeliveryResult | undefined;
      if (format === 'png') {
        if (scope === 'all') {
          const result = await documentExportService.downloadPngPages(
            exportSources,
            currentProject.projectName
          );
          delivery = result.delivery;
        } else {
          const source = exportSources[currentActivePageIndex];
          if (!source) throw new Error('The selected page is unavailable for export.');
          const result = await documentExportService.downloadPng(source.element, {
            ...source.options,
            fileName: currentProject.projectName + '-' + currentFolioNumber,
          });
          delivery = result.delivery;
        }
      } else if (format === 'publishing-pdf') {
        const { exportPublishingPdf } = await import('../services/publishingPdfService');
        const blob = await exportPublishingPdf(exportSources, publishingGrayscale);
        delivery = await deliverFile({
          content: blob,
          fileName: `${sanitizeExportBaseName(currentProject.projectName)}${publishingGrayscale ? '-grayscale' : ''}-embedded-fonts.pdf`,
          extension: 'pdf', dialogTitle: 'Save printable PDF', filterName: 'PDF document',
        });
      } else {
        const result = await documentExportService.downloadPdfPages(
          exportSources,
          currentProject.projectName
        );
        delivery = result.delivery;
      }
      if (delivery?.status === 'cancelled') {
        setToastMessage(`${formatLabel} export cancelled.`);
        return;
      }
      const location = delivery ? getDeliverySuccessLocation(delivery) : null;
      setToastMessage(location
        ? `${formatLabel} export saved to ${location}.`
        : `${formatLabel} export downloaded.`);
    } catch (error) {
      setToastMessage(error instanceof Error ? error.message : 'Document export failed.');
    } finally {
      cleanupExportPages?.();
      setIsExporting(false);
    }
  }, [
    activePageIndex,
    folioNumber,
    flushPendingTextDrafts,
    publishingGrayscale,
    isExporting,
    page,
    project,
    setToastMessage,
  ]);

  const shellClassName = `document-editor-shell${useSharedChrome ? ' document-editor-shell--embedded' : ''}`;

  const handleSidebarNumericCommit = useCallback((
    scope: 'page-size' | 'margin' | 'folio' | 'column-gap' | 'style' | 'drop-cap' | 'reference',
    field: string,
    initialValue: number
  ) => {
    if (!page || !project) return;
    const currentProject = useDocumentStore.getState().project;
    const currentPage = currentProject?.pages.find((candidate) => candidate.id === page.id);
    const [styleId, styleField] = field.split(':');
    const currentValue = scope === 'page-size'
      ? (currentPage?.size as Record<string, unknown> | undefined)?.[field]
      : scope === 'margin'
        ? (currentPage?.margins as Record<string, unknown> | undefined)?.[field]
        : scope === 'folio'
          ? currentProject?.document.folios.startingNumber
          : scope === 'column-gap'
            ? currentPage?.columnGapPx
            : scope === 'drop-cap'
              ? (currentPage?.dropCap as Record<string, unknown> | undefined)?.[field]
              : scope === 'reference'
                ? (currentPage?.reference as Record<string, unknown> | undefined)?.[field]
                : (currentProject?.document.styles as Record<string, Record<string, unknown>> | undefined)
                  ?.[styleId]?.[styleField];
    if (typeof currentValue !== 'number' || Math.abs(currentValue - initialValue) < 0.000001) {
      return;
    }
    if (scope === 'folio') {
      notifyCommittedDocumentMetadata(onCommittedMutation, page.id);
    } else if (scope === 'style' || scope === 'drop-cap') {
      notifyCommittedDocumentStyleMetadata(onCommittedMutation, page.id);
    } else if (scope === 'reference') {
      notifyCommittedDocumentReference(onCommittedMutation, page.id);
    } else {
      notifyCommittedPageMetadata(onCommittedMutation, page.id);
    }
  }, [onCommittedMutation, page, project]);

  if (!project || !page) {
    return (
      <div data-testid="document-editor-shell" className={shellClassName}>
        <p>Document project could not be loaded.</p>
        <button type="button" onClick={onBackToDashboard}>Back to Projects</button>
      </div>
    );
  }

  return (
    <div
      className={shellClassName}
      data-testid="document-editor-shell"
      data-editor-mode="document"
      data-document-history-length={documentHistoryState.length}
      data-document-history-index={documentHistoryState.index}
      data-document-history-can-undo={documentHistoryState.canUndo ? 'true' : 'false'}
      data-document-history-can-redo={documentHistoryState.canRedo ? 'true' : 'false'}
      data-document-selection-mode={selectionProjection.mode}
      data-document-selection-page-id={selectionProjection.pageId || undefined}
      data-document-selection-primary-image-id={
        selectionProjection.primaryImageId || undefined
      }
      data-selected-flow-image-id={selectedFlowImage?.attributes.id || undefined}
      data-selected-flow-image-store-id={selectedFlowImageStoreId || undefined}
      data-selected-structured-image-ids={selectedStructuredImageIds.join(',')}
      data-selected-image-group-id={selectedImageGroupId || undefined}
      data-selected-overlay-id={selectedOverlayId || undefined}
      data-selected-overlay-store-id={selectedOverlayStoreId || undefined}
      data-focused-text-region={focusedTextRegion || undefined}
      data-active-text-region={activeTextRegion}
      data-state-churn-shell-renders={liveTextDiagnostics.shellRenders}
      data-state-churn-project-subscriber-updates={liveTextDiagnostics.projectSubscriberUpdates}
      data-state-churn-project-replacements={liveTextDiagnostics.projectReplacements}
      data-state-churn-project-change-notifications={
        liveTextDiagnostics.projectChangeNotifications
      }
      data-state-churn-update-page-count={
        liveTextDiagnostics.metrics.updatePage?.count || 0
      }
      data-state-churn-update-body-count={
        liveTextDiagnostics.metrics.updateBodyContent?.count || 0
      }
      data-state-churn-update-title-count={
        liveTextDiagnostics.metrics.updateTitleContent?.count || 0
      }
      data-state-churn-normalize-count={
        liveTextDiagnostics.metrics.normalizeDocumentContentStyles?.count || 0
      }
      data-state-churn-equivalence-count={
        liveTextDiagnostics.metrics.documentPagesAreEquivalent?.count || 0
      }
      data-state-churn-omit-count={
        liveTextDiagnostics.metrics.omitEmptyDocumentJsonMetadata?.count || 0
      }
      data-state-churn-group-collect-count={
        liveTextDiagnostics.metrics.collectGroupableDocumentImageIds?.count || 0
      }
      data-state-churn-group-repair-count={
        liveTextDiagnostics.metrics.repairDocumentImageGroups?.count || 0
      }
      data-state-churn-diff-count={
        liveTextDiagnostics.metrics.documentAuthoredContentDiffers?.count || 0
      }
      data-state-churn-projection-count={
        liveTextDiagnostics.metrics.documentAuthoredContentProjection?.count || 0
      }
      data-state-churn-toolbar-count={
        liveTextDiagnostics.metrics.updateActiveTextFormatState?.count || 0
      }
      data-state-churn-draft-flushes={liveTextDiagnostics.draftFlushes}
      data-state-churn-fast-text-commits={liveTextDiagnostics.fastTextCommits}
      data-state-churn-prosemirror-ms={
        liveTextDiagnostics.metrics.proseMirrorUpdate?.totalMs || 0
      }
      data-state-churn-shell-update-ms={
        liveTextDiagnostics.metrics.documentEditorShellUpdate?.totalMs || 0
      }
      data-state-churn-update-page-ms={
        liveTextDiagnostics.metrics.updatePage?.totalMs || 0
      }
      data-state-churn-normalize-ms={
        liveTextDiagnostics.metrics.normalizeDocumentContentStyles?.totalMs || 0
      }
      data-state-churn-equivalence-ms={
        liveTextDiagnostics.metrics.documentPagesAreEquivalent?.totalMs || 0
      }
      data-state-churn-omit-ms={
        liveTextDiagnostics.metrics.omitEmptyDocumentJsonMetadata?.totalMs || 0
      }
      data-state-churn-group-repair-ms={
        liveTextDiagnostics.metrics.repairDocumentImageGroups?.totalMs || 0
      }
      data-state-churn-projection-ms={
        liveTextDiagnostics.metrics.documentAuthoredContentProjection?.totalMs || 0
      }
      data-state-churn-toolbar-ms={
        liveTextDiagnostics.metrics.updateActiveTextFormatState?.totalMs || 0
      }
      data-state-churn-overflow-ms={
        liveTextDiagnostics.metrics.overflowMeasure?.totalMs || 0
      }
      data-state-churn-overflow-count={
        liveTextDiagnostics.metrics.overflowMeasure?.count || 0
      }
      >
      <DocumentTopBar
        projectName={project.projectName}
        pageCount={project.pages.length}
        saveStatus={isExporting ? 'exporting' : saveStatus}
        exportBusy={isExporting}
        onBack={() => {
          flushPendingTextDrafts();
          onBackToDashboard?.();
        }}
        onRename={renameProject}
        onRenameCommit={(name, initialName) => {
          const currentName = useDocumentStore.getState().project?.projectName;
          const normalizedInitial = initialName.trim() || 'Untitled Document';
          const normalizedName = name.trim() || 'Untitled Document';
          if (
            currentName === normalizedName
            && currentName !== normalizedInitial
          ) {
            notifyCommittedDocumentMetadata(onCommittedMutation, page.id);
          }
        }}
        onSave={() => void saveProject()}
        onDownloadProject={() => void downloadProjectFile()}
        onExport={(format, scope) => void exportDocument(format, scope)}
        onPrint={() => {
          flushPendingTextDrafts();
          const currentProject = useDocumentStore.getState().project;
          if (!currentProject) return;
          void mountCommittedDocumentExportPages(currentProject).then((mounted) => (
            documentExportService.printPages(mounted.sources.map((source) => ({ ...source, options: { ...source.options, grayscale: publishingGrayscale } }))).finally(
              mounted.cleanup
            )
          )).catch((error) => {
            setToastMessage(error instanceof Error ? error.message : 'Printing failed.');
          });
        }}
        showProjectControls={!useSharedChrome}
      />

      {reviewProject && <DocumentReview project={reviewProject} onClose={() => setReviewProject(null)} onSelect={(index) => {
        setReviewProject(null); selectPage(index);
      }} />}

      <div className="document-editor-layout">
        <DocumentSidebar
          page={page}
          folios={project.document.folios}
          documentLanguage={project.document.language}
          styles={project.document.styles}
          paperColor={paperColor}
          isOverflowing={isOverflowing}
          missingAssetIds={missingAssetIds}
          collapsed={sidebarCollapsed}
          selectedOverlayId={selectedOverlayId}
          onCollapsedChange={setSidebarCollapsed}
          onPresetChange={(preset) => {
            const previousPreset = page.size.presetId;
            updatePage(updateDocumentPagePaper(page, { preset }));
            const committedPage = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            );
            if (
              committedPage
              && committedPage.size.presetId !== previousPreset
            ) {
              notifyCommittedPageMetadata(onCommittedMutation, page.id);
            }
          }}
          onOrientationChange={(orientation: DocumentPageOrientation) => {
            setFitMode(true);
            if (orientation === page.size.orientation) return;
            updatePage(updateDocumentPagePaper(page, { orientation }));
            const committedPage = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            );
            if (committedPage?.size.orientation === orientation) {
              notifyCommittedPageMetadata(onCommittedMutation, page.id);
            }
          }}
          onCustomSizeChange={(update) => {
            setFitMode(true);
            updatePage(updateDocumentPagePaper(page, {
              preset: 'custom',
              ...update,
            }));
          }}
          onNumericCommit={handleSidebarNumericCommit}
          onPaperColorChange={updateDocumentBackground}
          onPaperColorCommit={(value, initialValue) => {
            const currentValue = useDocumentStore.getState().project?.document.background?.value;
            if (
              currentValue
              && currentValue.toLowerCase() !== initialValue.toLowerCase()
              && currentValue.toLowerCase() === value.toLowerCase()
            ) {
              notifyCommittedDocumentMetadata(onCommittedMutation, page.id);
            }
          }}
          onFolioSettingsChange={(update) => {
            const before = useDocumentStore.getState().project?.document.folios;
            updateFolioSettings(update);
            const after = useDocumentStore.getState().project?.document.folios;
            const isLiveNumericUpdate = Object.keys(update).length === 1
              && Object.prototype.hasOwnProperty.call(update, 'startingNumber');
            if (
              !isLiveNumericUpdate
              && before
              && after
              && JSON.stringify(before) !== JSON.stringify(after)
            ) {
              notifyCommittedDocumentMetadata(onCommittedMutation, page.id);
            }
          }}
          onSuppressFolioChange={(suppressFolio) =>
            (() => {
              if (suppressFolio === page.suppressFolio) return;
              updatePage({ suppressFolio });
              const committedPage = useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              );
              if (committedPage?.suppressFolio === suppressFolio) {
                notifyCommittedPageMetadata(onCommittedMutation, page.id);
              }
            })()}
          onSuppressTitleChange={(suppressTitle) =>
            (() => {
              if (suppressTitle === page.suppressTitle) return;
              updatePage({ suppressTitle });
              const committedPage = useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              );
              if (committedPage?.suppressTitle === suppressTitle) {
                notifyCommittedPageMetadata(onCommittedMutation, page.id);
              }
            })()}
          onMarginChange={(side, value) => updatePage({
            margins: constrainDocumentPageMargins(
              { ...page.margins, [side]: value },
              page.size.widthIn,
              page.size.heightIn
            ),
          })}
          onColumnCountChange={(columnCount) => {
            if (columnCount === page.columnCount) return;
            updatePage({ columnCount });
            notifyCommittedPageMetadata(onCommittedMutation, page.id);
          }}
          onColumnGapChange={(columnGapPx) => updatePage({ columnGapPx })}
          onDocumentLanguageChange={(language) => {
            const previousLanguage = useDocumentStore.getState().project?.document.language;
            updateDocumentLanguage(language);
            const committedLanguage = useDocumentStore.getState().project?.document.language;
            if (
              previousLanguage !== undefined
              && committedLanguage === language
              && committedLanguage !== previousLanguage
            ) {
              notifyCommittedDocumentMetadata(onCommittedMutation, page.id);
            }
          }}
          onPageLanguageChange={(language) =>
            (() => {
              const previousLanguage = page.language;
              updatePageLanguage(language, page.id);
              const committedPage = useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              );
              if (
                committedPage
                && committedPage.language !== previousLanguage
              ) {
                notifyCommittedPageMetadata(onCommittedMutation, page.id);
              }
            })()}
          onStyleChange={(styleId, update) => {
            const discreteKeys = new Set([
              'fontFamilyId',
              'fontWeight',
              'alignment',
              'hyphenation',
              'italic',
            ]);
            const keys = Object.keys(update);
            const previousStyle = project.document.styles[styleId];
            updateDocumentStyle(styleId, update);
            const committedStyle = useDocumentStore.getState().project?.document.styles[styleId];
            if (
              keys.length > 0
              && keys.every((key) => discreteKeys.has(key))
              && committedStyle
              && JSON.stringify(committedStyle) !== JSON.stringify(previousStyle)
            ) {
              notifyCommittedDocumentStyleMetadata(onCommittedMutation, page.id);
            }
          }}
          onDropCapChange={(update) => {
            const discreteKeys = new Set(['enabled', 'fontFamilyId']);
            const keys = Object.keys(update);
            const previousDropCap = page.dropCap;
            updateDropCap(update, page.id);
            const committedPage = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            );
            if (
              keys.length > 0
              && keys.every((key) => discreteKeys.has(key))
              && committedPage
              && JSON.stringify(committedPage.dropCap)
                !== JSON.stringify(previousDropCap)
            ) {
              notifyCommittedDocumentStyleMetadata(onCommittedMutation, page.id);
            }
          }}
          onStyleColorCommit={(styleId, initialValue) => {
            const currentValue = useDocumentStore.getState().project?.document.styles[styleId]?.color;
            if (currentValue && currentValue.toLowerCase() !== initialValue.toLowerCase()) {
              notifyCommittedDocumentStyleMetadata(onCommittedMutation, page.id);
            }
          }}
          onDropCapColorCommit={(initialValue) => {
            const currentValue = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            )?.dropCap.color;
            if (currentValue && currentValue.toLowerCase() !== initialValue.toLowerCase()) {
              notifyCommittedDocumentStyleMetadata(onCommittedMutation, page.id);
            }
          }}
          onDropCapColorModeChange={(color) => {
            const previousColor = page.dropCap.color;
            updateDropCap({ color }, page.id);
            const committedColor = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            )?.dropCap.color;
            if (
              committedColor !== undefined
              && committedColor !== previousColor
              && committedColor === color
            ) {
              notifyCommittedDocumentStyleMetadata(onCommittedMutation, page.id);
            }
          }}
          onImportImages={(files) => void importImages(files)}
          onImportReference={(file) => void handleReferenceImport(file)}
          onToggleReferenceVisibility={() => {
            if (page.reference) {
              const visible = !page.reference.visible;
              setReference({ ...page.reference, visible });
              const committedReference = useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              )?.reference;
              if (committedReference?.visible === visible) {
                notifyCommittedDocumentReference(onCommittedMutation, page.id);
              }
            }
          }}
          referenceAdjustMode={isReferenceAdjustMode}
          onReferenceAdjustModeChange={handleReferenceAdjustModeChange}
          onReferenceChange={(update) => {
            if (page.reference) {
              setReference({ ...page.reference, ...update });
            }
          }}
          onReferenceDiscreteChange={(update) => {
            if (!page.reference) return;
            const previous = page.reference;
            setReference({ ...previous, ...update });
            const committedReference = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            )?.reference;
            if (
              committedReference
              && JSON.stringify(committedReference) !== JSON.stringify(previous)
              && Object.keys(update).every((key) => (
                committedReference[key as keyof typeof committedReference]
                === update[key as keyof typeof update]
              ))
            ) {
              notifyCommittedDocumentReference(onCommittedMutation, page.id);
            }
          }}
          onReferenceCommit={(field, initialValue) => {
            const currentValue = (useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            )?.reference as Record<string, unknown> | undefined)?.[field];
            if (typeof currentValue === 'number' && Math.abs(currentValue - initialValue) >= 0.000001) {
              notifyCommittedDocumentReference(onCommittedMutation, page.id);
            }
          }}
          onResetReference={() => {
            if (page.reference) {
              const before = page.reference;
              setReference({
                ...page.reference,
                offsetXPx: 0,
                offsetYPx: 0,
                scale: 1,
              });
              const committedReference = useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              )?.reference;
              if (
                committedReference
                && (
                  committedReference.offsetXPx !== before.offsetXPx
                  || committedReference.offsetYPx !== before.offsetYPx
                  || committedReference.scale !== before.scale
                )
              ) {
                notifyCommittedDocumentReference(onCommittedMutation, page.id);
              }
            }
          }}
          onToggleReferenceLock={() => {
            if (page.reference) {
              const locked = !page.reference.locked;
              setReference({ ...page.reference, locked });
              if (locked) setReferenceAdjustMode(false);
              const committedReference = useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              )?.reference;
              if (committedReference?.locked === locked) {
                notifyCommittedDocumentReference(onCommittedMutation, page.id);
              }
            }
          }}
          onFitReferenceToPage={() => {
            const before = page.reference;
            fitReferenceToPage();
            const committedReference = useDocumentStore.getState().project?.pages.find(
              (candidate) => candidate.id === page.id
            )?.reference;
            if (
              before
              && committedReference
              && (
                committedReference.offsetXPx !== before.offsetXPx
                || committedReference.offsetYPx !== before.offsetYPx
                || committedReference.scale !== before.scale
                || committedReference.fit !== before.fit
              )
            ) {
              notifyCommittedDocumentReference(onCommittedMutation, page.id);
            }
          }}
          onSelectOverlay={(id) => {
            setSelectedOverlayId(id);
            setSelectedFlowImage(null);
            setSelectedStructuredImageIds([]);
            setSelectedImageGroupId(null);
            setSelectedFlowImageId(null);
          }}
        />

        <section className="document-editor-stage" data-testid="document-editor-stage">
          <DocumentToolbar
            page={page}
            activeTextRegion={toolbarTextRegion}
            selectedImage={selectedInspector}
            selectedImageIds={selectedStructuredImageIds}
            selectedImageGroup={selectedImageGroup
              ? {
                  id: selectedImageGroup.id,
                  kind: selectedImageGroup.kind,
                  childImageIds: selectedImageGroup.childImageIds,
                  gapPx: selectedImageGroup.gapPx,
                  sharedWidth: selectedImageGroup.sharedWidth,
                }
              : null}
            referenceAdjustMode={isReferenceAdjustMode}
            textFormatState={textFormatState}
            canUndo={documentHistoryState.canUndo}
            canRedo={documentHistoryState.canRedo}
            onFormat={handleFormat}
            onFontSizeChange={handleFontSizeChange}
            onBlockStyleChange={handleBlockStyleChange}
            onFlowControl={handleFlowControl}
            onImportImages={(files) => void importImages(files)}
            onReferenceAdjustModeChange={handleReferenceAdjustModeChange}
            onReferenceChange={(update) => {
              if (page.reference) {
                setReference({ ...page.reference, ...update });
              }
            }}
            onResetReference={() => {
              if (page.reference) {
                const before = page.reference;
                setReference({
                  ...page.reference,
                  offsetXPx: 0,
                  offsetYPx: 0,
                  scale: 1,
                });
                const committedReference = useDocumentStore.getState().project?.pages.find(
                  (candidate) => candidate.id === page.id
                )?.reference;
                if (
                  committedReference
                  && (
                    committedReference.offsetXPx !== before.offsetXPx
                    || committedReference.offsetYPx !== before.offsetYPx
                    || committedReference.scale !== before.scale
                  )
                ) {
                  notifyCommittedDocumentReference(onCommittedMutation, page.id);
                }
              }
            }}
            onReferenceCommit={(field, initialValue) => {
              const currentValue = (useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              )?.reference as Record<string, unknown> | undefined)?.[field];
              if (
                typeof currentValue === 'number'
                && Math.abs(currentValue - initialValue) >= 0.000001
              ) {
                notifyCommittedDocumentReference(onCommittedMutation, page.id);
              }
            }}
            onSelectedImageChange={handleSelectedImageChange}
            onSelectedImageCommit={handleSelectedImageCommit}
            onSelectedImageLayoutChange={handleLayoutChange}
            onSelectedImageSpanStartChange={handleSpanStartChange}
            onMoveSelectedImage={moveSelectedSpanImage}
            onReplaceSelectedImage={(file) => void replaceSelectedImage(file)}
            onDeleteSelectedImage={deleteSelectedImage}
            onResetSelectedImageSize={resetSelectedImageSize}
            onResetSelectedImageCrop={resetSelectedImageCrop}
            onArrangeSelectedImages={arrangeSelectedImages}
            onSelectedImageGroupChange={updateSelectedImageGroup}
            onSelectedImageGroupCommit={(field, initialValue) => {
              if (!selectedImageGroup) return;
              const currentValue = (useDocumentStore.getState().project?.pages.find(
                (candidate) => candidate.id === page.id
              )?.imageGroups || []).find(
                (group) => group.id === selectedImageGroup.id
              )?.[field as 'gapPx'];
              if (
                typeof currentValue === 'number'
                && Math.abs(currentValue - initialValue) >= 0.000001
              ) {
                notifyCommittedStructuredImageGroup(
                  onCommittedMutation,
                  page.id,
                  selectedImageGroup.id
                );
              }
            }}
            onUngroupSelectedImages={ungroupSelectedImages}
            onAlignSelectedImages={alignSelectedImages}
            onDistributeSelectedImages={distributeSelectedImages}
          />

          {!useSharedChrome && <DocumentPageNavigation
            pages={project.pages}
            activePageIndex={activePageIndex}
            startingFolio={project.document.folios.startingNumber}
            onSelectPage={selectPage}
            onAddPage={() => {
              const beforePageIds = new Set(project.pages.map((candidate) => candidate.id));
              addPage();
              const nextProject = useDocumentStore.getState().project;
              const createdPage = nextProject?.pages.find(
                (candidate) => !beforePageIds.has(candidate.id)
              );
              if (createdPage) {
                notifyCommittedPageCommand(
                  onCommittedMutation,
                  'add-page',
                  createdPage.id
                );
              }
            }}
            onDuplicatePage={() => {
              const beforePageIds = new Set(project.pages.map((candidate) => candidate.id));
              duplicatePage();
              const nextProject = useDocumentStore.getState().project;
              const duplicatedPage = nextProject?.pages.find(
                (candidate) => !beforePageIds.has(candidate.id)
              );
              if (duplicatedPage) {
                notifyCommittedPageCommand(
                  onCommittedMutation,
                  'duplicate-page',
                  duplicatedPage.id
                );
              }
            }}
            onRemovePage={() => {
              if (
                project.pages.length > 1
                && window.confirm(`Remove ${page.name}? This cannot be undone.`)
              ) {
                const removedPageId = page.id;
                removePage();
                const stillPresent = useDocumentStore.getState().project?.pages.some(
                  (candidate) => candidate.id === removedPageId
                );
                if (!stillPresent) {
                  notifyCommittedPageCommand(
                    onCommittedMutation,
                    'remove-page',
                    removedPageId
                  );
                }
              }
            }}
            onMovePage={(direction) => {
              const movedPageId = page.id;
              const beforeOrder = project.pages.map((candidate) => candidate.id);
              reorderPages(
                activePageIndex,
                direction === 'left'
                  ? activePageIndex - 1
                  : activePageIndex + 1
              );
              const afterOrder = useDocumentStore.getState().project?.pages.map(
                (candidate) => candidate.id
              ) ?? beforeOrder;
              if (
                beforeOrder.length === afterOrder.length
                && beforeOrder.some((id, index) => id !== afterOrder[index])
              ) {
                notifyCommittedPageCommand(
                  onCommittedMutation,
                  'reorder-page',
                  movedPageId
                );
              }
            }}
          />}

          <main
            ref={workspaceRef}
            className="document-workspace"
            data-testid="document-workspace"
            data-fit-mode={fitMode ? 'true' : 'false'}
          >
            <DocumentPageView
              page={page}
              assetSources={assetSources}
              paperColor={paperColor}
              themeMutedColor={project.document.bridgeTheme?.colors.mutedText}
              folioNumber={folioNumber}
              showFolio={project.document.folios.visible}
              documentLanguage={project.document.language}
              typographyStyles={project.document.styles}
              zoom={zoom}
              exportRootRef={exportRootRef}
              referenceAdjustMode={isReferenceAdjustMode}
              selectedOverlayId={selectedOverlayId}
              isOverflowing={isOverflowing}
              onReferenceChange={(update: Partial<ScanReference>) => {
                if (page.reference) {
                  setReference({ ...page.reference, ...update });
                }
              }}
              onReferenceCommit={(initial) => {
                const committedReference = useDocumentStore.getState().project?.pages.find(
                  (candidate) => candidate.id === page.id
                )?.reference;
                if (
                  committedReference
                  && (
                    committedReference.offsetXPx !== initial.offsetXPx
                    || committedReference.offsetYPx !== initial.offsetYPx
                  )
                ) {
                  notifyCommittedDocumentReference(onCommittedMutation, page.id);
                }
          }}
          onSelectOverlay={(id) => {
            if (id) {
              setSelectedFlowImage(null);
              setSelectedStructuredImageIds([]);
              setSelectedImageGroupId(null);
              setSelectedFlowImageId(null);
            }
            // Establish the overlay owner after clearing competing owners.
            setSelectedOverlayId(id);
          }}
              onUpdateOverlay={(id, geometry) => {
                const committed = commitOverlayGeometry(page.id, id, geometry);
                if (committed) {
                  notifyCommittedOverlayGeometry(onCommittedMutation, id);
                }
              }}
              titleEditor={(
                <TitleEditor
                  key={`title-${page.id}`}
                  content={page.titleContent as JSONContent}
                  baseFontSizePx={
                    project.document.styles['article-title'].fontSizePx
                  }
                  language={page.language || project.document.language}
                  onEditorReady={(editor) => {
                    titleEditorRef.current = editor;
                  }}
                  onFocusChange={(focused, editor) => {
                    const selectedImage = getSelectedDocumentImage(editor);
                    const isTextSelection = editor.state.selection
                      instanceof TextSelection;
                    if (focused && isTextSelection && !selectedImage) {
                      setTextSelectionRegion('title');
                    } else if (!focused && !selectedImage) {
                      setTextSelectionRegion(null);
                    }
                    if (!focused) {
                      flushPendingTextDrafts();
                      return;
                    }
                    updateActiveTextFormatState(editor, 'title');
                    setSelectedFlowImage(null);
                    setSelectedStructuredImageIds([]);
                    setSelectedFlowImageId(null);
                    setSelectedOverlayId(null);
                  }}
                  onSelectionChange={(editor) => {
                    if (editor.isFocused) updateActiveTextFormatState(editor, 'title');
                  }}
                  onUpdate={(content, _editor, transaction) => {
                    measureDocumentTypingLatency(
                      'documentEditorShellUpdate',
                      () => handleStructuredEditorUpdate(
                        'title',
                        page.id,
                        content,
                        transaction,
                      )
                    );
                  }}
                  onPasteDispatch={handlePasteDispatch}
                />
              )}
              onFocusTitle={() => {
                const editor = titleEditorRef.current;
                if (!editor || editor.isDestroyed) return;
                editor.commands.focus('start');
              }}
              onFocusBody={focusBodyAtPoint}
              bodyEditor={(
                <FlowEditor
                  key={`body-${page.id}`}
                  content={page.bodyContent as JSONContent}
                  pageId={page.id}
                  columnCount={page.columnCount}
                  columnGapPx={page.columnGapPx}
                  dropCap={page.dropCap}
                  language={page.language || project.document.language}
                  typographyStyle={typographyStyle}
                  viewScale={zoom}
                  maxImageWidthPx={Math.max(180, availableColumnWidth)}
                  maxSpanImageWidthPx={
                    availableColumnWidth * page.columnCount
                    + page.columnGapPx * (page.columnCount - 1)
                  }
                  imageGroups={page.imageGroups}
                  deferTextSerialization
                  selectedStructuredImageIds={selectedStructuredImageIds}
                  resolveAssetSource={(assetId) => assetSources[assetId]}
                  onEditorReady={handleBodyEditorReady}
                  onFocusChange={(focused, editor) => {
                    if (focused && titleEditorRef.current?.isFocused) return;
                    const selectedImage = getSelectedDocumentImage(editor);
                    const isTextSelection = editor.state.selection
                      instanceof TextSelection;
                    if (focused && isTextSelection && !selectedImage) {
                      setTextSelectionRegion('body');
                    } else if (!focused && !selectedImage) {
                      setTextSelectionRegion(null);
                    }
                    if (!focused) {
                      flushPendingTextDrafts();
                      return;
                    }
                    updateActiveTextFormatState(editor, 'body');
                  }}
                  onSelectionChange={(editor) => {
                    if (editor.isFocused) updateActiveTextFormatState(editor, 'body');
                  }}
                  onUpdate={(content, _editor, transaction) => {
                    measureDocumentTypingLatency(
                      'documentEditorShellUpdate',
                      () => handleStructuredEditorUpdate(
                        'body',
                        page.id,
                        content,
                        transaction,
                      )
                    );
                  }}
                  onImageSelectionChange={(selection, editor) => {
                    setSelectionProjectionIfChanged((current) => {
                      if (selection) {
                        const imageIds = current.imageIds.length > 1
                          && current.imageIds.includes(selection.attributes.id)
                          ? current.imageIds
                          : [selection.attributes.id];
                        const groupId = imageIds.length > 1
                          ? current.groupId
                          : null;
                        return projectDocumentImageSelection({
                          pageId: page.id,
                          imageIds,
                          primaryImageId: selection.attributes.id,
                          groupId,
                        });
                      }
                      return editor.isFocused
                        ? projectDocumentTextSelection(page.id, 'body')
                        : {
                            ...EMPTY_DOCUMENT_SELECTION_PROJECTION,
                            pageId: page.id,
                          };
                    });
                    setSelectedFlowImageId(selection?.attributes.id || null);
                    if (selection || editor.isFocused) {
                      setSelectedOverlayStoreId(null);
                    }
                  }}
                  onStructuredImageSelectionRequest={
                    handleStructuredImageSelectionRequest
                  }
                  onImageSelectionRequest={(
                    imageId,
                    additive
                  ) => handleStructuredImageSelectionRequest(imageId, additive)}
                  onRequestImageReplace={handleNodeReplaceRequest}
                  onCommittedImageLayout={(imageId) => {
                    const editor = bodyEditorRef.current;
                    if (
                      !page.id
                      || !imageId
                      || !editor
                      || editor.isDestroyed
                      || findDocumentImagePositions(editor, imageId).length !== 1
                    ) return;
                    notifyCommittedStructuredImageLayout(
                      onCommittedMutation,
                      page.id,
                      imageId
                    );
                  }}
                  onDeleteFlowImage={commitFlowImageRemoval}
                  onPasteDispatch={handlePasteDispatch}
                  onDropDispatch={handleDropDispatch}
                  onTextOverflow={handleBodyTextOverflow}
                  onOverflowChange={setOverflowing}
                />
              )}
            />
          </main>

          {!useSharedChrome && <DocumentZoomControls
            zoom={zoom}
            fitMode={fitMode}
            onZoomChange={handleManualZoomChange}
            onFitPage={fitPage}
          />}
        </section>
        <PublishingPanel
          project={project}
          bodyEditor={bodyEditorForInspector}
          getTextEditor={() => activeTextRegion === 'title' ? titleEditorRef.current : bodyEditorRef.current}
          onCommit={(action, pageId) => notifyCommittedMutation(onCommittedMutation, { action, pageId })}
          grayscale={publishingGrayscale}
          onGrayscaleChange={setPublishingGrayscale}
          onReview={() => {
            flushPendingTextDrafts();
            const current = useDocumentStore.getState().project;
            if (current) setReviewProject(current);
          }}
        />
      </div>

      <input
        ref={nodeReplaceInputRef}
        className="hidden"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => {
          const file = event.target.files?.[0];
          const request = pendingNodeReplaceRef.current;
          if (file && request) {
            const currentImage = getDocumentImageById(
              request.editor,
              request.attributes.id,
              request.nodeType
            );
            if (currentImage) {
              request.editor.commands.setNodeSelection(currentImage.position);
              setSelectedFlowImage(currentImage);
              void replaceSelectedImage(file);
            }
          }
          pendingNodeReplaceRef.current = null;
          event.target.value = '';
        }}
      />

      {toastMessage && (
        <div
          className="document-toast"
          data-document-export-exclude="true"
          role="status"
          data-testid="document-toast"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
};
