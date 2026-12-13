import type {
  ReviewImageRegionAnchor,
  ReviewImageSubRegion,
  ReviewPixelRect,
  ReviewShape,
} from 'shared/types';

import {
  clamp01,
  denormalizeRect,
  fragmentSelectorForPixelRect,
  normalizeRect,
} from './imageAnnotationExport';

export const REGION_RESIZE_HANDLES = [
  { id: 'nw', left: true, top: true, cursor: 'nwse-resize' },
  { id: 'ne', left: false, top: true, cursor: 'nesw-resize' },
  { id: 'sw', left: true, top: false, cursor: 'nesw-resize' },
  { id: 'se', left: false, top: false, cursor: 'nwse-resize' },
] as const;

export type RegionResizeHandle = (typeof REGION_RESIZE_HANDLES)[number];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resizeAxis(
  start: number,
  length: number,
  delta: number,
  limit: number,
  leading: boolean
): [start: number, length: number] {
  const end = start + length;
  if (leading) {
    const next = clamp(start + delta, 0, Math.max(0, end - 1));
    return [next, end - next];
  }
  return [start, clamp(end + delta, Math.min(start + 1, limit), limit) - start];
}

function transformedBounds(
  box: ReviewPixelRect,
  width: number,
  height: number,
  dx: number,
  dy: number,
  handle: RegionResizeHandle | null
): ReviewPixelRect {
  if (!handle) {
    return {
      ...box,
      x: clamp(box.x + dx, 0, width - box.w),
      y: clamp(box.y + dy, 0, height - box.h),
    };
  }
  const [x, w] = resizeAxis(box.x, box.w, dx, width, handle.left);
  const [y, h] = resizeAxis(box.y, box.h, dy, height, handle.top);
  return { x, y, w, h };
}

export function transformRegionGeometry(
  anchor: ReviewImageRegionAnchor,
  dx: number,
  dy: number,
  handle: RegionResizeHandle | null
): ReviewImageSubRegion | null {
  const {
    natural_width: width,
    natural_height: height,
    bbox_px: before,
  } = anchor;
  const shiftX = Math.round(dx);
  const shiftY = Math.round(dy);
  if (!shiftX && !shiftY) return null;
  const bboxPx = transformedBounds(before, width, height, shiftX, shiftY, handle);
  if (
    bboxPx.x === before.x &&
    bboxPx.y === before.y &&
    bboxPx.w === before.w &&
    bboxPx.h === before.h
  ) {
    return null;
  }

  const bboxNorm = normalizeRect(bboxPx, width, height);
  const origin = anchor.bbox_norm;
  const points = anchor.points_norm?.map(([x, y]): [number, number] => {
    const u = origin.w > 0 ? (x - origin.x) / origin.w : 0.5;
    const v = origin.h > 0 ? (y - origin.y) / origin.h : 0.5;
    return [
      clamp01(bboxNorm.x + clamp01(u) * bboxNorm.w),
      clamp01(bboxNorm.y + clamp01(v) * bboxNorm.h),
    ];
  });
  return {
    shape: anchor.shape,
    bbox_px: bboxPx,
    bbox_norm: bboxNorm,
    points_norm: points ?? null,
    fragment: fragmentSelectorForPixelRect(bboxPx),
  };
}

export function convertRegionShape(
  anchor: ReviewImageRegionAnchor,
  shape: ReviewShape
): ReviewImageSubRegion {
  const width = anchor.natural_width;
  const height = anchor.natural_height;
  const rect = anchor.bbox_norm;
  // A line can have zero width or height. Keep a visible box when it is
  // converted to an area or an outline.
  const w = Math.max(rect.w, 1 / width);
  const h = Math.max(rect.h, 1 / height);
  const x = Math.min(rect.x, 1 - w);
  const y = Math.min(rect.y, 1 - h);
  const right = clamp01(x + w);
  const bottom = clamp01(y + h);
  const bboxNorm = { x, y, w: right - x, h: bottom - y };
  const bboxPx = denormalizeRect(bboxNorm, width, height);
  let points: Array<[number, number]> | null = null;
  if (shape === 'arrow') {
    points = [
      [x, y],
      [right, bottom],
    ];
  } else if (shape === 'freehand') {
    points = anchor.points_norm?.length
      ? anchor.points_norm
      : [
          [x, y],
          [right, y],
          [right, bottom],
          [x, bottom],
          [x, y],
        ];
  }
  return {
    shape,
    bbox_px: bboxPx,
    bbox_norm: bboxNorm,
    points_norm: points,
    fragment: fragmentSelectorForPixelRect(bboxPx),
  };
}
