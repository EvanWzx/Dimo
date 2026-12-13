import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reviewStudioApi } from '@/lib/api/reviewStudio';
import { useReviewStudioStore } from '@/stores/useReviewStudioStore';
import {
  reviewAnnotationsQueryKey,
  reviewFileBlobQueryKey,
  reviewFilesQueryKey,
  useReviewAnnotations,
  useReviewFileBlob,
  useReviewFiles,
  useReviewMutations,
} from './useReviewStudio';

vi.mock('@/lib/api/reviewStudio', () => ({
  reviewStudioApi: {
    listFiles: vi.fn(),
    getFileBlob: vi.fn(),
    listAnnotations: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
    submitReview: vi.fn(),
    retryDelivery: vi.fn(),
  },
}));

function createHarness() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

function resetStore() {
  useReviewStudioStore.setState({
    workItemId: null,
    initialArtifactId: null,
    initialFilePath: null,
    pendingOpenRequest: null,
  });
}

describe('review studio query keys', () => {
  it('follows the plan §5.1 key shapes', () => {
    expect(reviewFilesQueryKey('wi-1')).toEqual(['reviewFiles', 'wi-1']);
    expect(reviewFileBlobQueryKey('wi-1', 'a.png', 'old')).toEqual([
      'reviewFileBlob',
      'wi-1',
      'a.png',
      'old',
    ]);
    expect(reviewAnnotationsQueryKey('wi-1', 2)).toEqual([
      'reviewAnnotations',
      'wi-1',
      2,
    ]);
    expect(reviewAnnotationsQueryKey('wi-1')).toEqual([
      'reviewAnnotations',
      'wi-1',
      'current',
    ]);
  });
});

describe('useReviewFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  it('stays idle without a work item id', () => {
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useReviewFiles(null), { wrapper });
    expect(result.current.fetchStatus).toBe('idle');
    expect(reviewStudioApi.listFiles).not.toHaveBeenCalled();
  });

  it('loads the review file set for a work item', async () => {
    vi.mocked(reviewStudioApi.listFiles).mockResolvedValue({
      work_item_id: 'wi-1',
      files: [],
    } as never);
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useReviewFiles('wi-1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(reviewStudioApi.listFiles).toHaveBeenCalledWith('wi-1');
    expect(result.current.data?.work_item_id).toBe('wi-1');
  });
});

describe('useReviewFileBlob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not fetch while disabled', () => {
    const { wrapper } = createHarness();
    const { result } = renderHook(
      () => useReviewFileBlob('wi-1', 'a.png', 'new', false),
      { wrapper }
    );
    expect(result.current.fetchStatus).toBe('idle');
    expect(reviewStudioApi.getFileBlob).not.toHaveBeenCalled();
  });

  it('lazily fetches once enabled', async () => {
    vi.mocked(reviewStudioApi.getFileBlob).mockResolvedValue({
      work_item_id: 'wi-1',
      file_path: 'a.png',
      side: 'new',
      content_base64: 'AAAA',
    } as never);
    const { wrapper } = createHarness();
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useReviewFileBlob('wi-1', 'a.png', 'new', enabled),
      { wrapper, initialProps: { enabled: false } }
    );

    expect(reviewStudioApi.getFileBlob).not.toHaveBeenCalled();
    rerender({ enabled: true });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(reviewStudioApi.getFileBlob).toHaveBeenCalledWith({
      workItemId: 'wi-1',
      filePath: 'a.png',
      side: 'new',
    });
  });
});

describe('useReviewAnnotations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes the review round through to the api', async () => {
    vi.mocked(reviewStudioApi.listAnnotations).mockResolvedValue({
      work_item_id: 'wi-1',
      current_round: 2,
      annotations: [],
    } as never);
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useReviewAnnotations('wi-1', 2), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(reviewStudioApi.listAnnotations).toHaveBeenCalledWith({
      workItemId: 'wi-1',
      reviewRound: 2,
    });
  });
});

describe('useReviewMutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  it('invalidates queue, studio and topology queries on create success', async () => {
    vi.mocked(reviewStudioApi.createAnnotation).mockResolvedValue({
      work_item_id: 'wi-1',
      project_id: 'p-1',
      annotation: { id: 'ann-1' },
    } as never);
    const { queryClient, wrapper } = createHarness();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useReviewMutations('wi-1'), {
      wrapper,
    });
    await act(async () => {
      await result.current.createAnnotation.mutateAsync({
        anchorKind: 'artifact',
        anchor: { v: 1 },
        body: 'note',
      });
    });

    const invalidatedRoots = invalidateSpy.mock.calls.map(
      (call) => (call[0]?.queryKey as string[] | undefined)?.[0]
    );
    expect(invalidatedRoots).toEqual(
      expect.arrayContaining([
        'reviewFiles',
        'reviewAnnotations',
        'operationsDeskInbox',
        'operationsDeskSnapshot',
        'officeTopology',
      ])
    );
    expect(reviewStudioApi.createAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ workItemId: 'wi-1' })
    );
  });

  it('replaces a legacy virtual id in the store when materialized', async () => {
    const legacyId = 'legacy-session:11111111-1111-1111-1111-111111111111';
    useReviewStudioStore.getState().requestOpenStudio({ workItemId: legacyId });
    vi.mocked(reviewStudioApi.createAnnotation).mockResolvedValue({
      work_item_id: 'wi-real',
      project_id: 'p-1',
      annotation: { id: 'ann-1' },
    } as never);
    const onWorkItemMaterialized = vi.fn();
    const { wrapper } = createHarness();

    const { result } = renderHook(
      () => useReviewMutations(legacyId, { onWorkItemMaterialized }),
      { wrapper }
    );
    await act(async () => {
      await result.current.createAnnotation.mutateAsync({
        anchorKind: 'artifact',
        anchor: { v: 1 },
        body: 'first write',
      });
    });

    expect(useReviewStudioStore.getState().workItemId).toBe('wi-real');
    expect(onWorkItemMaterialized).toHaveBeenCalledWith('wi-real');
  });

  it('does not fire the materialization callback for unchanged ids', async () => {
    vi.mocked(reviewStudioApi.updateAnnotation).mockResolvedValue({
      work_item_id: 'wi-1',
      project_id: 'p-1',
      annotation: { id: 'ann-1' },
    } as never);
    const onWorkItemMaterialized = vi.fn();
    const { wrapper } = createHarness();

    const { result } = renderHook(
      () => useReviewMutations('wi-1', { onWorkItemMaterialized }),
      { wrapper }
    );
    await act(async () => {
      await result.current.updateAnnotation.mutateAsync({
        annotationId: 'ann-1',
        body: 'edited',
      });
    });

    expect(onWorkItemMaterialized).not.toHaveBeenCalled();
  });

  it('submits reviews with the hooked work item id', async () => {
    vi.mocked(reviewStudioApi.submitReview).mockResolvedValue({
      work_item_id: 'wi-1',
      project_id: 'p-1',
      submission: { id: 'sub-1' },
    } as never);
    const { wrapper } = createHarness();

    const { result } = renderHook(() => useReviewMutations('wi-1'), {
      wrapper,
    });
    await act(async () => {
      await result.current.submitReview.mutateAsync({
        expectedRound: 1,
        decision: 'approve',
      });
    });

    expect(reviewStudioApi.submitReview).toHaveBeenCalledWith(
      expect.objectContaining({ workItemId: 'wi-1', decision: 'approve' })
    );
  });

  it('retries delivery and invalidates studio queries', async () => {
    vi.mocked(reviewStudioApi.retryDelivery).mockResolvedValue({
      id: 'sub-1',
      work_item_id: 'wi-1',
    } as never);
    const { queryClient, wrapper } = createHarness();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useReviewMutations('wi-1'), {
      wrapper,
    });
    await act(async () => {
      await result.current.retryDelivery.mutateAsync('sub-1');
    });

    expect(reviewStudioApi.retryDelivery).toHaveBeenCalledWith('sub-1');
    const invalidatedRoots = invalidateSpy.mock.calls.map(
      (call) => (call[0]?.queryKey as string[] | undefined)?.[0]
    );
    expect(invalidatedRoots).toContain('reviewFiles');
  });

  it('rejects mutations without any work item id', async () => {
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useReviewMutations(null), { wrapper });

    await act(async () => {
      await expect(
        result.current.createAnnotation.mutateAsync({
          anchorKind: 'artifact',
          anchor: { v: 1 },
          body: 'note',
        })
      ).rejects.toThrow();
    });
  });
});
