/**
 * Pure geometry for `loop` feedback edges on the Offices topology canvas.
 *
 * A loop edge leaves the BOTTOM handle of its source Desk node, dips below
 * the stage row on a cubic bezier, and re-enters the bottom of its target
 * node. Unlike a same-row left/right bezier (which degenerates to a flat
 * line when both endpoints share one y), the fixed downward control-point
 * offset guarantees a visible arc that never crosses node bodies.
 */

export interface LoopEdgePoint {
  x: number;
  y: number;
}

/** Control-point offset below each endpoint, in flow pixels. */
export const LOOP_EDGE_DEPTH = 120;

export interface LoopEdgeBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LoopEdgeGeometry {
  /** SVG path data for the cubic bezier. */
  path: string;
  /** Point on the curve at t = 0.5, where the deliverable label rides. */
  labelX: number;
  labelY: number;
  /** Analytical axis-aligned bounding box of the curve. */
  bounds: LoopEdgeBounds;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Evaluate one dimension of a cubic bezier at parameter t. */
function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

/**
 * Exact min/max of one cubic bezier dimension over t in [0, 1], found by
 * solving the quadratic derivative inside the open interval and comparing
 * against the endpoints.
 */
function cubicExtent(p0: number, p1: number, p2: number, p3: number): [number, number] {
  let min = Math.min(p0, p3);
  let max = Math.max(p0, p3);

  // y(t) as a polynomial: a t^3 + b t^2 + c t + d
  const a = p3 - 3 * p2 + 3 * p1 - p0;
  const b = 3 * (p2 - 2 * p1 + p0);
  const c = 3 * (p1 - p0);
  // derivative: 3a t^2 + 2b t + c = 0
  const qa = 3 * a;
  const qb = 2 * b;
  const qc = c;

  const roots: number[] = [];
  if (Math.abs(qa) < 1e-12) {
    if (Math.abs(qb) > 1e-12) roots.push(-qc / qb);
  } else {
    const disc = qb * qb - 4 * qa * qc;
    if (disc >= 0) {
      const sqrtDisc = Math.sqrt(disc);
      roots.push((-qb + sqrtDisc) / (2 * qa));
      roots.push((-qb - sqrtDisc) / (2 * qa));
    }
  }

  for (const t of roots) {
    if (t > 0 && t < 1) {
      const value = cubicAt(p0, p1, p2, p3, t);
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  return [min, max];
}

/**
 * Geometry of one loop edge. `source` / `target` are the bottom-handle
 * anchors in flow coordinates; `depth` is how far below the endpoints the
 * control points drop (the curve itself reaches 0.75 * depth at midpoint).
 */
export function loopEdgePath(
  source: LoopEdgePoint,
  target: LoopEdgePoint,
  depth: number = LOOP_EDGE_DEPTH
): LoopEdgeGeometry {
  const { x: sx, y: sy } = source;
  const { x: tx, y: ty } = target;
  const c1y = sy + depth;
  const c2y = ty + depth;

  const path = `M ${round2(sx)},${round2(sy)} C ${round2(sx)},${round2(c1y)} ${round2(tx)},${round2(c2y)} ${round2(tx)},${round2(ty)}`;

  // Midpoint of the curve at t = 0.5. x collapses to the plain average;
  // y picks up 0.75 of the depth on both control points.
  const labelX = cubicAt(sx, sx, tx, tx, 0.5);
  const labelY = cubicAt(sy, c1y, c2y, ty, 0.5);

  const [minX, maxX] = cubicExtent(sx, sx, tx, tx);
  const [minY, maxY] = cubicExtent(sy, c1y, c2y, ty);

  return {
    path,
    labelX: round2(labelX),
    labelY: round2(labelY),
    bounds: {
      minX: round2(minX),
      minY: round2(minY),
      maxX: round2(maxX),
      maxY: round2(maxY),
    },
  };
}
