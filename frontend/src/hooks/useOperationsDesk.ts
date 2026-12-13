import { useContext, useEffect, useState } from 'react';
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import type {
  OperationsDeskInboxResponse,
  OperationsDeskSnapshot,
} from 'shared/types';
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
export const OPERATIONS_DESK_INBOX_QUERY_ROOT = 'operationsDeskInbox' as const;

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

export function operationsDeskInboxQueryKey(
  projectId?: string | null,
  includeCompleted = true
) {
  return [
    OPERATIONS_DESK_INBOX_QUERY_ROOT,
    projectId?.trim() || 'all',
    includeCompleted ? 'with-completed' : 'pending-only',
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
    void queryClient.invalidateQueries({
      queryKey: [OPERATIONS_DESK_INBOX_QUERY_ROOT],
    });
    // Review Studio queries share the same `dimo://operations-desk-changed`
    // invalidation channel (`docs/refactors/06-review-studio.md` §10).
    void queryClient.invalidateQueries({
      queryKey: ['reviewFiles'],
    });
    void queryClient.invalidateQueries({
      queryKey: ['reviewAnnotations'],
    });
    void queryClient.invalidateQueries({
      queryKey: ['officeTopology'],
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

function useOperationsDeskQueryClient() {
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
  return {
    queryClient: inheritedClient ?? fallbackClient,
    hasInheritedClient: Boolean(inheritedClient),
  };
}

function useOperationsDeskPushSubscription(
  queryClient: QueryClient,
  enabled: boolean
) {
  useEffect(() => {
    if (!enabled) return;
    return retainOperationsDeskPushListener(queryClient);
  }, [enabled, queryClient]);
}

function useOperationsDeskMutations(queryClient: QueryClient) {
  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: [OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT],
    });
    void queryClient.invalidateQueries({
      queryKey: [OPERATIONS_DESK_INBOX_QUERY_ROOT],
    });
    void queryClient.invalidateQueries({
      queryKey: ['officeTopology'],
    });
    void queryClient.invalidateQueries({
      queryKey: ['reviewFiles'],
    });
    void queryClient.invalidateQueries({
      queryKey: ['reviewAnnotations'],
    });
  };

  const createWorkItem = useMutation(
    {
      mutationFn: (params: OpsDeskCreateWorkItemParams) =>
        operationsDeskApi.createWorkItem(params),
      onSuccess: invalidate,
    },
    queryClient
  );

  const transitionWorkItem = useMutation(
    {
      mutationFn: (params: OpsDeskTransitionWorkItemParams) =>
        operationsDeskApi.transitionWorkItem(params),
      onSuccess: invalidate,
    },
    queryClient
  );

  const assignBot = useMutation(
    {
      mutationFn: (params: OpsDeskAssignBotParams) =>
        operationsDeskApi.assignBot(params),
      onSuccess: invalidate,
    },
    queryClient
  );

  const releaseBot = useMutation(
    {
      mutationFn: (params: OpsDeskReleaseBotParams) =>
        operationsDeskApi.releaseBot(params),
      onSuccess: invalidate,
    },
    queryClient
  );

  const addArtifact = useMutation(
    {
      mutationFn: (params: OpsDeskAddArtifactParams) =>
        operationsDeskApi.addArtifact(params),
      onSuccess: invalidate,
    },
    queryClient
  );

  return {
    invalidate,
    createWorkItem,
    transitionWorkItem,
    assignBot,
    releaseBot,
    addArtifact,
  };
}

export function useOperationsDeskSnapshot(
  projectId?: string | null,
  options: { includeArchived?: boolean; enabled?: boolean } = {}
) {
  const { queryClient, hasInheritedClient } = useOperationsDeskQueryClient();
  const includeArchived = Boolean(options.includeArchived);
  const normalizedProjectId = projectId?.trim() || null;
  const enabled = Boolean(normalizedProjectId) && (options.enabled ?? true);

  useOperationsDeskPushSubscription(queryClient, enabled);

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
      staleTime: hasInheritedClient ? 10_000 : 0,
      retry: hasInheritedClient ? 1 : false,
    },
    queryClient
  );

  const mutations = useOperationsDeskMutations(queryClient);

  return {
    snapshot: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
    ...mutations,
  };
}

/**
 * Cross-project human Approval & Archive Inbox hook (`ops_desk.inbox.list`, I7).
 */
export function useOperationsDeskInbox(
  options: {
    projectId?: string | null;
    includeCompleted?: boolean;
    enabled?: boolean;
  } = {}
) {
  const { queryClient, hasInheritedClient } = useOperationsDeskQueryClient();
  const normalizedProjectId = options.projectId?.trim() || null;
  const includeCompleted = options.includeCompleted ?? true;
  const enabled = options.enabled ?? true;

  useOperationsDeskPushSubscription(queryClient, enabled);

  const query = useQuery<OperationsDeskInboxResponse>(
    {
      queryKey: operationsDeskInboxQueryKey(
        normalizedProjectId,
        includeCompleted
      ),
      enabled,
      queryFn: () =>
        operationsDeskApi.listInbox({
          projectId: normalizedProjectId,
          includeCompleted,
        }),
      staleTime: hasInheritedClient ? 10_000 : 0,
      retry: hasInheritedClient ? 1 : false,
    },
    queryClient
  );

  const mutations = useOperationsDeskMutations(queryClient);

  return {
    inbox: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
    ...mutations,
  };
}
