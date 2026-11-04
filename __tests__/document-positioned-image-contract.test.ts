import React from 'react';
import type {
  Editor,
  JSONContent,
} from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { DocumentImageGroup } from '../src/document/types/documentProject';
import {
  commitStructuredDocumentImageSize,
  commitStructuredDocumentImagePosition,
  FlowEditor,
} from '../src/document/components/FlowEditor';
import {
  findDocumentImagePositionById,
  findDocumentImagePositions,
  getDocumentImageSpanDimensions,
  selectDocumentImageById,
} from '../src/document/extensions/DocumentImageExtension';
import {
  buildMultiDocumentSpanLayoutModel,
  clampResizeWidthWithoutCollisions,
  getStructuredImageDragVisualDelta,
  getStructuredImageFrameGeometry,
  getStructuredTextEditTarget,
  resolveLiveStructuredFragmentRange,
  moveRectangleWithoutCollisions,
  rectanglesOverlap,
} from '../src/document/components/StructuredDocumentSpanLayout';
import {
  clampDocumentImageXOffset,
  clampDocumentImageY,
} from '../src/document/extensions/DocumentImageExtension';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const textParagraph = (text: string): JSONContent => ({
  type: 'paragraph',
  attrs: { documentStyleId: 'body' },
  content: [{ type: 'text', text }],
});

const positionedImage = ({
  id,
  spanStartColumn,
  xOffsetPx,
  yPx,
  caption = `${id} caption`,
  verticalAnchor = 'page-position' as const,
  coordinateSpace = 'body-span' as const,
}: {
  id: string;
  spanStartColumn: 1 | 2;
  xOffsetPx: number;
  yPx: number;
  caption?: string;
  verticalAnchor?: 'flow' | 'page-position';
  coordinateSpace?: 'body-span' | 'page';
}): JSONContent => ({
  type: 'documentFlowImage',
  attrs: {
    id,
    assetId: `asset-${id}`,
    altText: `${id} photograph`,
    widthPx: 180,
    heightPx: 120,
    naturalWidth: 900,
    naturalHeight: 600,
    wrap: 'span-columns',
    spanCount: 2,
    spanStartColumn,
    wrapPaddingPx: 12,
    verticalSpacingPx: 10,
    verticalAnchor,
    coordinateSpace,
    yPx,
    horizontalPlacement: 'custom',
    xOffsetPx,
    caption,
    captionAlignment: 'center',
    captionItalic: true,
    captionSpacingPx: 6,
  },
});

const ordinaryFlowImage = (id: string, wrap = 'float-left'): JSONContent => ({
  type: 'documentFlowImage',
  attrs: {
    id,
    assetId: `asset-${id}`,
    altText: `${id} photograph`,
    widthPx: 180,
    heightPx: 120,
    naturalWidth: 900,
    naturalHeight: 600,
    wrap,
    spanCount: 1,
    spanStartColumn: 1,
    verticalAnchor: 'flow',
    yPx: 0,
    horizontalPlacement: 'left',
    xOffsetPx: 0,
    caption: '',
    captionAlignment: 'inherit',
    captionItalic: 'inherit',
    captionSpacingPx: 'inherit',
    cropMode: 'fit',
    cropFocalX: 0.5,
    cropFocalY: 0.5,
  },
});

const ordinaryInlineImage = (id: string): JSONContent => ({
  ...ordinaryFlowImage(id, 'inline'),
  type: 'documentInlineImage',
});

const multiImageContent = ({
  firstY = 90,
  secondY = 360,
}: {
  firstY?: number;
  secondY?: number;
} = {}): JSONContent => ({
  type: 'doc',
  content: [
    textParagraph(`Opening ${'historical text '.repeat(18)}`),
    positionedImage({
      id: 'photo-left',
      spanStartColumn: 1,
      xOffsetPx: 20,
      yPx: firstY,
    }),
    textParagraph(`Middle ${'historical text '.repeat(18)}`),
    positionedImage({
      id: 'photo-right',
      spanStartColumn: 2,
      xOffsetPx: 30,
      yPx: secondY,
    }),
    textParagraph(`Closing ${'historical text '.repeat(24)}`),
  ],
});

const findImages = (editor: Editor) => (
  editor.getJSON().content || []
).filter((node) => node.type === 'documentFlowImage');

const renderFlowEditor = async ({
  content = multiImageContent(),
  viewScale = 1,
  onUpdate,
  imageGroups = [],
  onSelectionChange,
}: {
  content?: JSONContent;
  viewScale?: number;
  onUpdate?: (content: JSONContent, editor: Editor) => void;
  imageGroups?: DocumentImageGroup[];
  onSelectionChange?: (editor: Editor) => void;
} = {}) => {
  let editor: Editor | null = null;
  const rendered = render(React.createElement(FlowEditor, {
    content,
    columnCount: 3,
    columnGapPx: 24,
    dropCap: false,
    viewScale,
    maxSpanImageWidthPx: 720,
    imageGroups,
    resolveAssetSource: () => 'data:image/png;base64,AA==',
    onUpdate,
    onSelectionChange,
    onEditorReady: (readyEditor: Editor | null) => {
      editor = readyEditor;
    },
  }));
  await waitFor(() => {
    expect(editor).not.toBeNull();
    expect(rendered.container.querySelector(
      '[data-document-span-layout]'
    )).not.toBeNull();
  });
  return {
    ...rendered,
    editor: editor as unknown as Editor,
  };
};

const dispatchPointer = (
  target: Element | Window,
  type: string,
  {
    pointerId,
    clientX,
    clientY,
  }: {
    pointerId: number;
    clientX: number;
    clientY: number;
  }
) => {
  const event = new Event(type, {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    button: { value: 0 },
    clientX: { value: clientX },
    clientY: { value: clientY },
  });
  fireEvent(target, event);
};

describe('positioned document image contract', () => {
  it('previews fitted image groups without measuring the article text', async () => {
    const groups: DocumentImageGroup[] = [{
      id: 'preview-row', kind: 'row', childImageIds: ['preview-a', 'preview-b'],
      gapPx: 20, sharedWidth: false,
    }];
    const { editor } = await renderFlowEditor({
      content: {
        type: 'doc',
        content: [
          textParagraph('Long translated article. '.repeat(400)),
          positionedImage({ id: 'preview-a', spanStartColumn: 1, xOffsetPx: 0, yPx: 120, caption: '' }),
          positionedImage({ id: 'preview-b', spanStartColumn: 1, xOffsetPx: 200, yPx: 120, caption: '' }),
        ],
      },
      imageGroups: groups,
    });
    const args = [editor, 3, 24, 720, 640, { 'preview-a': { widthPx: 320 } }, {}, groups, 0, 'preview-page'] as const;
    const preview = buildMultiDocumentSpanLayoutModel(...args, true)!;
    const committed = buildMultiDocumentSpanLayoutModel(...args)!;
    expect(preview.images).toEqual(committed.images);
    expect(preview.textBands).toEqual([]);
    expect(preview.structuredMeasurementCount).toBe(0);
    expect(committed.structuredMeasurementCount).toBeGreaterThan(0);
  });

  it('does not dispatch another transaction when grabbing the selected image again', async () => {
    const { editor } = await renderFlowEditor();
    expect(selectDocumentImageById(editor, 'photo-left')).not.toBeNull();
    const dispatch = vi.spyOn(editor.view, 'dispatch');
    const selection = editor.state.selection;
    expect(selectDocumentImageById(editor, 'photo-left')).toBe(selection.from);
    expect(editor.state.selection).toBe(selection);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {
      cropMode: 'fit' as const,
      widthPx: 240,
      heightPx: 160,
      spanWidthPx: 180,
      expected: { widthPx: 180, heightPx: 120 },
    },
    {
      cropMode: 'fill' as const,
      widthPx: 240,
      heightPx: 190,
      spanWidthPx: 180,
      expected: { widthPx: 180, heightPx: 190 },
    },
    {
      cropMode: 'fit' as const,
      widthPx: 180,
      heightPx: 120,
      spanWidthPx: 360,
      expected: { widthPx: 180, heightPx: 120 },
    },
  ])(
    'preserves span dimensions and clamps only when the frame is too wide',
    ({ cropMode, widthPx, heightPx, spanWidthPx, expected }) => {
      expect(getDocumentImageSpanDimensions({
        cropMode,
        widthPx,
        heightPx,
        naturalWidth: 900,
        naturalHeight: 600,
      }, spanWidthPx)).toEqual(expected);
    }
  );

  it('anchors transform chrome to the rendered frame, not caption flow', async () => {
    const { container, editor } = await renderFlowEditor();
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640
    );
    const image = model!.images[0];
    const frameGeometry = getStructuredImageFrameGeometry(image);

    expect(frameGeometry).toEqual({
      leftPx: image.imageLeftPx,
      topPx: image.imageTopPx,
      widthPx: image.renderedImageWidthPx,
      heightPx: image.renderedImageHeightPx,
    });
    expect(image.imageRegionHeightPx).toBeGreaterThan(
      frameGeometry.heightPx
    );

    const slot = container.querySelector<HTMLElement>(
      `[data-layout-role="occupied-columns"][data-image-id="${image.imageId}"]`
    );
    expect(slot).not.toBeNull();
    fireEvent.click(slot!);

    const chrome = await waitFor(() => {
      const value = slot!.querySelector<HTMLElement>(
        '[data-document-image-frame-chrome="true"]'
      );
      expect(value).not.toBeNull();
      return value!;
    });
    const frame = slot!.querySelector<HTMLElement>(
      '[data-document-image-frame="true"]'
    );
    expect(frame).not.toBeNull();
    expect(Number.parseFloat(chrome.style.width)).toBe(
      Number.parseFloat(frame!.style.width)
    );
    expect(Number.parseFloat(chrome.style.height)).toBe(
      Number.parseFloat(frame!.style.height)
    );
    expect(chrome.classList).toContain(
      'document-span-layout__image-transform-chrome--selected'
    );
    expect(chrome.getAttribute('data-document-editor-only')).toBe('true');
    expect(chrome.getAttribute('data-document-export-exclude')).toBe('true');
    expect(slot?.getAttribute('data-document-visible-image-id')).toBe(
      image.imageId
    );
    expect(frame?.getAttribute('data-document-visible-image-id')).toBe(
      image.imageId
    );
    expect(frame?.getAttribute('data-document-image-hit-target')).toBe('true');
  });

  it('retains ordinary flow photos as explicit structured interaction records', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Text before the mixed images.'),
        positionedImage({
          id: 'mixed-span-a',
          spanStartColumn: 1,
          xOffsetPx: 20,
          yPx: 100,
          caption: '',
        }),
        ordinaryFlowImage('mixed-flow-b'),
        {
          type: 'paragraph',
          attrs: { documentStyleId: 'body' },
          content: [
            { type: 'text', text: 'Inline before ' },
            ordinaryInlineImage('mixed-inline-c'),
            { type: 'text', text: ' inline after.' },
          ],
        },
        textParagraph('Text after the mixed images.'),
      ],
    };
    const { container, editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640
    );

    expect(model).not.toBeNull();
    expect(model!.images.map((image) => image.imageId)).toEqual([
      'mixed-span-a',
    ]);
    expect(model!.flowImages).toMatchObject([{
      imageId: 'mixed-flow-b',
      nodeType: 'documentFlowImage',
      attributes: { wrap: 'float-left' },
    }, {
      imageId: 'mixed-inline-c',
      nodeType: 'documentInlineImage',
      attributes: { wrap: 'inline' },
    }]);
    expect(model!.flowImages).toHaveLength(2);
    const bandHtml = model!.textBands.map((band) => band.html).join('');
    expect(bandHtml).toContain('data-document-structured-flow-image="true"');
    expect(bandHtml).toContain('data-image-id="mixed-flow-b"');

    const bandImage = container.querySelector<HTMLElement>(
      '[data-document-structured-flow-image="true"][data-image-id="mixed-flow-b"]'
    );
    expect(bandImage).not.toBeNull();
    expect(bandHtml).toContain('data-image-id="mixed-inline-c"');
    expect(selectDocumentImageById(
      editor,
      'mixed-flow-b',
      'documentFlowImage'
    )).not.toBeNull();
    expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
      'mixed-flow-b'
    );
    expect(selectDocumentImageById(
      editor,
      'mixed-inline-c',
      'documentInlineImage'
    )).not.toBeNull();
    expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
      'mixed-inline-c'
    );
  });

  it('keeps fragment ranges in PM space when one marked block is split', async () => {
    const longText = [
      'Ä marked opening 😀 ',
      'The same paragraph continues through an image exclusion and across the ',
      'remaining physical columns. ',
      'This text is intentionally long so the allocator creates continuation ',
      'fragments instead of treating the paragraph as one visual rectangle. ',
    ].join('').repeat(12);
    const content: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { documentStyleId: 'body' },
          content: [{
            type: 'text',
            text: longText,
            marks: [{ type: 'bold' }],
          }],
        },
        positionedImage({
          id: 'fragment-exclusion',
          spanStartColumn: 1,
          xOffsetPx: 12,
          yPx: 72,
          caption: '',
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      180,
      {},
      {},
      [],
      0,
      'fragment-page'
    );

    expect(model).not.toBeNull();
    const firstBlock = editor.state.doc.child(0);
    const firstBlockFragments = model!.textFragments
      .filter((fragment) => fragment.blockIndex === 0)
      .sort((left, right) => left.fragmentFrom - right.fragmentFrom);
    expect(firstBlockFragments.length).toBeGreaterThan(1);
    expect(new Set(firstBlockFragments.map((fragment) => fragment.pageId)))
      .toEqual(new Set(['fragment-page']));
    expect(firstBlockFragments[0]).toMatchObject({
      blockFrom: 1,
      blockTo: firstBlock.nodeSize - 1,
      fragmentFrom: 1,
    });
    expect(firstBlockFragments.at(-1)?.fragmentTo).toBe(firstBlock.nodeSize - 1);
    firstBlockFragments.forEach((fragment, index) => {
      expect(fragment.id).toContain(`fragment-page:block-0:fragment-${index}`);
      expect(fragment.fragmentFrom).toBeGreaterThanOrEqual(fragment.blockFrom);
      expect(fragment.fragmentTo).toBeLessThanOrEqual(fragment.blockTo);
      expect(fragment.geometry.widthPx).toBeGreaterThan(0);
      if (index > 0) {
        expect(fragment.fragmentFrom).toBe(
          firstBlockFragments[index - 1].fragmentTo
        );
      }
    });

    const selectedFragment = firstBlockFragments[1];
    editor.view.dispatch(editor.state.tr.setSelection(
      TextSelection.create(
        editor.state.doc,
        selectedFragment.fragmentFrom,
        selectedFragment.fragmentFrom
      )
    ));
    const target = getStructuredTextEditTarget(
      editor,
      model!.textFragments,
      selectedFragment.id
    );
    expect(target?.primaryFragmentId).toBe(selectedFragment.id);
    expect(target?.fragmentIds).toContain(selectedFragment.id);

    const originalRange = resolveLiveStructuredFragmentRange(
      editor,
      selectedFragment,
      model!.textFragments
    );
    expect(originalRange).toEqual({
      from: selectedFragment.fragmentFrom,
      to: selectedFragment.fragmentTo,
    });
    const mapping = new Mapping();
    const insertion = editor.state.tr.insertText(
      'new text before the frozen continuation ',
      2,
      2
    );
    mapping.appendMapping(insertion.mapping);
    editor.view.dispatch(insertion);
    const liveRange = resolveLiveStructuredFragmentRange(
      editor,
      selectedFragment,
      model!.textFragments,
      mapping
    );
    expect(liveRange).not.toEqual(originalRange);
    expect(liveRange?.from).toBeLessThan(liveRange?.to || 0);
    const mappedTarget = getStructuredTextEditTarget(
      editor,
      model!.textFragments,
      selectedFragment.id,
      mapping
    );
    expect(mappedTarget?.primaryFragmentId).toBe(selectedFragment.id);
  });

  it('maps frozen fragment boundaries through authored transactions', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph(
          'Opening text before the continuation boundary. '.repeat(24)
        ),
        positionedImage({
          id: 'mapped-fragment-exclusion',
          spanStartColumn: 1,
          xOffsetPx: 12,
          yPx: 72,
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      2,
      24,
      720,
      180,
      {},
      {},
      [],
      0,
      'mapped-fragment-page'
    );
    expect(model).not.toBeNull();
    const fragments = model!.textFragments
      .filter((fragment) => fragment.blockIndex === 0)
      .sort((left, right) => left.fragmentFrom - right.fragmentFrom);
    expect(fragments.length).toBeGreaterThan(1);
    const selected = fragments[1];
    const mapping = new Mapping();
    const insertionPosition = selected.fragmentFrom + 3;
    const transaction = editor.state.tr.insertText(
      'authored insertion in the middle ',
      insertionPosition,
      insertionPosition
    );
    mapping.appendMapping(transaction.mapping);
    editor.view.dispatch(transaction);

    const mapped = resolveLiveStructuredFragmentRange(
      editor,
      selected,
      model!.textFragments,
      mapping
    );
    expect(mapped).toEqual({
      from: selected.fragmentFrom,
      to: selected.fragmentTo + 'authored insertion in the middle '.length,
    });
    editor.view.dispatch(editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, mapped.from)
    ));

    const target = getStructuredTextEditTarget(
      editor,
      model!.textFragments,
      selected.id,
      mapping
    );
    expect(target?.primaryFragmentId).toBe(selected.id);

    const deletionFrom = mapped.from + 2;
    const deletionTo = deletionFrom + 4;
    const deletion = editor.state.tr.delete(deletionFrom, deletionTo);
    mapping.appendMapping(deletion.mapping);
    editor.view.dispatch(deletion);
    expect(resolveLiveStructuredFragmentRange(
      editor,
      selected,
      model!.textFragments,
      mapping
    )).toEqual({
      from: mapped.from,
      to: mapped.to - (deletionTo - deletionFrom),
    });
  });

  it('tracks authored deletions at the beginning, middle, and end of a fragment', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Deletion boundaries must stay authored and ordered. '.repeat(28)),
        positionedImage({
          id: 'deletion-fragment-exclusion',
          spanStartColumn: 1,
          xOffsetPx: 12,
          yPx: 72,
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      2,
      24,
      720,
      180,
      {},
      {},
      [],
      0,
      'deletion-fragment-page'
    );
    expect(model).not.toBeNull();
    const fragments = model!.textFragments
      .filter((fragment) => fragment.blockIndex === 0)
      .sort((left, right) => left.fragmentFrom - right.fragmentFrom);
    expect(fragments.length).toBeGreaterThan(1);
    const selected = fragments[0];
    const mapping = new Mapping();
    const deleteOne = (position: number) => {
      const transaction = editor.state.tr.delete(position, position + 1);
      mapping.appendMapping(transaction.mapping);
      editor.view.dispatch(transaction);
    };
    const initial = resolveLiveStructuredFragmentRange(
      editor,
      selected,
      model!.textFragments,
      mapping
    )!;
    deleteOne(initial.from);
    const afterBeginning = resolveLiveStructuredFragmentRange(
      editor,
      selected,
      model!.textFragments,
      mapping
    )!;
    expect(afterBeginning.from).toBe(initial.from);
    expect(afterBeginning.to).toBe(initial.to - 1);

    const middlePosition = afterBeginning.from + Math.max(
      1,
      Math.floor((afterBeginning.to - afterBeginning.from) / 2)
    );
    deleteOne(middlePosition);
    const afterMiddle = resolveLiveStructuredFragmentRange(
      editor,
      selected,
      model!.textFragments,
      mapping
    )!;
    expect(afterMiddle.from).toBe(afterBeginning.from);
    expect(afterMiddle.to).toBe(afterBeginning.to - 1);

    deleteOne(afterMiddle.to - 1);
    const afterEnd = resolveLiveStructuredFragmentRange(
      editor,
      selected,
      model!.textFragments,
      mapping
    )!;
    expect(afterEnd.from).toBe(afterMiddle.from);
    expect(afterEnd.to).toBe(afterMiddle.to - 1);
  });

  it('assigns boundary insertions to the authored fragment range', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Boundary text that continues across columns. '.repeat(26)),
        positionedImage({
          id: 'boundary-fragment-exclusion',
          spanStartColumn: 1,
          xOffsetPx: 12,
          yPx: 72,
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      2,
      24,
      720,
      180,
      {},
      {},
      [],
      0,
      'boundary-fragment-page'
    );
    expect(model).not.toBeNull();
    const fragments = model!.textFragments
      .filter((fragment) => fragment.blockIndex === 0)
      .sort((left, right) => left.fragmentFrom - right.fragmentFrom);
    expect(fragments.length).toBeGreaterThan(1);
    const first = fragments[0];
    const last = fragments.at(-1)!;
    const mapping = new Mapping();
    const prefix = 'beginning ';
    const beginning = editor.state.tr.insertText(
      prefix,
      first.fragmentFrom,
      first.fragmentFrom
    );
    mapping.appendMapping(beginning.mapping);
    editor.view.dispatch(beginning);
    const suffix = ' ending';
    const currentEnd = mapping.map(last.fragmentTo, 1);
    const ending = editor.state.tr.insertText(suffix, currentEnd, currentEnd);
    mapping.appendMapping(ending.mapping);
    editor.view.dispatch(ending);

    expect(resolveLiveStructuredFragmentRange(
      editor,
      first,
      model!.textFragments,
      mapping
    )).toEqual({
      from: first.fragmentFrom,
      to: first.fragmentTo + prefix.length,
    });
    expect(resolveLiveStructuredFragmentRange(
      editor,
      last,
      model!.textFragments,
      mapping
    )).toEqual({
      from: last.fragmentFrom + prefix.length,
      to: last.fragmentTo + prefix.length + suffix.length,
    });
  });

  it('keeps fragment ownership when an authored edit splits its source block', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Split this authored block across a new paragraph. '.repeat(24)),
        positionedImage({
          id: 'split-fragment-exclusion',
          spanStartColumn: 1,
          xOffsetPx: 12,
          yPx: 72,
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      2,
      24,
      720,
      180,
      {},
      {},
      [],
      0,
      'split-fragment-page'
    );
    expect(model).not.toBeNull();
    const fragments = model!.textFragments
      .filter((fragment) => fragment.blockIndex === 0)
      .sort((left, right) => left.fragmentFrom - right.fragmentFrom);
    expect(fragments.length).toBeGreaterThan(1);
    const selected = fragments.at(-1)!;
    // Split immediately before this frozen continuation so its authored
    // range moves to the newly-created block as a unit.
    const splitPosition = selected.fragmentFrom - 1;
    const mapping = new Mapping();
    const split = editor.state.tr.split(splitPosition);
    mapping.appendMapping(split.mapping);
    editor.view.dispatch(split);
    const caretAfterSplit = mapping.map(selected.fragmentFrom + 2, 1);
    editor.view.dispatch(editor.state.tr.setSelection(
      TextSelection.near(editor.state.doc.resolve(caretAfterSplit), 1)
    ));

    const target = getStructuredTextEditTarget(
      editor,
      model!.textFragments,
      selected.id,
      mapping
    );
    expect(target?.fragmentIds).toContain(selected.id);
    expect(target?.blockIndexes).toContain(1);
  });

  it('selects a visible image by ID after its cached visual position is stale', async () => {
    const { container, editor } = await renderFlowEditor();
    const rightSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="photo-right"]'
    );
    expect(rightSlot).not.toBeNull();
    const originalPosition = findDocumentImagePositionById(
      editor,
      'photo-right',
      'documentFlowImage'
    );
    expect(originalPosition).not.toBeNull();

    act(() => {
      const paragraph = editor.schema.nodes.paragraph.create(
        null,
        editor.schema.text('Inserted before the second photo.')
      );
      editor.view.dispatch(
        editor.state.tr.insert(originalPosition!, paragraph)
      );
      // The DOM handler still belongs to the old layout model here. Its
      // position hint is intentionally stale when the click is dispatched.
      fireEvent.click(rightSlot!);
    });

    await waitFor(() => {
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
        'photo-right'
      );
    });
    const currentPosition = findDocumentImagePositionById(
      editor,
      'photo-right',
      'documentFlowImage'
    );
    expect(currentPosition).not.toBe(originalPosition);
    expect(editor.state.selection.from).toBe(currentPosition);
  });

  it('hands a pointer from an image to the clicked text position in one selection update', async () => {
    const selectionUpdates = vi.fn();
    const authoredUpdates = vi.fn();
    const { container, editor } = await renderFlowEditor({
      onSelectionChange: selectionUpdates,
      onUpdate: authoredUpdates,
      content: {
        type: 'doc',
        content: [
          textParagraph('Text near the selected image before the far paragraph.'),
          positionedImage({
            id: 'handoff-photo',
            spanStartColumn: 1,
            xOffsetPx: 20,
            yPx: 420,
          }),
          textParagraph('The clicked text destination is independent of the photo.'),
        ],
      },
    });
    const imageSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="handoff-photo"]'
    )!;
    const textBand = container.querySelector<HTMLElement>(
      '[data-layout-role="explicit-text-column"]'
    )!;
    fireEvent.click(imageSlot);
    await waitFor(() => {
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    });
    selectionUpdates.mockClear();
    authoredUpdates.mockClear();
    const expectedPosition = Number(textBand.dataset.documentFrom);

    dispatchPointer(textBand, 'pointerdown', {
      pointerId: 901,
      clientX: 0,
      clientY: 0,
    });
    await waitFor(() => {
      expect(editor.state.selection).toBeInstanceOf(TextSelection);
      expect(editor.state.selection.from).toBe(expectedPosition);
    });
    expect(selectionUpdates).toHaveBeenCalledTimes(1);
    expect(authoredUpdates).not.toHaveBeenCalled();

    // A click reclassified onto the old image during the same gesture cannot
    // take ownership back from the text pointerdown.
    fireEvent.click(imageSlot);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    expect(selectionUpdates).toHaveBeenCalledTimes(1);
    expect(authoredUpdates).not.toHaveBeenCalled();
  });

  it('uses the structured layout pointer coordinates for broad text entry', async () => {
    const selectionUpdates = vi.fn();
    const { container, editor } = await renderFlowEditor({
      onSelectionChange: selectionUpdates,
      content: {
        type: 'doc',
        content: [
          textParagraph('Broad layout text must not fall back to the image.'),
          positionedImage({
            id: 'broad-layout-photo',
            spanStartColumn: 1,
            xOffsetPx: 20,
            yPx: 420,
          }),
        ],
      },
    });
    const layout = container.querySelector<HTMLElement>(
      '[data-document-span-layout]'
    )!;
    const imageSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="broad-layout-photo"]'
    )!;
    const textBand = container.querySelector<HTMLElement>(
      '[data-layout-role="explicit-text-column"]'
    )!;
    fireEvent.click(imageSlot);
    await waitFor(() => {
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    });
    selectionUpdates.mockClear();

    dispatchPointer(layout, 'pointerdown', {
      pointerId: 902,
      clientX: 0,
      clientY: 0,
    });
    await waitFor(() => {
      expect(editor.state.selection).toBeInstanceOf(TextSelection);
      expect(editor.state.selection.from).toBe(
        Number(textBand.dataset.documentFrom)
      );
    });
    expect(selectionUpdates).toHaveBeenCalledTimes(1);
    fireEvent.click(imageSlot);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
  });

  it('fails closed when an image ID is missing or duplicated', async () => {
    const duplicateContent: JSONContent = {
      type: 'doc',
      content: [
        positionedImage({
          id: 'duplicate-photo',
          spanStartColumn: 1,
          xOffsetPx: 10,
          yPx: 80,
          caption: '',
        }),
        positionedImage({
          id: 'duplicate-photo',
          spanStartColumn: 2,
          xOffsetPx: 10,
          yPx: 260,
          caption: '',
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content: duplicateContent });

    expect(findDocumentImagePositions(editor, 'duplicate-photo')).toHaveLength(2);
    expect(findDocumentImagePositionById(editor, 'duplicate-photo')).toBeNull();
    expect(findDocumentImagePositionById(editor, 'missing-photo')).toBeNull();
    expect(selectDocumentImageById(editor, 'duplicate-photo')).toBeNull();
    expect(selectDocumentImageById(editor, 'missing-photo')).toBeNull();
  });

  it('derives one caption-aware exclusion rectangle per stable image ID', async () => {
    const { editor } = await renderFlowEditor();
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640
    );

    expect(model).not.toBeNull();
    expect(model!.images.map((image) => image.imageId)).toEqual([
      'photo-left',
      'photo-right',
    ]);
    expect(model!.collisionRectangles).toHaveLength(2);
    expect(model!.exclusions).toHaveLength(2);

    model!.images.forEach((image, index) => {
      const exclusion = model!.exclusions[index];
      const expectedLeft = Math.max(
        0,
        image.imageLeftPx - image.attributes.wrapPaddingPx
      );
      const expectedRight = Math.min(
        720,
        image.imageLeftPx
          + image.renderedImageWidthPx
          + image.attributes.wrapPaddingPx
      );
      const expectedTop = Math.max(
        0,
        image.imageTopPx - image.attributes.verticalSpacingPx
      );
      const expectedBottom = Math.min(
        640,
        image.imageTopPx
          + image.imageRegionHeightPx
          + image.attributes.verticalSpacingPx
      );

      expect(exclusion).toEqual({
        imageId: image.imageId,
        leftPx: expectedLeft,
        topPx: expectedTop,
        widthPx: expectedRight - expectedLeft,
        heightPx: expectedBottom - expectedTop,
      });
      expect(image.imageRegionHeightPx).toBeGreaterThan(
        image.renderedImageHeightPx
      );
      expect(exclusion.leftPx).toBeGreaterThanOrEqual(0);
      expect(exclusion.topPx).toBeGreaterThanOrEqual(0);
      expect(exclusion.leftPx + exclusion.widthPx).toBeLessThanOrEqual(720);
      expect(exclusion.topPx + exclusion.heightPx).toBeLessThanOrEqual(640);
    });
  });

  it('clamps printable boundaries and stops drag/resize geometry at collisions', () => {
    expect(clampDocumentImageXOffset(-80, 472, 180)).toBe(0);
    expect(clampDocumentImageXOffset(900, 472, 180)).toBe(292);
    expect(clampDocumentImageY(-80, 640, 150, 10)).toBe(10);
    expect(clampDocumentImageY(900, 640, 150, 10)).toBe(480);

    const start = {
      imageId: 'moving',
      leftPx: 20,
      topPx: 100,
      widthPx: 100,
      heightPx: 100,
    };
    const obstacle = {
      imageId: 'fixed',
      leftPx: 200,
      topPx: 100,
      widthPx: 100,
      heightPx: 100,
    };
    const moved = moveRectangleWithoutCollisions({
      start,
      desiredLeftPx: 360,
      desiredTopPx: 100,
      obstacles: [obstacle],
    });
    expect(moved).toEqual({ leftPx: 100, topPx: 100 });
    expect(rectanglesOverlap(
      { ...start, leftPx: moved.leftPx, topPx: moved.topPx },
      obstacle
    )).toBe(false);

    const resizedWidth = clampResizeWidthWithoutCollisions({
      startWidthPx: 100,
      desiredWidthPx: 300,
      buildRectangle: (widthPx) => ({
        imageId: 'moving',
        leftPx: 20,
        topPx: 100,
        widthPx,
        heightPx: 100,
      }),
      obstacles: [obstacle],
    });
    expect(resizedWidth).toBeCloseTo(180, 4);
    expect(rectanglesOverlap(
      {
        ...start,
        widthPx: resizedWidth,
      },
      obstacle
    )).toBe(false);
  });

  it('calculates drag preview deltas in layout space', () => {
    expect(getStructuredImageDragVisualDelta(
      { leftPx: 120, topPx: 240 },
      { leftPx: 156, topPx: 198 },
    )).toEqual({ xPx: 36, yPx: -42 });
  });

  it.each([0.5, 1, 2])(
    'commits identical snapped unzoomed coordinates after a drag at %d× view scale',
    async (viewScale) => {
      const onUpdate = vi.fn();
      const content: JSONContent = {
        type: 'doc',
        content: [
          textParagraph('Text before'),
          positionedImage({
            id: 'zoom-photo',
            spanStartColumn: 1,
            xOffsetPx: 40,
            yPx: 120,
            caption: '',
          }),
          textParagraph('Text after'),
        ],
      };
      const { container, editor } = await renderFlowEditor({
        content,
        viewScale,
        onUpdate,
      });
      const slot = container.querySelector<HTMLElement>(
        '[data-layout-role="occupied-columns"][data-image-id="zoom-photo"]'
      )!;
      const pointerId = Math.round(viewScale * 100) + 7;
      onUpdate.mockClear();

      dispatchPointer(slot, 'pointerdown', {
        pointerId,
        clientX: 100,
        clientY: 100,
      });
      dispatchPointer(slot, 'pointermove', {
        pointerId,
        clientX: 100 + 24 * viewScale,
        clientY: 100 + 36 * viewScale,
      });

      expect(findImages(editor)[0].attrs).toMatchObject({
        xOffsetPx: 40,
        yPx: 120,
      });
      await waitFor(() => {
        expect(slot.style.transform).toBe('translate3d(28px, 36px, 0)');
      });
      expect(Number(slot.dataset.imageXOffsetPx)).toBeCloseTo(40, 5);
      expect(Number(slot.dataset.imageTopPx)).toBeCloseTo(120, 5);

      dispatchPointer(window, 'pointerup', {
        pointerId,
        clientX: 100 + 24 * viewScale,
        clientY: 100 + 36 * viewScale,
      });
      await waitFor(() => {
        expect(findImages(editor)[0].attrs).toMatchObject({
          horizontalPlacement: 'custom',
          xOffsetPx: 68,
          yPx: 156,
        });
      });
      expect(onUpdate).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps a flow span on article flow for a click and pins it on drag', async () => {
    const onUpdate = vi.fn();
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Text before'),
        positionedImage({
          id: 'flow-span-photo',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 80,
          caption: 'Keep this caption',
          verticalAnchor: 'flow',
        }),
        textParagraph('Text after'),
      ],
    };
    const { container, editor } = await renderFlowEditor({ content, onUpdate });
    const slot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="flow-span-photo"]'
    )!;
    const before = findImages(editor)[0].attrs;
    onUpdate.mockClear();

    dispatchPointer(slot, 'pointerdown', {
      pointerId: 501,
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(window, 'pointerup', {
      pointerId: 501,
      clientX: 100,
      clientY: 100,
    });
    await waitFor(() => {
      expect(findImages(editor)[0].attrs).toMatchObject({
        verticalAnchor: 'flow',
        wrap: 'span-columns',
        spanCount: before.spanCount,
        widthPx: before.widthPx,
        heightPx: before.heightPx,
        caption: 'Keep this caption',
      });
    });
    expect(onUpdate).not.toHaveBeenCalled();

    dispatchPointer(slot, 'pointerdown', {
      pointerId: 502,
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(slot, 'pointermove', {
      pointerId: 502,
      clientX: 124,
      clientY: 136,
    });
    await waitFor(() => {
      expect(slot.style.transform).not.toBe('');
      expect(slot.dataset.verticalAnchor).toBe('flow');
      expect(findImages(editor)[0].attrs.verticalAnchor).toBe('flow');
    });

    dispatchPointer(window, 'pointerup', {
      pointerId: 502,
      clientX: 124,
      clientY: 136,
    });
    await waitFor(() => {
      expect(findImages(editor)[0].attrs).toMatchObject({
        verticalAnchor: 'page-position',
        horizontalPlacement: 'custom',
        wrap: 'span-columns',
        spanCount: before.spanCount,
        widthPx: before.widthPx,
        heightPx: before.heightPx,
        caption: 'Keep this caption',
      });
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('cancels a flow-to-page drag without persisting an anchor change', async () => {
    const onUpdate = vi.fn();
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Text before'),
        positionedImage({
          id: 'cancelled-flow-photo',
          spanStartColumn: 1,
          xOffsetPx: 18,
          yPx: 70,
          caption: '',
          verticalAnchor: 'flow',
        }),
      ],
    };
    const { container, editor } = await renderFlowEditor({ content, onUpdate });
    const slot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="cancelled-flow-photo"]'
    )!;
    onUpdate.mockClear();

    dispatchPointer(slot, 'pointerdown', {
      pointerId: 503,
      clientX: 120,
      clientY: 140,
    });
    dispatchPointer(slot, 'pointermove', {
      pointerId: 503,
      clientX: 160,
      clientY: 180,
    });
    await waitFor(() => {
      expect(slot.style.transform).not.toBe('');
      expect(slot.dataset.verticalAnchor).toBe('flow');
    });
    dispatchPointer(window, 'pointercancel', {
      pointerId: 503,
      clientX: 160,
      clientY: 180,
    });

    await waitFor(() => {
      expect(findImages(editor)[0].attrs.verticalAnchor).toBe('flow');
      expect(slot.dataset.verticalAnchor).toBe('flow');
    });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('translates every grouped slot with one visual drag transform', async () => {
    const onUpdate = vi.fn();
    const { container, editor } = await renderFlowEditor({
      onUpdate,
      content: {
        type: 'doc',
        content: [
          textParagraph('Grouped photo text '.repeat(20)),
          positionedImage({
            id: 'group-left',
            spanStartColumn: 1,
            xOffsetPx: 20,
            yPx: 90,
          }),
          positionedImage({
            id: 'group-right',
            spanStartColumn: 1,
            xOffsetPx: 20,
            yPx: 260,
          }),
        ],
      },
      imageGroups: [{
        id: 'photo-group',
        kind: 'row',
        childImageIds: ['group-left', 'group-right'],
        gapPx: 16,
        sharedWidth: false,
      }],
    });
    const firstSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="group-left"]'
    )!;
    const secondSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="group-right"]'
    )!;
    const before = findImages(editor).map((image) => ({
      id: image.attrs.id,
      xOffsetPx: image.attrs.xOffsetPx,
      yPx: image.attrs.yPx,
    }));
    onUpdate.mockClear();

    dispatchPointer(firstSlot, 'pointerdown', {
      pointerId: 504,
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(firstSlot, 'pointermove', {
      pointerId: 504,
      clientX: 128,
      clientY: 132,
    });
    await waitFor(() => {
      expect(firstSlot.style.transform).not.toBe('');
      expect(secondSlot.style.transform).toBe(firstSlot.style.transform);
    });
    expect(findImages(editor).map((image) => ({
      id: image.attrs.id,
      xOffsetPx: image.attrs.xOffsetPx,
      yPx: image.attrs.yPx,
    }))).toEqual(before);

    dispatchPointer(window, 'pointerup', {
      pointerId: 504,
      clientX: 128,
      clientY: 132,
    });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(firstSlot.style.transform).toBe('');
      expect(secondSlot.style.transform).toBe('');
    });
  });

  it('cancels the visual drag preview on Escape without a commit', async () => {
    const onUpdate = vi.fn();
    const { container, editor } = await renderFlowEditor({
      onUpdate,
      content: {
        type: 'doc',
        content: [positionedImage({
          id: 'escape-photo',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 80,
          verticalAnchor: 'flow',
        })],
      },
    });
    const slot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="escape-photo"]'
    )!;
    dispatchPointer(slot, 'pointerdown', {
      pointerId: 505,
      clientX: 100,
      clientY: 100,
    });
    onUpdate.mockClear();
    dispatchPointer(slot, 'pointermove', {
      pointerId: 505,
      clientX: 124,
      clientY: 132,
    });
    await waitFor(() => expect(slot.style.transform).not.toBe(''));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(slot.style.transform).toBe('');
      expect(editor.getJSON().content?.[0]?.attrs?.verticalAnchor).toBe('flow');
    });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('reselects independent images and commits a stale position by stable ID', async () => {
    const onUpdate = vi.fn();
    const { container, editor } = await renderFlowEditor({ onUpdate });
    const leftSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="photo-left"]'
    )!;
    const rightSlot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="photo-right"]'
    )!;

    fireEvent.click(rightSlot);
    await waitFor(() => {
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
        'photo-right'
      );
    });
    fireEvent.click(leftSlot);
    await waitFor(() => {
      expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
        'photo-left'
      );
    });
    onUpdate.mockClear();

    expect(commitStructuredDocumentImagePosition(
      editor,
      0,
      'photo-right',
      74,
      410
    )).toBe(true);
    const [leftImage, rightImage] = findImages(editor);
    expect(leftImage.attrs).toMatchObject({
      id: 'photo-left',
      xOffsetPx: 20,
      yPx: 90,
    });
    expect(rightImage.attrs).toMatchObject({
      id: 'photo-right',
      horizontalPlacement: 'custom',
      coordinateSpace: 'page',
      xOffsetPx: 74,
      yPx: 410,
    });
    expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
      'photo-right'
    );
    expect(onUpdate).toHaveBeenCalledTimes(1);

    fireEvent.click(leftSlot);
    await waitFor(() => {
      expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
        'photo-left'
      );
    });
  });

  it('commits a structured resize by stable ID when its position is stale', async () => {
    const onUpdate = vi.fn();
    const { editor } = await renderFlowEditor({ onUpdate });
    const before = findImages(editor);
    onUpdate.mockClear();

    expect(commitStructuredDocumentImageSize(
      editor,
      0,
      'photo-right',
      210,
      140,
      54
    )).toBe(true);
    const [leftImage, rightImage] = findImages(editor);
    expect(leftImage.attrs).toEqual(before[0].attrs);
    expect(rightImage.attrs).toMatchObject({
      id: 'photo-right',
      widthPx: 210,
      heightPx: 140,
      xOffsetPx: 54,
    });
    expect((editor.state.selection as NodeSelection).node.attrs.id).toBe(
      'photo-right'
    );
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('uses vertical spacing for drag bounds without a preview-to-commit jump', async () => {
    const onUpdate = vi.fn();
    const content: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Text before'),
        positionedImage({
          id: 'spaced-photo',
          spanStartColumn: 1,
          xOffsetPx: 40,
          yPx: 30,
          caption: '',
        }),
        textParagraph('Text after'),
      ],
    };
    const { container, editor } = await renderFlowEditor({
      content,
      viewScale: 2,
      onUpdate,
    });
    const slot = container.querySelector<HTMLElement>(
      '[data-layout-role="occupied-columns"][data-image-id="spaced-photo"]'
    )!;
    onUpdate.mockClear();

    dispatchPointer(slot, 'pointerdown', {
      pointerId: 87,
      clientX: 100,
      clientY: 200,
    });
    dispatchPointer(slot, 'pointermove', {
      pointerId: 87,
      clientX: 100,
      clientY: -200,
    });
    await waitFor(() => {
      expect(slot.style.transform).toBe('translate3d(4px, -20px, 0)');
    });
    expect(Number(slot.dataset.imageTopPx)).toBe(30);
    expect(findImages(editor)[0].attrs?.yPx).toBe(30);

    dispatchPointer(window, 'pointerup', {
      pointerId: 87,
      clientX: 100,
      clientY: -200,
    });
    await waitFor(() => {
      expect(findImages(editor)[0].attrs?.yPx).toBe(10);
      expect(Number(slot.dataset.imageTopPx)).toBe(10);
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('preserves initially overlapping positioned image rectangles', async () => {
    const overlapContent: JSONContent = {
      type: 'doc',
      content: [
        textParagraph('Text before'),
        positionedImage({
          id: 'overlap-a',
          spanStartColumn: 1,
          xOffsetPx: 20,
          yPx: 140,
          caption: '',
        }),
        positionedImage({
          id: 'overlap-b',
          spanStartColumn: 1,
          xOffsetPx: 20,
          yPx: 140,
          caption: '',
        }),
        textParagraph('Text after'),
      ],
    };
    const { editor } = await renderFlowEditor({
      content: overlapContent,
    });
    const committedBeforeLayout = findImages(editor).map((image) => ({
      id: image.attrs?.id,
      xOffsetPx: image.attrs?.xOffsetPx,
      yPx: image.attrs?.yPx,
    }));
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640
    )!;

    expect(model.collisionRectangles).toHaveLength(2);
    expect(rectanglesOverlap(
      model.collisionRectangles[0],
      model.collisionRectangles[1]
    )).toBe(true);
    model.images.forEach((image) => {
      expect(image.imageLeftPx).toBe(image.authoredFrame.leftPx);
      expect(image.imageTopPx).toBe(image.authoredFrame.topPx);
      expect(image.renderedImageWidthPx).toBe(image.authoredFrame.widthPx);
      expect(image.renderedImageHeightPx).toBe(image.authoredFrame.heightPx);
    });
    expect(findImages(editor).map((image) => ({
      id: image.attrs?.id,
      xOffsetPx: image.attrs?.xOffsetPx,
      yPx: image.attrs?.yPx,
    }))).toEqual(committedBeforeLayout);
  });

  it('keeps page-position coordinates anchored when the body origin gains a title offset', async () => {
    const { editor } = await renderFlowEditor({
      content: {
        type: 'doc',
        content: [positionedImage({
          id: 'page-origin-photo',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 240,
          caption: '',
          coordinateSpace: 'page',
        })],
      },
    });
    const withoutTitle = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640
    )!;
    const withTitle = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640,
      {},
      {},
      [],
      58
    )!;
    const base = withoutTitle.images[0];
    const shiftedBody = withTitle.images[0];

    expect(shiftedBody.attributes.yPx).toBe(240);
    expect(shiftedBody.imageTopPx).toBe(base.imageTopPx - 58);
    expect(shiftedBody.imageTopPx + 58).toBe(base.imageTopPx);
  });

  it('reports overflow when an initial overlap cannot fit its span bounds', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        positionedImage({
          id: 'blocked-a',
          spanStartColumn: 1,
          xOffsetPx: 0,
          yPx: 10,
          caption: '',
        }),
        positionedImage({
          id: 'blocked-b',
          spanStartColumn: 1,
          xOffsetPx: 0,
          yPx: 10,
          caption: '',
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      200,
      100
    )!;

    expect(model.textBands.every((band) => band.html === '')).toBe(true);
    expect(rectanglesOverlap(
      model.collisionRectangles[0],
      model.collisionRectangles[1]
    )).toBe(true);
    expect(model.overflowing).toBe(true);
    expect(model.unresolvedCollisionIds).toEqual([
      'blocked-a',
      'blocked-b',
    ]);
  });

  it('keeps existing positioned frames stable when other photos are added', async () => {
    const firstContent = {
      type: 'doc',
      content: [positionedImage({
        id: 'photo-a',
        spanStartColumn: 1,
        xOffsetPx: 24,
        yPx: 96,
        caption: '',
      })],
    } satisfies JSONContent;
    const allContent = {
      type: 'doc',
      content: [
        positionedImage({
          id: 'photo-a',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 96,
          caption: '',
        }),
        positionedImage({
          id: 'photo-b',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 96,
          caption: '',
        }),
        positionedImage({
          id: 'photo-c',
          spanStartColumn: 2,
          xOffsetPx: 18,
          yPx: 360,
          caption: '',
        }),
      ],
    } satisfies JSONContent;
    const first = await renderFlowEditor({ content: firstContent });
    const all = await renderFlowEditor({ content: allContent });
    const firstModel = buildMultiDocumentSpanLayoutModel(
      first.editor,
      3,
      24,
      720,
      640
    )!;
    const allModel = buildMultiDocumentSpanLayoutModel(
      all.editor,
      3,
      24,
      720,
      640
    )!;
    const firstPhoto = firstModel.images.find(
      (image) => image.imageId === 'photo-a'
    )!;
    const existingPhoto = allModel.images.find(
      (image) => image.imageId === 'photo-a'
    )!;
    expect(existingPhoto).toMatchObject({
      imageLeftPx: firstPhoto.imageLeftPx,
      imageTopPx: firstPhoto.imageTopPx,
      renderedImageWidthPx: firstPhoto.renderedImageWidthPx,
      renderedImageHeightPx: firstPhoto.renderedImageHeightPx,
      authoredFrame: firstPhoto.authoredFrame,
    });
    expect(allModel.images.map((image) => image.imageId)).toEqual([
      'photo-a',
      'photo-b',
      'photo-c',
    ]);
  });

  it('keeps positioned frames independent of document traversal order', async () => {
    const makeContent = (ids: Array<'photo-a' | 'photo-b'>) => ({
      type: 'doc',
      content: ids.map((id) => positionedImage({
        id,
        spanStartColumn: id === 'photo-a' ? 1 : 2,
        xOffsetPx: id === 'photo-a' ? 24 : 18,
        yPx: id === 'photo-a' ? 96 : 300,
        caption: '',
      })),
    } satisfies JSONContent);
    const forward = await renderFlowEditor({
      content: makeContent(['photo-a', 'photo-b']),
    });
    const reverse = await renderFlowEditor({
      content: makeContent(['photo-b', 'photo-a']),
    });
    const getFrames = (editor: Editor) => {
      const model = buildMultiDocumentSpanLayoutModel(
        editor,
        3,
        24,
        720,
        640
      )!;
      return new Map(model.images.map((image) => [image.imageId, {
        leftPx: image.imageLeftPx,
        topPx: image.imageTopPx,
        widthPx: image.renderedImageWidthPx,
        heightPx: image.renderedImageHeightPx,
      }]));
    };
    expect(getFrames(forward.editor)).toEqual(getFrames(reverse.editor));
  });

  it('resolves a flow image around positioned obstacles without moving them', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        positionedImage({
          id: 'positioned-photo',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 12,
          caption: '',
        }),
        positionedImage({
          id: 'flow-photo',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 0,
          caption: '',
          verticalAnchor: 'flow',
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640
    )!;
    const positioned = model.images.find(
      (image) => image.imageId === 'positioned-photo'
    )!;
    const flow = model.images.find(
      (image) => image.imageId === 'flow-photo'
    )!;
    expect(positioned.imageLeftPx).toBe(positioned.authoredFrame.leftPx);
    expect(positioned.imageTopPx).toBe(positioned.authoredFrame.topPx);
    expect(rectanglesOverlap(
      model.collisionRectangles.find(
        (rectangle) => rectangle.imageId === 'positioned-photo'
      )!,
      model.collisionRectangles.find(
        (rectangle) => rectangle.imageId === 'flow-photo'
      )!
    )).toBe(false);
    expect(
      flow.imageLeftPx !== flow.authoredFrame.leftPx
      || flow.imageTopPx !== flow.authoredFrame.topPx
    ).toBe(true);
  });

  it('keeps an authored row group stable when an unrelated photo is added', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        positionedImage({
          id: 'group-left',
          spanStartColumn: 1,
          xOffsetPx: 24,
          yPx: 120,
          caption: '',
        }),
        positionedImage({
          id: 'group-right',
          spanStartColumn: 1,
          xOffsetPx: 210,
          yPx: 120,
          caption: '',
        }),
        positionedImage({
          id: 'unrelated-photo',
          spanStartColumn: 2,
          xOffsetPx: 30,
          yPx: 400,
          caption: '',
        }),
      ],
    };
    const { editor } = await renderFlowEditor({ content });
    const model = buildMultiDocumentSpanLayoutModel(
      editor,
      3,
      24,
      720,
      640,
      {},
      {},
      [{
        id: 'photo-group',
        kind: 'row',
        childImageIds: ['group-left', 'group-right'],
        gapPx: 16,
        sharedWidth: false,
      }]
    )!;
    expect(model.imageGroups).toHaveLength(1);
    model.images
      .filter((image) => image.imageId.startsWith('group-'))
      .forEach((image) => {
        expect(image.imageLeftPx).toBe(image.authoredFrame.leftPx);
        expect(image.imageTopPx).toBe(image.authoredFrame.topPx);
      });
    expect(model.images.find(
      (image) => image.imageId === 'unrelated-photo'
    )?.groupId).toBeUndefined();
  });
});
