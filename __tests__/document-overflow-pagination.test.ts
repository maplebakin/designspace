import { Schema } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { splitDocumentOverflow } from '../src/document/services/documentOverflowPagination';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'text*',
      attrs: {
        documentColumnBreakBefore: { default: false },
        documentWritingRows: { default: null },
      },
    },
    documentFlowImage: {
      group: 'block',
      attrs: { wrap: {}, verticalAnchor: {} },
    },
    text: {},
  },
  marks: { strong: {} },
});

const paragraph = (text: string, attrs?: Record<string, unknown>) => (
  schema.nodes.paragraph.create(attrs, text ? schema.text(text, [schema.marks.strong.create()]) : [])
);
const photo = schema.nodes.documentFlowImage.create({
  wrap: 'span-columns', verticalAnchor: 'page-position',
});

describe('continuation page split', () => {
  it('preserves text, marks and pinned images while remapping the caret', () => {
    const first = paragraph('start here');
    const last = paragraph('tail');
    const doc = schema.nodes.doc.create(null, [first, photo, last]);
    const split = splitDocumentOverflow(doc, 1 + 'start '.length)!;
    expect(split.before.textContent + split.after.textContent).toBe(doc.textContent);
    expect(split.before.lastChild).toBe(photo);
    expect(split.after.firstChild?.firstChild?.marks[0].type.name).toBe('strong');
    expect(split.continuationPosition(2)).toBeNull();
    expect(split.continuationPosition(doc.content.size - 1)).toBe(split.after.content.size - 1);
  });

  it('fulfills a leading column break without creating an empty continuation', () => {
    const first = paragraph('start');
    const second = paragraph('next', { documentColumnBreakBefore: true });
    const doc = schema.nodes.doc.create(null, [first, second]);
    expect(splitDocumentOverflow(doc, first.nodeSize)?.after.firstChild?.attrs.documentColumnBreakBefore)
      .toBe(false);
    expect(splitDocumentOverflow(doc, doc.content.size)).toBeNull();
    expect(splitDocumentOverflow(doc, 0)).toBeNull();
  });

  it('leaves a designed worksheet on its authored page', () => {
    const first = paragraph('prompt');
    const writingArea = paragraph('answer', { documentWritingRows: 14 });
    const doc = schema.nodes.doc.create(null, [first, writingArea]);
    expect(splitDocumentOverflow(doc, first.nodeSize)).toBeNull();
  });

  it('lets text leave an image-only page but never moves the pinned image', () => {
    const doc = schema.nodes.doc.create(null, [photo, paragraph('words')]);
    const split = splitDocumentOverflow(doc, photo.nodeSize)!;
    expect(split.before.childCount).toBe(1);
    expect(split.before.firstChild).toBe(photo);
    expect(split.after.textContent).toBe('words');
  });
});
