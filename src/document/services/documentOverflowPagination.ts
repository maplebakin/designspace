import type { Editor } from '@tiptap/core';
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model';

export const isPageAnchoredImage = (node: ProseMirrorNode) => (
  node.type.name === 'documentFlowImage'
  && node.attrs.wrap === 'span-columns'
  && node.attrs.verticalAnchor === 'page-position'
);

const hasInlineAtom = (node: ProseMirrorNode) => {
  let found = false;
  node.descendants((child) => {
    if (child.isLeaf && !child.isText) found = true;
    return !found;
  });
  return found;
};

/** Find a cut using the rendered lines, not a guessed character limit. */
export const findNativeDocumentOverflow = (editor: Editor): number | null => {
  const view = editor.view;
  const bounds = view.dom.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const rectOverflows = (rect: DOMRect) => (
    rect.width > 0 && rect.height > 0 && (
      rect.left >= bounds.right - 1
      || rect.right <= bounds.left + 1
      || rect.top >= bounds.bottom - 1
      || rect.bottom > bounds.bottom + 2
    )
  );
  const range = view.dom.ownerDocument.createRange();
  let cut: number | null = null;
  view.state.doc.forEach((node, position) => {
    if (cut !== null) return;
    const element = view.nodeDOM(position);
    if (!(element instanceof HTMLElement)) return;
    const rects = Array.from(element.getClientRects());
    if (!rects.some(rectOverflows)) return;
    const maySplit = node.isTextblock
      && node.type.name === 'paragraph'
      && node.content.size > 1
      && !node.attrs.documentKeepLinesTogether
      && !node.attrs.documentKeepWithNext
      && node.attrs.documentStyleId !== 'subsection-heading'
      && !hasInlineAtom(node);
    if (!maySplit || rects.every(rectOverflows)) {
      cut = position;
      return;
    }
    const start = view.domAtPos(position + 1, 1);
    const fits = (offset: number) => {
      const end = view.domAtPos(position + 1 + offset, -1);
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return !Array.from(range.getClientRects()).some(rectOverflows);
    };
    let low = 1;
    let high = node.content.size;
    let best = 0;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      if (fits(middle)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    // A box can extend past the page even when all its text fits (e.g. the
    // paragraph's spacing). Never produce an empty continuation for that.
    if (best >= node.content.size) return;
    const text = node.textContent;
    // Avoid cutting a word that wraps normally, unless the word itself is
    // longer than a full page; in that case keep the furthest fitting glyph.
    let wordBoundary = best;
    while (
      wordBoundary > 0 && !/\s/.test(text[wordBoundary - 1] ?? '')
      && !/\s/.test(text[wordBoundary] ?? '')
    ) wordBoundary -= 1;
    if (wordBoundary > 0) best = wordBoundary;
    const left = text.charCodeAt(best - 1);
    if (left >= 0xd800 && left <= 0xdbff) best -= 1;
    cut = best ? position + 1 + best : position;
  });
  return cut;
};

export const splitDocumentOverflow = (
  doc: ProseMirrorNode,
  cut: number,
  allowEmptySource = false,
) => {
  // Ruled worksheet regions belong to individually designed printable pages.
  // They are not running body text and must not migrate during pagination.
  let containsWritingArea = false;
  doc.descendants((node) => {
    if (node.attrs.documentWritingRows > 0) containsWritingArea = true;
    return !containsWritingArea;
  });
  if (containsWritingArea) return null;
  const before: ProseMirrorNode[] = [];
  const after: ProseMirrorNode[] = [];
  // Map an existing caret into a content position in the continuation while
  // ignoring pinned images that were deliberately left on the source page.
  const movedRanges: Array<{ from: number; to: number; offset: number }> = [];
  let afterSize = 0;
  let invalid = false;
  let hasSourceBody = false;
  const addMoved = (node: ProseMirrorNode, originalFrom: number, originalTo: number, nodeStart: number) => {
    const first = after.length === 0;
    // The page boundary fulfills an explicit break at the head of the story.
    const next = first && (
      node.attrs.documentColumnBreakBefore || node.attrs.documentRegionBreakBefore
    ) ? node.type.create({
        ...node.attrs,
        documentColumnBreakBefore: false,
        documentRegionBreakBefore: false,
      }, node.content, node.marks) : node;
    movedRanges.push({ from: originalFrom, to: originalTo, offset: afterSize + nodeStart - originalFrom });
    after.push(next);
    afterSize += next.nodeSize;
  };
  doc.forEach((node, position) => {
    const end = position + node.nodeSize;
    if (isPageAnchoredImage(node)) {
      before.push(node);
      return;
    }
    if (end <= cut) {
      before.push(node);
      hasSourceBody ||= !node.isTextblock || Boolean(node.content.size);
      return;
    }
    if (cut <= position || (node.isTextblock && cut === position + 1)) {
      addMoved(node, position, end, 0);
      return;
    }
    if (node.isTextblock && cut === end - 1) {
      before.push(node);
      hasSourceBody ||= Boolean(node.content.size);
      return;
    }
    if (!node.isTextblock) {
      invalid = true;
      return;
    }
    const offset = cut - position - 1;
    before.push(node.cut(0, offset));
    hasSourceBody = true;
    addMoved(node.cut(offset), cut, end, 1);
  });
  if (
    invalid
    || (!hasSourceBody && !before.some(isPageAnchoredImage) && !allowEmptySource)
    || !after.some((node) => !node.isTextblock || node.content.size > 0)
  ) return null;
  const beforeDoc = doc.type.createAndFill(doc.attrs, Fragment.fromArray(before));
  const afterDoc = doc.type.createAndFill(doc.attrs, Fragment.fromArray(after));
  if (!beforeDoc?.type.validContent(beforeDoc.content) || !afterDoc?.type.validContent(afterDoc.content)) return null;
  return {
    before: beforeDoc,
    after: afterDoc,
    continuationPosition: (position: number) => {
      const range = movedRanges.find(({ from, to }) => from <= position && position < to);
      return range ? position + range.offset : null;
    },
  };
};
