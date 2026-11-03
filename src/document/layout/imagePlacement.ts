import {
  pagePoint,
  pagePointToBodyPoint,
  type PageRectangle,
} from './coordinateSpaces';

/** Preserve a page frame when changing an overlay to a column-spanning node. */
export const getDocumentImageSpanPlacement = ({
  frame,
  bodyBounds,
  columnCount,
  columnGapPx,
  spanCount,
}: {
  frame: PageRectangle;
  bodyBounds: PageRectangle;
  columnCount: 1 | 2 | 3;
  columnGapPx: number;
  spanCount: 2 | 3;
}) => {
  const point = pagePointToBodyPoint(
    pagePoint(frame.leftPx, frame.topPx),
    bodyBounds,
  );
  const columns = Math.min(columnCount, spanCount);
  const columnWidth = (bodyBounds.widthPx - columnGapPx * (columnCount - 1))
    / columnCount;
  const spanWidth = columnWidth * columns + columnGapPx * (columns - 1);
  const maximumOffset = Math.max(0, spanWidth - frame.widthPx);
  const candidates = Array.from({ length: columnCount - columns + 1 }, (_, index) => {
    const left = index * (columnWidth + columnGapPx);
    const offset = Math.max(0, Math.min(maximumOffset, point.xPx - left));
    return {
      spanStartColumn: (index + 1) as 1 | 2,
      xOffsetPx: offset,
      distance: Math.abs(left + offset - point.xPx),
    };
  });
  const closest = candidates.reduce((best, candidate) => (
    candidate.distance < best.distance ? candidate : best
  ));
  return {
    spanStartColumn: closest.spanStartColumn,
    xOffsetPx: closest.xOffsetPx,
    yPx: Math.max(0, point.yPx),
    horizontalPlacement: 'custom' as const,
  };
};
