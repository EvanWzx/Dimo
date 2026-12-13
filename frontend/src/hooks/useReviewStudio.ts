import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  ReviewAnnotationListResponse,
  ReviewFileBlobResponse,
  ReviewImageRegionMutation,
  ReviewFilesResponse,
  ReviewSide,
} from 'shared/types';
import {
  reviewStudioApi,
  type CreateReviewAnnotationParams,
  type SubmitReviewParams,
  type UpdateReviewAnnotationParams,
} from '@/lib/api/reviewStudio';
import {
  OPERATIONS_DESK_INBOX_QUERY_ROOT,
  OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT,
} from '@/hooks/useOperationsDesk';
import { OFFICE_TOPOLOGY_QUERY_ROOT } from '@/hooks/useOfficeTopology';
import { useReviewStudioStore } from '@/stores/useReviewStudioStore';

export const REVIEW_FILES_QUERY_ROOT = 'reviewFiles' as const;
export const REVIEW_FILE_BLOB_QUERY_ROOT = 'reviewFileBlob' as const;
export const REVIEW_ANNOTATIONS_QUERY_ROOT = 'reviewAnnotations' as const;

export function reviewFilesQueryKey(workItemId?: string | null) {
  return [REVIEW_FILES_QUERY_ROOT, workItemId ?? 'none'] as const;
}

export function reviewFileBlobQueryKey(
  workItemId: string | null,
  filePath: string | null,
  side: ReviewSide
) {
  return [
    REVIEW_FILE_BLOB_QUERY_ROOT,
    workItemId ?? 'none',
    filePath ?? 'none',
    side,
  ] as const;
}

export function reviewAnnotationsQueryKey(
  workItemId?: string | null,
  reviewRound?: number
) {
  return [
    REVIEW_ANNOTATIONS_QUERY_ROOT,
    workItemId ?? 'none',
    reviewRound ?? 'current',
  ] as const;
}

/** Review file set for one work item (`ops_desk.review.files`). */
export function useReviewFiles(
  workItemId: string | null,
  options: { enabled?: boolean } = {}
) {
  const enabled = Boolean(workItemId) && (options.enabled ?? true);
  return useQuery<ReviewFilesResponse | null>({
    queryKey: reviewFilesQueryKey(workItemId),
    enabled,
    queryFn: async () => {
      if (!workItemId) return null;
      return reviewStudioApi.listFiles(workItemId);
    },
    staleTime: 5_000,
    retry: 1,
  });
}

/**
 * Lazy single-file blob loader for images and binaries
 * (`ops_desk.review.file_blob`); pass `enabled` only when the blob is
 * actually on screen.
 */
export function useReviewFileBlob(
  workItemId: string | null,
  filePath: string | null,
  side: ReviewSide,
  enabled: boolean
) {
  const active = Boolean(workItemId && filePath) && enabled;
  return useQuery<ReviewFileBlobResponse | null>({
    queryKey: reviewFileBlobQueryKey(workItemId, filePath, side),
    enabled: active,
    queryFn: async () => {
      if (!workItemId || !filePath) return null;
      return reviewStudioApi.getFileBlob({ workItemId, filePath, side });
    },
    staleTime: 60_000,
    retry: 1,
  });
}

/** Annotations for one work item, optionally pinned to a review round. */
export function useReviewAnnotations(
  workItemId: string | null,
  reviewRound?: number,
  options: { enabled?: boolean } = {}
) {
  const enabled = Boolean(workItemId) && (options.enabled ?? true);
  return useQuery<ReviewAnnotationListResponse | null>({
    queryKey: reviewAnnotationsQueryKey(workItemId, reviewRound),
    enabled,
    queryFn: async () => {
      if (!workItemId) return null;
      return reviewStudioApi.listAnnotations({
        workItemId,
        ...(reviewRound !== undefined ? { reviewRound } : {}),
      });
    },
    staleTime: 5_000,
    retry: 1,
  });
}

function invalidateReviewAndQueueQueries(queryClient: QueryClient) {
  void queryClient.invalidateQueries({
    queryKey: [REVIEW_FILES_QUERY_ROOT],
  });
  void queryClient.invalidateQueries({
    queryKey: [REVIEW_ANNOTATIONS_QUERY_ROOT],
  });
  void queryClient.invalidateQueries({
    queryKey: [OPERATIONS_DESK_INBOX_QUERY_ROOT],
  });
  void queryClient.invalidateQueries({
    queryKey: [OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT],
  });
  void queryClient.invalidateQueries({
    queryKey: [OFFICE_TOPOLOGY_QUERY_ROOT],
  });
}

export interface UseReviewMutationsOptions {
  /**
   * Fired when the backend materializes a legacy virtual work-item id into a
   * real `work_item_id` on first write. The store replacement already runs
   * before this callback; consumers with their own id state (e.g. the
   * Offices floating window) use it to swap in the real id.
   */
  onWorkItemMaterialized?: (realWorkItemId: string) => void;
}

/**
 * Write mutations for the Review Studio. On success they invalidate the
 * queue (`operationsDeskInbox`/`operationsDeskSnapshot`), the studio queries
 * (`reviewFiles`/`reviewAnnotations`) and the Offices topology; when a
 * legacy virtual id comes back materialized the store reference is replaced
 * in place before the optional consumer callback fires.
 */
export function useReviewMutations(
  workItemId: string | null,
  options: UseReviewMutationsOptions = {}
) {
  const queryClient = useQueryClient();
  const { onWorkItemMaterialized } = options;

  const handleMaterialization = (realWorkItemId: string) => {
    if (!workItemId || !realWorkItemId || realWorkItemId === workItemId) {
      return;
    }
    useReviewStudioStore
      .getState()
      .replaceWorkItemId(workItemId, realWorkItemId);
    onWorkItemMaterialized?.(realWorkItemId);
  };

  const createAnnotation = useMutation({
    mutationFn: (
      params: Omit<CreateReviewAnnotationParams, 'workItemId'> & {
        workItemId?: string;
      }
    ) => {
      const targetId = params.workItemId ?? workItemId;
      if (!targetId) {
        throw new Error('createAnnotation requires a work item id');
      }
      return reviewStudioApi.createAnnotation({
        ...params,
        workItemId: targetId,
      });
    },
    onSuccess: (result) => {
      handleMaterialization(result.work_item_id);
      invalidateReviewAndQueueQueries(queryClient);
    },
  });

  const updateAnnotation = useMutation({
    mutationFn: (params: UpdateReviewAnnotationParams) =>
      reviewStudioApi.updateAnnotation(params),
    onSuccess: (result) => {
      handleMaterialization(result.work_item_id);
      invalidateReviewAndQueueQueries(queryClient);
    },
  });

  const mutateImageRegion = useMutation({
    mutationFn: (mutation: ReviewImageRegionMutation) => {
      if (!workItemId)
        throw new Error('Image region changes require a work item');
      return reviewStudioApi.mutateImageRegion(workItemId, mutation);
    },
    onSuccess: async (result) => {
      handleMaterialization(result.work_item_id);
      invalidateReviewAndQueueQueries(queryClient);
      await queryClient.refetchQueries(
        {
          queryKey: [REVIEW_ANNOTATIONS_QUERY_ROOT, workItemId],
          type: 'active',
        },
        { cancelRefetch: false }
      );
    },
  });

  const deleteAnnotation = useMutation({
    mutationFn: (annotationId: string) =>
      reviewStudioApi.deleteAnnotation(annotationId),
    onSuccess: (result) => {
      handleMaterialization(result.work_item_id);
      invalidateReviewAndQueueQueries(queryClient);
    },
  });

  const submitReview = useMutation({
    mutationFn: (
      params: Omit<SubmitReviewParams, 'workItemId'> & { workItemId?: string }
    ) => {
      const targetId = params.workItemId ?? workItemId;
      if (!targetId) {
        throw new Error('submitReview requires a work item id');
      }
      return reviewStudioApi.submitReview({ ...params, workItemId: targetId });
    },
    onSuccess: (result) => {
      handleMaterialization(result.work_item_id);
      invalidateReviewAndQueueQueries(queryClient);
    },
  });

  const retryDelivery = useMutation({
    mutationFn: (submissionId: string) =>
      reviewStudioApi.retryDelivery(submissionId),
    onSuccess: (result) => {
      handleMaterialization(result.work_item_id);
      invalidateReviewAndQueueQueries(queryClient);
    },
  });

  return {
    createAnnotation,
    updateAnnotation,
    mutateImageRegion,
    deleteAnnotation,
    submitReview,
    retryDelivery,
  };
}
