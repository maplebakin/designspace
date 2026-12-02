import { findNativeDocumentOverflow } from '../services/documentOverflowPagination';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  type Editor,
  type JSONContent,
} from '@tiptap/core';
import {
  NodeSelection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { ReplaceStep } from '@tiptap/pm/transform';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  DocumentAlignmentExtension,
} from '../extensions/DocumentAlignmentExtension';
import {
  DOCUMENT_IMAGE_NODE_NAMES,
  DocumentFlowImageExtension,
  DocumentImageCommandsExtension,
  DocumentInlineImageExtension,
  calculateDocumentImageXOffset,
  findDocumentImagePositionById,
  getDocumentImageSpanDimensions,
  normalizeDocumentImageAttributes,
  normalizeDocumentImageSpanForColumnCount,
  selectDocumentImageById,
  type DocumentImageAttributes,
  type DocumentImageNodeName,
  type DocumentImageReplaceRequest,
} from '../extensions/DocumentImageExtension';
import {
  DocumentTextStyleExtension,
} from '../extensions/DocumentTextStyleExtension';
import {
  DocumentBlockStyleExtension,
} from '../extensions/DocumentBlockStyleExtension';
import {
  DocumentFlowControlExtension,
} from '../extensions/DocumentFlowControlExtension';
import {
  SanitizedPasteExtension,
  sanitizeDocumentPastedText,
} from '../extensions/SanitizedPasteExtension';
import type {
  DocumentPasteDispatcher,
} from './TitleEditor';
import '../styles/document-page.css';
import '../styles/publishing-fonts.css';
import { DocumentWritingExtension } from '../extensions/DocumentWritingExtension';
import '../styles/document-print.css';
import {
  measureDocumentPagePositionOriginOffsetPx,
  activeStructuredFragmentBlockExtension,
  StructuredDocumentSpanLayout,
} from './StructuredDocumentSpanLayout';
import {
  normalizeDocumentDropCap,
  type DocumentDropCapSettings,
} from '../typography/documentTypography';
import {
  normalizeDocumentImageContentGeometry,
  type DocumentImageGroup,
} from '../types/documentProject';
import { measureDocumentLiveTextMetric } from '../services/documentLiveTextDiagnostics';
import {
  isDocumentTypingLatencyBenchmarkEnabled,
  measureDocumentTypingLatency,
  recordDocumentTypingTransaction,
  startDocumentTypingLatencyCapture,
} from '../services/documentTypingLatencyDiagnostics';

import { getStructuredReflowPolicy } from '../services/documentReflowPolicy';

const EMPTY_DOCUMENT: JSONContent = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};

const documentHasStructuredSpan = (editor: Editor) => {
  let hasSpan = false;
  editor.state.doc.descendants((node) => {
    if (
      node.type.name === 'documentFlowImage'
      && node.attrs.wrap === 'span-columns'
    ) {
      hasSpan = true;
      return false;
    }
    return !hasSpan;
  });
  return hasSpan;
};

const isTextOnlyFragment = (fragment: ProseMirrorNode['content']) => {
  let textOnly = true;
  fragment.forEach((node) => {
    if (!node.isText) textOnly = false;
  });
  return textOnly;
};

const isPureTextInputTransaction = (transaction: Transaction) => {
  if (
    !transaction.docChanged
    || transaction.getMeta('uiEvent') !== 'input'
    || transaction.steps.length !== 1
  ) return false;

  const [step] = transaction.steps;
  if (!(step instanceof ReplaceStep)) return false;

  const start = transaction.before.resolve(step.from);
  const end = transaction.before.resolve(step.to);
  if (start.parent !== end.parent || !start.parent.isTextblock) return false;

  return isTextOnlyFragment(transaction.before.slice(step.from, step.to).content)
    && isTextOnlyFragment(step.slice.content);
};

const documentImageIdentitySignature = (doc: ProseMirrorNode) => {
  const ids: string[] = [];
  doc.descendants((node) => {
    if (DOCUMENT_IMAGE_NODE_NAMES.includes(node.type.name as never)) {
      ids.push(node.type.name + ':' + String(node.attrs.id || ''));
    }
    return true;
  });
  return ids.sort().join('|');
};

const documentBlockStructureSignature = (doc: ProseMirrorNode) => {
  const blockTypes: string[] = [];
  doc.forEach((node) => blockTypes.push([
    node.type.name,
    node.attrs.documentColumnBreakBefore === true ? 'column-break' : '',
    node.attrs.documentRegionBreakBefore === true ? 'region-break' : '',
    node.attrs.documentKeepWithNext === true ? 'keep-next' : '',
    node.attrs.documentKeepLinesTogether === true ? 'keep-lines' : '',
    node.attrs.documentStyleId || '',
  ].join(':')));
  return blockTypes.join('|');
};

export type DocumentColumnCount = 1 | 2 | 3;

export interface SelectedDocumentImage {
  position: number;
  nodeType: DocumentImageNodeName;
  attributes: DocumentImageAttributes;
}

export const getSelectedDocumentImage = (
  editor: Editor
): SelectedDocumentImage | null => {
  const selection = editor.state.selection;
  if (
    !(selection instanceof NodeSelection)
    || !DOCUMENT_IMAGE_NODE_NAMES.includes(
      selection.node.type.name as DocumentImageNodeName
    )
  ) {
    return null;
  }
  const nodeType = selection.node.type.name as DocumentImageNodeName;
  return {
    position: selection.from,
    nodeType,
    attributes: normalizeDocumentImageAttributes(
      selection.node.attrs as Partial<DocumentImageAttributes>,
      nodeType === 'documentInlineImage' ? 'inline' : 'float-left'
    ),
  };
};

/**
 * Resolves an image projection from the current editor document. The returned
 * position is diagnostic convenience only; every mutation must resolve the ID
 * again immediately before it dispatches.
 */
export const getDocumentImageById = (
  editor: Editor,
  imageId: string,
  expectedNodeType?: DocumentImageNodeName
): SelectedDocumentImage | null => {
  const position = findDocumentImagePositionById(
    editor,
    imageId,
    expectedNodeType
  );
  if (position === null) return null;
  const node = editor.state.doc.nodeAt(position);
  if (!node) return null;
  const nodeType = node.type.name as DocumentImageNodeName;
  return {
    position,
    nodeType,
    attributes: normalizeDocumentImageAttributes(
      node.attrs as Partial<DocumentImageAttributes>,
      nodeType === 'documentInlineImage' ? 'inline' : 'float-left'
    ),
  };
};

/**
 * Builds the text selection requested by a pointer gesture.  An omitted
 * position is an intentionally document-relative fallback for keyboard or
 * blank-document entry; it must never be derived from a previously selected
 * image node.
 */
export const createDocumentTextSelection = (
  editor: Editor,
  position?: number
) => {
  const doc = editor.state.doc;
  if (position === undefined) return TextSelection.atStart(doc);
  const maximum = Math.max(1, doc.content.size);
  const safePosition = Math.max(
    1,
    Math.min(maximum, Math.round(position))
  );
  return TextSelection.create(doc, safePosition, safePosition);
};

export const commitStructuredDocumentImagePosition = (
  editor: Editor,
  _expectedPosition: number,
  imageId: string,
  xOffsetPx: number,
  yPx: number
) => {
  if (editor.isDestroyed) return false;
  const targetPosition = findDocumentImagePositionById(
    editor,
    imageId,
    'documentFlowImage'
  );
  if (targetPosition === null) return false;
  const targetNode = editor.state.doc.nodeAt(targetPosition);
  if (!targetNode) return false;

  const nextAttributes = normalizeDocumentImageAttributes({
    ...(targetNode.attrs as Partial<DocumentImageAttributes>),
    coordinateSpace: 'page',
    verticalAnchor: 'page-position',
    horizontalPlacement: 'custom',
    xOffsetPx,
    yPx,
  });
  const transaction = editor.state.tr
    .setNodeMarkup(targetPosition, undefined, nextAttributes);
  transaction.setSelection(
    NodeSelection.create(transaction.doc, targetPosition)
  );
  editor.view.dispatch(transaction);
  editor.view.focus();

  const committedNode = editor.state.doc.nodeAt(targetPosition);
  return (
    committedNode?.type.name === 'documentFlowImage'
    && committedNode.attrs.id === imageId
    && committedNode.attrs.verticalAnchor === 'page-position'
    && committedNode.attrs.horizontalPlacement === 'custom'
    && committedNode.attrs.xOffsetPx === nextAttributes.xOffsetPx
    && committedNode.attrs.yPx === nextAttributes.yPx
  );
};

export const commitStructuredDocumentImageSize = (
  editor: Editor,
  _expectedPosition: number,
  imageId: string,
  widthPx: number,
  heightPx: number,
  xOffsetPx: number
) => {
  if (editor.isDestroyed) return false;
  const targetPosition = findDocumentImagePositionById(
    editor,
    imageId,
    'documentFlowImage'
  );
  if (targetPosition === null) return false;
  const targetNode = editor.state.doc.nodeAt(targetPosition);
  if (!targetNode) return false;

  const nextAttributes = normalizeDocumentImageAttributes({
    ...(targetNode.attrs as Partial<DocumentImageAttributes>),
    widthPx,
    heightPx,
    xOffsetPx,
  });
  const transaction = editor.state.tr
    .setNodeMarkup(targetPosition, undefined, nextAttributes);
  transaction.setSelection(
    NodeSelection.create(transaction.doc, targetPosition)
  );
  editor.view.dispatch(transaction);
  editor.view.focus();

  const committedNode = editor.state.doc.nodeAt(targetPosition);
  return (
    committedNode?.type.name === 'documentFlowImage'
    && committedNode.attrs.id === imageId
    && committedNode.attrs.widthPx === nextAttributes.widthPx
    && committedNode.attrs.heightPx === nextAttributes.heightPx
    && committedNode.attrs.xOffsetPx === nextAttributes.xOffsetPx
  );
};

export const DOCUMENT_IMAGE_GROUPS_TRANSACTION_META =
  'designSpaceDocumentImageGroups';

export const DOCUMENT_IMAGE_GEOMETRY_TRANSACTION_META =
  'designSpaceDocumentImageGeometry';

export const DOCUMENT_IMAGE_CONTENT_TRANSACTION_META =
  'designSpaceDocumentImageContent';

export type StructuredDocumentImageBatch = {
  updatesByImageId?: Readonly<
    Record<string, Partial<DocumentImageAttributes>>
  >;
  deleteImageIds?: readonly string[];
  selectedImageId?: string | null;
  imageGroupsMeta?: unknown;
  focus?: boolean;
};

/**
 * Applies a stable-ID image batch in one ProseMirror transaction. Group
 * operations use the transaction metadata to commit page-level group records
 * alongside the resulting body JSON in one store revision.
 */
export const commitStructuredDocumentImageBatch = (
  editor: Editor,
  {
    updatesByImageId = {},
    deleteImageIds = [],
    selectedImageId = null,
    imageGroupsMeta,
    focus = true,
  }: StructuredDocumentImageBatch
) => {
  if (editor.isDestroyed) return false;
  const requestedIds = new Set([
    ...Object.keys(updatesByImageId),
    ...deleteImageIds,
    ...(selectedImageId ? [selectedImageId] : []),
  ]);
  const positions = new Map<string, number[]>();
  editor.state.doc.descendants((node, position) => {
    if (
      (
        node.type.name === 'documentFlowImage'
        || node.type.name === 'documentInlineImage'
      )
      && requestedIds.has(String(node.attrs.id))
    ) {
      const id = String(node.attrs.id);
      positions.set(id, [...(positions.get(id) || []), position]);
    }
    return true;
  });
  if ([...requestedIds].some((id) => positions.get(id)?.length !== 1)) {
    return false;
  }

  const deleted = new Set(deleteImageIds);
  let transaction = editor.state.tr;
  deleteImageIds
    .map((id) => ({
      id,
      position: positions.get(id)?.[0] ?? -1,
    }))
    .sort((left, right) => right.position - left.position)
    .forEach(({ position }) => {
      const mappedPosition = transaction.mapping.map(position);
      const node = transaction.doc.nodeAt(mappedPosition);
      if (node) {
        transaction = transaction.delete(
          mappedPosition,
          mappedPosition + node.nodeSize
        );
      }
    });

  Object.entries(updatesByImageId).forEach(([imageId, update]) => {
    if (deleted.has(imageId)) return;
    const originalPosition = positions.get(imageId)?.[0];
    if (originalPosition === undefined) return;
    const mappedPosition = transaction.mapping.map(originalPosition);
    const node = transaction.doc.nodeAt(mappedPosition);
    if (
      !node
      || (
        node.type.name !== 'documentFlowImage'
        && node.type.name !== 'documentInlineImage'
      )
      || node.attrs.id !== imageId
    ) {
      return;
    }
    transaction = transaction.setNodeMarkup(
      mappedPosition,
      undefined,
      normalizeDocumentImageAttributes({
        ...(node.attrs as Partial<DocumentImageAttributes>),
        ...update,
      })
    );
  });

  if (selectedImageId && !deleted.has(selectedImageId)) {
    const originalPosition = positions.get(selectedImageId)?.[0];
    if (originalPosition !== undefined) {
      const mappedPosition = transaction.mapping.map(originalPosition);
      const node = transaction.doc.nodeAt(mappedPosition);
      if (
        node
        && (
          node.type.name === 'documentFlowImage'
          || node.type.name === 'documentInlineImage'
        )
        && node.attrs.id === selectedImageId
      ) {
        transaction = transaction.setSelection(
          NodeSelection.create(transaction.doc, mappedPosition)
        );
      }
    }
  }
  if (imageGroupsMeta !== undefined) {
    transaction = transaction.setMeta(
      DOCUMENT_IMAGE_GROUPS_TRANSACTION_META,
      imageGroupsMeta
    );
  }
  if (!transaction.docChanged && imageGroupsMeta === undefined) return false;
  editor.view.dispatch(transaction);
  if (focus) editor.view.focus();
  return true;
};

export interface DocumentDropContext {
  position?: number;
  moved: boolean;
}

export type DocumentDropDispatcher = (
  event: DragEvent,
  editor: Editor,
  context: DocumentDropContext
) => boolean;

export interface FlowEditorProps {
  content?: JSONContent;
  pageId?: string;
  editable?: boolean;
  ariaLabel?: string;
  className?: string;
  columnCount: DocumentColumnCount;
  columnGapPx: number;
  dropCap: DocumentDropCapSettings | boolean;
  language?: string;
  typographyStyle?: CSSProperties;
  viewScale?: number;
  minImageWidthPx?: number;
  maxImageWidthPx?: number;
  maxSpanImageWidthPx?: number;
  imageGroups?: readonly DocumentImageGroup[];
  resolveAssetSource: (assetId: string) => string | undefined;
  deferTextSerialization?: boolean;
  onUpdate?: (
    content: JSONContent | null,
    editor: Editor,
    transaction: Transaction
  ) => void;
  onEditorReady?: (editor: Editor | null) => void;
  onFocusChange?: (focused: boolean, editor: Editor) => void;
  onSelectionChange?: (editor: Editor) => void;
  onImageSelectionChange?: (
    selection: SelectedDocumentImage | null,
    editor: Editor
  ) => void;
  selectedStructuredImageIds?: readonly string[];
  onStructuredImageSelectionRequest?: (
    imageId: string,
    additive: boolean
  ) => string | null;
  onImageSelectionRequest?: (
    imageId: string,
    additive: boolean
  ) => string | null;
  onRequestImageReplace?: (request: DocumentImageReplaceRequest) => void;
  onCommittedImageLayout?: (imageId: string) => void;
  onDeleteFlowImage?: (editor: Editor, imageId: string) => boolean;
  onPasteDispatch?: DocumentPasteDispatcher;
  onDropDispatch?: DocumentDropDispatcher;
  onTextOverflow?: (editor: Editor, sourceDoc: ProseMirrorNode, from: number) => void;
  onOverflowChange?: (overflowing: boolean) => void;
}

const FLOW_CONTROL_DEFAULT_KEYS = [
  'documentColumnBreakBefore',
  'documentRegionBreakBefore',
  'documentKeepWithNext',
  'documentKeepLinesTogether',
] as const;
const EDITOR_DEFAULT_NULL_KEYS = ['textAlign', 'documentWritingRows', 'documentWritingSpacing', 'documentWritingRuleWidthPt', 'documentDivider', 'documentRuleColor', 'documentSpaceBeforePx', 'documentSpaceAfterPx'] as const;

const normalizeEditorComparisonContent = (
  value: JSONContent
): JSONContent => {
  const {
    attrs: sourceAttrs,
    content: sourceContent,
    ...sourceFields
  } = value;
  const attrs = sourceAttrs && typeof sourceAttrs === 'object'
    ? { ...sourceAttrs }
    : undefined;
  FLOW_CONTROL_DEFAULT_KEYS.forEach((key) => {
    if (attrs?.[key] === false) delete attrs[key];
  });
  EDITOR_DEFAULT_NULL_KEYS.forEach((key) => {
    if (attrs?.[key] === null) delete attrs[key];
  });
  return {
    ...sourceFields,
    ...(attrs && Object.keys(attrs).length > 0
      ? { attrs }
      : { attrs: undefined }),
    ...(sourceContent
      ? { content: sourceContent.map(normalizeEditorComparisonContent) }
      : {}),
  };
};

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => (
      `${JSON.stringify(key)}:${stableJson(object[key])}`
    )).join(',')}}`;
  }
  return JSON.stringify(value);
};

const jsonEquals = (left: JSONContent, right: JSONContent) =>
  stableJson(normalizeEditorComparisonContent(left))
  === stableJson(normalizeEditorComparisonContent(right));

export const isDocumentFlowOverflowing = ({
  clientHeight,
  clientWidth,
  scrollHeight,
  scrollWidth,
  structuredContentHeightPx,
  structuredOverflowing,
}: {
  clientHeight: number;
  clientWidth: number;
  scrollHeight: number;
  scrollWidth: number;
  structuredContentHeightPx?: number;
  structuredOverflowing?: boolean;
}) => (
  (
    typeof structuredOverflowing === 'boolean'
    && structuredOverflowing
  )
  || (
    typeof structuredOverflowing !== 'boolean'
    && clientHeight > 0
    && Number.isFinite(structuredContentHeightPx)
    && Number(structuredContentHeightPx) > clientHeight + 1
  )
  || (
    typeof structuredOverflowing !== 'boolean'
    && !Number.isFinite(structuredContentHeightPx)
    && scrollHeight > clientHeight + 1
  )
  || scrollWidth > clientWidth + 1
);

export const FlowEditor = ({
  content = EMPTY_DOCUMENT,
  pageId,
  editable = true,
  ariaLabel = 'Document body',
  className = '',
  columnCount,
  columnGapPx,
  dropCap,
  language = 'en',
  typographyStyle,
  viewScale = 1,
  minImageWidthPx = 48,
  maxImageWidthPx = 720,
  maxSpanImageWidthPx = 720,
  imageGroups = [],
  resolveAssetSource,
  deferTextSerialization = false,
  onUpdate,
  onEditorReady,
  onFocusChange,
  onSelectionChange,
  onImageSelectionChange,
  selectedStructuredImageIds = [],
  onStructuredImageSelectionRequest,
  onImageSelectionRequest,
  onRequestImageReplace,
  onCommittedImageLayout,
  onDeleteFlowImage,
  onPasteDispatch,
  onDropDispatch,
  onTextOverflow,
  onOverflowChange,
}: FlowEditorProps) => {
  const normalizedDropCap = useMemo(
    () => normalizeDocumentDropCap(dropCap),
    [dropCap]
  );
  const rootRef = useRef<HTMLElement | null>(null);
  const editorInstanceRef = useRef<Editor | null>(null);
  const frameRef = useRef<number | null>(null);
  const enteringStructuredTextRef = useRef(false);
  const [layoutRevision, setLayoutRevision] = useState(0);
  // Selection changes still need to repaint selection handles/context, but
  // they are not layout inputs and must not invalidate the page-space model.
  const [selectionRevision, setSelectionRevision] = useState(0);
  const [layoutHeightPx, setLayoutHeightPx] = useState(720);
  const [pagePositionOriginOffsetPx, setPagePositionOriginOffsetPx] = useState(0);
  const [editingStructuredText, setEditingStructuredText] = useState(false);
  const [activeTextFragmentId, setActiveTextFragmentId] = useState<string | null>(null);
  const typingInputCountRef = useRef(0);
  const typingVisibleUpdateCountRef = useRef(0);
  const typingLastInputToVisibleMsRef = useRef(0);
  const typingVisibilityFramesRef = useRef<number[]>([]);
  const hasStructuredSpanRef = useRef(false);
  const structuredSpanByDocumentRef = useRef(
    new WeakMap<ProseMirrorNode, boolean>()
  );
  const imageIdentitySignatureRef = useRef('');
  const blockStructureSignatureRef = useRef('');
  const blockStructureDocumentRef = useRef<ProseMirrorNode | null>(null);
  const editingStructuredTextRef = useRef(false);
  const overflowMeasurePendingRef = useRef(false);
  const structuredLayoutDirtyRef = useRef(false);
  const structuredReflowTimerRef = useRef<number | null>(null);
  const structuredReflowTimerModeRef = useRef<'live' | 'idle' | null>(null);
  const reconcileStructuredLayoutRef = useRef<() => void>(() => undefined);

  const cancelScheduledStructuredReflow = useCallback(() => {
    if (structuredReflowTimerRef.current !== null) {
      window.clearTimeout(structuredReflowTimerRef.current);
      structuredReflowTimerRef.current = null;
    }
    structuredReflowTimerModeRef.current = null;
  }, []);

  const reconcileStructuredLayout = useCallback(() => {
    cancelScheduledStructuredReflow();
    if (!structuredLayoutDirtyRef.current) return;
    structuredLayoutDirtyRef.current = false;
    setLayoutRevision((revision) => revision + 1);
  }, [cancelScheduledStructuredReflow]);
  reconcileStructuredLayoutRef.current = reconcileStructuredLayout;

  const scheduleStructuredLayoutReconcile = useCallback(() => {
    if (!hasStructuredSpanRef.current) return;
    structuredLayoutDirtyRef.current = true;
    if (!editingStructuredTextRef.current) {
      reconcileStructuredLayout();
      return;
    }

    const lastBuildMs = Number(rootRef.current?.querySelector(
      '[data-document-span-layout]'
    )?.getAttribute('data-last-layout-build-duration-ms')) || 0;
    const policy = getStructuredReflowPolicy(lastBuildMs);
    const mode = policy.liveDelayMs === null ? 'idle' : 'live';
    const delay = policy.liveDelayMs ?? policy.idleDelayMs;

    // A live timer is a throttle, not a debounce: more characters update the
    // authoritative PM document without postponing the scheduled composition.
    // Expensive pages instead retain the proven quiet-interval debounce.
    if (mode === 'live' && structuredReflowTimerModeRef.current === 'live') return;
    cancelScheduledStructuredReflow();

    const reflowWhenReady = () => {
      structuredReflowTimerRef.current = null;
      structuredReflowTimerModeRef.current = null;
      const activeEditor = editorInstanceRef.current;
      if (!activeEditor || activeEditor.isDestroyed || !hasStructuredSpanRef.current) return;
      if (!structuredLayoutDirtyRef.current) return;
      if (activeEditor.view.composing) {
        // Never rebuild the native viewport in the middle of an IME session.
        structuredReflowTimerModeRef.current = mode;
        structuredReflowTimerRef.current = window.setTimeout(reflowWhenReady, delay);
        return;
      }
      // New fragments can have different authored boundaries. The selection
      // remains in PM; the compositor resolves its new visual owner.
      setActiveTextFragmentId(null);
      reconcileStructuredLayout();
    };
    structuredReflowTimerModeRef.current = mode;
    structuredReflowTimerRef.current = window.setTimeout(reflowWhenReady, delay);
  }, [cancelScheduledStructuredReflow, reconcileStructuredLayout]);

  useEffect(() => cancelScheduledStructuredReflow, [cancelScheduledStructuredReflow]);

  const updateTypingDiagnostics = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    root.dataset.typingInputCount = String(typingInputCountRef.current);
    root.dataset.typingVisibleUpdateCount = String(
      typingVisibleUpdateCountRef.current
    );
    root.dataset.typingLastInputToVisibleMs = String(
      typingLastInputToVisibleMsRef.current
    );
  }, []);

  const recordTypingInput = useCallback(() => {
    typingInputCountRef.current += 1;
    const startedAt = typeof performance === 'undefined'
      ? 0
      : performance.now();
    let secondFrame: number | null = null;
    const recordVisibleUpdate = () => {
      if (secondFrame !== null) {
        typingVisibilityFramesRef.current = typingVisibilityFramesRef.current
          .filter((frame) => frame !== secondFrame);
      }
      typingVisibleUpdateCountRef.current += 1;
      typingLastInputToVisibleMsRef.current = typeof performance === 'undefined'
        ? 0
        : performance.now() - startedAt;
      updateTypingDiagnostics();
    };
    if (
      typeof window !== 'undefined'
      && typeof window.requestAnimationFrame === 'function'
    ) {
      const firstFrame = window.requestAnimationFrame(() => {
        typingVisibilityFramesRef.current = typingVisibilityFramesRef.current
          .filter((frame) => frame !== firstFrame);
        secondFrame = window.requestAnimationFrame(recordVisibleUpdate);
        typingVisibilityFramesRef.current.push(secondFrame);
      });
      typingVisibilityFramesRef.current.push(firstFrame);
    } else if (typeof window !== 'undefined') {
      const timeout = window.setTimeout(recordVisibleUpdate, 0);
      typingVisibilityFramesRef.current.push(timeout);
    }
    updateTypingDiagnostics();
  }, [updateTypingDiagnostics]);
  const callbacksRef = useRef({
    resolveAssetSource,
    onUpdate,
    onFocusChange,
    onSelectionChange,
    onImageSelectionChange,
    onStructuredImageSelectionRequest,
    onImageSelectionRequest,
    selectedStructuredImageIds,
    onRequestImageReplace,
    onCommittedImageLayout,
    onDeleteFlowImage,
    onPasteDispatch,
    onDropDispatch,
    onTextOverflow,
  onOverflowChange,
    viewScale,
    columnCount,
    columnGapPx,
    maxSpanImageWidthPx,
  });
  callbacksRef.current = {
    resolveAssetSource,
    onUpdate,
    onFocusChange,
    onSelectionChange,
    onImageSelectionChange,
    onStructuredImageSelectionRequest,
    onImageSelectionRequest,
    selectedStructuredImageIds,
    onRequestImageReplace,
    onCommittedImageLayout,
    onDeleteFlowImage,
    onPasteDispatch,
    onDropDispatch,
    onTextOverflow,
  onOverflowChange,
    viewScale,
    columnCount,
    columnGapPx,
    maxSpanImageWidthPx,
  };

  const measureOverflow = useCallback(() => measureDocumentLiveTextMetric(
    'overflowMeasure',
    () => {
      // Structured spans are the canonical layout/overflow surface in every
      // editor state.  The live ProseMirror document is an interaction layer
      // while text is being edited and its browser CSS-column measurement must
      // never replace the page-space layout kernel's result.
      const proseMirror =
        rootRef.current?.querySelector<HTMLElement>(
          '[data-document-span-layout]'
        )
        || rootRef.current?.querySelector<HTMLElement>('.ProseMirror');
      if (!proseMirror) return;
      const structuredHeight = Number(
        proseMirror.dataset.layoutContentHeightPx
      );
      const structuredOverflowing =
        proseMirror.dataset.layoutOverflowing === 'true'
          ? true
          : proseMirror.dataset.layoutOverflowing === 'false'
            ? false
            : undefined;
      const overflowing = isDocumentFlowOverflowing({
        clientHeight: proseMirror.clientHeight,
        clientWidth: proseMirror.clientWidth,
        scrollHeight: proseMirror.scrollHeight,
        scrollWidth: proseMirror.scrollWidth,
        structuredContentHeightPx: structuredHeight,
        structuredOverflowing,
      });
      callbacksRef.current.onOverflowChange?.(overflowing);
      const editor = editorInstanceRef.current;
      if (
        overflowing && editor?.isFocused && !editor.isDestroyed && !editor.view.composing
        && !hasStructuredSpanRef.current && callbacksRef.current.onTextOverflow
      ) {
        const from = findNativeDocumentOverflow(editor);
        if (from !== null) callbacksRef.current.onTextOverflow(editor, editor.state.doc, from);
      }
    }
  ), []);

  const scheduleOverflowMeasure = useCallback(() => {
    if (typeof window === 'undefined') return;
    // While typing, measure overflow only after canonical recomposition.
    // Mutation/resize callbacks from the native source are not layout inputs.
    if (hasStructuredSpanRef.current && editingStructuredTextRef.current) {
      overflowMeasurePendingRef.current = true;
      return;
    }
    overflowMeasurePendingRef.current = false;
    if (frameRef.current !== null) {
      if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frameRef.current);
      } else {
        window.clearTimeout(frameRef.current);
      }
    }
    frameRef.current =
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => {
            frameRef.current = null;
            measureOverflow();
          })
        : window.setTimeout(() => {
            frameRef.current = null;
            measureOverflow();
          }, 0);
  }, [measureOverflow]);

  // Once the canonical page has recomposed, report its overflow even if the
  // user is still editing. The expensive per-keystroke path remains deferred.
  useEffect(() => {
    if (!layoutRevision || !hasStructuredSpanRef.current || !editingStructuredTextRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      if (structuredLayoutDirtyRef.current) return;
      overflowMeasurePendingRef.current = false;
      measureOverflow();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [layoutRevision, measureOverflow]);

  useEffect(() => {
    if (editingStructuredText || !overflowMeasurePendingRef.current) return;
    scheduleOverflowMeasure();
  }, [editingStructuredText, scheduleOverflowMeasure]);

  const imageExtensionOptions = useRef({
    resolveAssetSource: (assetId: string) =>
      callbacksRef.current.resolveAssetSource(assetId),
    onRequestReplace: (request: DocumentImageReplaceRequest) =>
      callbacksRef.current.onRequestImageReplace?.(request),
    onCommittedImageLayout: (imageId: string) =>
      callbacksRef.current.onCommittedImageLayout?.(imageId),
    onSelectImage: ({
      imageId,
      additive,
    }: { imageId: string; additive: boolean }) => {
      const requestedImageId = callbacksRef.current.onImageSelectionRequest?.(
        imageId,
        additive
      );
      return requestedImageId === undefined ? imageId : requestedImageId;
    },
    isImageSelected: (imageId: string) =>
      callbacksRef.current.selectedStructuredImageIds.includes(imageId),
    getViewScale: () => callbacksRef.current.viewScale,
    minWidthPx: minImageWidthPx,
    maxWidthPx: maxImageWidthPx,
    maxSpanWidthPx: maxSpanImageWidthPx,
    getSpanWidthPx: (spanCount: 1 | 2 | 3) => {
      const safeColumnCount = Math.max(1, callbacksRef.current.columnCount);
      const gap = Math.max(0, callbacksRef.current.columnGapPx);
      const columnWidth = (
        callbacksRef.current.maxSpanImageWidthPx
        - gap * (safeColumnCount - 1)
      ) / safeColumnCount;
      const safeSpanCount = Math.min(spanCount, safeColumnCount);
      return columnWidth * safeSpanCount + gap * (safeSpanCount - 1);
    },
  }).current;
  imageExtensionOptions.minWidthPx = minImageWidthPx;
  imageExtensionOptions.maxWidthPx = maxImageWidthPx;
  imageExtensionOptions.maxSpanWidthPx = maxSpanImageWidthPx;

  const editor = useEditor(
    {
      immediatelyRender: false,
      content,
      editable,
      extensions: [
        StarterKit.configure({
          blockquote: false,
          bulletList: false,
          code: false,
          codeBlock: false,
          heading: false,
          horizontalRule: false,
          link: false,
          listItem: false,
          listKeymap: false,
          orderedList: false,
          strike: false,
        }),
        DocumentAlignmentExtension.configure({
          types: ['paragraph'],
        }),
        DocumentTextStyleExtension,
        DocumentBlockStyleExtension.configure({
          defaultStyleId: 'body',
        }),
        DocumentFlowControlExtension,
        DocumentWritingExtension,
        SanitizedPasteExtension,
        DocumentInlineImageExtension.configure(imageExtensionOptions),
        DocumentFlowImageExtension.configure(imageExtensionOptions),
        DocumentImageCommandsExtension,
        activeStructuredFragmentBlockExtension,
      ],
      editorProps: {
        attributes: {
          class: 'document-flow-prosemirror',
          'aria-label': ariaLabel,
          'data-document-editor-region': 'body',
          spellcheck: 'true',
        },
        transformPastedText: sanitizeDocumentPastedText,
        handlePaste: (_view, event) => {
          const activeEditor = editorInstanceRef.current;
          if (!activeEditor) return false;
          const handled = callbacksRef.current.onPasteDispatch?.(
            event,
            activeEditor,
            'body'
          ) ?? false;
          if (handled) {
            event.preventDefault();
            event.stopPropagation();
          }
          return handled;
        },
        handleDrop: (view, event, _slice, moved) => {
          const activeEditor = editorInstanceRef.current;
          if (!activeEditor) return false;
          const position = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          })?.pos;
          const handled = callbacksRef.current.onDropDispatch?.(
            event,
            activeEditor,
            { position, moved }
          ) ?? false;
          if (handled) {
            event.preventDefault();
            event.stopPropagation();
          }
          return handled;
        },
        handleKeyDown: (_view, event) => {
          const activeEditor = editorInstanceRef.current;
          const selection = activeEditor?.state.selection;
          if (
            !activeEditor
            || !(selection instanceof NodeSelection)
            || !DOCUMENT_IMAGE_NODE_NAMES.includes(
              selection.node.type.name as DocumentImageNodeName
            )
            || (event.key !== 'Delete' && event.key !== 'Backspace')
          ) {
            return false;
          }
          const handled = callbacksRef.current.onDeleteFlowImage?.(
            activeEditor,
            String(selection.node.attrs.id || '')
          ) ?? false;
          if (!handled) return false;
          event.preventDefault();
          return true;
        },
      },
      onCreate: ({ editor: createdEditor }) => {
        editorInstanceRef.current = createdEditor;
        const createdDocument = createdEditor.state.doc;
        const hasStructuredSpan = documentHasStructuredSpan(createdEditor);
        structuredSpanByDocumentRef.current.set(
          createdDocument,
          hasStructuredSpan
        );
        hasStructuredSpanRef.current = hasStructuredSpan;
        imageIdentitySignatureRef.current = documentImageIdentitySignature(
          createdDocument
        );
        blockStructureSignatureRef.current = documentBlockStructureSignature(
          createdDocument
        );
        blockStructureDocumentRef.current = createdDocument;
      },
      onTransaction: ({ editor: updatedEditor, transaction }) => {
        if (!transaction.docChanged || transaction.getMeta('preventUpdate') !== true) return;
        // Hydration and document history can replace the whole ProseMirror
        // story without onUpdate. The old fragments no longer own its ranges.
        const hadStructuredSpan = hasStructuredSpanRef.current;
        const doc = updatedEditor.state.doc;
        const hasStructuredSpan = documentHasStructuredSpan(updatedEditor);
        structuredSpanByDocumentRef.current.set(doc, hasStructuredSpan);
        hasStructuredSpanRef.current = hasStructuredSpan;
        imageIdentitySignatureRef.current = documentImageIdentitySignature(doc);
        blockStructureSignatureRef.current = documentBlockStructureSignature(doc);
        blockStructureDocumentRef.current = doc;
        if (hadStructuredSpan || hasStructuredSpan) {
          setActiveTextFragmentId(null);
          structuredLayoutDirtyRef.current = true;
          reconcileStructuredLayoutRef.current();
        }
      },
      onUpdate: ({ editor: updatedEditor, transaction }) => {
        const transactionStartedAt = typeof performance === 'undefined'
          ? Date.now()
          : performance.now();
        measureDocumentTypingLatency('proseMirrorTransaction', () =>
          measureDocumentLiveTextMetric('proseMirrorUpdate', () => {
            let callbackTransaction = transaction;
            if (
              transaction.docChanged
              && transaction.getMeta('uiEvent') !== 'input'
            ) {
              const nextImageIdentitySignature = documentImageIdentitySignature(
                updatedEditor.state.doc
              );
              if (nextImageIdentitySignature !== imageIdentitySignatureRef.current) {
                callbackTransaction = transaction.setMeta(
                  DOCUMENT_IMAGE_CONTENT_TRANSACTION_META,
                  true
                );
              }
              imageIdentitySignatureRef.current = nextImageIdentitySignature;
            }
            if (transaction.docChanged) recordTypingInput();
            const hasLiveTextSelection = updatedEditor.state.selection
              instanceof TextSelection;
            const isPureTextUpdate = (
              hasLiveTextSelection
              && (editingStructuredTextRef.current || updatedEditor.isFocused)
              && isPureTextInputTransaction(transaction)
              && structuredSpanByDocumentRef.current.has(transaction.before)
              && blockStructureDocumentRef.current === transaction.before
            );
            // A WebKit text transaction can arrive before the focus callback's
            // React state has committed. The transaction itself is authoritative
            // evidence that the user is editing text; do not let that first
            // character fall through to synchronous structured recomposition.
            if (hasLiveTextSelection && !editingStructuredTextRef.current) {
              editingStructuredTextRef.current = true;
              setEditingStructuredText(true);
            }
            const selectedDocumentImage = isPureTextUpdate
              ? null
              : getSelectedDocumentImage(updatedEditor);
            const previousHasStructuredSpan = hasStructuredSpanRef.current;
            const nextHasStructuredSpan = isPureTextUpdate
              ? previousHasStructuredSpan
              : transaction.docChanged
                ? documentHasStructuredSpan(updatedEditor)
                : structuredSpanByDocumentRef.current.get(
                    updatedEditor.state.doc
                  ) ?? previousHasStructuredSpan;
            const structuredImageStructureChanged = (
              nextHasStructuredSpan !== previousHasStructuredSpan
              || selectedDocumentImage !== null
            );
            const nextBlockStructureSignature = transaction.docChanged
              && !isPureTextUpdate
              ? documentBlockStructureSignature(updatedEditor.state.doc)
              : blockStructureSignatureRef.current;
            const blockStructureChanged = (
              nextBlockStructureSignature !== blockStructureSignatureRef.current
            );
            hasStructuredSpanRef.current = nextHasStructuredSpan;
            structuredSpanByDocumentRef.current.set(
              updatedEditor.state.doc,
              nextHasStructuredSpan
            );
            if (transaction.docChanged) {
              blockStructureSignatureRef.current = nextBlockStructureSignature;
              blockStructureDocumentRef.current = updatedEditor.state.doc;
            }
            if (
              transaction.docChanged
              && (
                structuredImageStructureChanged
                || blockStructureChanged
                || transaction.getMeta('paste') === true
                || transaction.getMeta('uiEvent') === 'paste'
                || !editingStructuredTextRef.current
              )
            ) {
              structuredLayoutDirtyRef.current = nextHasStructuredSpan;
              if (nextHasStructuredSpan) {
                setActiveTextFragmentId(null);
                reconcileStructuredLayoutRef.current();
              }
            } else if (transaction.docChanged) {
              scheduleStructuredLayoutReconcile();
            }
            callbacksRef.current.onUpdate?.(
              deferTextSerialization && isPureTextUpdate
                ? null
                : updatedEditor.getJSON(),
              updatedEditor,
              callbackTransaction
            );
            callbacksRef.current.onImageSelectionChange?.(
              selectedDocumentImage,
              updatedEditor
            );
            scheduleOverflowMeasure();
          })
        );
        if (transaction.docChanged) {
          recordDocumentTypingTransaction(
            transactionStartedAt,
            typeof performance === 'undefined' ? Date.now() : performance.now()
          );
        }
      },
      onFocus: ({ editor: focusedEditor }) => {
        const selectedImage = getSelectedDocumentImage(focusedEditor);
        if (selectedImage) setActiveTextFragmentId(null);
        editingStructuredTextRef.current = !selectedImage;
        setEditingStructuredText(!selectedImage);
        callbacksRef.current.onFocusChange?.(true, focusedEditor);
      },
      onBlur: ({ editor: blurredEditor }) => {
        if (!enteringStructuredTextRef.current) {
          editingStructuredTextRef.current = false;
          setEditingStructuredText(false);
          setActiveTextFragmentId(null);
          reconcileStructuredLayoutRef.current();
        }
        callbacksRef.current.onFocusChange?.(false, blurredEditor);
      },
      onSelectionUpdate: ({ editor: updatedEditor }) => {
        const selectedImage = getSelectedDocumentImage(updatedEditor);
        if (
          selectedImage
          || (!updatedEditor.isFocused && !enteringStructuredTextRef.current)
        ) {
          setActiveTextFragmentId(null);
        }
        editingStructuredTextRef.current = (
          enteringStructuredTextRef.current
          || (updatedEditor.isFocused && !selectedImage)
        );
        setEditingStructuredText(
          enteringStructuredTextRef.current
          || (updatedEditor.isFocused && !selectedImage)
        );
        callbacksRef.current.onSelectionChange?.(updatedEditor);
        callbacksRef.current.onImageSelectionChange?.(
          getSelectedDocumentImage(updatedEditor),
          updatedEditor
        );
        setSelectionRevision((revision) => revision + 1);
        if (selectedImage) reconcileStructuredLayoutRef.current();
      },
      onDestroy: () => {
        cancelScheduledStructuredReflow();
        editorInstanceRef.current = null;
        imageIdentitySignatureRef.current = '';
        blockStructureSignatureRef.current = '';
        blockStructureDocumentRef.current = null;
        setActiveTextFragmentId(null);
      },
    },
    []
  );

  useEffect(() => {
    if (!editor) return;
    editorInstanceRef.current = editor;
    onEditorReady?.(editor);
    scheduleOverflowMeasure();
    return () => {
      onEditorReady?.(null);
    };
  }, [editor, onEditorReady, scheduleOverflowMeasure]);

  useEffect(() => {
    if (!editingStructuredText) setActiveTextFragmentId(null);
  }, [editingStructuredText]);

  useEffect(() => {
    if (!isDocumentTypingLatencyBenchmarkEnabled()) return undefined;
    const root = rootRef.current;
    const typingSurface = root?.querySelector<HTMLElement>(
      '.document-flow-prosemirror'
    );
    if (!typingSurface) return undefined;
    return startDocumentTypingLatencyCapture(typingSurface);
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(editable);
  }, [editable, editor]);

  // React node views are owned by Tiptap and do not necessarily rerender when
  // the shell's transient additive-selection state changes. Keep the visible
  // source-image affordance in sync without writing selection into the
  // document or dispatching a persistence transaction.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const selectedIds = new Set(selectedStructuredImageIds);
    root
      .querySelectorAll<HTMLElement>(
        '[data-document-image="true"], .document-image-node'
      )
      .forEach((image) => {
        const selected = selectedIds.has(image.dataset.imageId || '');
        image.classList.toggle('document-image--multi-selected', selected);
        image.dataset.imageSelected = selected
          || image.classList.contains('document-image--selected')
          ? 'true'
          : 'false';
      });
  }, [editor, selectedStructuredImageIds, selectionRevision]);

  useEffect(() => {
    if (!editingStructuredText || !editor || editor.isDestroyed) return;
    const focusTextEditor = () => {
      if (!editor.isDestroyed) {
        editor.commands.focus(undefined, { scrollIntoView: false });
      }
      enteringStructuredTextRef.current = false;
    };
    if (typeof window.requestAnimationFrame === 'function') {
      const frame = window.requestAnimationFrame(focusTextEditor);
      return () => window.cancelAnimationFrame(frame);
    }
    const timeout = window.setTimeout(focusTextEditor, 0);
    return () => window.clearTimeout(timeout);
  }, [editingStructuredText, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const transaction = editor.state.tr;
    let changed = false;
    editor.state.doc.descendants((node, position) => {
      if (
        node.type.name !== 'documentFlowImage'
        || node.attrs.wrap !== 'span-columns'
      ) {
        return;
      }
      let normalized = normalizeDocumentImageSpanForColumnCount(
        node.attrs as Partial<DocumentImageAttributes>,
        columnCount
      );
      if (normalized.wrap === 'span-columns') {
        const columnWidth = (
          maxSpanImageWidthPx - columnGapPx * (columnCount - 1)
        ) / columnCount;
        const spanWidth = Math.max(
          1,
          columnWidth * normalized.spanCount
          + columnGapPx * (normalized.spanCount - 1)
        );
        const spanDimensions = getDocumentImageSpanDimensions(
          normalized,
          spanWidth
        );
        if (
          spanDimensions.widthPx !== normalized.widthPx
          || spanDimensions.heightPx !== normalized.heightPx
        ) {
          normalized = {
            ...normalized,
            ...spanDimensions,
          };
        }
        normalized = {
          ...normalized,
          xOffsetPx: calculateDocumentImageXOffset({
            placement: normalized.horizontalPlacement,
            xOffsetPx: normalized.xOffsetPx,
            spanWidthPx: spanWidth,
            imageWidthPx: normalized.widthPx,
          }),
        };
      }
      if (JSON.stringify(normalized) === JSON.stringify(node.attrs)) return;
      transaction.setNodeMarkup(position, undefined, normalized);
      changed = true;
    });
    if (changed) {
      editor.view.dispatch(transaction.setMeta(
        DOCUMENT_IMAGE_GEOMETRY_TRANSACTION_META,
        true
      ));
    }
  }, [
    columnCount,
    columnGapPx,
    editor,
    maxSpanImageWidthPx,
  ]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || editor.isFocused) return;
    const current = normalizeDocumentImageContentGeometry(editor.getJSON());
    const next = normalizeDocumentImageContentGeometry(content);
    if (!jsonEquals(current, next)) {
      editor.commands.setContent(content, {
        emitUpdate: false,
        errorOnInvalidContent: true,
      });
      scheduleOverflowMeasure();
    }
  }, [content, editor, scheduleOverflowMeasure]);

  useEffect(() => {
    scheduleOverflowMeasure();
  }, [
    columnCount,
    columnGapPx,
    normalizedDropCap,
    scheduleOverflowMeasure,
  ]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observeTarget = root.querySelector<HTMLElement>('.ProseMirror');
    if (!observeTarget) return;

    const syncLayoutHeight = () => {
      if (root.clientHeight <= 0) return;
      setLayoutHeightPx((current) =>
        Math.abs(current - root.clientHeight) > 0.5
          ? root.clientHeight
          : current
      );
    };
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          syncLayoutHeight();
          scheduleOverflowMeasure();
        })
      : null;
    const mutationObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(scheduleOverflowMeasure)
      : null;

    resizeObserver?.observe(root);
    resizeObserver?.observe(observeTarget);
    mutationObserver?.observe(observeTarget, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    root.addEventListener('load', scheduleOverflowMeasure, true);
    syncLayoutHeight();
    scheduleOverflowMeasure();

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      root.removeEventListener('load', scheduleOverflowMeasure, true);
    };
  }, [editor, scheduleOverflowMeasure]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const syncOrigin = () => {
      const next = measureDocumentPagePositionOriginOffsetPx(root, viewScale);
      setPagePositionOriginOffsetPx((current) => (
        Math.abs(current - next) > 0.5 ? next : current
      ));
    };
    syncOrigin();
    const contentRoot = root.closest<HTMLElement>('.document-page-content');
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(syncOrigin)
      : null;
    resizeObserver?.observe(root);
    if (contentRoot) resizeObserver?.observe(contentRoot);
    return () => resizeObserver?.disconnect();
  }, [editor, viewScale]);

  useEffect(() => () => {
    if (frameRef.current === null || typeof window === 'undefined') return;
    if (typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(frameRef.current);
    } else {
      window.clearTimeout(frameRef.current);
    }
  }, []);

  useEffect(() => () => {
    if (typeof window === 'undefined') return;
    typingVisibilityFramesRef.current.forEach((frame) => {
      if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frame);
      }
      window.clearTimeout(frame);
    });
    typingVisibilityFramesRef.current = [];
  }, []);

  const style = {
    ...typographyStyle,
    '--document-column-count': columnCount,
    '--document-column-gap': `${Math.max(0, columnGapPx)}px`,
  } as CSSProperties;
  const editorDocument = editor?.state.doc;
  const cachedStructuredSpan = editorDocument
    ? structuredSpanByDocumentRef.current.get(editorDocument)
    : undefined;
  const hasStructuredSpan = editor && editorDocument
    ? cachedStructuredSpan ?? documentHasStructuredSpan(editor)
    : false;
  if (editorDocument && cachedStructuredSpan === undefined) {
    structuredSpanByDocumentRef.current.set(editorDocument, hasStructuredSpan);
    hasStructuredSpanRef.current = hasStructuredSpan;
  }
  const presentationState = hasStructuredSpan
    ? editingStructuredText ? 'structured-text-editing' : 'structured-idle'
    : editingStructuredText ? 'ordinary-text-editing' : 'ordinary';

  return (
    <section
      ref={rootRef}
      className={[
        'document-flow-editor',
        normalizedDropCap.enabled ? 'document-flow-editor--drop-cap' : '',
        className,
      ].filter(Boolean).join(' ')}
      data-testid="document-flow-editor"
      data-document-region="body"
      data-document-presentation-state={presentationState}
      data-column-count={columnCount}
      data-drop-cap={normalizedDropCap.enabled ? 'true' : 'false'}
      data-drop-cap-line-span={normalizedDropCap.lineSpan}
      data-typing-input-count={typingInputCountRef.current}
      data-typing-visible-update-count={typingVisibleUpdateCountRef.current}
      data-typing-last-input-to-visible-ms={
        typingLastInputToVisibleMsRef.current
      }
      lang={language}
      style={style}
    >
      <div className="document-flow-editor__active-fragment-viewport">
        <EditorContent
          editor={editor}
          className={[
          'document-flow-editor__content',
          hasStructuredSpan && !editingStructuredText
            ? 'document-flow-editor__content--structured-source'
            : '',
          hasStructuredSpan
            ? 'document-flow-editor__content--span-source'
            : '',
          hasStructuredSpan && editingStructuredText
            ? 'document-flow-editor__content--structured-text-editing'
            : '',
          hasStructuredSpan && editingStructuredText
            ? 'document-flow-editor__content--structured-source-single-column'
            : '',
          hasStructuredSpan && editingStructuredText
            ? 'document-flow-editor__content--structured-local-fragment-editing'
            : '',
          ].filter(Boolean).join(' ')}
        />
      </div>
      {editor && hasStructuredSpan && (
        <StructuredDocumentSpanLayout
          editor={editor}
          pageId={pageId}
          columnCount={columnCount}
          columnGapPx={columnGapPx}
          availableWidthPx={maxSpanImageWidthPx}
          availableHeightPx={layoutHeightPx}
          revision={layoutRevision}
          selectionRevision={selectionRevision}
          textEditing={editingStructuredText}
          activeTextFragmentId={activeTextFragmentId}
          viewScale={viewScale}
          minimumImageWidthPx={minImageWidthPx}
          maximumFlowImageWidthPx={maxImageWidthPx}
          typographyStyle={typographyStyle}
          dropCap={normalizedDropCap}
          language={language}
          imageGroups={imageGroups}
          selectedImageIds={selectedStructuredImageIds}
          pagePositionOriginOffsetPx={pagePositionOriginOffsetPx}
          onSelectImage={(
            _position,
            imageId,
            additive,
            nodeType = 'documentFlowImage'
          ) => {
            enteringStructuredTextRef.current = false;
            editingStructuredTextRef.current = false;
            reconcileStructuredLayoutRef.current();
            setEditingStructuredText(false);
            const clickedPosition = findDocumentImagePositionById(
              editor,
              imageId,
              nodeType
            );
            if (clickedPosition === null) return;
            const clickedNode = editor.state.doc.nodeAt(clickedPosition);
            if (!clickedNode || clickedNode.attrs.id !== imageId) return;
            const requestedPrimaryId =
              callbacksRef.current.onStructuredImageSelectionRequest?.(
                imageId,
                additive
              );
            const primaryId = requestedPrimaryId === undefined
              ? imageId
              : requestedPrimaryId;
            if (
              !primaryId
              || selectDocumentImageById(
                editor,
                primaryId
              ) === null
            ) return;
            editor.commands.focus(undefined, { scrollIntoView: false });
          }}
          onCommitImagePosition={(
            position,
            imageId,
            xOffsetPx,
            yPx
          ) => {
            const committed = commitStructuredDocumentImagePosition(
              editor,
              position,
              imageId,
              xOffsetPx,
              yPx
            );
            if (committed) {
              callbacksRef.current.onCommittedImageLayout?.(imageId);
            }
            return committed;
          }}
          onCommitImageSize={(
            position,
            imageId,
            widthPx,
            heightPx,
            xOffsetPx
          ) => {
            const committed = commitStructuredDocumentImageSize(
              editor,
              position,
              imageId,
              widthPx,
              heightPx,
              xOffsetPx
            );
            if (committed) {
              callbacksRef.current.onCommittedImageLayout?.(imageId);
            }
            return committed;
          }}
          onTextOverflowLayout={onTextOverflow}
          onEditText={(position, fragmentId) => {
            enteringStructuredTextRef.current = true;
            editingStructuredTextRef.current = true;
            setActiveTextFragmentId(fragmentId || null);
            setEditingStructuredText(true);
            const requestedSelection = createDocumentTextSelection(
              editor,
              position
            );
            const currentSelection = editor.state.selection;
            if (
              !(currentSelection instanceof TextSelection)
              || currentSelection.anchor !== requestedSelection.anchor
              || currentSelection.head !== requestedSelection.head
            ) {
              editor.view.dispatch(
                editor.state.tr.setSelection(requestedSelection)
              );
            }
            editor.commands.focus(undefined, { scrollIntoView: false });
          }}
        />
      )}
    </section>
  );
};
