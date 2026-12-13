import type {
  ReviewImageRegionAnchor,
  ReviewImageSubRegion,
  ReviewNormRect,
  ReviewPixelRect,
  ReviewShape,
} from 'shared/types';

/**
 * Mirror of `MAX_FREEHAND_POINTS` in
 * `crates/conversations/src/operations_desk/review/limits.rs` — the Rust
 * constant is the single source of truth for the backend hard limit; the
 * frontend simplifies freehand strokes below the same cap before submit.
 */
export const MAX_FREEHAND_POINTS = 256;

/**
 * Geometry of one freshly drawn annotation shape before it becomes a
 * persisted `ReviewImageRegionAnchor`. Coordinates are kept both normalized
 * (`0..1`, W3C `FragmentSelector` semantics) and in EXIF-corrected natural
 * image pixels.
 */
export interface ImageRegionDraft {
  shape: ReviewShape;
  naturalWidth: number;
  naturalHeight: number;
  bboxPx: ReviewPixelRect;
  bboxNorm: ReviewNormRect;
  /** Arrow: `[start, end]`; freehand: simplified stroke points; rect/ellipse: null. */
  pointsNorm: Array<[number, number]> | null;
}

/** Minimal shape geometry needed to paint one numbered marker overlay. */
export interface ExportShape {
  shape: ReviewShape;
  bboxNorm: ReviewNormRect;
  pointsNorm?: Array<[number, number]> | null;
  markerIndex: number;
}

export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Converts natural-image pixels into normalized `0..1` coordinates. */
export function normalizePoint(
  xPx: number,
  yPx: number,
  naturalWidth: number,
  naturalHeight: number
): [number, number] {
  return [
    clamp01(naturalWidth > 0 ? xPx / naturalWidth : 0),
    clamp01(naturalHeight > 0 ? yPx / naturalHeight : 0),
  ];
}

/** Converts normalized `0..1` coordinates back into natural-image pixels. */
export function denormalizePoint(
  xNorm: number,
  yNorm: number,
  naturalWidth: number,
  naturalHeight: number
): [number, number] {
  return [xNorm * naturalWidth, yNorm * naturalHeight];
}

export function normalizeRect(
  rectPx: ReviewPixelRect,
  naturalWidth: number,
  naturalHeight: number
): ReviewNormRect {
  const [x, y] = normalizePoint(rectPx.x, rectPx.y, naturalWidth, naturalHeight);
  return {
    x,
    y,
    w: clamp01(naturalWidth > 0 ? rectPx.w / naturalWidth : 0),
    h: clamp01(naturalHeight > 0 ? rectPx.h / naturalHeight : 0),
  };
}

/**
 * Converts a normalized rect into integer natural pixels, clamped so the
 * rect stays inside the image bounds (W3C `xywh=pixel:` requires pixels).
 */
export function denormalizeRect(
  rectNorm: ReviewNormRect,
  naturalWidth: number,
  naturalHeight: number
): ReviewPixelRect {
  const x = Math.round(clamp01(rectNorm.x) * naturalWidth);
  const y = Math.round(clamp01(rectNorm.y) * naturalHeight);
  const w = Math.round(clamp01(rectNorm.w) * naturalWidth);
  const h = Math.round(clamp01(rectNorm.h) * naturalHeight);
  return {
    x: Math.min(x, naturalWidth),
    y: Math.min(y, naturalHeight),
    w: Math.min(w, Math.max(0, naturalWidth - x)),
    h: Math.min(h, Math.max(0, naturalHeight - y)),
  };
}

/** W3C Web Annotation `FragmentSelector` string in pixel space. */
export function fragmentSelectorForPixelRect(rect: ReviewPixelRect): string {
  return `xywh=pixel:${rect.x},${rect.y},${rect.w},${rect.h}`;
}

/** Bounding box of normalized points, clamped to the `0..1` unit square. */
export function bboxFromNormPoints(
  points: ReadonlyArray<readonly [number, number]>
): ReviewNormRect {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const [px, py] of points) {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  const x = clamp01(minX);
  const y = clamp01(minY);
  return {
    x,
    y,
    w: clamp01(maxX) - x,
    h: clamp01(maxY) - y,
  };
}

function perpendicularDistance(
  point: readonly [number, number],
  lineStart: readonly [number, number],
  lineEnd: readonly [number, number]
): number {
  const dx = lineEnd[0] - lineStart[0];
  const dy = lineEnd[1] - lineStart[1];
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) {
    return Math.hypot(point[0] - lineStart[0], point[1] - lineStart[1]);
  }
  const numerator = Math.abs(
    dy * point[0] - dx * point[1] + lineEnd[0] * lineStart[1] -
      lineEnd[1] * lineStart[0]
  );
  return numerator / Math.sqrt(lengthSq);
}

/** Ramer–Douglas–Peucker polyline simplification (endpoints preserved). */
export function simplifyRdp(
  points: ReadonlyArray<readonly [number, number]>,
  tolerance: number
): Array<[number, number]> {
  if (points.length <= 2 || tolerance <= 0) {
    return points.map(([px, py]) => [px, py]);
  }
  const start = points[0];
  const end = points[points.length - 1];
  let maxDistance = 0;
  let maxIndex = 0;
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = perpendicularDistance(points[index], start, end);
    if (distance > maxDistance) {
      maxDistance = distance;
      maxIndex = index;
    }
  }
  if (maxDistance <= tolerance) {
    return [
      [start[0], start[1]],
      [end[0], end[1]],
    ];
  }
  const left = simplifyRdp(points.slice(0, maxIndex + 1), tolerance);
  const right = simplifyRdp(points.slice(maxIndex), tolerance);
  return [...left.slice(0, -1), ...right];
}

/**
 * Drops consecutive points closer together than `minDistance` so slow
 * pointer drags do not flood the stroke with redundant samples.
 */
export function dedupeClosePoints(
  points: ReadonlyArray<readonly [number, number]>,
  minDistance: number
): Array<[number, number]> {
  if (points.length === 0) return [];
  const output: Array<[number, number]> = [
    [points[0][0], points[0][1]],
  ];
  for (let index = 1; index < points.length; index += 1) {
    const previous = output[output.length - 1];
    const [px, py] = points[index];
    const isLast = index === points.length - 1;
    if (Math.hypot(px - previous[0], py - previous[1]) >= minDistance || isLast) {
      output.push([px, py]);
    }
  }
  return output;
}

function strideSample(
  points: ReadonlyArray<readonly [number, number]>,
  maxPoints: number
): Array<[number, number]> {
  if (points.length <= maxPoints) {
    return points.map(([px, py]) => [px, py]);
  }
  const output: Array<[number, number]> = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let index = 0; index < maxPoints; index += 1) {
    const sourceIndex = Math.round(index * step);
    const [px, py] = points[Math.min(sourceIndex, points.length - 1)];
    output.push([px, py]);
  }
  return output;
}

/**
 * Simplifies a normalized freehand stroke so it never exceeds the backend
 * `MAX_FREEHAND_POINTS` hard cap. Shape-preserving RDP passes run with a
 * growing tolerance; a final uniform stride sample enforces the cap while
 * keeping both endpoints.
 */
export function simplifyFreehandPoints(
  points: ReadonlyArray<readonly [number, number]>,
  maxPoints: number = MAX_FREEHAND_POINTS
): Array<[number, number]> {
  if (maxPoints < 2) {
    throw new Error('simplifyFreehandPoints requires maxPoints >= 2');
  }
  if (points.length <= maxPoints) {
    return points.map(([px, py]) => [px, py]);
  }
  let simplified: Array<[number, number]> = points.map(([px, py]) => [px, py]);
  let tolerance = 0.002;
  for (let pass = 0; pass < 12 && simplified.length > maxPoints; pass += 1) {
    simplified = simplifyRdp(points, tolerance);
    tolerance *= 2;
  }
  if (simplified.length > maxPoints) {
    simplified = strideSample(simplified, maxPoints);
  }
  return simplified;
}

function normalizeCornerRect(
  startPx: readonly [number, number],
  endPx: readonly [number, number],
  naturalWidth: number,
  naturalHeight: number
): ReviewPixelRect {
  const x1 = Math.min(startPx[0], endPx[0]);
  const y1 = Math.min(startPx[1], endPx[1]);
  const x2 = Math.max(startPx[0], endPx[0]);
  const y2 = Math.max(startPx[1], endPx[1]);
  const x = Math.round(Math.min(Math.max(0, x1), naturalWidth));
  const y = Math.round(Math.min(Math.max(0, y1), naturalHeight));
  const right = Math.round(Math.min(Math.max(0, x2), naturalWidth));
  const bottom = Math.round(Math.min(Math.max(0, y2), naturalHeight));
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
}

function finalizeDraft(
  shape: ReviewShape,
  bboxPx: ReviewPixelRect,
  naturalWidth: number,
  naturalHeight: number,
  pointsNorm: Array<[number, number]> | null
): ImageRegionDraft {
  return {
    shape,
    naturalWidth,
    naturalHeight,
    bboxPx,
    bboxNorm: normalizeRect(bboxPx, naturalWidth, naturalHeight),
    pointsNorm,
  };
}

/** Builds a rect/ellipse draft from a pointer drag in natural pixels. */
export function createCornerShapeDraft(
  shape: 'rect' | 'ellipse',
  startPx: readonly [number, number],
  endPx: readonly [number, number],
  naturalWidth: number,
  naturalHeight: number
): ImageRegionDraft {
  const bboxPx = normalizeCornerRect(startPx, endPx, naturalWidth, naturalHeight);
  return finalizeDraft(shape, bboxPx, naturalWidth, naturalHeight, null);
}

/** Builds an arrow draft; `pointsNorm` is `[start, end]` in `0..1` space. */
export function createArrowDraft(
  startPx: readonly [number, number],
  endPx: readonly [number, number],
  naturalWidth: number,
  naturalHeight: number
): ImageRegionDraft {
  const startNorm = normalizePoint(startPx[0], startPx[1], naturalWidth, naturalHeight);
  const endNorm = normalizePoint(endPx[0], endPx[1], naturalWidth, naturalHeight);
  const bboxNorm = bboxFromNormPoints([startNorm, endNorm]);
  const bboxPx = denormalizeRect(bboxNorm, naturalWidth, naturalHeight);
  return {
    shape: 'arrow',
    naturalWidth,
    naturalHeight,
    bboxPx,
    bboxNorm,
    pointsNorm: [startNorm, endNorm],
  };
}

/**
 * Builds a freehand draft from raw pointer samples in natural pixels. Points
 * are normalized, deduplicated, and simplified below `MAX_FREEHAND_POINTS`.
 */
export function createFreehandDraft(
  pointsPx: ReadonlyArray<readonly [number, number]>,
  naturalWidth: number,
  naturalHeight: number
): ImageRegionDraft {
  const deduped = dedupeClosePoints(pointsPx, 1);
  const normalized = deduped.map(([px, py]) =>
    normalizePoint(px, py, naturalWidth, naturalHeight)
  );
  const simplified = simplifyFreehandPoints(normalized);
  const bboxNorm = bboxFromNormPoints(simplified);
  const bboxPx = denormalizeRect(bboxNorm, naturalWidth, naturalHeight);
  return {
    shape: 'freehand',
    naturalWidth,
    naturalHeight,
    bboxPx,
    bboxNorm,
    pointsNorm: simplified,
  };
}

/** Converts one in-progress region draft into a persisted `ReviewImageSubRegion`. */
export function subRegionFromDraft(draft: ImageRegionDraft): ReviewImageSubRegion {
  return {
    shape: draft.shape,
    bbox_px: draft.bboxPx,
    bbox_norm: draft.bboxNorm,
    points_norm: draft.pointsNorm,
    fragment: fragmentSelectorForPixelRect(draft.bboxPx),
  };
}

/** Adapts a persisted image-region anchor into its export shape geometry. */
export function exportShapeFromAnchor(
  anchor: ReviewImageRegionAnchor
): ExportShape {
  return {
    shape: anchor.shape,
    bboxNorm: anchor.bbox_norm,
    pointsNorm: anchor.points_norm ?? null,
    markerIndex: anchor.marker_index,
  };
}

/** Expands a multi-region image anchor into all export shapes sharing its marker. */
export function exportShapesFromAnchor(
  anchor: ReviewImageRegionAnchor
): ExportShape[] {
  const extra = (anchor.extra_regions ?? []).map((region) => ({
    shape: region.shape,
    bboxNorm: region.bbox_norm,
    pointsNorm: region.points_norm ?? null,
    markerIndex: region.marker_index ?? anchor.marker_index,
  }));
  return [exportShapeFromAnchor(anchor), ...extra];
}
