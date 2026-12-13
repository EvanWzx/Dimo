import { fireEvent, screen, waitFor } from '@testing-library/react';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewAnnotation,
  ReviewFileBlobResponse,
  ReviewFileEntry,
  ReviewImageRegionAnchor,
  ReviewSubmitAttachmentInput,
} from 'shared/types';

import { reviewStudioApi } from '@/lib/api/reviewStudio';
import { renderWithQueryClient } from '@/test/QueryClientHarness';
import { ReviewImagePane } from '../ReviewImagePane';

vi.mock('@/lib/api/reviewStudio', () => ({
  reviewStudioApi: {
    getFileBlob: vi.fn(),
  },
}));

vi.mock('../imageAnnotationRaster', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../imageAnnotationRaster')>();
  return {
    ...actual,
    renderOverviewPngBase64: async () => 'overviewpng',
    renderCropPngBase64: async () => 'croppng',
  };
});

vi.mock('@/components/ui/inline-markdown-composer', () => ({
  InlineMarkdownComposer: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      data-testid="composer-mock"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const getFileBlob = vi.mocked(reviewStudioApi.getFileBlob);

function imageFile(overrides: Partial<ReviewFileEntry> = {}): ReviewFileEntry {
  return {
    file_path: 'assets/chart.png',
    artifact_id: 'artifact-1',
    kind: 'image',
    media_type: 'image/png',
    base_label: 'branch_base',
    byte_size: 1200,
    base_byte_size: 1000,
    head_sha256: 'sha-head',
    too_large: false,
    content_omitted_by_budget: false,
    snapshot_error: null,
    base_text: null,
    head_text: null,
    ...overrides,
  };
}

function blobResponse(side: 'old' | 'new'): ReviewFileBlobResponse {
  return {
    work_item_id: 'wi-1',
    file_path: 'assets/chart.png',
    side,
    media_type: 'image/png',
    byte_size: 1200,
    content_sha256: `sha-${side}`,
    content_base64: PNG_BASE64,
  };
}

function imageAnnotation(
  id: string,
  overrides: Partial<ReviewAnnotation> = {}
): ReviewAnnotation {
  return {
    id,
    work_item_id: 'wi-1',
    review_round: 1,
    anchor_kind: 'image_region',
    anchor: {
      v: 1,
      file_path: 'assets/chart.png',
      natural_width: 640,
      natural_height: 480,
      shape: 'rect',
      bbox_px: { x: 10, y: 20, w: 100, h: 80 },
      bbox_norm: { x: 10 / 640, y: 20 / 480, w: 100 / 640, h: 80 / 480 },
      points_norm: null,
      fragment: 'xywh=pixel:10,20,100,80',
      marker_index: 1,
      head_sha256: 'sha-head',
      base_label: 'branch_base',
    },
    body: `body ${id}`,
    state: 'open',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function renderImagePane(
  file: ReviewFileEntry,
  props: Partial<Parameters<typeof ReviewImagePane>[0]> = {}
) {
  const onSelectAnnotation = vi.fn();
  const onContextMenuTarget = vi.fn();
  const onRegisterExporter = vi.fn();
  const view = renderWithQueryClient(
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <ReviewImagePane
        workItemId="wi-1"
        file={file}
        annotations={[]}
        activeAnnotationId={null}
        onSelectAnnotation={onSelectAnnotation}
        onRegisterExporter={onRegisterExporter}
        onContextMenuTarget={onContextMenuTarget}
        {...props}
      />
    </HotkeysProvider>
  );
  return {
    ...view,
    onSelectAnnotation,
    onContextMenuTarget,
    onRegisterExporter,
  };
}

async function loadRenderedImage(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
  const image = container.querySelector('img');
  if (!image) throw new Error('image element missing');
  Object.defineProperty(image, 'naturalWidth', {
    configurable: true,
    value: 640,
  });
  Object.defineProperty(image, 'naturalHeight', {
    configurable: true,
    value: 480,
  });
  fireEvent.load(image);
  await waitFor(() =>
    expect(screen.getByText('640 × 480')).toBeInTheDocument()
  );
  return image;
}

describe('ReviewImagePane', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFileBlob.mockImplementation(async ({ side }) => blobResponse(side));
  });

  it('shows the before/after toggle only when a base exists and fetches old lazily', async () => {
    const withoutBase = renderImagePane(imageFile({ base_byte_size: null }));
    expect(screen.queryByRole('button', { name: '修改前' })).toBeNull();
    withoutBase.unmount();

    const { container } = renderImagePane(imageFile());
    const beforeButton = screen.getByRole('button', { name: '修改前' });
    expect(screen.getByRole('button', { name: '修改后' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await loadRenderedImage(container);
    expect(
      getFileBlob.mock.calls.some(([params]) => params.side === 'old')
    ).toBe(false);

    fireEvent.click(beforeButton);
    await waitFor(() =>
      expect(
        getFileBlob.mock.calls.some(([params]) => params.side === 'old')
      ).toBe(true)
    );
    expect(beforeButton).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders metadata instead of the image for oversized files and does not fetch a blob', async () => {
    const { container } = renderImagePane(imageFile({ too_large: true }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '图片过大或不可用，无法预览'
    );
    expect(screen.getByText('1.2 KB')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(getFileBlob).not.toHaveBeenCalled();
  });

  it('marks sent annotations read-only and earlier rounds as older on shapes', async () => {
    const annotations = [
      imageAnnotation('sent-shape', { state: 'sent', review_round: 1 }),
      imageAnnotation('current-shape', { review_round: 2 }),
    ];
    const { container } = renderImagePane(imageFile(), {
      annotations,
      currentRound: 2,
    });
    await loadRenderedImage(container);

    const sent = await screen.findByTestId('annotation-shape-sent-shape');
    const current = await screen.findByTestId('annotation-shape-current-shape');
    expect(sent).toHaveAttribute('data-readonly', 'true');
    expect(sent).toHaveAttribute('data-older', 'true');
    expect(current).not.toHaveAttribute('data-readonly');
    expect(current).not.toHaveAttribute('data-older');
  });

  it('shows checkboxes directly on editable shapes when editing a note', async () => {
    const note = imageAnnotation('note', {
      anchor_kind: 'artifact',
      anchor: { v: 1, file_path: 'assets/chart.png' },
    });
    const source = imageAnnotation('source');
    const onSetRegionLink = vi.fn();
    const region = {
      id: 'region-1',
      review_round: 1,
      revision: 1,
      anchor: source.anchor as ReviewImageRegionAnchor,
      annotation_ids: [source.id],
    };
    const { container } = renderImagePane(imageFile(), {
      annotations: [note, source],
      editingNoteId: note.id,
      imageRegions: [region],
      onSetRegionLink,
    });
    await loadRenderedImage(container);

    const checkbox = screen.getByRole('checkbox', { name: '关联圈选 1' });
    expect(checkbox.closest('svg')).not.toBeNull();
    fireEvent.click(checkbox);
    expect(onSetRegionLink).toHaveBeenCalledWith(note.id, region.id, true);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('changes the selected region shape without creating a region', async () => {
    const note = imageAnnotation('source');
    const anchor = note.anchor as ReviewImageRegionAnchor;
    const region = {
      id: 'region-1',
      review_round: 1,
      revision: 2,
      anchor,
      annotation_ids: [note.id],
    };
    const onMutateRegion = vi.fn().mockResolvedValue(true);
    const { container } = renderImagePane(imageFile(), {
      imageRegions: [region],
      selectedRegionId: region.id,
      onMutateRegion,
    });
    await loadRenderedImage(container);
    fireEvent.change(screen.getByRole('combobox', { name: '圈选形状' }), {
      target: { value: 'arrow' },
    });

    expect(onMutateRegion).toHaveBeenCalledTimes(1);
    expect(onMutateRegion).toHaveBeenCalledWith({
      action: 'update',
      region_id: region.id,
      expected_revision: 2,
      geometry: expect.objectContaining({
        shape: 'arrow',
        bbox_px: anchor.bbox_px,
        points_norm: [
          [anchor.bbox_norm.x, anchor.bbox_norm.y],
          [
            anchor.bbox_norm.x + anchor.bbox_norm.w,
            anchor.bbox_norm.y + anchor.bbox_norm.h,
          ],
        ],
      }),
    });
  });

  it('saves a drawn region independently of any note', async () => {
    const onMutateRegion = vi.fn().mockResolvedValue(true);
    const { container } = renderImagePane(imageFile(), { onMutateRegion });
    await loadRenderedImage(container);

    fireEvent.click(screen.getByTestId('image-tool-rect'));
    const svg = screen
      .getByTestId('image-annotation-layer')
      .querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 640, 480)
    );
    fireEvent.pointerDown(svg, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 20,
    });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 100, clientY: 120 });
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 100, clientY: 120 });

    expect(onMutateRegion).toHaveBeenCalledWith({
      action: 'create',
      review_round: 1,
      anchor: expect.objectContaining({
        file_path: 'assets/chart.png',
        bbox_px: { x: 10, y: 20, w: 90, h: 100 },
      }),
    });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('registers an exporter producing one overview and one crop per annotation', async () => {
    let exporter: (() => Promise<ReviewSubmitAttachmentInput[]>) | null = null;
    const registerExporter = vi.fn(
      (candidate: (() => Promise<ReviewSubmitAttachmentInput[]>) | null) => {
        exporter = candidate;
      }
    );
    const annotations = [
      imageAnnotation('region-1'),
      imageAnnotation('sent-region', { state: 'sent' }),
    ];
    const { container } = renderImagePane(imageFile(), {
      annotations,
      onRegisterExporter: registerExporter,
    });
    await loadRenderedImage(container);

    await waitFor(() => expect(exporter).not.toBeNull());
    const attachments = await exporter!();
    expect(attachments).toEqual([
      { annotation_id: null, kind: 'overview', png_b64: 'overviewpng' },
      { annotation_id: 'region-1', kind: 'crop', png_b64: 'croppng' },
    ]);
  });
});
