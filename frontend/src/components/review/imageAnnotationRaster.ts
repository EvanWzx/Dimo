import type { ReviewPixelRect } from 'shared/types';

import { DEFAULT_ANNOTATION_COLOR } from '@/components/previews/imagePreviewAnnotations';
import { denormalizePoint, type ExportShape } from './imageAnnotationExport';

/**
 * Resolves a CSS color (including `var()` token references) into a concrete
 * canvas-compatible color string. Returns null when resolution is impossible
 * (non-DOM environments); callers must degrade gracefully.
 */
export function resolveCssColor(cssColor: string): string | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const probe = document.createElement('span');
  probe.style.color = cssColor;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  try {
    const resolved = getComputedStyle(probe).color;
    return resolved || null;
  } finally {
    probe.remove();
  }
}

function drawShapeOutline(
  ctx: CanvasRenderingContext2D,
  shape: ExportShape,
  width: number,
  height: number,
  strokeWidth: number
) {
  const pen = DEFAULT_ANNOTATION_COLOR;
  ctx.strokeStyle = pen;
  ctx.lineWidth = strokeWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const bx = shape.bboxNorm.x * width;
  const by = shape.bboxNorm.y * height;
  const bw = shape.bboxNorm.w * width;
  const bh = shape.bboxNorm.h * height;

  if (shape.shape === 'rect') {
    ctx.strokeRect(bx, by, bw, bh);
    return;
  }
  if (shape.shape === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(
      bx + bw / 2,
      by + bh / 2,
      Math.max(0.5, bw / 2),
      Math.max(0.5, bh / 2),
      0,
      0,
      Math.PI * 2
    );
    ctx.stroke();
    return;
  }
  const points = shape.pointsNorm;
  if (!points || points.length === 0) {
    ctx.strokeRect(bx, by, bw, bh);
    return;
  }
  if (shape.shape === 'arrow') {
    const [sx, sy] = denormalizePoint(points[0][0], points[0][1], width, height);
    const tail = points[1] ?? points[0];
    const [ex, ey] = denormalizePoint(tail[0], tail[1], width, height);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    const angle = Math.atan2(ey - sy, ex - sx);
    const headLength = strokeWidth * 4;
    for (const direction of [1, -1]) {
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(
        ex - headLength * Math.cos(angle + direction * Math.PI / 7),
        ey - headLength * Math.sin(angle + direction * Math.PI / 7)
      );
      ctx.stroke();
    }
    return;
  }
  // freehand
  ctx.beginPath();
  points.forEach(([nx, ny], index) => {
    const [px, py] = denormalizePoint(nx, ny, width, height);
    if (index === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  });
  ctx.stroke();
}

function drawMarkerBadge(
  ctx: CanvasRenderingContext2D,
  shape: ExportShape,
  width: number,
  height: number,
  strokeWidth: number,
  badgeFill: string
) {
  const radius = strokeWidth * 4;
  const cx = shape.bboxNorm.x * width;
  const cy = shape.bboxNorm.y * height;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = badgeFill;
  ctx.fill();
  ctx.strokeStyle = DEFAULT_ANNOTATION_COLOR;
  ctx.lineWidth = Math.max(1, strokeWidth * 0.75);
  ctx.stroke();
  ctx.fillStyle = DEFAULT_ANNOTATION_COLOR;
  ctx.font = `bold ${radius * 1.2}px system-ui, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(shape.markerIndex), cx, cy + radius * 0.08);
  ctx.restore();
}

function paintShapes(
  ctx: CanvasRenderingContext2D,
  shapes: readonly ExportShape[],
  width: number,
  height: number,
  badgeFill: string
) {
  const strokeWidth = Math.max(2, Math.round(Math.max(width, height) / 480));
  for (const shape of shapes) {
    drawShapeOutline(ctx, shape, width, height, strokeWidth);
  }
  for (const shape of shapes) {
    drawMarkerBadge(ctx, shape, width, height, strokeWidth, badgeFill);
  }
}

/** Loads an image element for canvas painting. */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('failed to load annotation image'));
    image.src = src;
  });
}

function canvasToPngBase64(canvas: HTMLCanvasElement): string {
  const dataUrl = canvas.toDataURL('image/png');
  const prefix = 'data:image/png;base64,';
  return dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl;
}

/**
 * Renders the overview PNG: the full image at its natural size with every
 * numbered annotation shape overlaid. Returns raw base64 (no data-URL
 * prefix) ready for `ReviewSubmitAttachmentInput.png_b64`.
 */
export async function renderOverviewPngBase64(params: {
  image: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
  shapes: readonly ExportShape[];
}): Promise<string> {
  const { image, naturalWidth, naturalHeight, shapes } = params;
  const width = Math.max(1, Math.round(naturalWidth));
  const height = Math.max(1, Math.round(naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.drawImage(image, 0, 0, width, height);
  if (shapes.length > 0) {
    const badgeFill =
      resolveCssColor('var(--surface-popover)') ?? DEFAULT_ANNOTATION_COLOR;
    paintShapes(ctx, shapes, width, height, badgeFill);
  }
  return canvasToPngBase64(canvas);
}

/**
 * Renders one annotation's crop PNG: the raw image content of the shape's
 * pixel bounding box plus a small context padding (no markup, so the bot
 * sees the exact pixels the boss referred to). Degenerate zero-area boxes
 * (perfectly straight arrows) still crop a readable strip. Returns raw
 * base64.
 */
export async function renderCropPngBase64(params: {
  image: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
  bboxPx: ReviewPixelRect;
  paddingPx?: number;
}): Promise<string> {
  const { image, naturalWidth, naturalHeight, bboxPx } = params;
  const padding = Math.max(0, Math.round(params.paddingPx ?? 16));
  const sourceWidth = Math.max(1, Math.round(naturalWidth));
  const sourceHeight = Math.max(1, Math.round(naturalHeight));
  const sx = Math.min(Math.max(0, bboxPx.x - padding), sourceWidth - 1);
  const sy = Math.min(Math.max(0, bboxPx.y - padding), sourceHeight - 1);
  const right = Math.min(
    sourceWidth,
    Math.max(sx + 1, bboxPx.x + Math.max(1, bboxPx.w) + padding)
  );
  const bottom = Math.min(
    sourceHeight,
    Math.max(sy + 1, bboxPx.y + Math.max(1, bboxPx.h) + padding)
  );
  const sw = Math.max(1, right - sx);
  const sh = Math.max(1, bottom - sy);
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvasToPngBase64(canvas);
}
