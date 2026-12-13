import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  ReviewAnnotation,
  ReviewFileBlobResponse,
  ReviewFileEntry,
  ReviewImageRegion,
  ReviewImageRegionAnchor,
  ReviewImageRegionMutation,
  ReviewImageSubRegion,
  ReviewShape,
  ReviewSubmitAttachmentInput,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import { useReviewFileBlob } from '@/hooks/useReviewStudio';
import { cn } from '@/lib/utils';
import {
  ImageAnnotationLayer,
  type ImageRegionDraft,
} from './ImageAnnotationLayer';
import {
  ReviewImageMetadata,
  type ReviewImageDimensions,
} from './ReviewImageMetadata';
import {
  exportShapesFromAnchor,
  subRegionFromDraft,
} from './imageAnnotationExport';
import { canLinkImageNote } from './imageRegionBinding';
import { convertRegionShape } from './imageRegionGeometryEdit';
import {
  loadImageElement,
  renderCropPngBase64,
  renderOverviewPngBase64,
} from './imageAnnotationRaster';
import type { ReviewMenuTargetContext } from './reviewMenuTarget';

export interface ReviewImagePaneProps {
  workItemId: string;
  file: ReviewFileEntry;
  annotations: readonly ReviewAnnotation[];
  activeAnnotationId: string | null;
  currentRound?: number;
  imageRegions?: readonly ReviewImageRegion[];
  selectedRegionId?: string | null;
  editingNoteId?: string | null;
  regionBindingBusy?: boolean;
  onNewImageNote?: () => void;
  onEditRegion?: (id: string | null) => void;
  onSetRegionLink?: (
    annotationId: string,
    regionId: string,
    linked: boolean
  ) => void;
  onMutateRegion?: (mutation: ReviewImageRegionMutation) => Promise<boolean>;
  onSelectAnnotation: (id: string) => void;
  onRegisterExporter: (
    exporter: (() => Promise<ReviewSubmitAttachmentInput[]>) | null
  ) => void;
  onContextMenuTarget: (
    ctx: ReviewMenuTargetContext,
    pos: { x: number; y: number }
  ) => void;
}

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

/** Converts the lazily fetched base64 payload into a revocable object URL. */
function useBlobObjectUrl(
  blob: ReviewFileBlobResponse | null | undefined
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const base64 = blob?.content_base64;
  const mediaType = blob?.media_type;

  useEffect(() => {
    if (!base64) {
      setUrl(null);
      return;
    }
    let objectUrl: string | null = null;
    try {
      if (
        typeof URL === 'undefined' ||
        typeof URL.createObjectURL !== 'function'
      ) {
        throw new Error('object URLs unavailable');
      }
      objectUrl = objectUrlFromBase64(
        base64,
        mediaType || 'application/octet-stream'
      );
      setUrl(objectUrl);
    } catch {
      setUrl(
        `data:${mediaType || 'application/octet-stream'};base64,${base64}`
      );
    }
    return () => {
      if (objectUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [base64, mediaType]);

  return url;
}

const TOOLS: readonly ReviewShape[] = ['rect', 'ellipse', 'arrow', 'freehand'];

/** Image review surface with lazy blob loading, comparison, and SVG regions. */
export function ReviewImagePane({
  workItemId,
  file,
  annotations,
  activeAnnotationId,
  currentRound = 1,
  imageRegions = [],
  selectedRegionId,
  editingNoteId,
  regionBindingBusy = false,
  onNewImageNote,
  onEditRegion,
  onSetRegionLink,
  onMutateRegion,
  onSelectAnnotation,
  onRegisterExporter,
  onContextMenuTarget,
}: ReviewImagePaneProps) {
  const { t } = useTranslation('panels');
  const hasBase = file.base_byte_size != null;
  const blockingNotice = file.snapshot_error
    ? 'snapshot'
    : file.content_omitted_by_budget
      ? 'budget'
      : file.too_large
        ? 'tooLarge'
        : null;
  const canLoadImage = !blockingNotice;
  const [displaySide, setDisplaySide] = useState<'new' | 'old'>('new');
  const [activeTool, setActiveTool] = useState<ReviewShape | 'select'>(
    'select'
  );
  const [redraw, setRedraw] = useState<{ id: string; revision: number } | null>(
    null
  );
  const [dimensionsBySide, setDimensionsBySide] = useState<
    Partial<Record<'new' | 'old', ReviewImageDimensions>>
  >({});
  const [newImageElement, setNewImageElement] =
    useState<HTMLImageElement | null>(null);

  useEffect(() => {
    setDisplaySide('new');
    setDimensionsBySide({});
    setNewImageElement(null);
  }, [file.file_path]);

  useEffect(() => {
    if (!hasBase && displaySide === 'old') setDisplaySide('new');
  }, [displaySide, hasBase]);

  const newBlobQuery = useReviewFileBlob(
    workItemId,
    file.file_path,
    'new',
    canLoadImage
  );
  const oldBlobQuery = useReviewFileBlob(
    workItemId,
    file.file_path,
    'old',
    canLoadImage && hasBase && displaySide === 'old'
  );
  const activeQuery = displaySide === 'old' ? oldBlobQuery : newBlobQuery;
  const newSrc = useBlobObjectUrl(newBlobQuery.data);
  const oldSrc = useBlobObjectUrl(oldBlobQuery.data);
  const activeSrc = displaySide === 'old' ? oldSrc : newSrc;
  const dimensions = dimensionsBySide[displaySide] ?? null;
  const newDimensions = dimensionsBySide.new ?? null;

  const exportableAnnotations = useMemo(
    () =>
      annotations.flatMap((annotation) => {
        if (
          annotation.state !== 'open' ||
          annotation.review_round !== currentRound ||
          annotation.anchor_kind !== 'image_region' ||
          annotation.anchor.file_path !== file.file_path
        ) {
          return [];
        }
        return [
          { annotation, anchor: annotation.anchor as ReviewImageRegionAnchor },
        ];
      }),
    [annotations, currentRound, file.file_path]
  );

  const handleImageLoad = useCallback(
    (image: HTMLImageElement) => {
      const nextDimensions = {
        naturalWidth: image.naturalWidth || image.width || 1,
        naturalHeight: image.naturalHeight || image.height || 1,
      };
      setDimensionsBySide((previous) => ({
        ...previous,
        [displaySide]: nextDimensions,
      }));
      if (displaySide === 'new') setNewImageElement(image);
    },
    [displaySide]
  );

  useEffect(() => {
    if (!newSrc || !newDimensions) {
      onRegisterExporter(null);
      return;
    }
    let cancelled = false;
    const exporter = async (): Promise<ReviewSubmitAttachmentInput[]> => {
      if (exportableAnnotations.length === 0) return [];
      const image = newImageElement ?? (await loadImageElement(newSrc));
      const shapesByMarker = new Map(
        exportableAnnotations.flatMap(({ anchor }) =>
          exportShapesFromAnchor(anchor).map(
            (shape) => [JSON.stringify(shape), shape] as const
          )
        )
      );
      const shapes = [...shapesByMarker.values()];
      const overview = await renderOverviewPngBase64({
        image,
        naturalWidth: newDimensions.naturalWidth,
        naturalHeight: newDimensions.naturalHeight,
        shapes,
      });
      const attachments: ReviewSubmitAttachmentInput[] = [
        { annotation_id: null, kind: 'overview', png_b64: overview },
      ];
      for (const { annotation, anchor } of exportableAnnotations) {
        if (cancelled) break;
        const regions = [
          anchor.bbox_px,
          ...(anchor.extra_regions ?? []).map((region) => region.bbox_px),
        ];
        const left = Math.min(...regions.map((region) => region.x));
        const top = Math.min(...regions.map((region) => region.y));
        const right = Math.max(...regions.map((region) => region.x + region.w));
        const bottom = Math.max(
          ...regions.map((region) => region.y + region.h)
        );
        attachments.push({
          annotation_id: annotation.id,
          kind: 'crop',
          png_b64: await renderCropPngBase64({
            image,
            naturalWidth: newDimensions.naturalWidth,
            naturalHeight: newDimensions.naturalHeight,
            bboxPx: { x: left, y: top, w: right - left, h: bottom - top },
          }),
        });
      }
      return attachments;
    };
    onRegisterExporter(exporter);
    return () => {
      cancelled = true;
      onRegisterExporter(null);
    };
  }, [
    exportableAnnotations,
    newDimensions,
    newImageElement,
    newSrc,
    onRegisterExporter,
  ]);

  const fileRegions = imageRegions.filter(
    (region) =>
      region.anchor.file_path === file.file_path &&
      region.anchor.head_sha256 === file.head_sha256
  );
  const selectedRegion = fileRegions.find(
    (region) =>
      region.id === selectedRegionId && region.review_round === currentRound
  );
  const redrawTarget =
    redraw && selectedRegion?.id === redraw.id ? redraw : null;
  const editingNote = annotations.find(
    (note) =>
      note.id === editingNoteId && canLinkImageNote(note, file, currentRound)
  );

  useEffect(() => {
    if (editingNoteId) setDisplaySide('new');
  }, [editingNoteId]);

  useEffect(() => {
    if (selectedRegionId) {
      setRedraw(null);
      setActiveTool('select');
    }
  }, [selectedRegionId]);

  function updateRegion(
    region: ReviewImageRegion,
    geometry: ReviewImageSubRegion
  ) {
    return onMutateRegion?.({
      action: 'update',
      region_id: region.id,
      expected_revision: region.revision,
      geometry,
    });
  }

  async function handleDrawComplete(draft: ImageRegionDraft) {
    if (!onMutateRegion || !file.head_sha256) return;
    const geometry = subRegionFromDraft(draft);
    const saved = await onMutateRegion(
      redrawTarget
        ? {
            action: 'update',
            region_id: redrawTarget.id,
            expected_revision: redrawTarget.revision,
            geometry,
          }
        : {
            action: 'create',
            review_round: currentRound,
            anchor: {
              ...geometry,
              v: 1,
              file_path: file.file_path,
              natural_width: draft.naturalWidth,
              natural_height: draft.naturalHeight,
              marker_index: 0,
              head_sha256: file.head_sha256,
              base_label: file.base_label,
            },
          }
    );
    if (saved) {
      setRedraw(null);
      setActiveTool('select');
    }
  }

  const emitShapeContextMenu = useCallback(
    (annotation: ReviewAnnotation | null, pos: { x: number; y: number }) => {
      const anchor = annotation ? imageRegionAnchorOf(annotation) : null;
      onContextMenuTarget(
        {
          kind: 'image_region',
          filePath: file.file_path,
          artifactId: file.artifact_id,
          annotationId: annotation?.id ?? null,
          annotation,
          region: anchor,
          headSha256: file.head_sha256,
          baseLabel: file.base_label,
        },
        pos
      );
    },
    [file, onContextMenuTarget]
  );

  const activeError = activeQuery.error;
  const isLoading = canLoadImage && activeQuery.isLoading;
  const linkedNoteIds = new Set(
    fileRegions.flatMap((region) => region.annotation_ids)
  );
  const layerAnnotations =
    displaySide === 'new'
      ? annotations.filter(
          (note) =>
            !linkedNoteIds.has(note.id) &&
            note.anchor_kind === 'image_region' &&
            note.anchor.file_path === file.file_path
        )
      : [];
  const canAnnotate =
    displaySide === 'new' && Boolean(dimensions) && canLoadImage;
  const drawingEnabled =
    canAnnotate &&
    Boolean(onMutateRegion && file.head_sha256) &&
    !regionBindingBusy;

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      data-testid="review-image-pane"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-1 border-b border-border px-3 py-1">
        {hasBase ? (
          <div
            className="mr-2 flex items-center gap-1"
            aria-label={t('review.imageComparison')}
          >
            {(['old', 'new'] as const).map((side) => (
              <Button
                key={side}
                type="button"
                size="xs"
                variant={displaySide === side ? 'secondary' : 'ghost'}
                aria-pressed={displaySide === side}
                onClick={() => {
                  setDisplaySide(side);
                  if (side === 'old') onEditRegion?.(null);
                }}
              >
                {side === 'old' ? t('review.before') : t('review.after')}
              </Button>
            ))}
          </div>
        ) : null}
        {canAnnotate ? (
          <div
            className="flex flex-wrap items-center gap-1"
            aria-label={t('review.annotationTools')}
          >
            <Button
              type="button"
              size="xs"
              variant={activeTool === 'select' ? 'secondary' : 'ghost'}
              aria-pressed={activeTool === 'select'}
              onClick={() => {
                setRedraw(null);
                setActiveTool('select');
              }}
            >
              {t('review.toolSelect')}
            </Button>
            {onNewImageNote ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={onNewImageNote}
              >
                {t('review.newImageNote')}
              </Button>
            ) : null}
            {selectedRegion ? (
              <>
                <select
                  aria-label={t('review.imageRegionShape')}
                  value={selectedRegion.anchor.shape}
                  disabled={regionBindingBusy}
                  className="raised-control h-6 rounded-md px-1.5 text-xs text-foreground"
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    const shape = TOOLS.find((tool) => tool === value);
                    if (shape && shape !== selectedRegion.anchor.shape) {
                      setRedraw(null);
                      setActiveTool('select');
                      void updateRegion(
                        selectedRegion,
                        convertRegionShape(selectedRegion.anchor, shape)
                      );
                    }
                  }}
                >
                  {TOOLS.map((tool) => (
                    <option key={tool} value={tool}>
                      {t(`review.tool${tool[0].toUpperCase()}${tool.slice(1)}`)}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={regionBindingBusy}
                  onClick={() => {
                    setRedraw({
                      id: selectedRegion.id,
                      revision: selectedRegion.revision,
                    });
                    setActiveTool(selectedRegion.anchor.shape);
                  }}
                >
                  {t('review.redrawImageRegion')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={regionBindingBusy}
                  onClick={() =>
                    void onMutateRegion?.({
                      action: 'delete',
                      region_id: selectedRegion.id,
                      expected_revision: selectedRegion.revision,
                    })
                  }
                >
                  {t('review.deleteImageRegion')}
                </Button>
              </>
            ) : null}
            {TOOLS.map((tool) => (
              <Button
                key={tool}
                type="button"
                size="xs"
                variant={activeTool === tool ? 'secondary' : 'ghost'}
                aria-pressed={activeTool === tool}
                data-testid={`image-tool-${tool}`}
                disabled={!drawingEnabled}
                onClick={() => {
                  setRedraw(null);
                  setActiveTool(tool);
                }}
              >
                {t(`review.tool${tool[0].toUpperCase()}${tool.slice(1)}`)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {blockingNotice ? (
          <div
            className="mx-auto max-w-xl rounded-md border border-border bg-card px-4 py-3"
            role="alert"
          >
            <p className="text-sm font-medium text-foreground">
              {blockingNotice === 'snapshot'
                ? t('review.snapshotError')
                : blockingNotice === 'budget'
                  ? t('review.contentOmittedByBudget')
                  : t('review.imageTooLarge')}
            </p>
            {file.snapshot_error ? (
              <p className="mt-1 break-words text-xs text-muted-foreground">
                {file.snapshot_error}
              </p>
            ) : null}
            <div className="mt-3">
              <ReviewImageMetadata file={file} dimensions={dimensions} />
            </div>
          </div>
        ) : activeError ? (
          <div
            className="mx-auto max-w-xl rounded-md border border-border bg-card px-4 py-3 text-sm"
            role="alert"
          >
            {t('review.imageLoadError')}
          </div>
        ) : (
          <div className="mx-auto max-w-5xl">
            {activeSrc ? (
              <div
                className={cn(
                  'flex w-full justify-center',
                  !dimensions && 'invisible h-px overflow-hidden'
                )}
              >
                <ImageAnnotationLayer
                  imageSrc={activeSrc}
                  naturalWidth={dimensions?.naturalWidth ?? 1}
                  naturalHeight={dimensions?.naturalHeight ?? 1}
                  activeTool={drawingEnabled ? activeTool : 'select'}
                  annotations={layerAnnotations}
                  activeAnnotationId={activeAnnotationId}
                  regions={displaySide === 'new' ? fileRegions : []}
                  activeRegionId={selectedRegionId}
                  readOnly={!drawingEnabled}
                  currentRound={currentRound}
                  onEditRegion={
                    canAnnotate && !editingNote ? onEditRegion : undefined
                  }
                  onTransformRegion={updateRegion}
                  regionControl={
                    canAnnotate && editingNote && onSetRegionLink
                      ? (region) => {
                          if (region.review_round !== currentRound)
                            return undefined;
                          const checked = region.annotation_ids.includes(
                            editingNote.id
                          );
                          return {
                            checked,
                            disabled: regionBindingBusy,
                            onChange: () =>
                              onSetRegionLink(
                                editingNote.id,
                                region.id,
                                !checked
                              ),
                          };
                        }
                      : undefined
                  }
                  onContextMenuRegion={(region, pos) => {
                    const annotation = annotations.find((note) =>
                      region.annotation_ids.includes(note.id)
                    );
                    onContextMenuTarget(
                      {
                        kind: 'image_region',
                        filePath: file.file_path,
                        artifactId: file.artifact_id,
                        annotationId: annotation?.id ?? null,
                        annotation,
                        region: region.anchor,
                        regionId: region.id,
                        headSha256: file.head_sha256,
                        baseLabel: file.base_label,
                      },
                      pos
                    );
                  }}
                  onDrawComplete={(draft) => void handleDrawComplete(draft)}
                  onSelectAnnotation={onSelectAnnotation}
                  onContextMenuShape={emitShapeContextMenu}
                  onImageLoad={handleImageLoad}
                />
              </div>
            ) : (
              <div className="rounded-md border border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
                {isLoading
                  ? t('review.loadingImage')
                  : t('review.imageUnavailable')}
              </div>
            )}
            {dimensions ? (
              <div className="mt-3 flex justify-center">
                <ReviewImageMetadata file={file} dimensions={dimensions} />
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
