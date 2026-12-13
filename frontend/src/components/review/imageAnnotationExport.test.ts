import { describe, expect, it } from 'vitest';
import type { ReviewImageRegionAnchor } from 'shared/types';

import {
  bboxFromNormPoints,
  createArrowDraft,
  createCornerShapeDraft,
  createFreehandDraft,
  dedupeClosePoints,
  denormalizePoint,
  denormalizeRect,
  exportShapeFromAnchor,
  fragmentSelectorForPixelRect,
  MAX_FREEHAND_POINTS,
  normalizePoint,
  normalizeRect,
  simplifyFreehandPoints,
  simplifyRdp,
} from './imageAnnotationExport';

describe('normalizePoint / denormalizePoint', () => {
  it('converts pixels to normalized 0..1 coordinates', () => {
    expect(normalizePoint(320, 240, 1280, 960)).toEqual([0.25, 0.25]);
  });

  it('round-trips through denormalizePoint', () => {
    const [nx, ny] = normalizePoint(333, 111, 1000, 500);
    const [px, py] = denormalizePoint(nx, ny, 1000, 500);
    expect(px).toBeCloseTo(333, 5);
    expect(py).toBeCloseTo(111, 5);
  });

  it('clamps out-of-range input into the 0..1 unit square', () => {
    expect(normalizePoint(-10, 2000, 1000, 1000)).toEqual([0, 1]);
    expect(normalizePoint(1500, -5, 1000, 1000)).toEqual([1, 0]);
  });

  it('degenerates to zero when the natural size is empty', () => {
    expect(normalizePoint(10, 10, 0, 0)).toEqual([0, 0]);
  });
});

describe('normalizeRect / denormalizeRect', () => {
  it('round-trips a rect inside the image', () => {
    const norm = normalizeRect({ x: 100, y: 50, w: 200, h: 100 }, 400, 200);
    expect(norm).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    expect(denormalizeRect(norm, 400, 200)).toEqual({
      x: 100,
      y: 50,
      w: 200,
      h: 100,
    });
  });

  it('clamps overflow so the pixel rect stays inside the image', () => {
    const clamped = denormalizeRect({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, 100, 100);
    expect(clamped.x).toBe(90);
    expect(clamped.y).toBe(90);
    expect(clamped.w).toBe(10);
    expect(clamped.h).toBe(10);
    expect(clamped.x + clamped.w).toBeLessThanOrEqual(100);
    expect(clamped.y + clamped.h).toBeLessThanOrEqual(100);
  });
});

describe('fragmentSelectorForPixelRect', () => {
  it('renders the W3C xywh=pixel: fragment form', () => {
    expect(fragmentSelectorForPixelRect({ x: 320, y: 180, w: 240, h: 120 })).toBe(
      'xywh=pixel:320,180,240,120'
    );
  });
});

describe('bboxFromNormPoints', () => {
  it('is zero for empty input', () => {
    expect(bboxFromNormPoints([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('is a zero-size box for a single point', () => {
    expect(bboxFromNormPoints([[0.5, 0.25]])).toEqual({
      x: 0.5,
      y: 0.25,
      w: 0,
      h: 0,
    });
  });

  it('encloses all points regardless of order', () => {
    const box = bboxFromNormPoints([
      [0.8, 0.2],
      [0.1, 0.5],
      [0.4, 0.9],
    ]);
    expect(box.x).toBeCloseTo(0.1, 6);
    expect(box.y).toBeCloseTo(0.2, 6);
    expect(box.w).toBeCloseTo(0.7, 6);
    expect(box.h).toBeCloseTo(0.7, 6);
  });
});

describe('simplifyRdp', () => {
  it('keeps collinear points reduced to the endpoints', () => {
    const line: Array<[number, number]> = [
      [0, 0],
      [0.25, 0.25],
      [0.5, 0.5],
      [0.75, 0.75],
      [1, 1],
    ];
    expect(simplifyRdp(line, 0.01)).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('preserves meaningful corners above the tolerance', () => {
    const spike: Array<[number, number]> = [
      [0, 0],
      [0.5, 0.4],
      [1, 0],
    ];
    const simplified = simplifyRdp(spike, 0.01);
    expect(simplified).toHaveLength(3);
  });

  it('returns short input untouched', () => {
    expect(
      simplifyRdp(
        [
          [0, 0],
          [1, 1],
        ],
        0.5
      )
    ).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });
});

describe('dedupeClosePoints', () => {
  it('drops consecutive sub-threshold samples but keeps endpoints', () => {
    const deduped = dedupeClosePoints(
      [
        [0, 0],
        [0.2, 0],
        [0.4, 0],
        [5, 5],
        [5.1, 5.1],
      ],
      1
    );
    expect(deduped[0]).toEqual([0, 0]);
    expect(deduped[deduped.length - 1]).toEqual([5.1, 5.1]);
    expect(deduped).toHaveLength(3);
  });
});

describe('simplifyFreehandPoints', () => {
  it('passes strokes already under the cap through unchanged', () => {
    const input: Array<[number, number]> = [
      [0, 0],
      [0.5, 0.5],
      [1, 1],
    ];
    expect(simplifyFreehandPoints(input)).toEqual(input);
  });

  it('caps dense strokes at MAX_FREEHAND_POINTS and keeps endpoints', () => {
    const dense: Array<[number, number]> = [];
    for (let index = 0; index < 5000; index += 1) {
      const t = index / 4999;
      dense.push([t, 0.5 + 0.4 * Math.sin(t * Math.PI * 24)]);
    }
    const simplified = simplifyFreehandPoints(dense);
    expect(simplified.length).toBeLessThanOrEqual(MAX_FREEHAND_POINTS);
    expect(simplified[0]).toEqual(dense[0]);
    expect(simplified[simplified.length - 1]).toEqual(dense[dense.length - 1]);
  });

  it('enforces smaller custom caps as a hard guarantee', () => {
    const dense: Array<[number, number]> = [];
    for (let index = 0; index < 1000; index += 1) {
      dense.push([index / 999, (index % 7) / 100]);
    }
    const simplified = simplifyFreehandPoints(dense, 10);
    expect(simplified.length).toBeLessThanOrEqual(10);
    expect(simplified[0]).toEqual(dense[0]);
  });

  it('rejects degenerate caps', () => {
    expect(() =>
      simplifyFreehandPoints(
        [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
        1
      )
    ).toThrow();
  });
});

describe('createCornerShapeDraft', () => {
  it('normalizes drags in any direction into a positive-size rect', () => {
    const draft = createCornerShapeDraft(
      'rect',
      [300, 200],
      [100, 50],
      400,
      300
    );
    expect(draft.shape).toBe('rect');
    expect(draft.bboxPx).toEqual({ x: 100, y: 50, w: 200, h: 150 });
    expect(draft.bboxNorm.x).toBeCloseTo(0.25, 6);
    expect(draft.bboxNorm.y).toBeCloseTo(50 / 300, 6);
    expect(draft.bboxNorm.w).toBeCloseTo(0.5, 6);
    expect(draft.bboxNorm.h).toBeCloseTo(0.5, 6);
    expect(draft.pointsNorm).toBeNull();
  });

  it('clamps drags that leave the image bounds', () => {
    const draft = createCornerShapeDraft(
      'ellipse',
      [-50, -50],
      [100, 100],
      400,
      300
    );
    expect(draft.bboxPx).toEqual({ x: 0, y: 0, w: 100, h: 100 });
  });

  it('keeps normalized and pixel geometry consistent', () => {
    const draft = createCornerShapeDraft('rect', [0, 0], [200, 150], 400, 300);
    expect(draft.bboxNorm).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(draft.naturalWidth).toBe(400);
    expect(draft.naturalHeight).toBe(300);
  });
});

describe('createArrowDraft', () => {
  it('stores normalized start and end points', () => {
    const draft = createArrowDraft([128, 96], [640, 480], 1280, 960);
    expect(draft.shape).toBe('arrow');
    expect(draft.pointsNorm).not.toBeNull();
    const [start, end] = draft.pointsNorm!;
    expect(start).toEqual([0.1, 0.1]);
    expect(end).toEqual([0.5, 0.5]);
  });

  it('derives a bbox enclosing both endpoints', () => {
    const draft = createArrowDraft([640, 480], [128, 96], 1280, 960);
    expect(draft.bboxNorm.x).toBeCloseTo(0.1, 6);
    expect(draft.bboxNorm.y).toBeCloseTo(0.1, 6);
    expect(draft.bboxNorm.w).toBeCloseTo(0.4, 6);
    expect(draft.bboxNorm.h).toBeCloseTo(0.4, 6);
    expect(draft.bboxPx.x).toBe(128);
    expect(draft.bboxPx.y).toBe(96);
  });
});

describe('createFreehandDraft', () => {
  it('normalizes stroke points and encloses them in the bbox', () => {
    const draft = createFreehandDraft(
      [
        [0, 0],
        [200, 0],
        [200, 150],
        [0, 150],
      ],
      400,
      300
    );
    expect(draft.shape).toBe('freehand');
    expect(draft.pointsNorm).not.toBeNull();
    expect(draft.pointsNorm![0]).toEqual([0, 0]);
    expect(draft.bboxNorm.x).toBeCloseTo(0, 6);
    expect(draft.bboxNorm.y).toBeCloseTo(0, 6);
    expect(draft.bboxNorm.w).toBeCloseTo(0.5, 6);
    expect(draft.bboxNorm.h).toBeCloseTo(0.5, 6);
  });

  it('simplifies dense strokes below the shared points cap', () => {
    const dense: Array<[number, number]> = [];
    for (let index = 0; index < 3000; index += 1) {
      dense.push([(index / 2999) * 400, 150 + 100 * Math.sin(index / 50)]);
    }
    const draft = createFreehandDraft(dense, 400, 300);
    expect(draft.pointsNorm!.length).toBeLessThanOrEqual(MAX_FREEHAND_POINTS);
  });
});

describe('exportShapeFromAnchor', () => {
  it('adapts persisted anchors into export geometry', () => {
    const anchor: ReviewImageRegionAnchor = {
      v: 1,
      file_path: 'charts/nav.png',
      natural_width: 1280,
      natural_height: 960,
      shape: 'ellipse',
      bbox_px: { x: 320, y: 180, w: 240, h: 120 },
      bbox_norm: { x: 0.25, y: 0.1875, w: 0.1875, h: 0.125 },
      points_norm: null,
      fragment: 'xywh=pixel:320,180,240,120',
      marker_index: 2,
      head_sha256: 'ab12',
      base_label: 'branch_base',
    };
    expect(exportShapeFromAnchor(anchor)).toEqual({
      shape: 'ellipse',
      bboxNorm: anchor.bbox_norm,
      pointsNorm: null,
      markerIndex: 2,
    });
  });
});

describe('pixel fragment consistency', () => {
  it('matches the contract example from the design doc', () => {
    // docs/refactors/06-review-studio.md §11: 像素 x=320,y=180,w=240,h=120,
    // 原图 1280×960。The payload template prints normalized values rounded to
    // two decimals (x=0.25,y=0.19,w=0.19,h=0.12); the stored bbox_norm keeps
    // full precision (120/960 = 0.125 exactly, all values dyadic rationals).
    const draft = createCornerShapeDraft(
      'rect',
      [320, 180],
      [560, 300],
      1280,
      960
    );
    expect(draft.bboxPx).toEqual({ x: 320, y: 180, w: 240, h: 120 });
    expect(draft.bboxNorm).toEqual({
      x: 0.25,
      y: 0.1875,
      w: 0.1875,
      h: 0.125,
    });
    expect(fragmentSelectorForPixelRect(draft.bboxPx)).toBe(
      'xywh=pixel:320,180,240,120'
    );
  });
});
