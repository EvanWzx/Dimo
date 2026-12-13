import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ReviewAnnotation,
  ReviewAnnotationAnchor,
  ReviewAnnotationAnchorKind,
  ReviewImageRegionMutation,
  ReviewSubmissionResult,
} from 'shared/types';

import { AnchoredCommentEditor } from '@/components/diff/AnchoredCommentEditor';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import { useOperationsDeskSnapshot } from '@/hooks/useOperationsDesk';
import {
  useReviewAnnotations,
  useReviewFiles,
  useReviewMutations,
} from '@/hooks/useReviewStudio';
import {
  ReviewAnnotationsSidebar,
  ReviewAnnotationsSidebarContext,
} from './ReviewAnnotationsSidebar';
import { ReviewContextMenu } from './ReviewContextMenu';
import { ReviewDecisionBar } from './ReviewDecisionBar';
import { ReviewDispatchDialog } from './ReviewDispatchDialog';
import { ReviewStudioHeader } from './ReviewStudioHeader';
import { ReviewStudioMediaPane } from './ReviewStudioMediaPane';
import {
  useReviewStudioMenu,
  useReviewStudioSubmit,
  useStudioHunkNavigation,
} from './reviewStudioInteraction';
import { countImageAttachments } from './reviewStudioAttachments';
import { canLinkImageNote } from './imageRegionBinding';

export interface ReviewStudioContentProps {
  container: 'dockview' | 'office_window';
  workItemId: string;
  projectId?: string;
  projectName?: string;
  initialArtifactId?: string | null;
  initialFilePath?: string | null;
  onWorkItemMaterialized?: (realWorkItemId: string) => void;
  onJumpToOffice?: () => void;
  onSubmitted?: (res: ReviewSubmissionResult) => void;
}

function annotationFilePath(annotation: ReviewAnnotation): string | null {
  const anchor = annotation.anchor as {
    file_path?: string | null;
  } | null;
  return anchor?.file_path ?? null;
}

/**
 * Studio composition shell shared by the dockview panel and the Offices
 * floating window. Owns file/tab state, submit/retry with `expected_round`
 * conflict protection, and legacy materialization passthrough; hunk
 * navigation and menu/draft interaction live in `reviewStudioInteraction`.
 */
export function ReviewStudioContent({
  container,
  workItemId,
  projectId,
  projectName,
  initialArtifactId,
  initialFilePath,
  onWorkItemMaterialized,
  onJumpToOffice,
  onSubmitted,
}: ReviewStudioContentProps) {
  const { t } = useTranslation('panels');
  const queryClient = useQueryClient();

  const filesQuery = useReviewFiles(workItemId);
  const annotationsQuery = useReviewAnnotations(workItemId);
  const filesData = filesQuery.data ?? null;
  const effectiveProjectId = projectId ?? filesData?.project_id ?? undefined;

  const workItemQuery = useQuery({
    queryKey: ['operationsDeskWorkItem', workItemId],
    enabled: Boolean(workItemId),
    queryFn: () => operationsDeskApi.getWorkItem(workItemId),
    staleTime: 5_000,
    retry: 1,
  });
  const snapshotQuery = useOperationsDeskSnapshot(effectiveProjectId ?? null);

  const mutations = useReviewMutations(workItemId, { onWorkItemMaterialized });

  const files = useMemo(() => filesData?.files ?? [], [filesData]);
  const annotations = useMemo(
    () => annotationsQuery.data?.annotations ?? [],
    [annotationsQuery.data]
  );
  const imageRegions = annotationsQuery.data?.image_regions ?? [];
  const currentRound =
    filesData?.current_round ?? annotationsQuery.data?.current_round ?? 1;

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(
    initialFilePath ?? null
  );
  // Reset the file selection when the shell is re-targeted mid-flight.
  const [lastTargetKey, setLastTargetKey] = useState(
    `${workItemId}|${initialFilePath ?? ''}`
  );
  const targetKey = `${workItemId}|${initialFilePath ?? ''}`;
  if (targetKey !== lastTargetKey) {
    setLastTargetKey(targetKey);
    setSelectedFilePath(initialFilePath ?? null);
  }

  const activeFile = useMemo(() => {
    if (files.length === 0) return null;
    if (selectedFilePath) {
      const hit = files.find((file) => file.file_path === selectedFilePath);
      if (hit) return hit;
    }
    if (initialArtifactId) {
      const hit = files.find((file) => file.artifact_id === initialArtifactId);
      if (hit) return hit;
    }
    if (initialFilePath) {
      const hit = files.find((file) => file.file_path === initialFilePath);
      if (hit) return hit;
    }
    return files[0];
  }, [files, selectedFilePath, initialArtifactId, initialFilePath]);

  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(
    null
  );
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('split');
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [newImageNotePath, setNewImageNotePath] = useState<string | null>(null);
  const [imageNoteError, setImageNoteError] = useState<string | null>(null);
  const [regionBindingError, setRegionBindingError] = useState<string | null>(
    null
  );
  const regionWrite = useRef(false);
  const imageFile = activeFile?.kind === 'image' ? activeFile : null;
  const editedRegion = imageRegions.find(
    (region) =>
      region.id === selectedRegionId &&
      region.review_round === currentRound &&
      region.anchor.file_path === imageFile?.file_path &&
      region.anchor.head_sha256 === imageFile.head_sha256
  );
  const isCreatingImageNote =
    imageFile !== null && newImageNotePath === imageFile.file_path;
  const regionBindingBusy = mutations.mutateImageRegion.isPending;
  const linkableNotes = useMemo(
    () =>
      imageFile
        ? annotations.filter((note) =>
            canLinkImageNote(note, imageFile, currentRound)
          )
        : [],
    [annotations, currentRound, imageFile]
  );

  function selectFile(path: string) {
    setSelectedFilePath(path);
    setEditingId(null);
    setSelectedRegionId(null);
    setNewImageNotePath(null);
    setRegionBindingError(null);
  }

  function editRegion(id: string | null) {
    if (id) setEditingId(null);
    setSelectedRegionId(id);
    setNewImageNotePath(null);
    setRegionBindingError(null);
  }

  function startImageNote() {
    if (!imageFile) return;
    setEditingId(null);
    setImageNoteError(null);
    setNewImageNotePath(imageFile.file_path);
  }

  async function mutateImageRegion(mutation: ReviewImageRegionMutation) {
    if (regionWrite.current) return false;
    regionWrite.current = true;
    setRegionBindingError(null);
    try {
      const result = await mutations.mutateImageRegion.mutateAsync(mutation);
      if (mutation.action === 'create' && result.region && !editingId)
        editRegion(result.region.id);
      if (mutation.action === 'delete') editRegion(null);
      return true;
    } catch (error) {
      setRegionBindingError(
        error instanceof Error ? error.message : String(error)
      );
      return false;
    } finally {
      regionWrite.current = false;
    }
  }

  function setRegionLink(
    annotationId: string,
    regionId: string,
    linked: boolean
  ) {
    if (!linkableNotes.some((note) => note.id === annotationId)) return;
    void mutateImageRegion({
      action: 'set_link',
      annotation_id: annotationId,
      region_id: regionId,
      linked,
    });
  }

  const {
    rootRef,
    focusProps,
    activeHunkIndex,
    hunkCount,
    reportHunkCount,
    moveHunk,
  } = useStudioHunkNavigation({
    activeFileKind: activeFile?.kind ?? null,
    activeFilePath: activeFile?.file_path ?? null,
    hotkeysBlocked: dispatchOpen,
  });

  const createAnnotation = useCallback(
    async (
      anchorKind: ReviewAnnotationAnchorKind,
      anchor: ReviewAnnotationAnchor,
      artifactId: string | null | undefined,
      body: string,
      imageRegionId?: string
    ) => {
      await mutations.createAnnotation.mutateAsync({
        anchorKind,
        anchor,
        ...(artifactId ? { artifactId } : {}),
        body,
        ...(imageRegionId ? { imageRegionId } : {}),
      });
    },
    [mutations.createAnnotation]
  );

  const {
    menuState,
    openPaneContextMenu,
    openAnnotationContextMenu,
    closeMenu,
    menuAddAnnotation,
    draft,
    draftError,
    isSavingDraft,
    saveDraft,
    cancelDraft,
  } = useReviewStudioMenu({
    workItemId,
    projectId: effectiveProjectId,
    createAnnotation,
  });

  const handleSelectAnnotation = useCallback(
    (annotation: ReviewAnnotation) => {
      const path = annotationFilePath(annotation);
      if (path && files.some((file) => file.file_path === path)) {
        setSelectedFilePath(path);
      }
      setActiveAnnotationId(annotation.id);
    },
    [files]
  );

  const sidebarController = useMemo(
    () => ({
      currentRound,
      editingId,
      requestEdit: (id: string) => {
        const note = annotations.find((item) => item.id === id);
        if (note) handleSelectAnnotation(note);
        setSelectedRegionId(null);
        setNewImageNotePath(null);
        setRegionBindingError(null);
        setEditingId(id);
      },
      clearEditing: () => {
        setEditingId(null);
        setRegionBindingError(null);
      },
    }),
    [annotations, currentRound, editingId, handleSelectAnnotation]
  );

  async function saveImageNote(body: string) {
    if (!imageFile) return;
    setImageNoteError(null);
    try {
      await createAnnotation(
        'artifact',
        { v: 1, file_path: imageFile.file_path },
        imageFile.artifact_id,
        body,
        editedRegion?.id
      );
      setSelectedRegionId(null);
      setNewImageNotePath(null);
    } catch (error) {
      setImageNoteError(error instanceof Error ? error.message : String(error));
    }
  }

  const {
    submitError,
    isSubmitting,
    submitDecision: handleSubmitDecision,
    retry: handleRetryDelivery,
  } = useReviewStudioSubmit({
    queryClient,
    workItemId,
    files,
    annotations,
    currentRound,
    submitReview: mutations.submitReview,
    retryDelivery: mutations.retryDelivery,
    onSubmitted,
  });

  const workItem = workItemQuery.data ?? null;
  const headShaByFile = useMemo(() => {
    const map = new Map<string, string>();
    for (const file of files) {
      if (file.head_sha256) map.set(file.file_path, file.head_sha256);
    }
    return map;
  }, [files]);
  const openAnnotationCount = useMemo(
    () =>
      annotations.filter(
        (annotation) =>
          annotation.state === 'open' &&
          annotation.review_round === currentRound
      ).length,
    [annotations, currentRound]
  );
  const imageAttachmentCount = useMemo(
    () => countImageAttachments(files, annotations, currentRound),
    [annotations, currentRound, files]
  );
  const allowedTargetKinds = useMemo(
    () => filesData?.allowed_target_kinds ?? [],
    [filesData]
  );
  const availableBots = useMemo(
    () => snapshotQuery.snapshot?.available_bots ?? [],
    [snapshotQuery.snapshot]
  );
  const menuAnnotation = menuState?.target.annotation ?? null;
  const menuAnnotationEditable = Boolean(
    menuAnnotation &&
      menuAnnotation.state !== 'sent' &&
      menuAnnotation.review_round >= currentRound
  );

  const noopRegisterExporter = useCallback(() => {}, []);

  const menuLocation = menuState?.target.location;
  const menuRegion =
    menuLocation?.kind === 'image_region'
      ? imageRegions.find(
          (region) =>
            region.id === menuLocation.regionId &&
            region.review_round === currentRound &&
            region.anchor.head_sha256 === imageFile?.head_sha256
        )
      : undefined;

  if (filesQuery.isError) {
    return (
      <div
        className="flex h-full items-center justify-center bg-background p-6 text-sm text-destructive"
        role="alert"
        data-testid="review-studio-error"
      >
        {t('review.loadError')}
      </div>
    );
  }

  const statusLabel = workItem
    ? t(`operationsDesk.columns.${workItem.status}.title`)
    : null;
  const hunkCurrent =
    hunkCount > 0 ? Math.min(activeHunkIndex + 1, hunkCount) : 0;

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-col bg-background text-foreground outline-none"
      data-testid="review-studio-content"
      data-container={container}
      tabIndex={-1}
      {...focusProps}
    >
      <ReviewStudioHeader
        title={workItem?.title ?? null}
        projectName={projectName}
        currentRound={currentRound}
        statusLabel={statusLabel}
        includesNonBotChanges={Boolean(filesData?.includes_non_bot_changes)}
        files={files}
        activeFilePath={activeFile?.file_path ?? null}
        onSelectFile={selectFile}
        showHunkNav={activeFile?.kind === 'text'}
        hunkCurrent={hunkCurrent}
        hunkCount={hunkCount}
        onPrevHunk={() => moveHunk(-1)}
        onNextHunk={() => moveHunk(1)}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        onJumpToOffice={onJumpToOffice}
      />

      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          {filesData?.workspace_missing ? (
            <p
              className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
              data-testid="workspace-missing-banner"
            >
              {t('review.workspaceMissingNotice')}
            </p>
          ) : null}
          <div className="min-h-0 flex-1">
            {!activeFile ? (
              <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                {filesQuery.isLoading ? '…' : t('review.filesEmpty')}
              </div>
            ) : (
              <ReviewStudioMediaPane
                workItemId={workItemId}
                file={activeFile}
                annotations={annotations}
                currentRound={currentRound}
                activeAnnotationId={activeAnnotationId}
                activeHunkIndex={activeHunkIndex}
                viewMode={viewMode}
                projectId={effectiveProjectId ?? ''}
                onHunkCountChange={reportHunkCount}
                onCreateAnnotation={createAnnotation}
                imageEditing={{
                  imageRegions,
                  selectedRegionId: editedRegion?.id,
                  editingNoteId: editingId,
                  regionBindingBusy,
                  onNewImageNote: startImageNote,
                  onEditRegion: editRegion,
                  onSetRegionLink: setRegionLink,
                  onMutateRegion: mutateImageRegion,
                }}
                onSelectAnnotation={setActiveAnnotationId}
                onRegisterExporter={noopRegisterExporter}
                onContextMenuTarget={openPaneContextMenu}
              />
            )}
          </div>
          {draft ? (
            <div
              className="border-t border-border px-3 py-2"
              data-testid="menu-draft-composer"
            >
              <p className="mb-1 font-mono text-xs text-muted-foreground">
                {draft.label}
              </p>
              <AnchoredCommentEditor
                projectId={effectiveProjectId}
                autoFocus
                isSubmitting={isSavingDraft}
                submitLabel={t('review.addAnnotation')}
                cancelLabel={t('review.cancel')}
                onCancel={cancelDraft}
                onSave={saveDraft}
              />
              {draftError ? (
                <p className="mt-1 text-xs text-destructive" role="alert">
                  {draftError}
                </p>
              ) : null}
            </div>
          ) : null}
        </main>
        <div className="w-72 shrink-0 border-l border-border">
          <ReviewAnnotationsSidebarContext.Provider value={sidebarController}>
            <ReviewAnnotationsSidebar
              annotations={annotations}
              currentFilesHeadSha={headShaByFile}
              activeAnnotationId={activeAnnotationId}
              projectId={effectiveProjectId ?? ''}
              regionBinding={
                editedRegion && !isCreatingImageNote
                  ? {
                      noteIds: linkableNotes.map((note) => note.id),
                      linkedNoteIds: editedRegion.annotation_ids,
                      busy: regionBindingBusy,
                      onSetLink: (id, linked) =>
                        setRegionLink(id, editedRegion.id, linked),
                      onClose: () => editRegion(null),
                      onNewNote: startImageNote,
                    }
                  : undefined
              }
              bindingError={regionBindingError}
              draft={
                isCreatingImageNote ? (
                  <AnchoredCommentEditor
                    projectId={effectiveProjectId}
                    placeholder={t('review.notePlaceholder')}
                    autoFocus
                    isSubmitting={mutations.createAnnotation.isPending}
                    submitLabel={t('review.addAnnotation')}
                    cancelLabel={t('review.cancel')}
                    onCancel={() => {
                      setNewImageNotePath(null);
                      setImageNoteError(null);
                    }}
                    onSave={saveImageNote}
                  />
                ) : undefined
              }
              draftError={imageNoteError}
              onSelect={handleSelectAnnotation}
              onUpdate={async (id, patch) => {
                await mutations.updateAnnotation.mutateAsync({
                  annotationId: id,
                  ...patch,
                });
              }}
              onDelete={async (id) => {
                await mutations.deleteAnnotation.mutateAsync(id);
              }}
              onContextMenuAnnotation={openAnnotationContextMenu}
            />
          </ReviewAnnotationsSidebarContext.Provider>
        </div>
      </div>

      <ReviewDecisionBar
        latestSubmission={filesData?.latest_submission ?? null}
        isRetryingDelivery={mutations.retryDelivery.isPending}
        onRetryDelivery={handleRetryDelivery}
        submitError={submitError}
        isSubmitting={isSubmitting}
        archiveEnabled={workItem?.status === 'completed'}
        requestChangesEnabled={allowedTargetKinds.length > 0}
        onApprove={() => void handleSubmitDecision('approve')}
        onArchive={() => void handleSubmitDecision('archive')}
        onRequestChanges={() => setDispatchOpen(true)}
      />

      <ReviewDispatchDialog
        open={dispatchOpen}
        onOpenChange={setDispatchOpen}
        reviewRound={currentRound}
        allowedTargetKinds={allowedTargetKinds}
        availableBots={availableBots}
        defaultTargetMemberId={filesData?.default_target_member_id ?? null}
        legacySessionLabel={filesData?.legacy_session_label ?? null}
        openAnnotationCount={openAnnotationCount}
        imageAttachmentPreviewCount={imageAttachmentCount}
        isSubmitting={isSubmitting}
        onConfirm={async (payload) => {
          const failure = await handleSubmitDecision(
            'request_changes',
            payload
          );
          if (failure) {
            throw new Error(failure);
          }
        }}
      />

      {menuState ? (
        <ReviewContextMenu
          surface={menuState.surface}
          position={menuState.position}
          target={menuState.target}
          onClose={closeMenu}
          onAddAnnotation={
            menuState.surface === 'diff_or_image' &&
            (menuLocation?.kind !== 'image_region' ||
              !menuLocation.regionId ||
              menuRegion)
              ? menuAddAnnotation
              : undefined
          }
          onEditRegion={
            menuRegion ? () => editRegion(menuRegion.id) : undefined
          }
          onEditAnnotation={
            menuAnnotationEditable
              ? (id) => sidebarController.requestEdit(id)
              : undefined
          }
          onToggleResolve={
            menuAnnotationEditable
              ? (id, next) => {
                  void mutations.updateAnnotation.mutateAsync({
                    annotationId: id,
                    state: next,
                  });
                }
              : undefined
          }
          onDeleteAnnotation={
            menuAnnotationEditable
              ? (id) => {
                  void mutations.deleteAnnotation.mutateAsync(id);
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}
