import { describe, expect, it } from 'vitest';
import { pageRectangle } from '../src/document/layout/coordinateSpaces';
import { getDocumentImageSpanPlacement } from '../src/document/layout/imagePlacement';

describe('overlay to spanning picture placement', () => {
  const place = (left: number, width: number, spanCount: 2 | 3 = 2) => (
    getDocumentImageSpanPlacement({
      frame: pageRectangle(left, 600, width, 180),
      bodyBounds: pageRectangle(60, 50, 700, 900),
      columnCount: 3,
      columnGapPx: 20,
      spanCount,
    })
  );

  it('retains the right-hand span and its custom offset', () => {
    expect(place(330, 400)).toEqual({
      spanStartColumn: 2,
      xOffsetPx: 30,
      yPx: 550,
      horizontalPlacement: 'custom',
    });
  });

  it('retains a left-hand frame when changing to a wider span', () => {
    expect(place(90, 300, 3)).toMatchObject({
      spanStartColumn: 1,
      xOffsetPx: 30,
    });
  });

  it('clamps only when the frame cannot fit inside the chosen span', () => {
    expect(place(720, 400)).toMatchObject({
      spanStartColumn: 2,
      xOffsetPx: 60,
    });
    expect(place(10, 400)).toMatchObject({
      spanStartColumn: 1,
      xOffsetPx: 0,
    });
  });
});
