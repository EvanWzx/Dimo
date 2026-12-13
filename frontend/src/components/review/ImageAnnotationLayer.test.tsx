import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewAnnotation, ReviewImageRegion } from 'shared/types';

import { ImageAnnotationLayer } from './ImageAnnotationLayer';
import type { ImageRegionDraft } from './imageAnnotationExport';

const NATURAL_WIDTH = 1000;
const NATURAL_HEIGHT = 500;

function imageRegionAnnotation(
  id: string,
  overrides: Partial<{
    shape: 'rect' | 'ellipse' | 'freehand' | 'arrow';
    markerIndex: number;
    bboxNorm: { x: number; y: number; w: number; h: number };
    pointsNorm: Array<[number, number]> | null;
  }> = {}
): ReviewAnnotation {
  return {
    id,
    work_item_id: 'wi-1',
    review_round: 1,
    anchor_kind: 'image_region',
    anchor: {
      v: 1,
      file_path: 'charts/nav.png',
      natural_width: NATURAL_WIDTH,
      natural_height: NATURAL_HEIGHT,
      shape: overrides.shape ?? 'rect',
      bbox_px: { x: 100, y: 50, w: 200, h: 100 },
      bbox_norm: overrides.bboxNorm ?? { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      points_norm: overrides.pointsNorm ?? null,
      fragment: 'xywh=pixel:100,50,200,100',
      marker_index: overrides.markerIndex ?? 1,
      head_sha256: 'ab12',
      base_label: 'branch_base',
    },
    body: 'annotation body',
    state: 'open',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function textAnnotation(id: string): ReviewAnnotation {
  return {
    id,
    work_item_id: 'wi-1',
    review_round: 1,
    anchor_kind: 'text_range',
    anchor: {
      v: 1,
      file_path: 'reports/x.md',
      side: 'new',
      start_line: 1,
      end_line: 2,
      quote: 'q',
      head_sha256: 'ab12',
      base_label: 'branch_base',
    },
    body: 'text annotation',
    state: 'open',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

interface LayerHarness {
  onDrawComplete: ReturnType<typeof vi.fn>;
  onSelectAnnotation: ReturnType<typeof vi.fn>;
  onContextMenuShape: ReturnType<typeof vi.fn>;
  svg: SVGSVGElement;
  rerender: (ui: React.ReactElement) => void;
}

function renderLayer(
  props: Partial<Parameters<typeof ImageAnnotationLayer>[0]> = {}
): LayerHarness {
  const onDrawComplete = vi.fn();
  const onSelectAnnotation = vi.fn();
  const onContextMenuShape = vi.fn();
  const view = render(
    <ImageAnnotationLayer
      imageSrc="data:image/png;base64,AAAA"
      naturalWidth={NATURAL_WIDTH}
      naturalHeight={NATURAL_HEIGHT}
      activeTool="rect"
      annotations={[]}
      activeAnnotationId={null}
      readOnly={false}
      onDrawComplete={onDrawComplete}
      onSelectAnnotation={onSelectAnnotation}
      onContextMenuShape={onContextMenuShape}
      {...props}
    />
  );
  const svg = view.container.querySelector('svg');
  if (!svg) throw new Error('svg overlay not rendered');
  // jsdom reports zero-size boxes; pin the rendered size to half natural
  // size so coordinate conversion is deterministic (x2 scale factor).
  svg.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 500,
      bottom: 250,
      width: 500,
      height: 250,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  return {
    onDrawComplete,
    onSelectAnnotation,
    onContextMenuShape,
    svg,
    rerender: view.rerender,
  };
}

function dragStroke(
  svg: SVGSVGElement,
  points: Array<[number, number]>,
  pointerId = 1
) {
  const [first, ...rest] = points;
  fireEvent.pointerDown(svg, {
    button: 0,
    pointerId,
    clientX: first[0],
    clientY: first[1],
  });
  for (const [x, y] of rest) {
    fireEvent.pointerMove(svg, { pointerId, clientX: x, clientY: y });
  }
  const [lastX, lastY] = points[points.length - 1];
  fireEvent.pointerUp(svg, { pointerId, clientX: lastX, clientY: lastY });
}

describe('ImageAnnotationLayer drawing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('completes a rect drag into normalized and pixel coordinates', () => {
    const { onDrawComplete, svg } = renderLayer();
    // Display box is 500x250 for a 1000x500 image: screen coords x2.
    dragStroke(svg, [
      [50, 25],
      [150, 75],
    ]);

    expect(onDrawComplete).toHaveBeenCalledTimes(1);
    const draft = onDrawComplete.mock.calls[0][0] as ImageRegionDraft;
    expect(draft.shape).toBe('rect');
    expect(draft.bboxPx).toEqual({ x: 100, y: 50, w: 200, h: 100 });
    expect(draft.bboxNorm.x).toBeCloseTo(0.1, 6);
    expect(draft.bboxNorm.y).toBeCloseTo(0.1, 6);
    expect(draft.bboxNorm.w).toBeCloseTo(0.2, 6);
    expect(draft.bboxNorm.h).toBeCloseTo(0.2, 6);
    expect(draft.naturalWidth).toBe(NATURAL_WIDTH);
    expect(draft.naturalHeight).toBe(NATURAL_HEIGHT);
  });

  it('normalizes reverse-direction ellipse drags', () => {
    const { onDrawComplete, svg } = renderLayer({ activeTool: 'ellipse' });
    dragStroke(svg, [
      [150, 75],
      [50, 25],
    ]);

    const draft = onDrawComplete.mock.calls[0][0] as ImageRegionDraft;
    expect(draft.shape).toBe('ellipse');
    expect(draft.bboxPx).toEqual({ x: 100, y: 50, w: 200, h: 100 });
  });

  it('records arrow start and end as normalized point pairs', () => {
    const { onDrawComplete, svg } = renderLayer({ activeTool: 'arrow' });
    dragStroke(svg, [
      [50, 25],
      [150, 75],
    ]);

    const draft = onDrawComplete.mock.calls[0][0] as ImageRegionDraft;
    expect(draft.shape).toBe('arrow');
    expect(draft.pointsNorm).not.toBeNull();
    const [start, end] = draft.pointsNorm!;
    expect(start[0]).toBeCloseTo(0.1, 6);
    expect(start[1]).toBeCloseTo(0.1, 6);
    expect(end[0]).toBeCloseTo(0.3, 6);
    expect(end[1]).toBeCloseTo(0.3, 6);
  });

  it('captures freehand strokes as normalized point lists', () => {
    const { onDrawComplete, svg } = renderLayer({ activeTool: 'freehand' });
    dragStroke(svg, [
      [50, 25],
      [60, 30],
      [70, 35],
      [80, 40],
    ]);

    const draft = onDrawComplete.mock.calls[0][0] as ImageRegionDraft;
    expect(draft.shape).toBe('freehand');
    expect(draft.pointsNorm).not.toBeNull();
    expect(draft.pointsNorm!.length).toBeGreaterThanOrEqual(2);
    for (const [nx, ny] of draft.pointsNorm!) {
      expect(nx).toBeGreaterThanOrEqual(0);
      expect(nx).toBeLessThanOrEqual(1);
      expect(ny).toBeGreaterThanOrEqual(0);
      expect(ny).toBeLessThanOrEqual(1);
    }
  });

  it('ignores sub-threshold drags', () => {
    const { onDrawComplete, svg } = renderLayer();
    dragStroke(svg, [
      [50, 25],
      [51, 26],
    ]);
    expect(onDrawComplete).not.toHaveBeenCalled();
  });

  it('does not draw in select mode', () => {
    const { onDrawComplete, svg } = renderLayer({ activeTool: 'select' });
    dragStroke(svg, [
      [50, 25],
      [150, 75],
    ]);
    expect(onDrawComplete).not.toHaveBeenCalled();
  });

  it('does not draw when readOnly', () => {
    const { onDrawComplete, svg } = renderLayer({ readOnly: true });
    dragStroke(svg, [
      [50, 25],
      [150, 75],
    ]);
    expect(onDrawComplete).not.toHaveBeenCalled();
  });
});

describe('ImageAnnotationLayer annotation rendering', () => {
  it('renders image-region annotations with their marker index', () => {
    const annotations = [
      imageRegionAnnotation('ann-1', { markerIndex: 3 }),
      textAnnotation('ann-text'),
    ];
    renderLayer({ annotations, activeTool: 'select' });

    expect(screen.getByTestId('annotation-shape-ann-1')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(
      screen.queryByTestId('annotation-shape-ann-text')
    ).not.toBeInTheDocument();
  });

  it('selects an annotation on click in select mode', () => {
    const annotations = [imageRegionAnnotation('ann-1')];
    const { onSelectAnnotation } = renderLayer({
      annotations,
      activeTool: 'select',
    });

    fireEvent.click(screen.getByTestId('annotation-shape-ann-1'));
    expect(onSelectAnnotation).toHaveBeenCalledWith('ann-1');
  });

  it('marks the active annotation', () => {
    const annotations = [imageRegionAnnotation('ann-1')];
    renderLayer({
      annotations,
      activeTool: 'select',
      activeAnnotationId: 'ann-1',
    });

    expect(screen.getByTestId('annotation-shape-ann-1')).toHaveAttribute(
      'data-active'
    );
  });

  it('fires the shape context menu with the annotation payload', () => {
    const annotations = [imageRegionAnnotation('ann-1')];
    const { onContextMenuShape } = renderLayer({
      annotations,
      activeTool: 'select',
    });

    fireEvent.contextMenu(screen.getByTestId('annotation-shape-ann-1'), {
      clientX: 120,
      clientY: 60,
    });
    expect(onContextMenuShape).toHaveBeenCalledTimes(1);
    const [annotation, pos] = onContextMenuShape.mock.calls[0];
    expect((annotation as ReviewAnnotation).id).toBe('ann-1');
    expect(pos).toEqual({ x: 120, y: 60 });
  });

  it('fires the background context menu with a null annotation', () => {
    const { onContextMenuShape, svg } = renderLayer({ activeTool: 'select' });

    fireEvent.contextMenu(svg, { clientX: 10, clientY: 10 });
    expect(onContextMenuShape).toHaveBeenCalledWith(null, { x: 10, y: 10 });
  });

  it('moves and resizes one selected region using natural image coordinates', () => {
    const annotation = imageRegionAnnotation('annotation');
    const region: ReviewImageRegion = {
      id: 'existing-region',
      review_round: 1,
      revision: 4,
      anchor: annotation.anchor as ReviewImageRegion['anchor'],
      annotation_ids: ['annotation', 'another-note'],
    };
    const onTransformRegion = vi.fn();
    const { svg, onDrawComplete } = renderLayer({
      activeTool: 'select',
      regions: [region],
      activeRegionId: region.id,
      onTransformRegion,
    });

    fireEvent.pointerDown(screen.getByTestId('image-region-move'), {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 50,
    });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 140, clientY: 80 });
    expect(screen.getByTestId('image-region-move')).toHaveAttribute('x', '180');
    expect(onTransformRegion).not.toHaveBeenCalled();
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 140, clientY: 80 });
    expect(onTransformRegion).toHaveBeenLastCalledWith(
      region,
      expect.objectContaining({
        bbox_px: { x: 180, y: 110, w: 200, h: 100 },
        fragment: 'xywh=pixel:180,110,200,100',
      })
    );

    fireEvent.pointerDown(screen.getByTestId('image-region-resize-se'), {
      button: 0,
      pointerId: 2,
      clientX: 150,
      clientY: 75,
    });
    fireEvent.pointerUp(svg, { pointerId: 2, clientX: 110, clientY: 60 });
    expect(onTransformRegion).toHaveBeenLastCalledWith(
      region,
      expect.objectContaining({
        bbox_px: { x: 100, y: 50, w: 120, h: 70 },
      })
    );

    fireEvent.pointerDown(screen.getByTestId('image-region-resize-nw'), {
      button: 0,
      pointerId: 3,
      clientX: 50,
      clientY: 25,
    });
    fireEvent.pointerMove(svg, { pointerId: 3, clientX: 20, clientY: 10 });
    fireEvent.pointerCancel(svg, { pointerId: 3 });
    expect(onTransformRegion).toHaveBeenCalledTimes(2);
    expect(onDrawComplete).not.toHaveBeenCalled();
  });

  it('renders independently stored regions with distinct markers', () => {
    const first = imageRegionAnnotation('ann-first', { markerIndex: 2 });
    const second = imageRegionAnnotation('ann-second', {
      markerIndex: 5,
      shape: 'ellipse',
      bboxNorm: { x: 0.6, y: 0.3, w: 0.1, h: 0.2 },
    });
    const region = (annotation: ReviewAnnotation): ReviewImageRegion => ({
      id: annotation.id,
      review_round: 1,
      revision: 1,
      anchor: annotation.anchor as ReviewImageRegion['anchor'],
      annotation_ids: [annotation.id],
    });

    renderLayer({
      annotations: [],
      regions: [region(first), region(second)],
      readOnly: true,
    });

    expect(
      screen.getByTestId('image-region-ann-first').querySelector('rect')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('image-region-ann-second').querySelector('ellipse')
    ).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
  });
});
