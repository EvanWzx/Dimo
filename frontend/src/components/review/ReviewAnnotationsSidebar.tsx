import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type {
  ReviewAnnotation,
  ReviewArtifactAnchor,
  ReviewImageRegionAnchor,
  ReviewTextRangeAnchor,
} from 'shared/types';

import { AnchoredCommentEditor } from '@/components/diff/AnchoredCommentEditor';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ReviewAnnotationsSidebarProps {
  annotations: readonly ReviewAnnotation[];
  currentFilesHeadSha: ReadonlyMap<string, string>;
  activeAnnotationId: string | null;
  projectId: string;
  draft?: ReactNode;
  draftError?: string | null;
  bindingError?: string | null;
  regionBinding?: {
    noteIds: readonly string[];
    linkedNoteIds: readonly string[];
    busy: boolean;
    onSetLink: (id: string, linked: boolean) => void;
    onClose: () => void;
    onNewNote?: () => void;
  };
  onSelect: (annotation: ReviewAnnotation) => void;
  onUpdate: (
    id: string,
    patch: { body?: string; state?: 'open' | 'resolved' }
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onContextMenuAnnotation: (
    annotation: ReviewAnnotation,
    pos: { x: number; y: number }
  ) => void;
}

/**
 * Shell-provided controller for the sidebar. `currentRound` is the
 * authoritative work-item round from `ops_desk.review.files` — without it the
 * sidebar falls back to the highest round present in the annotation list,
 * which misclassifies a closed round once the new round is still empty.
 * `editingId` lets the Studio-level context menu open the inline editor for
 * one annotation without adding props to the sidebar contract.
 */
export interface ReviewAnnotationsSidebarController {
  currentRound: number | null;
  editingId: string | null;
  requestEdit: (id: string) => void;
  clearEditing: () => void;
}

export const ReviewAnnotationsSidebarContext =
  createContext<ReviewAnnotationsSidebarController | null>(null);

type SidebarFilter = 'open' | 'resolved';

function textAnchorOf(
  annotation: ReviewAnnotation
): ReviewTextRangeAnchor | null {
  if (annotation.anchor_kind !== 'text_range') return null;
  const anchor = annotation.anchor as ReviewTextRangeAnchor;
  return typeof anchor?.start_line === 'number' ? anchor : null;
}

function imageAnchorOf(
  annotation: ReviewAnnotation
): ReviewImageRegionAnchor | null {
  if (annotation.anchor_kind !== 'image_region') return null;
  const anchor = annotation.anchor as ReviewImageRegionAnchor;
  return typeof anchor?.bbox_norm?.x === 'number' ? anchor : null;
}

function artifactAnchorOf(
  annotation: ReviewAnnotation
): ReviewArtifactAnchor | null {
  if (annotation.anchor_kind !== 'artifact') return null;
  return (annotation.anchor as ReviewArtifactAnchor) ?? null;
}

function annotationFilePath(annotation: ReviewAnnotation): string | null {
  return (
    textAnchorOf(annotation)?.file_path ??
    imageAnchorOf(annotation)?.file_path ??
    artifactAnchorOf(annotation)?.file_path ??
    null
  );
}

function annotationHeadSha(annotation: ReviewAnnotation): string | null {
  return (
    textAnchorOf(annotation)?.head_sha256 ??
    imageAnchorOf(annotation)?.head_sha256 ??
    null
  );
}

function locationLabel(
  annotation: ReviewAnnotation,
  shapeLabel: (shape: string) => string,
  extraRegionsLabel: (count: number) => string
): string {
  const textAnchor = textAnchorOf(annotation);
  if (textAnchor) {
    return textAnchor.end_line !== textAnchor.start_line
      ? `L${textAnchor.start_line}–${textAnchor.end_line}`
      : `L${textAnchor.start_line}`;
  }
  const imageAnchor = imageAnchorOf(annotation);
  if (imageAnchor) {
    const base = shapeLabel(imageAnchor.shape);
    const extraCount = imageAnchor.extra_regions?.length ?? 0;
    return extraCount > 0 ? `${base} (${extraRegionsLabel(extraCount)})` : base;
  }
  return '';
}

/** Numbered annotation list with open/resolved filter and inline editing. */
export function ReviewAnnotationsSidebar({
  annotations,
  currentFilesHeadSha,
  activeAnnotationId,
  projectId,
  draft,
  draftError,
  bindingError,
  regionBinding,
  onSelect,
  onUpdate,
  onDelete,
  onContextMenuAnnotation,
}: ReviewAnnotationsSidebarProps) {
  const { t } = useTranslation('panels');
  const controller = useContext(ReviewAnnotationsSidebarContext);
  const [internalEditingId, setInternalEditingId] = useState<string | null>(
    null
  );
  const [filter, setFilter] = useState<SidebarFilter>('open');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const editingId = controller ? controller.editingId : internalEditingId;
  const requestEdit = useCallback(
    (id: string) => {
      setEditError(null);
      if (controller) controller.requestEdit(id);
      else setInternalEditingId(id);
    },
    [controller]
  );
  const clearEditing = useCallback(() => {
    setEditError(null);
    if (controller) controller.clearEditing();
    else setInternalEditingId(null);
  }, [controller]);

  const fallbackRound = useMemo(
    () =>
      annotations.reduce(
        (round, annotation) => Math.max(round, annotation.review_round),
        1
      ),
    [annotations]
  );
  const currentRound = controller?.currentRound ?? fallbackRound;

  const ordered = useMemo(
    () =>
      [...annotations].sort((a, b) => {
        if (a.created_at !== b.created_at) {
          return a.created_at < b.created_at ? -1 : 1;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      }),
    [annotations]
  );

  const numberById = useMemo(() => {
    const map = new Map<string, number>();
    ordered.forEach((annotation, index) => map.set(annotation.id, index + 1));
    return map;
  }, [ordered]);

  const counts = useMemo(() => {
    let open = 0;
    let closed = 0;
    for (const annotation of annotations) {
      if (annotation.state === 'open') open += 1;
      else closed += 1;
    }
    return { open, closed };
  }, [annotations]);

  const visible = useMemo(
    () =>
      ordered.filter((annotation) =>
        regionBinding
          ? regionBinding.noteIds.includes(annotation.id)
          : filter === 'open'
            ? annotation.state === 'open'
            : annotation.state !== 'open'
      ),
    [filter, ordered, regionBinding]
  );

  const shapeLabel = useCallback(
    (shape: string) => {
      const key = `tool${shape[0]?.toUpperCase() ?? ''}${shape.slice(1)}`;
      return t(`review.${key}`);
    },
    [t]
  );

  const extraRegionsLabel = useCallback(
    (count: number) => t('review.extraRegionsCount', { count }),
    [t]
  );

  const runAction = useCallback(
    async (id: string, action: () => Promise<void>) => {
      setPendingActionId(id);
      setActionError(null);
      try {
        await action();
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      } finally {
        setPendingActionId(null);
      }
    },
    []
  );

  const handleSaveEdit = useCallback(
    async (id: string, body: string) => {
      setIsSavingEdit(true);
      setEditError(null);
      try {
        await onUpdate(id, { body });
        clearEditing();
      } catch (error) {
        setEditError(error instanceof Error ? error.message : String(error));
      } finally {
        setIsSavingEdit(false);
      }
    },
    [clearEditing, onUpdate]
  );

  const stateLabel = (state: ReviewAnnotation['state']): string => {
    if (state === 'sent') return t('review.annotationStateSent');
    if (state === 'resolved') return t('review.annotationStateResolved');
    return t('review.annotationStateOpen');
  };

  return (
    <aside
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      data-testid="review-annotations-sidebar"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium">
          {t('review.annotationsTitle')}{' '}
          <span className="tabular-nums text-muted-foreground">
            ({annotations.length})
          </span>
        </h2>
        {regionBinding ? (
          <div className="ml-auto flex items-center gap-0.5">
            {regionBinding.onNewNote ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                aria-label={t('review.newImageNote')}
                disabled={regionBinding.busy}
                onClick={regionBinding.onNewNote}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              aria-label={t('review.closeImageRegionEdit')}
              disabled={regionBinding.busy}
              onClick={regionBinding.onClose}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : (
          <div
            className="ml-auto flex items-center gap-1"
            role="group"
            aria-label={t('review.annotationsTitle')}
          >
            <Button
              type="button"
              size="xs"
              variant={filter === 'open' ? 'secondary' : 'ghost'}
              aria-pressed={filter === 'open'}
              data-testid="filter-open"
              onClick={() => setFilter('open')}
            >
              {t('review.annotationStateOpen')}{' '}
              <span className="tabular-nums">{counts.open}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={filter === 'resolved' ? 'secondary' : 'ghost'}
              aria-pressed={filter === 'resolved'}
              data-testid="filter-resolved"
              onClick={() => setFilter('resolved')}
            >
              {t('review.annotationStateResolved')}{' '}
              <span className="tabular-nums">{counts.closed}</span>
            </Button>
          </div>
        )}
      </header>
      {draft ? (
        <div className="border-b border-border p-3">
          {draft}
          {draftError ? (
            <p className="mt-1 text-xs text-destructive" role="alert">
              {draftError}
            </p>
          ) : null}
        </div>
      ) : null}
      {bindingError ? (
        <p
          className="border-b border-border px-3 py-1.5 text-xs text-destructive"
          role="alert"
        >
          {bindingError}
        </p>
      ) : null}
      {actionError ? (
        <p
          className="border-b border-border px-3 py-1.5 text-xs text-destructive"
          role="alert"
        >
          {actionError}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <p className="px-3 py-4 text-xs text-muted-foreground">
            {t('review.annotationsEmpty')}
          </p>
        ) : (
          <ol className="flex flex-col gap-2 px-3 py-2">
            {visible.map((annotation) => {
              const isSent = annotation.state === 'sent';
              const isOlder = annotation.review_round < currentRound;
              const readOnly = isSent || isOlder;
              const isActive = annotation.id === activeAnnotationId;
              const isEditing = annotation.id === editingId;
              const filePath = annotationFilePath(annotation);
              const headSha = annotationHeadSha(annotation);
              const currentSha = filePath
                ? currentFilesHeadSha.get(filePath)
                : undefined;
              const isStale = Boolean(
                headSha && currentSha && headSha !== currentSha
              );
              const isPending = pendingActionId === annotation.id;
              const location = locationLabel(
                annotation,
                shapeLabel,
                extraRegionsLabel
              );
              const emitContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
                event.preventDefault();
                event.stopPropagation();
                onContextMenuAnnotation(annotation, {
                  x: event.clientX,
                  y: event.clientY,
                });
              };
              return (
                <li key={annotation.id}>
                  <article
                    data-testid={`sidebar-annotation-${annotation.id}`}
                    data-review-annotation-id={annotation.id}
                    data-readonly={readOnly || undefined}
                    data-older={isOlder || undefined}
                    data-active={isActive || undefined}
                    tabIndex={0}
                    className={cn(
                      'cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-left text-sm text-card-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      isActive && 'border-primary'
                    )}
                    onClick={() => onSelect(annotation)}
                    onKeyDown={(event) => {
                      if (
                        (event.key === 'Enter' || event.key === ' ') &&
                        event.target === event.currentTarget
                      ) {
                        event.preventDefault();
                        onSelect(annotation);
                      }
                    }}
                    onContextMenu={emitContextMenu}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      {regionBinding ? (
                        <input
                          type="checkbox"
                          aria-label={t('review.linkRegionToNote', {
                            note: annotation.body,
                          })}
                          checked={regionBinding.linkedNoteIds.includes(
                            annotation.id
                          )}
                          disabled={regionBinding.busy}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) =>
                            regionBinding.onSetLink(
                              annotation.id,
                              event.currentTarget.checked
                            )
                          }
                          className="m-0 cursor-pointer accent-primary disabled:cursor-default"
                        />
                      ) : null}
                      <span className="font-medium text-foreground tabular-nums">
                        #{numberById.get(annotation.id) ?? 0}
                      </span>
                      {filePath ? (
                        <span
                          className="max-w-40 truncate font-mono"
                          title={filePath}
                        >
                          {filePath}
                        </span>
                      ) : (
                        <span>{t('review.artifactScope')}</span>
                      )}
                      {location ? (
                        <span className="font-mono tabular-nums">
                          {location}
                        </span>
                      ) : null}
                      <span>{stateLabel(annotation.state)}</span>
                      {isOlder ? (
                        <span data-testid={`older-badge-${annotation.id}`}>
                          {t('review.olderRound')}
                        </span>
                      ) : null}
                      {isStale ? (
                        <span className="text-warning">
                          {t('review.stalePosition')}
                        </span>
                      ) : null}
                      {!readOnly && !isEditing && !regionBinding ? (
                        <span
                          className="ml-auto flex items-center gap-0.5"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            aria-label={t('review.editAnnotation')}
                            data-testid={`edit-${annotation.id}`}
                            disabled={isPending}
                            onClick={() => requestEdit(annotation.id)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          {annotation.state === 'open' ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              aria-label={t('review.resolveAnnotation')}
                              data-testid={`resolve-${annotation.id}`}
                              disabled={isPending}
                              onClick={() =>
                                void runAction(annotation.id, () =>
                                  onUpdate(annotation.id, {
                                    state: 'resolved',
                                  })
                                )
                              }
                            >
                              <Check className="h-3.5 w-3.5" />
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              aria-label={t('review.reopenAnnotation')}
                              data-testid={`reopen-${annotation.id}`}
                              disabled={isPending}
                              onClick={() =>
                                void runAction(annotation.id, () =>
                                  onUpdate(annotation.id, { state: 'open' })
                                )
                              }
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            aria-label={t('review.deleteAnnotation')}
                            data-testid={`delete-${annotation.id}`}
                            disabled={isPending}
                            onClick={() =>
                              void runAction(annotation.id, () =>
                                onDelete(annotation.id)
                              )
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </span>
                      ) : null}
                    </div>
                    {isEditing ? (
                      <div
                        className="mt-2"
                        data-testid={`editor-${annotation.id}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <AnchoredCommentEditor
                          initialText={annotation.body}
                          projectId={projectId}
                          autoFocus
                          isSubmitting={isSavingEdit}
                          submitLabel={t('review.saveAnnotation')}
                          cancelLabel={t('review.cancel')}
                          onCancel={clearEditing}
                          onSave={(body) => handleSaveEdit(annotation.id, body)}
                        />
                        {editError ? (
                          <p
                            className="mt-1 text-xs text-destructive"
                            role="alert"
                          >
                            {editError}
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-1 whitespace-pre-wrap text-sm">
                        {annotation.body}
                      </p>
                    )}
                  </article>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </aside>
  );
}
