import { describe, expect, it } from 'vitest';
import { LOOP_EDGE_DEPTH, loopEdgePath } from './loopEdgePath';

// Approximate rendered height of a DeskStageNode card; the regression
// contract is that the loop arc clears the node row by at least this much.
const NODE_ROW_HEIGHT_PX = 62;

describe('loopEdgePath', () => {
  it('dips the bounding box at least one node-height below the node row', () => {
    // The live I5 defect scenario: both endpoints on the same row (y = 31),
    // loop running backwards from x 932 to x -4.
    const geometry = loopEdgePath({ x: 932, y: 31 }, { x: -4, y: 31 });

    expect(geometry.bounds.maxY - 31).toBeGreaterThanOrEqual(NODE_ROW_HEIGHT_PX);
    // The arc never creeps above the endpoint row.
    expect(geometry.bounds.minY).toBe(31);
    // Endpoints are the horizontal extremes: the curve does not overshoot sideways.
    expect(geometry.bounds.minX).toBe(-4);
    expect(geometry.bounds.maxX).toBe(932);
  });

  it('emits a cubic bezier with control points pushed `depth` below the endpoints', () => {
    const geometry = loopEdgePath({ x: 932, y: 31 }, { x: -4, y: 31 });

    expect(geometry.path).toBe('M 932,31 C 932,151 -4,151 -4,31');
    // Midpoint of the curve carries 0.75 of the depth.
    expect(geometry.labelX).toBe(464);
    expect(geometry.labelY).toBe(31 + 0.75 * LOOP_EDGE_DEPTH);
  });

  it('honours a custom depth and keeps the label on the curve', () => {
    const depth = 80;
    const geometry = loopEdgePath({ x: 100, y: 40 }, { x: 20, y: 60 }, depth);

    expect(geometry.path).toBe('M 100,40 C 100,120 20,140 20,60');
    expect(geometry.labelX).toBe(60);
    expect(geometry.labelY).toBeCloseTo(0.5 * (40 + 60) + 0.75 * depth, 2);
    expect(geometry.bounds.maxY).toBeGreaterThan(60);
  });

  it('stays symmetric and flat-free when source and target share the same x', () => {
    const geometry = loopEdgePath({ x: 50, y: 31 }, { x: 50, y: 31 });

    expect(geometry.bounds.maxY).toBeGreaterThanOrEqual(31 + NODE_ROW_HEIGHT_PX);
    expect(geometry.bounds.minX).toBe(50);
    expect(geometry.bounds.maxX).toBe(50);
  });
});
