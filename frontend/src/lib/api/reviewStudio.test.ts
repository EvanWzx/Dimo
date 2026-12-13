import { beforeEach, describe, expect, it, vi } from 'vitest';

const backendCall = vi.hoisted(() => vi.fn());

vi.mock('@/lib/transport', () => ({
  getBackendTransport: () => ({
    environment: 'desktop' as const,
    call: backendCall,
  }),
}));

import { reviewStudioApi } from './reviewStudio';

describe('reviewStudioApi', () => {
  beforeEach(() => {
    backendCall.mockReset();
    backendCall.mockResolvedValue({});
  });

  it('requests the review file set for a work item', async () => {
    await reviewStudioApi.listFiles('wi-1');

    expect(backendCall).toHaveBeenCalledWith('ops_desk.review.files', {
      workItemId: 'wi-1',
    });
  });

  it('requests a lazily loaded file blob with side', async () => {
    await reviewStudioApi.getFileBlob({
      workItemId: 'wi-1',
      filePath: 'charts/nav.png',
      side: 'old',
    });

    expect(backendCall).toHaveBeenCalledWith('ops_desk.review.file_blob', {
      workItemId: 'wi-1',
      filePath: 'charts/nav.png',
      side: 'old',
    });
  });

  it('lists annotations with optional round and state filters', async () => {
    await reviewStudioApi.listAnnotations({ workItemId: 'wi-1' });
    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.list',
      { workItemId: 'wi-1' }
    );

    backendCall.mockClear();
    await reviewStudioApi.listAnnotations({
      workItemId: 'wi-1',
      reviewRound: 2,
      state: 'open',
    });
    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.list',
      { workItemId: 'wi-1', reviewRound: 2, state: 'open' }
    );
  });

  it('creates annotations with the untagged anchor payload', async () => {
    const anchor = {
      v: 1,
      file_path: 'reports/x.md',
      side: 'new' as const,
      start_line: 12,
      end_line: 15,
      quote: 'quoted text',
      head_sha256: 'ab12',
      base_label: 'branch_base' as const,
    };

    await reviewStudioApi.createAnnotation({
      workItemId: 'wi-1',
      artifactId: 'art-1',
      anchorKind: 'text_range',
      anchor,
      body: 'rework this',
    });

    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.create',
      {
        workItemId: 'wi-1',
        artifactId: 'art-1',
        anchorKind: 'text_range',
        anchor,
        body: 'rework this',
      }
    );
  });

  it('omits artifactId when the annotation is not artifact-bound', async () => {
    await reviewStudioApi.createAnnotation({
      workItemId: 'wi-1',
      anchorKind: 'artifact',
      anchor: { v: 1 },
      body: 'overall note',
    });

    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.create',
      expect.not.objectContaining({ artifactId: expect.anything() })
    );
  });

  it('updates annotation body and state only when provided', async () => {
    await reviewStudioApi.updateAnnotation({
      annotationId: 'ann-1',
      state: 'resolved',
    });

    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.update',
      { annotationId: 'ann-1', state: 'resolved' }
    );

    backendCall.mockClear();
    await reviewStudioApi.updateAnnotation({
      annotationId: 'ann-1',
      body: 'edited',
    });
    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.update',
      { annotationId: 'ann-1', body: 'edited' }
    );
  });

  it('deletes annotations by id', async () => {
    await reviewStudioApi.deleteAnnotation('ann-1');

    expect(backendCall).toHaveBeenCalledWith(
      'ops_desk.review_annotation.delete',
      { annotationId: 'ann-1' }
    );
  });

  it('submits review decisions with snake_case enum strings', async () => {
    const attachments = [
      { annotation_id: 'ann-1', kind: 'crop' as const, png_b64: 'aGVsbG8=' },
    ];

    await reviewStudioApi.submitReview({
      workItemId: 'wi-1',
      expectedRound: 2,
      decision: 'request_changes',
      reworkMode: 'refine',
      targetKind: 'desk',
      instruction: 'please rework',
      attachments,
    });

    expect(backendCall).toHaveBeenCalledWith('ops_desk.review.submit', {
      workItemId: 'wi-1',
      expectedRound: 2,
      decision: 'request_changes',
      reworkMode: 'refine',
      targetKind: 'desk',
      instruction: 'please rework',
      attachments,
    });
  });

  it('omits absent submit optionals and defaults attachments to empty', async () => {
    await reviewStudioApi.submitReview({
      workItemId: 'wi-1',
      expectedRound: 1,
      decision: 'approve',
    });

    expect(backendCall).toHaveBeenCalledWith('ops_desk.review.submit', {
      workItemId: 'wi-1',
      expectedRound: 1,
      decision: 'approve',
      attachments: [],
    });
  });

  it('retries delivery by submission id', async () => {
    await reviewStudioApi.retryDelivery('sub-1');

    expect(backendCall).toHaveBeenCalledWith('ops_desk.review.retry_delivery', {
      submissionId: 'sub-1',
    });
  });
});
