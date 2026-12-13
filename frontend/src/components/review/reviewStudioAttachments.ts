import type { QueryClient } from '@tanstack/react-query';
import type {
  ReviewAnnotation,
  ReviewFileEntry,
  ReviewImageRegionAnchor,
  ReviewSubmitAttachmentInput,
} from 'shared/types';

import { reviewStudioApi } from '@/lib/api/reviewStudio';
import { reviewFileBlobQueryKey } from '@/hooks/useReviewStudio';
import { exportShapesFromAnchor } from './imageAnnotationExport';
import {
  loadImageElement,
  renderCropPngBase64,
  renderOverviewPngBase64,
} from './imageAnnotationRaster';

function imageRegionAnchorOf(
  annotation: ReviewAnnotation
): ReviewImageRegionAnchor | null {
  if (annotation.anchor_kind !== 'image_region') return null;
  const anchor = annotation.anchor as ReviewImageRegionAnchor;
  return typeof anchor?.bbox_norm?.x === 'number' ? anchor : null;
}

function objectUrlFromBase64(base64: string, mediaType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mediaType }));
}

/**
 * Open, current-round image-region annotations for one file — exactly the
 * set the submit payload renders as attachments (one crop each, plus one
 * overview per annotated image file).
 */
export function exportableImageAnnotations(
  file: ReviewFileEntry,
  annotations: readonly ReviewAnnotation[],
  currentRound: number
): Array<{ annotation: ReviewAnnotation; anchor: ReviewImageRegionAnchor }> {
  if (file.kind !== 'image') return [];
  return annotations.flatMap((annotation) => {
    if (annotation.state !== 'open' || annotation.review_round !== currentRound) {
      return [];
    }
    const anchor = imageRegionAnchorOf(annotation);
    return anchor && anchor.file_path === file.file_path
      ? [{ annotation, anchor }]
      : [];
  });
}

/**
 * Exact attachment count a `request_changes` submit will produce: per image
 * file with at least one open current-round region annotation, one overview
 * PNG plus one crop PNG per annotation. Zero when nothing is exportable.
 */
export function countImageAttachments(
  files: readonly ReviewFileEntry[],
  annotations: readonly ReviewAnnotation[],
  currentRound: number
): number {
  return files.reduce((total, file) => {
    const exportable = exportableImageAnnotations(
      file,
      annotations,
      currentRound
    );
    return exportable.length > 0 ? total + 1 + exportable.length : total;
  }, 0);
}

export interface CollectReviewSubmitAttachmentsParams {
  queryClient: QueryClient;
  workItemId: string;
  files: readonly ReviewFileEntry[];
  annotations: readonly ReviewAnnotation[];
  currentRound: number;
}

/**
 * Builds the overview/crop PNG attachments for every annotated image file,
 * not just the visible one — the registered pane exporter only covers the
 * active tab, and the dispatch preview must honestly match what is sent.
 * Blobs go through the React Query cache so already-viewed images are not
 * refetched. Any rendering failure rejects the submit with a visible error
 * rather than silently dropping feedback.
 */
export async function collectReviewSubmitAttachments({
  queryClient,
  workItemId,
  files,
  annotations,
  currentRound,
}: CollectReviewSubmitAttachmentsParams): Promise<
  ReviewSubmitAttachmentInput[]
> {
  const attachments: ReviewSubmitAttachmentInput[] = [];
  for (const file of files) {
    const exportable = exportableImageAnnotations(
      file,
      annotations,
      currentRound
    );
    if (exportable.length === 0) continue;
    const blob = await queryClient.fetchQuery({
      queryKey: reviewFileBlobQueryKey(workItemId, file.file_path, 'new'),
      queryFn: () =>
        reviewStudioApi.getFileBlob({
          workItemId,
          filePath: file.file_path,
          side: 'new',
        }),
      staleTime: 60_000,
    });
    const objectUrl = objectUrlFromBase64(
      blob.content_base64,
      blob.media_type || file.media_type || 'application/octet-stream'
    );
    try {
      const image = await loadImageElement(objectUrl);
      const naturalWidth =
        exportable[0]?.anchor.natural_width || image.naturalWidth || 1;
      const naturalHeight =
        exportable[0]?.anchor.natural_height || image.naturalHeight || 1;
      const overview = await renderOverviewPngBase64({
        image,
        naturalWidth,
        naturalHeight,
        shapes: exportable.flatMap(({ anchor }) => exportShapesFromAnchor(anchor)),
      });
      attachments.push({ annotation_id: null, kind: 'overview', png_b64: overview });
      for (const { annotation, anchor } of exportable) {
        attachments.push({
          annotation_id: annotation.id,
          kind: 'crop',
          png_b64: await renderCropPngBase64({
            image,
            naturalWidth,
            naturalHeight,
            bboxPx: anchor.bbox_px,
          }),
        });
      }
    } finally {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    }
  }
  return attachments;
}
