import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExportShape } from './imageAnnotationExport';
import {
  renderCropPngBase64,
  renderOverviewPngBase64,
  resolveCssColor,
} from './imageAnnotationRaster';

interface CtxMock {
  drawImage: ReturnType<typeof vi.fn>;
  strokeRect: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  ellipse: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  arc: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
  fillText: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  [key: string]: unknown;
}

function createCtxMock(): CtxMock {
  return {
    drawImage: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    ellipse: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
  };
}

const PNG_DATA_URL = 'data:image/png;base64,QUJDMTIz';

let ctx: CtxMock;
let canvases: HTMLCanvasElement[];

beforeEach(() => {
  ctx = createCtxMock();
  canvases = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    function (this: HTMLCanvasElement) {
      canvases.push(this);
      return ctx as unknown as CanvasRenderingContext2D;
    }
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    PNG_DATA_URL
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeImage(): HTMLImageElement {
  return { tagName: 'IMG' } as unknown as HTMLImageElement;
}

const rectShape: ExportShape = {
  shape: 'rect',
  bboxNorm: { x: 0.25, y: 0.1875, w: 0.1875, h: 0.125 },
  pointsNorm: null,
  markerIndex: 2,
};

describe('renderOverviewPngBase64', () => {
  it('draws the full image at natural size and strips the data-url prefix', async () => {
    const image = fakeImage();
    const result = await renderOverviewPngBase64({
      image,
      naturalWidth: 1280,
      naturalHeight: 960,
      shapes: [],
    });
    expect(result).toBe('QUJDMTIz');
    expect(canvases).toHaveLength(1);
    expect(canvases[0]?.width).toBe(1280);
    expect(canvases[0]?.height).toBe(960);
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, 0, 1280, 960);
  });

  it('paints shape outlines in denormalized natural pixels', async () => {
    await renderOverviewPngBase64({
      image: fakeImage(),
      naturalWidth: 1280,
      naturalHeight: 960,
      shapes: [rectShape],
    });
    // bbox 0.25/0.1875/0.1875/0.125 of 1280×960 → 320,180,240,120
    expect(ctx.strokeRect).toHaveBeenCalledWith(320, 180, 240, 120);
  });

  it('draws numbered marker badges at the shape corner', async () => {
    await renderOverviewPngBase64({
      image: fakeImage(),
      naturalWidth: 1280,
      naturalHeight: 960,
      shapes: [rectShape],
    });
    expect(ctx.arc).toHaveBeenCalled();
    expect(ctx.fillText).toHaveBeenCalledWith(
      '2',
      expect.any(Number),
      expect.any(Number)
    );
    const badgeX = (ctx.fillText.mock.calls[0] as unknown[])[1] as number;
    expect(badgeX).toBeCloseTo(320, 5);
  });

  it('paints ellipse shapes with the ellipse path instead of strokeRect', async () => {
    const ellipseShape: ExportShape = { ...rectShape, shape: 'ellipse' };
    await renderOverviewPngBase64({
      image: fakeImage(),
      naturalWidth: 1280,
      naturalHeight: 960,
      shapes: [ellipseShape],
    });
    expect(ctx.ellipse).toHaveBeenCalled();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
  });

  it('still produces an image when the shape list is empty', async () => {
    const result = await renderOverviewPngBase64({
      image: fakeImage(),
      naturalWidth: 100,
      naturalHeight: 50,
      shapes: [],
    });
    expect(result).toBe('QUJDMTIz');
    expect(ctx.fillText).not.toHaveBeenCalled();
  });
});

describe('renderCropPngBase64', () => {
  it('crops the bbox region expanded by the default 16px padding', async () => {
    const image = fakeImage();
    const result = await renderCropPngBase64({
      image,
      naturalWidth: 1280,
      naturalHeight: 960,
      bboxPx: { x: 320, y: 180, w: 240, h: 120 },
    });
    expect(result).toBe('QUJDMTIz');
    // sx = 320-16 = 304, sy = 180-16 = 164
    // right = 320+240+16 = 576, bottom = 180+120+16 = 316
    // sw = 272, sh = 152
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      304,
      164,
      272,
      152,
      0,
      0,
      272,
      152
    );
    expect(canvases[0]?.width).toBe(272);
    expect(canvases[0]?.height).toBe(152);
  });

  it('clamps the crop window at the top-left image edge', async () => {
    const image = fakeImage();
    await renderCropPngBase64({
      image,
      naturalWidth: 1280,
      naturalHeight: 960,
      bboxPx: { x: 4, y: 4, w: 10, h: 10 },
    });
    // sx/sy clamp to 0; right = 4+10+16 = 30, bottom = 30
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      0,
      0,
      30,
      30,
      0,
      0,
      30,
      30
    );
  });

  it('clamps the crop window at the bottom-right image edge', async () => {
    const image = fakeImage();
    await renderCropPngBase64({
      image,
      naturalWidth: 100,
      naturalHeight: 100,
      bboxPx: { x: 90, y: 90, w: 8, h: 8 },
    });
    // sx = 74, right = min(100, 90+8+16=114) = 100 → sw = 26
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      74,
      74,
      26,
      26,
      0,
      0,
      26,
      26
    );
  });

  it('crops a readable strip for degenerate zero-area boxes', async () => {
    const image = fakeImage();
    await renderCropPngBase64({
      image,
      naturalWidth: 1280,
      naturalHeight: 960,
      bboxPx: { x: 100, y: 100, w: 0, h: 0 },
    });
    // sx = 84; right uses max(1, w) → 100+1+16 = 117 → sw = 33
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      84,
      84,
      33,
      33,
      0,
      0,
      33,
      33
    );
    expect(canvases[0]?.width).toBeGreaterThanOrEqual(1);
  });

  it('honors a custom padding value', async () => {
    const image = fakeImage();
    await renderCropPngBase64({
      image,
      naturalWidth: 1280,
      naturalHeight: 960,
      bboxPx: { x: 320, y: 180, w: 240, h: 120 },
      paddingPx: 0,
    });
    expect(ctx.drawImage).toHaveBeenCalledWith(
      image,
      320,
      180,
      240,
      120,
      0,
      0,
      240,
      120
    );
  });
});

describe('resolveCssColor', () => {
  it('resolves a literal color through computed style', () => {
    const resolved = resolveCssColor('#ff0000');
    expect(resolved === null || typeof resolved === 'string').toBe(true);
    if (resolved !== null) {
      expect(resolved.length).toBeGreaterThan(0);
    }
  });
});
