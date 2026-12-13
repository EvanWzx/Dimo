import {
  useCallback,
  useEffect,
  useState,
  useRef,
  type FocusEvent as ReactFocusEvent,
  type RefObject,
} from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import type {
  ReviewAnnotation,
  ReviewAnnotationAnchor,
  ReviewAnnotationAnchorKind,
  ReviewFileEntry,
  ReviewFileKind,
  ReviewSubmissionResult,
  ReviewTargetKind,
  ReviewTextRangeAnchor,
  ReworkMode,
} from 'shared/types';
import type { QueryClient } from '@tanstack/react-query';

import type { useReviewMutations } from '@/hooks/useReviewStudio';
import type {
  ReviewContextMenuTarget,
  ReviewMenuTargetContext,
} from './reviewMenuTarget';
import { collectReviewSubmitAttachments } from './reviewStudioAttachments';

type ReviewMutations = ReturnType<typeof useReviewMutations>;

export type ReviewMenuSurface =
  | 'diff_or_image'
  | 'annotation_item'
  | 'queue_row';

export interface ReviewStudioMenuState {
  surface: ReviewMenuSurface;
  position: { x: number; y: number };
  target: ReviewContextMenuTarget;
}

export interface ReviewStudioDraftState {
  anchorKind: ReviewAnnotationAnchorKind;
  anchor: ReviewAnnotationAnchor;
  artifactId: string | null;
  imageRegionId?: string;
  label: string;
}

/**
 * Focus/pointer tracking scoped to the studio root plus the F7 / Shift+F7
 * hunk navigator. The hotkeys are live only while focus or the last pointer
 * interaction is inside the studio surface, a text file is active, hunks
 * exist, and no blocking overlay (the dispatch dialog) is open.
 */
export function useStudioHunkNavigation({
  activeFileKind,
  activeFilePath,
  hotkeysBlocked,
}: {
  activeFileKind: ReviewFileKind | null;
  activeFilePath: string | null;
  hotkeysBlocked: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [focusWithin, setFocusWithin] = useState(false);
  const [pointerWithin, setPointerWithin] = useState(false);
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [hunkCount, setHunkCount] = useState(0);

  useEffect(() => {
    const onDocumentPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      setPointerWithin(
        event.target instanceof Node && root.contains(event.target)
      );
    };
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    };
  }, []);

  const studioHasFocus = focusWithin || pointerWithin;

  const onFocusCapture = useCallback(() => setFocusWithin(true), []);
  const onBlurCapture = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !rootRef.current?.contains(next)) {
        setFocusWithin(false);
      }
    },
    []
  );

  // The active hunk resets per file; the hunk count itself is owned by the
  // mounted pane, which reports it on every change — resetting it here would
  // clobber the pane's report because child effects fire before parent
  // effects in the same commit.
  useEffect(() => {
    setActiveHunkIndex(0);
  }, [activeFilePath]);
  useEffect(() => {
    setActiveHunkIndex((index) =>
      hunkCount > 0 ? Math.min(index, hunkCount - 1) : 0
    );
  }, [hunkCount]);

  const moveHunk = useCallback(
    (delta: number) => {
      setActiveHunkIndex((index) => {
        if (hunkCount <= 0) return 0;
        return (index + delta + hunkCount) % hunkCount;
      });
    },
    [hunkCount]
  );

  const hotkeysEnabled =
    studioHasFocus &&
    !hotkeysBlocked &&
    hunkCount > 0 &&
    activeFileKind === 'text';

  useHotkeys(
    'f7',
    (event) => {
      event.preventDefault();
      moveHunk(1);
    },
    { enabled: hotkeysEnabled },
    [moveHunk]
  );
  useHotkeys(
    'shift+f7',
    (event) => {
      event.preventDefault();
      moveHunk(-1);
    },
    { enabled: hotkeysEnabled },
    [moveHunk]
  );

  return {
    rootRef: rootRef as RefObject<HTMLDivElement | null>,
    focusProps: { onFocusCapture, onBlurCapture },
    studioHasFocus,
    activeHunkIndex,
    hunkCount,
    reportHunkCount: setHunkCount,
    moveHunk,
  };
}

/** Context-menu open state plus the menu-triggered annotation draft flow. */
export function useReviewStudioMenu({
  workItemId,
  projectId,
  createAnnotation,
}: {
  workItemId: string;
  projectId?: string;
  createAnnotation: (
    anchorKind: ReviewAnnotationAnchorKind,
    anchor: ReviewAnnotationAnchor,
    artifactId: string | null | undefined,
    body: string,
    imageRegionId?: string
  ) => Promise<void>;
}) {
  const [menuState, setMenuState] = useState<ReviewStudioMenuState | null>(
    null
  );
  const [draft, setDraft] = useState<ReviewStudioDraftState | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [isSavingDraft, setIsSavingDraft] = useState(false);

  const openPaneContextMenu = useCallback(
    (ctx: ReviewMenuTargetContext, pos: { x: number; y: number }) => {
      const annotation =
        (ctx.kind === 'text_range' ? ctx.annotation : null) ??
        (ctx.kind === 'image_region' ? (ctx.annotation ?? null) : null) ??
        null;
      setMenuState({
        surface: annotation && !(ctx.kind === 'image_region' && ctx.regionId)
          ? 'annotation_item'
          : 'diff_or_image',
        position: pos,
        target: {
          workItemId,
          projectId,
          filePath: ctx.filePath,
          artifactId: ctx.artifactId ?? null,
          annotation,
          location: ctx,
        },
      });
    },
    [projectId, workItemId]
  );

  const openAnnotationContextMenu = useCallback(
    (annotation: ReviewAnnotation, pos: { x: number; y: number }) => {
      const anchor = annotation.anchor as {
        file_path?: string | null;
      } | null;
      setMenuState({
        surface: 'annotation_item',
        position: pos,
        target: {
          workItemId,
          projectId,
          filePath: anchor?.file_path ?? null,
          artifactId: annotation.artifact_id ?? null,
          annotation,
          location: null,
        },
      });
    },
    [projectId, workItemId]
  );

  const closeMenu = useCallback(() => setMenuState(null), []);

  const menuAddAnnotation = useCallback(() => {
    const ctx = menuState?.target.location;
    if (!ctx) return;
    if (ctx.kind === 'text_range') {
      const anchor: ReviewTextRangeAnchor = {
        v: 1,
        file_path: ctx.filePath,
        side: ctx.side,
        start_line: ctx.startLine,
        end_line: ctx.endLine,
        quote: ctx.quote,
        hunk_header: ctx.hunkHeader ?? null,
        head_sha256: ctx.headSha256 ?? '',
        base_label: ctx.baseLabel,
      };
      setDraft({
        anchorKind: 'text_range',
        anchor,
        artifactId: ctx.artifactId ?? null,
        label: `${ctx.filePath} L${ctx.startLine}`,
      });
      return;
    }
    setDraft({
      anchorKind: 'artifact',
      anchor: { v: 1, file_path: ctx.filePath },
      artifactId: ctx.artifactId ?? null,
      label: ctx.filePath,
      imageRegionId: ctx.kind === 'image_region' ? ctx.regionId : undefined,
    });
  }, [menuState]);

  const saveDraft = useCallback(
    async (body: string) => {
      if (!draft) return;
      setIsSavingDraft(true);
      setDraftError(null);
      try {
        await createAnnotation(
          draft.anchorKind,
          draft.anchor,
          draft.artifactId,
          body,
          draft.imageRegionId
        );
        setDraft(null);
      } catch (error) {
        setDraftError(error instanceof Error ? error.message : String(error));
      } finally {
        setIsSavingDraft(false);
      }
    },
    [createAnnotation, draft]
  );

  const cancelDraft = useCallback(() => setDraft(null), []);

  return {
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
  };
}

/**
 * Submit/retry flow for the decision bar and dispatch dialog. Every submit
 * carries `expected_round = current_round` for conflict protection; image
 * attachments are collected only for `request_changes`; failures surface as
 * a visible error string (never silent). Returns `null` from `submitDecision`
 * on success or the error message on failure so the dialog can rethrow.
 */
export function useReviewStudioSubmit({
  queryClient,
  workItemId,
  files,
  annotations,
  currentRound,
  submitReview,
  retryDelivery,
  onSubmitted,
}: {
  queryClient: QueryClient;
  workItemId: string;
  files: readonly ReviewFileEntry[];
  annotations: readonly ReviewAnnotation[];
  currentRound: number;
  submitReview: ReviewMutations['submitReview'];
  retryDelivery: ReviewMutations['retryDelivery'];
  onSubmitted?: (res: ReviewSubmissionResult) => void;
}) {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isCollecting, setIsCollecting] = useState(false);

  const submitDecision = useCallback(
    async (
      decision: 'approve' | 'archive' | 'request_changes',
      rework?: {
        reworkMode: ReworkMode;
        targetKind: ReviewTargetKind;
        targetMemberId: string | null;
        instruction: string;
      }
    ): Promise<string | null> => {
      setSubmitError(null);
      try {
        let attachments: Awaited<
          ReturnType<typeof collectReviewSubmitAttachments>
        > = [];
        if (decision === 'request_changes') {
          setIsCollecting(true);
          try {
            attachments = await collectReviewSubmitAttachments({
              queryClient,
              workItemId,
              files,
              annotations,
              currentRound,
            });
          } finally {
            setIsCollecting(false);
          }
        }
        const result = await submitReview.mutateAsync({
          expectedRound: currentRound,
          decision,
          ...(rework
            ? {
                reworkMode: rework.reworkMode,
                targetKind: rework.targetKind,
                ...(rework.targetMemberId
                  ? { targetMemberId: rework.targetMemberId }
                  : {}),
                instruction: rework.instruction,
              }
            : {}),
          attachments,
        });
        void queryClient.invalidateQueries({
          queryKey: ['operationsDeskWorkItem', workItemId],
        });
        onSubmitted?.(result);
        return null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setSubmitError(message);
        return message;
      }
    },
    [
      annotations,
      currentRound,
      files,
      submitReview,
      onSubmitted,
      queryClient,
      workItemId,
    ]
  );

  const retry = useCallback(
    (submissionId: string) => {
      void retryDelivery.mutateAsync(submissionId).catch((error) => {
        setSubmitError(error instanceof Error ? error.message : String(error));
      });
    },
    [retryDelivery]
  );

  return {
    submitError,
    isSubmitting: submitReview.isPending || isCollecting,
    submitDecision,
    retry,
  };
}
