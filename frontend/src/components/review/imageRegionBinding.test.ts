import { describe, expect, it } from 'vitest';
import type { ReviewImageRegionAnchor } from 'shared/types';

import { anchorWithRegions, regionsOfAnchor } from './imageRegionBinding';

function anchor(
  marker: number,
  xs: number[]
): ReviewImageRegionAnchor {
  const regions = xs.map((x) => ({
    shape: 'rect' as const,
    bbox_px: { x, y: 0, w: 10, h: 10 },
    bbox_norm: { x: x / 100, y: 0, w: 0.1, h: 0.1 },
    points_norm: null,
    fragment: `xywh=pixel:${x},0,10,10`,
  }));
  return anchorWithRegions(
    {
      v: 1,
      file_path: 'a.png',
      natural_width: 100,
      natural_height: 100,
      shape: 'rect',
      bbox_px: regions[0].bbox_px,
      bbox_norm: regions[0].bbox_norm,
      points_norm: null,
      fragment: regions[0].fragment,
      marker_index: marker,
      head_sha256: '',
      base_label: 'branch_base',
      extra_regions: [],
    },
    regions
  );
}

const xsOf = (a: ReviewImageRegionAnchor) =>
  regionsOfAnchor(a).map((r) => r.bbox_px.x);

describe('imageRegionBinding', () => {
  it('keeps the primary and every extra region in their stored order', () => {
    expect(xsOf(anchor(1, [0, 20, 40]))).toEqual([0, 20, 40]);
  });

  it('preserves geometry when a different region becomes primary', () => {
    const existing = anchor(1, [0, 20, 40]);
    const [, ...remaining] = regionsOfAnchor(existing);
    const updated = anchorWithRegions(existing, remaining);
    expect(updated.bbox_px.x).toBe(20);
    expect(xsOf(updated)).toEqual([20, 40]);
    expect(updated.marker_index).toBe(1);
  });
});
