import { useContext, useEffect, useState } from 'react';
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import type { OperationsDeskSnapshot } from 'shared/types';
import {
  operationsDeskApi,
  type OpsDeskAddArtifactParams,
  type OpsDeskAssignBotParams,
  type OpsDeskCreateWorkItemParams,
  type OpsDeskReleaseBotParams,
  type OpsDeskTransitionWorkItemParams,
} from '@/lib/api/operationsDesk';
import { backendListen } from '@/lib/backendTransport';

export const OPERATIONS_DESK_CHANGED_EVENT =
  'dimo://operations-desk-changed' as const;
export const OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT =
  'operationsDeskSnapshot' as const;

export function operationsDeskSnapshotQueryKey(
  projectId?: string | null,
  includeArchived = false
) {
  return [
    OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT,
    projectId ?? 'none',
    includeArchived ? 'with-archived' : 'active',
  ] as const;
}

type PushListenerEntry = {
  refCount: number;
  cancelled: boolean;
  unlisten: (() => void) | null;
};

const pushListenersByClient = new WeakMap<QueryClient, PushListenerEntry>();

function retainOperationsDeskPushListener(
  queryClient: QueryClient
): () => void {
  const existing = pushListenersByClient.get(queryClient);
  if (existing) {
    existing.refCount += 1;
    return () => releaseOperationsDeskPushListener(queryClient);
  }

  const entry: PushListenerEntry = {
    refCount: 1,
    cancelled: false,
    unlisten: null,
  };
  pushListenersByClient.set(queryClient, entry);

  void backendListen(OPERATIONS_DESK_CHANGED_EVENT, () => {
    void queryClient.invalidateQueries({
      queryKey: [OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT],
    });
  })
    .then((dispose) => {
      if (entry.cancelled) {
        dispose();
      } else {
        entry.unlisten = dispose;
      }
    })
    .catch(() => {
      // Non-fatal in unit tests or offline environments without an active host stream.
    });

  return () => releaseOperationsDeskPushListener(queryClient);
}

function releaseOperationsDeskPushListener(queryClient: QueryClient) {
  const entry = pushListenersByClient.get(queryClient);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount > 0) return;
  entry.cancelled = true;
  entry.unlisten?.();
  pushListenersByClient.delete(queryClient);
}

export function useOperationsDeskSnapshot(
  projectId?: string | null,
  options: { includeArchived?: boolean; enabled?: boolean } = {}
) {
  const inheritedClient = useContext(QueryClientContext);
  const [fallbackClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 0,
          },
        },
      })
  );
  const queryClient = inheritedClient ?? fallbackClient;
  const includeArchived = Boolean(options.includeArchived);
  const normalizedProjectId = projectId?.trim() || null;
  const enabled = Boolean(normalizedProjectId) && (options.enabled ?? true);

  useEffect(() => {
    if (!enabled) return;
    return retainOperationsDeskPushListener(queryClient);
  }, [enabled, queryClient]);

  const query = useQuery<OperationsDeskSnapshot | null>(
    {
      queryKey: operationsDeskSnapshotQueryKey(
        normalizedProjectId,
        includeArchived
      ),
      enabled,
      queryFn: async () => {
        if (!normalizedProjectId) return null;
        return operationsDeskApi.getSnapshot(
          normalizedProjectId,
          includeArchived
        );
      },
      staleTime: inheritedClient ? 10_000 : 0,
      retry: inheritedClient ? 1 : false,
    },
    queryClient
  );

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: [OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT],
    });

  const createWorkItem = useMutation(
    {
      mutationFn: (params: OpsDeskCreateWorkItemParams) =>
        operationsDeskApi.createWorkItem(params),
      onSuccess: () => void invalidate(),
    },
    queryClient
  );

  const transitionWorkItem = useMutation(
    {
      mutationFn: (params: OpsDeskTransitionWorkItemParams) =>
        operationsDeskApi.transitionWorkItem(params),
      onSuccess: () => void invalidate(),
    },
    queryClient
  );

  const assignBot = useMutation(
    {
      mutationFn: (params: OpsDeskAssignBotParams) =>
        operationsDeskApi.assignBot(params),
      onSuccess: () => void invalidate(),
    },
    queryClient
  );

  const releaseBot = useMutation(
    {
      mutationFn: (params: OpsDeskReleaseBotParams) =>
        operationsDeskApi.releaseBot(params),
      onSuccess: () => void invalidate(),
    },
    queryClient
  );

  const addArtifact = useMutation(
    {
      mutationFn: (params: OpsDeskAddArtifactParams) =>
        operationsDeskApi.addArtifact(params),
      onSuccess: () => void invalidate(),
    },
    queryClient
  );

  return {
    snapshot: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
    invalidate,
    createWorkItem,
    transitionWorkItem,
    assignBot,
    releaseBot,
    addArtifact,
  };
}
