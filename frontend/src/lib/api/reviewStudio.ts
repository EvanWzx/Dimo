import type {
  DeleteReviewAnnotationResult,
  ReviewAnnotationAnchor,
  ReviewAnnotationAnchorKind,
  ReviewAnnotationListResponse,
  ReviewAnnotationMutationResult,
  ReviewAnnotationState,
  ReviewDecision,
  ReviewFileBlobResponse,
  ReviewFilesResponse,
  ReviewImageRegionMutation,
  ReviewImageRegionMutationResult,
  ReviewSide,
  ReviewSubmission,
  ReviewSubmissionResult,
  ReviewSubmitAttachmentInput,
  ReviewTargetKind,
  ReworkMode,
} from 'shared/types';

import { getBackendTransport } from '@/lib/transport';

export interface ReviewFileBlobParams {
  workItemId: string;
  filePath: string;
  side: ReviewSide;
}

export interface ListReviewAnnotationsParams {
  workItemId: string;
  reviewRound?: number;
  state?: ReviewAnnotationState;
}

export interface CreateReviewAnnotationParams {
  workItemId: string;
  artifactId?: string | null;
  anchorKind: ReviewAnnotationAnchorKind;
  anchor: ReviewAnnotationAnchor;
  body: string;
  imageRegionId?: string;
}

export interface UpdateReviewAnnotationParams {
  annotationId: string;
  body?: string;
  state?: ReviewAnnotationState;
  anchor?: ReviewAnnotationAnchor;
}

export interface SubmitReviewParams {
  workItemId: string;
  expectedRound: number;
  decision: ReviewDecision;
  reworkMode?: ReworkMode | null;
  targetKind?: ReviewTargetKind | null;
  targetMemberId?: string | null;
  instruction?: string;
  attachments?: ReviewSubmitAttachmentInput[];
}

/**
 * Thin client for the Review Studio (`ops_desk.review.*` and
 * `ops_desk.review_annotation.*`) Host commands. Enum values are already the
 * snake_case wire strings shared with the Host, so payloads pass through
 * without remapping.
 */
export const reviewStudioApi = {
  async listFiles(workItemId: string): Promise<ReviewFilesResponse> {
    return (await getBackendTransport().call('ops_desk.review.files', {
      workItemId,
    })) as ReviewFilesResponse;
  },

  async getFileBlob(
    params: ReviewFileBlobParams
  ): Promise<ReviewFileBlobResponse> {
    return (await getBackendTransport().call('ops_desk.review.file_blob', {
      workItemId: params.workItemId,
      filePath: params.filePath,
      side: params.side,
    })) as ReviewFileBlobResponse;
  },

  async listAnnotations(
    params: ListReviewAnnotationsParams
  ): Promise<ReviewAnnotationListResponse> {
    return (await getBackendTransport().call(
      'ops_desk.review_annotation.list',
      {
        workItemId: params.workItemId,
        ...(params.reviewRound !== undefined
          ? { reviewRound: params.reviewRound }
          : {}),
        ...(params.state ? { state: params.state } : {}),
      }
    )) as ReviewAnnotationListResponse;
  },

  async createAnnotation(
    params: CreateReviewAnnotationParams
  ): Promise<ReviewAnnotationMutationResult> {
    return (await getBackendTransport().call(
      'ops_desk.review_annotation.create',
      {
        workItemId: params.workItemId,
        ...(params.artifactId ? { artifactId: params.artifactId } : {}),
        anchorKind: params.anchorKind,
        anchor: params.anchor,
        body: params.body,
        ...(params.imageRegionId
          ? { imageRegionId: params.imageRegionId }
          : {}),
      }
    )) as ReviewAnnotationMutationResult;
  },

  async updateAnnotation(
    params: UpdateReviewAnnotationParams
  ): Promise<ReviewAnnotationMutationResult> {
    return (await getBackendTransport().call(
      'ops_desk.review_annotation.update',
      {
        annotationId: params.annotationId,
        ...(params.body !== undefined ? { body: params.body } : {}),
        ...(params.state !== undefined ? { state: params.state } : {}),
        ...(params.anchor !== undefined ? { anchor: params.anchor } : {}),
      }
    )) as ReviewAnnotationMutationResult;
  },

  async mutateImageRegion(
    workItemId: string,
    mutation: ReviewImageRegionMutation
  ): Promise<ReviewImageRegionMutationResult> {
    return (await getBackendTransport().call('ops_desk.review.image_region', {
      workItemId,
      mutation,
    })) as ReviewImageRegionMutationResult;
  },

  async deleteAnnotation(
    annotationId: string
  ): Promise<DeleteReviewAnnotationResult> {
    return (await getBackendTransport().call(
      'ops_desk.review_annotation.delete',
      {
        annotationId,
      }
    )) as DeleteReviewAnnotationResult;
  },

  async submitReview(
    params: SubmitReviewParams
  ): Promise<ReviewSubmissionResult> {
    return (await getBackendTransport().call('ops_desk.review.submit', {
      workItemId: params.workItemId,
      expectedRound: params.expectedRound,
      decision: params.decision,
      ...(params.reworkMode ? { reworkMode: params.reworkMode } : {}),
      ...(params.targetKind ? { targetKind: params.targetKind } : {}),
      ...(params.targetMemberId
        ? { targetMemberId: params.targetMemberId }
        : {}),
      ...(params.instruction !== undefined
        ? { instruction: params.instruction }
        : {}),
      attachments: params.attachments ?? [],
    })) as ReviewSubmissionResult;
  },

  async retryDelivery(submissionId: string): Promise<ReviewSubmission> {
    return (await getBackendTransport().call('ops_desk.review.retry_delivery', {
      submissionId,
    })) as ReviewSubmission;
  },
};
