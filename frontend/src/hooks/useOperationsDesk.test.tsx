import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { backendListen } from '@/lib/backendTransport';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import {
  OPERATIONS_DESK_CHANGED_EVENT,
  useOperationsDeskInbox,
} from './useOperationsDesk';

vi.mock('@/lib/backendTransport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/backendTransport')>();
  return {
    ...actual,
    backendListen: vi.fn(),
  };
});

vi.mock('@/lib/api/operationsDesk', () => ({
  operationsDeskApi: {
    listInbox: vi.fn(),
    getSnapshot: vi.fn(),
    createWorkItem: vi.fn(),
    transitionWorkItem: vi.fn(),
    assignBot: vi.fn(),
    releaseBot: vi.fn(),
    addArtifact: vi.fn(),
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

describe('useOperationsDesk review-studio invalidation wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(operationsDeskApi.listInbox).mockResolvedValue({
      items: [],
    } as never);
  });

  it('invalidates review queries when the operations-desk push fires', async () => {
    let pushHandler: (() => void) | null = null;
    vi.mocked(backendListen).mockImplementation(async (event, callback) => {
      if (event === OPERATIONS_DESK_CHANGED_EVENT) {
        pushHandler = callback as () => void;
      }
      return () => {};
    });

    const { queryClient, wrapper } = createHarness();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result, unmount } = renderHook(() => useOperationsDeskInbox(), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(pushHandler).not.toBeNull());

    invalidateSpy.mockClear();
    await act(async () => {
      pushHandler!();
    });

    const invalidatedRoots = invalidateSpy.mock.calls.map(
      (call) => (call[0]?.queryKey as string[] | undefined)?.[0]
    );
    expect(invalidatedRoots).toEqual(
      expect.arrayContaining([
        'operationsDeskSnapshot',
        'operationsDeskInbox',
        'reviewFiles',
        'reviewAnnotations',
        'officeTopology',
      ])
    );
    unmount();
  });

  it('invalidates review queries after operations-desk mutations', async () => {
    vi.mocked(backendListen).mockResolvedValue(() => {});
    vi.mocked(operationsDeskApi.createWorkItem).mockResolvedValue({
      id: 'wi-1',
    } as never);

    const { queryClient, wrapper } = createHarness();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result, unmount } = renderHook(() => useOperationsDeskInbox(), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    invalidateSpy.mockClear();

    await act(async () => {
      await result.current.createWorkItem.mutateAsync({
        projectId: 'p-1',
        title: 'job',
      });
    });

    const invalidatedRoots = invalidateSpy.mock.calls.map(
      (call) => (call[0]?.queryKey as string[] | undefined)?.[0]
    );
    expect(invalidatedRoots).toEqual(
      expect.arrayContaining([
        'operationsDeskSnapshot',
        'operationsDeskInbox',
        'reviewFiles',
        'reviewAnnotations',
        'officeTopology',
      ])
    );
    unmount();
  });
});
