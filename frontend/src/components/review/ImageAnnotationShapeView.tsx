import type { ReviewImageRegionAnchor, ReviewShape } from 'shared/types';

import { DEFAULT_ANNOTATION_COLOR } from '@/components/previews/imagePreviewAnnotations';
import { denormalizePoint, type ImageRegionDraft } from './imageAnnotationExport';

/** Marker badge radius in screen pixels (kept constant across zoom levels). */
export const MARKER_RADIUS_SCREEN_PX = 9;
export const MARKER_FONT_SCREEN_PX = 11;

/** Shape geometry resolved into natural-image pixels for SVG painting. */
export interface ShapeGeometry {
  kind: ReviewShape;
  bbox: { x: number; y: number; w: number; h: number };
  points?: Array<[number, number]>;
}

export function geometryFromAnchor(
  anchor: ReviewImageRegionAnchor,
  naturalWidth: number,
  naturalHeight: number
): ShapeGeometry {
  const bbox = {
    x: anchor.bbox_norm.x * naturalWidth,
    y: anchor.bbox_norm.y * naturalHeight,
    w: anchor.bbox_norm.w * naturalWidth,
    h: anchor.bbox_norm.h * naturalHeight,
  };
  const points = anchor.points_norm?.map(([nx, ny]) =>
    denormalizePoint(nx, ny, naturalWidth, naturalHeight)
  );
  return { kind: anchor.shape, bbox, points };
}

/** Resolves primary + extra bound regions of an annotation into pixel geometries. */
export function geometriesFromAnchor(
  anchor: ReviewImageRegionAnchor,
  naturalWidth: number,
  naturalHeight: number
): ShapeGeometry[] {
  const primary = geometryFromAnchor(anchor, naturalWidth, naturalHeight);
  const extra = (anchor.extra_regions ?? []).map((region) => ({
    kind: region.shape,
    bbox: {
      x: region.bbox_norm.x * naturalWidth,
      y: region.bbox_norm.y * naturalHeight,
      w: region.bbox_norm.w * naturalWidth,
      h: region.bbox_norm.h * naturalHeight,
    },
    points: region.points_norm?.map(([nx, ny]) =>
      denormalizePoint(nx, ny, naturalWidth, naturalHeight)
    ),
  }));
  return [primary, ...extra];
}

export function geometryFromDraft(draft: ImageRegionDraft): ShapeGeometry {
  const bbox = {
    x: draft.bboxPx.x,
    y: draft.bboxPx.y,
    w: draft.bboxPx.w,
    h: draft.bboxPx.h,
  };
  const points = draft.pointsNorm?.map(([nx, ny]) =>
    denormalizePoint(nx, ny, draft.naturalWidth, draft.naturalHeight)
  );
  return { kind: draft.shape, bbox, points };
}

function ArrowShape({
  points,
  color,
  strokeWidth,
  dashed,
}: {
  points: Array<[number, number]>;
  color: string;
  strokeWidth: number;
  dashed?: boolean;
}) {
  const [start, end] = [points[0], points[1] ?? points[0]];
  const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const headLength = strokeWidth * 5;
  const wings: Array<[number, number]> = [1, -1].map((direction) => [
    end[0] - headLength * Math.cos(angle + direction * (Math.PI / 7)),
    end[1] - headLength * Math.sin(angle + direction * (Math.PI / 7)),
  ]);
  const dashProps = dashed
    ? { strokeDasharray: `${strokeWidth * 2} ${strokeWidth}` }
    : {};
  return (
    <g
      stroke={color}
      strokeWidth={strokeWidth}
      fill="none"
      strokeLinecap="round"
      vectorEffect="non-scaling-stroke"
      {...dashProps}
    >
      <line x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]} />
      {wings.map((wing, index) => (
        <line key={index} x1={end[0]} y1={end[1]} x2={wing[0]} y2={wing[1]} />
      ))}
    </g>
  );
}

/** SVG outline for one annotation shape or in-progress draw draft. */
export function ShapeOutline({
  geometry,
  color,
  strokeWidth,
  dashed,
}: {
  geometry: ShapeGeometry;
  color: string;
  strokeWidth: number;
  dashed?: boolean;
}) {
  const sharedProps = {
    stroke: color,
    strokeWidth,
    fill: 'none' as const,
    vectorEffect: 'non-scaling-stroke' as const,
    ...(dashed
      ? { strokeDasharray: `${strokeWidth * 2} ${strokeWidth}` }
      : {}),
  };
  if (geometry.kind === 'rect') {
    return (
      <rect
        x={geometry.bbox.x}
        y={geometry.bbox.y}
        width={geometry.bbox.w}
        height={geometry.bbox.h}
        {...sharedProps}
      />
    );
  }
  if (geometry.kind === 'ellipse') {
    return (
      <ellipse
        cx={geometry.bbox.x + geometry.bbox.w / 2}
        cy={geometry.bbox.y + geometry.bbox.h / 2}
        rx={Math.max(0, geometry.bbox.w / 2)}
        ry={Math.max(0, geometry.bbox.h / 2)}
        {...sharedProps}
      />
    );
  }
  if (!geometry.points || geometry.points.length === 0) {
    return (
      <rect
        x={geometry.bbox.x}
        y={geometry.bbox.y}
        width={geometry.bbox.w}
        height={geometry.bbox.h}
        {...sharedProps}
      />
    );
  }
  if (geometry.kind === 'arrow') {
    return (
      <ArrowShape
        points={geometry.points}
        color={color}
        strokeWidth={strokeWidth}
        dashed={dashed}
      />
    );
  }
  return (
    <polyline
      points={geometry.points.map(([px, py]) => `${px},${py}`).join(' ')}
      strokeLinejoin="round"
      strokeLinecap="round"
      {...sharedProps}
    />
  );
}

/**
 * Numbered badge pinned to a shape's top-left corner. Radius and font size
 * are passed in natural-pixel units scaled by the caller so the badge keeps
 * a constant screen size regardless of zoom.
 */
export function MarkerBadge({
  x,
  y,
  markerIndex,
  radius,
  fontSize,
  dashed,
}: {
  x: number;
  y: number;
  markerIndex: number | string;
  radius: number;
  fontSize: number;
  dashed?: boolean;
}) {
  return (
    <g transform={`translate(${x}, ${y})`}>
      <circle
        r={radius}
        style={{ fill: 'var(--surface-popover)' }}
        stroke={DEFAULT_ANNOTATION_COLOR}
        strokeWidth={1.5}
        strokeDasharray={dashed ? '3 2' : undefined}
        vectorEffect="non-scaling-stroke"
      />
      <text
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fontSize}
        fontWeight={600}
        style={{
          fill: DEFAULT_ANNOTATION_COLOR,
          userSelect: 'none',
        }}
      >
        {markerIndex}
      </text>
    </g>
  );
}
