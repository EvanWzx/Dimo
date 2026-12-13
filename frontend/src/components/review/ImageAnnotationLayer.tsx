import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type {
  ReviewAnnotation,
  ReviewImageRegion,
  ReviewImageRegionAnchor,
  ReviewImageSubRegion,
  ReviewShape,
} from 'shared/types';

import { DEFAULT_ANNOTATION_COLOR } from '@/components/previews/imagePreviewAnnotations';
import i18n from '@/i18n';
import {
  createArrowDraft,
  createCornerShapeDraft,
  createFreehandDraft,
  type ImageRegionDraft,
} from './imageAnnotationExport';
import {
  geometriesFromAnchor,
  geometryFromAnchor,
  geometryFromDraft,
  MARKER_FONT_SCREEN_PX,
  MARKER_RADIUS_SCREEN_PX,
  MarkerBadge,
  ShapeOutline,
} from './ImageAnnotationShapeView';

import {
  REGION_RESIZE_HANDLES,
  transformRegionGeometry,
  type RegionResizeHandle,
} from './imageRegionGeometryEdit';

export type { ImageRegionDraft } from './imageAnnotationExport';

export interface ImageRegionControl {
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}

export interface ImageAnnotationLayerProps {
  imageSrc: string;
  naturalWidth: number;
  naturalHeight: number;
  activeTool: ReviewShape | 'select';
  annotations: readonly ReviewAnnotation[];
  activeAnnotationId: string | null;
  readOnly: boolean;
  onDrawComplete: (draft: ImageRegionDraft) => void;
  onSelectAnnotation: (id: string) => void;
  currentRound?: number;
  regions?: readonly ReviewImageRegion[];
  activeRegionId?: string | null;
  regionControl?: (region: ReviewImageRegion) => ImageRegionControl | undefined;
  onEditRegion?: (id: string) => void;
  onTransformRegion?: (
    region: ReviewImageRegion,
    geometry: ReviewImageSubRegion
  ) => void;
  onContextMenuRegion?: (
    region: ReviewImageRegion,
    pos: { x: number; y: number }
  ) => void;
  onContextMenuShape: (
    annotation: ReviewAnnotation | null,
    pos: { x: number; y: number }
  ) => void;
  /** Fires when the underlying image element finishes loading. */
  onImageLoad?: (image: HTMLImageElement) => void;
}

interface DrawSession {
  tool: ReviewShape;
  pointerId: number;
  startPx: [number, number];
  currentPx: [number, number];
  trailPx: Array<[number, number]>;
}

interface TransformSession {
  region: ReviewImageRegion;
  handle: RegionResizeHandle | null;
  pointerId: number;
  start: [number, number];
  point: [number, number];
}

function geometryForTransform(
  session: TransformSession,
  point: [number, number]
) {
  return transformRegionGeometry(
    session.region.anchor,
    point[0] - session.start[0],
    point[1] - session.start[1],
    session.handle
  );
}

/** Minimum drag distance in natural pixels before a shape is committed. */
const MIN_SHAPE_DRAG_PX = 4;

function imageRegionAnchorOf(
  annotation: ReviewAnnotation
): ReviewImageRegionAnchor | null {
  if (annotation.anchor_kind !== 'image_region') return null;
  const anchor = annotation.anchor as ReviewImageRegionAnchor;
  if (typeof anchor?.bbox_norm?.x !== 'number') return null;
  return anchor;
}

function buildDraft(
  session: DrawSession,
  naturalWidth: number,
  naturalHeight: number
): ImageRegionDraft | null {
  if (session.tool === 'freehand') {
    if (session.trailPx.length < 2) return null;
    return createFreehandDraft(session.trailPx, naturalWidth, naturalHeight);
  }
  const distance = Math.hypot(
    session.currentPx[0] - session.startPx[0],
    session.currentPx[1] - session.startPx[1]
  );
  if (distance < MIN_SHAPE_DRAG_PX) return null;
  if (session.tool === 'arrow') {
    return createArrowDraft(
      session.startPx,
      session.currentPx,
      naturalWidth,
      naturalHeight
    );
  }
  return createCornerShapeDraft(
    session.tool,
    session.startPx,
    session.currentPx,
    naturalWidth,
    naturalHeight
  );
}

/**
 * Pure-SVG annotation overlay for the Review Studio image pane. All geometry
 * is computed in normalized `0..1` coordinates plus EXIF-corrected natural
 * pixels (W3C `FragmentSelector xywh=pixel:` semantics); the SVG viewBox is
 * the natural image pixel space so no rasterization ever happens in the DOM.
 */
export function ImageAnnotationLayer({
  imageSrc,
  naturalWidth,
  naturalHeight,
  activeTool,
  annotations,
  activeAnnotationId,
  readOnly,
  onDrawComplete,
  onSelectAnnotation,
  currentRound: reviewRound,
  regions = [],
  activeRegionId,
  regionControl,
  onEditRegion,
  onTransformRegion,
  onContextMenuRegion,
  onContextMenuShape,
  onImageLoad,
}: ImageAnnotationLayerProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [session, setSession] = useState<DrawSession | null>(null);
  const [transform, setTransform] = useState<TransformSession | null>(null);
  const [naturalPxPerScreenPx, setNaturalPxPerScreenPx] = useState(1);

  useEffect(() => {
    const element = svgRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0 && naturalWidth > 0) {
        setNaturalPxPerScreenPx(naturalWidth / width);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [naturalWidth]);

  const drawingTool: ReviewShape | null =
    !readOnly && activeTool !== 'select' ? activeTool : null;

  const toNaturalPixels = useCallback(
    (clientX: number, clientY: number): [number, number] => {
      const element = svgRef.current;
      if (!element) return [0, 0];
      const rect = element.getBoundingClientRect();
      const xRatio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
      const yRatio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0;
      return [
        Math.min(Math.max(0, xRatio * naturalWidth), naturalWidth),
        Math.min(Math.max(0, yRatio * naturalHeight), naturalHeight),
      ];
    },
    [naturalWidth, naturalHeight]
  );

  function beginTransform(
    event: ReactPointerEvent<SVGElement>,
    region: ReviewImageRegion,
    handle: RegionResizeHandle | null
  ) {
    if (event.button !== 0 || transform) return;
    event.preventDefault();
    event.stopPropagation();
    const point = toNaturalPixels(event.clientX, event.clientY);
    try {
      svgRef.current?.setPointerCapture?.(event.pointerId);
    } catch {
      // The gesture can still finish inside the overlay.
    }
    setTransform({
      region,
      handle,
      pointerId: event.pointerId,
      start: point,
      point,
    });
  }

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (!drawingTool || event.button !== 0) return;
      const point = toNaturalPixels(event.clientX, event.clientY);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is unavailable in jsdom and older engines; the
        // draw session still works for in-element gestures without it.
      }
      setSession({
        tool: drawingTool,
        pointerId: event.pointerId,
        startPx: point,
        currentPx: point,
        trailPx: [point],
      });
    },
    [drawingTool, toNaturalPixels]
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const point = toNaturalPixels(event.clientX, event.clientY);
      if (transform?.pointerId === event.pointerId) {
        setTransform({ ...transform, point });
        return;
      }
      setSession((previous) => {
        if (!previous || previous.pointerId !== event.pointerId) {
          return previous;
        }
        return {
          ...previous,
          currentPx: point,
          trailPx:
            previous.tool === 'freehand'
              ? [...previous.trailPx, point]
              : previous.trailPx,
        };
      });
    },
    [toNaturalPixels, transform]
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const point = toNaturalPixels(event.clientX, event.clientY);
      if (transform?.pointerId === event.pointerId) {
        setTransform(null);
        if (!readOnly && activeRegionId === transform.region.id) {
          const geometry = geometryForTransform(transform, point);
          if (geometry) onTransformRegion?.(transform.region, geometry);
        }
        return;
      }
      if (!session || session.pointerId !== event.pointerId) return;
      const finalSession: DrawSession = {
        ...session,
        currentPx: point,
        trailPx:
          session.tool === 'freehand'
            ? [...session.trailPx, point]
            : session.trailPx,
      };
      const draft = buildDraft(finalSession, naturalWidth, naturalHeight);
      setSession(null);
      if (draft) onDrawComplete(draft);
    },
    [
      session,
      toNaturalPixels,
      naturalWidth,
      naturalHeight,
      onDrawComplete,
      transform,
      activeRegionId,
      readOnly,
      onTransformRegion,
    ]
  );

  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      setTransform((previous) =>
        previous?.pointerId === event.pointerId ? null : previous
      );
      setSession((previous) =>
        previous && previous.pointerId === event.pointerId ? null : previous
      );
    },
    []
  );

  const handleBackgroundContextMenu = useCallback(
    (event: ReactMouseEvent<SVGSVGElement>) => {
      event.preventDefault();
      onContextMenuShape(null, { x: event.clientX, y: event.clientY });
    },
    [onContextMenuShape]
  );

  const handleShapeClick = useCallback(
    (annotation: ReviewAnnotation, event: ReactMouseEvent<SVGGElement>) => {
      if (activeTool !== 'select') return;
      event.stopPropagation();
      onSelectAnnotation(annotation.id);
    },
    [activeTool, onSelectAnnotation]
  );

  const handleShapeContextMenu = useCallback(
    (annotation: ReviewAnnotation, event: ReactMouseEvent<SVGGElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onContextMenuShape(annotation, { x: event.clientX, y: event.clientY });
    },
    [onContextMenuShape]
  );

  const renderedAnnotations = useMemo(() => {
    return annotations.flatMap((annotation) => {
      const anchor = imageRegionAnchorOf(annotation);
      if (!anchor) return [];
      return [
        {
          annotation,
          anchor,
          geometries: geometriesFromAnchor(anchor, naturalWidth, naturalHeight),
        },
      ];
    });
  }, [annotations, naturalWidth, naturalHeight]);

  const liveSessionGeometry = useMemo(() => {
    if (!session) return null;
    const draft = buildDraft(session, naturalWidth, naturalHeight);
    return draft ? geometryFromDraft(draft) : null;
  }, [session, naturalWidth, naturalHeight]);

  const currentRound =
    reviewRound ??
    annotations.reduce(
      (round, annotation) => Math.max(round, annotation.review_round),
      1
    );
  const markerRadius = MARKER_RADIUS_SCREEN_PX * naturalPxPerScreenPx;
  const markerFont = MARKER_FONT_SCREEN_PX * naturalPxPerScreenPx;
  const strokeWidth = 2;

  function renderRegionControl(
    x: number,
    y: number,
    label: string | number,
    control: ImageRegionControl | undefined
  ) {
    if (!control) return null;
    const size = 16 * naturalPxPerScreenPx;
    return (
      <foreignObject
        x={Math.max(0, Math.min(x + markerRadius, naturalWidth - size))}
        y={Math.max(0, Math.min(y - size / 2, naturalHeight - size))}
        width={size}
        height={size}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <input
          type="checkbox"
          aria-label={i18n.t('panels:review.linkImageRegion', { label })}
          checked={control.checked}
          disabled={control.disabled}
          onChange={control.onChange}
          className="m-0 block h-full w-full cursor-pointer accent-primary disabled:cursor-default"
        />
      </foreignObject>
    );
  }

  return (
    <div
      className="relative inline-block max-w-full select-none"
      data-testid="image-annotation-layer"
    >
      <img
        src={imageSrc}
        width={naturalWidth}
        height={naturalHeight}
        alt={i18n.t('panels:review.imageAlt')}
        draggable={false}
        className="block max-h-[52vh] w-auto max-w-full"
        onLoad={(event) => onImageLoad?.(event.currentTarget)}
      />
      <svg
        ref={svgRef}
        viewBox={`0 0 ${naturalWidth} ${naturalHeight}`}
        className="absolute inset-0 h-full w-full"
        style={{
          cursor: drawingTool ? 'crosshair' : 'default',
          touchAction:
            drawingTool || (activeRegionId && onTransformRegion && !readOnly)
              ? 'none'
              : 'auto',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onContextMenu={handleBackgroundContextMenu}
      >
        {renderedAnnotations.map(({ annotation, anchor, geometries }) => {
          const isActive = annotation.id === activeAnnotationId;
          return (
            <g
              key={annotation.id}
              data-testid={`annotation-shape-${annotation.id}`}
              data-active={isActive || undefined}
              data-readonly={annotation.state === 'sent' || undefined}
              data-older={annotation.review_round < currentRound || undefined}
              onClick={(event) => handleShapeClick(annotation, event)}
              onContextMenu={(event) =>
                handleShapeContextMenu(annotation, event)
              }
              style={{
                cursor: activeTool === 'select' ? 'pointer' : undefined,
              }}
            >
              {geometries.map((geometry, idx) => {
                const label =
                  idx === 0
                    ? anchor.marker_index
                    : anchor.marker_index + '.' + (idx + 1);
                return (
                  <g key={idx}>
                    <ShapeOutline
                      geometry={geometry}
                      color={DEFAULT_ANNOTATION_COLOR}
                      strokeWidth={isActive ? strokeWidth + 1.5 : strokeWidth}
                    />
                    <MarkerBadge
                      x={geometry.bbox.x}
                      y={geometry.bbox.y}
                      markerIndex={label}
                      radius={markerRadius}
                      fontSize={markerFont}
                    />
                  </g>
                );
              })}
            </g>
          );
        })}
        {(activeRegionId
          ? [
              ...regions.filter((region) => region.id !== activeRegionId),
              ...regions.filter((region) => region.id === activeRegionId),
            ]
          : regions
        ).map((region) => {
          const { id, anchor } = region;
          const edit =
            activeTool === 'select' &&
            onEditRegion &&
            region.review_round === currentRound;
          const editable =
            !readOnly &&
            !drawingTool &&
            activeRegionId === id &&
            region.review_round === currentRound &&
            Boolean(onTransformRegion);
          const preview =
            editable && transform?.region.id === id
              ? geometryForTransform(transform, transform.point)
              : null;
          const geometry = geometryFromAnchor(
            preview ? { ...anchor, ...preview } : anchor,
            naturalWidth,
            naturalHeight
          );
          const { x, y, w, h } = geometry.bbox;
          const handleSize = Math.min(
            10 * naturalPxPerScreenPx,
            naturalWidth,
            naturalHeight
          );
          const hitHeight = Math.max(h, handleSize);
          const hitWidth = Math.max(w, handleSize);
          const isActive =
            activeRegionId === id ||
            (activeAnnotationId !== null &&
              region.annotation_ids.includes(activeAnnotationId));
          return (
            <g
              key={id}
              data-testid={`image-region-${id}`}
              data-active={isActive || undefined}
              role={edit ? 'button' : undefined}
              tabIndex={edit ? 0 : undefined}
              aria-label={
                edit
                  ? i18n.t('panels:review.editImageRegion', {
                      label: anchor.marker_index,
                    })
                  : undefined
              }
              onClick={edit && !editable ? () => onEditRegion(id) : undefined}
              onKeyDown={
                edit
                  ? (event) => {
                      if (
                        event.target === event.currentTarget &&
                        (event.key === 'Enter' || event.key === ' ')
                      ) {
                        event.preventDefault();
                        onEditRegion(id);
                      }
                    }
                  : undefined
              }
              onContextMenu={
                onContextMenuRegion
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onContextMenuRegion(region, {
                        x: event.clientX,
                        y: event.clientY,
                      });
                    }
                  : undefined
              }
              style={{ cursor: edit ? 'pointer' : undefined }}
            >
              <ShapeOutline
                geometry={geometry}
                color={DEFAULT_ANNOTATION_COLOR}
                strokeWidth={isActive ? strokeWidth + 1.5 : strokeWidth}
              />
              <MarkerBadge
                x={geometry.bbox.x}
                y={geometry.bbox.y}
                markerIndex={anchor.marker_index}
                radius={markerRadius}
                fontSize={markerFont}
              />
              {editable ? (
                <>
                  <rect
                    x={Math.min(x, naturalWidth - hitWidth)}
                    y={Math.min(y, naturalHeight - hitHeight)}
                    width={hitWidth}
                    height={hitHeight}
                    fill="transparent"
                    stroke="currentColor"
                    strokeDasharray="3 3"
                    vectorEffect="non-scaling-stroke"
                    className="cursor-move text-primary"
                    data-testid="image-region-move"
                    onPointerDown={(event) =>
                      beginTransform(event, region, null)
                    }
                  />
                  {REGION_RESIZE_HANDLES.map((handle) => (
                    <rect
                      key={handle.id}
                      x={Math.max(
                        0,
                        Math.min(
                          x + (handle.left ? 0 : w) - handleSize / 2,
                          naturalWidth - handleSize
                        )
                      )}
                      y={Math.max(
                        0,
                        Math.min(
                          y + (handle.top ? 0 : h) - handleSize / 2,
                          naturalHeight - handleSize
                        )
                      )}
                      width={handleSize}
                      height={handleSize}
                      fill="var(--surface-popover)"
                      stroke="currentColor"
                      vectorEffect="non-scaling-stroke"
                      className="text-primary"
                      style={{ cursor: handle.cursor }}
                      data-testid={`image-region-resize-${handle.id}`}
                      onPointerDown={(event) =>
                        beginTransform(event, region, handle)
                      }
                    />
                  ))}
                </>
              ) : null}
              {renderRegionControl(
                x,
                y,
                anchor.marker_index,
                regionControl?.(region)
              )}
            </g>
          );
        })}
        {liveSessionGeometry ? (
          <g data-testid="image-live-draw-outline">
            <ShapeOutline
              geometry={liveSessionGeometry}
              color={DEFAULT_ANNOTATION_COLOR}
              strokeWidth={strokeWidth}
              dashed
            />
          </g>
        ) : null}
      </svg>
    </div>
  );
}
