import { useContext, useEffect, useMemo, useState } from 'react';
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQueries,
  useQuery,
} from '@tanstack/react-query';
import type { OfficeTopologySnapshot, OperationsDeskSnapshot } from 'shared/types';
import {
  operationsDeskApi,
  type OpsDeskCreateWorkParams,
} from '@/lib/api/operationsDesk';
import { backendListen } from '@/lib/backendTransport';
import {
  OPERATIONS_DESK_CHANGED_EVENT,
  OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT,
  operationsDeskSnapshotQueryKey,
} from '@/hooks/useOperationsDesk';

export const OFFICE_TOPOLOGY_QUERY_ROOT = 'officeTopology' as const;

export function officeTopologyQueryKey(projectId?: string | null) {
  return [OFFICE_TOPOLOGY_QUERY_ROOT, projectId ?? 'none'] as const;
}

type PushListenerEntry = {
  refCount: number;
  cancelled: boolean;
  unlisten: (() => void) | null;
};

const pushListenersByClient = new WeakMap<QueryClient, PushListenerEntry>();

function invalidateOfficeQueries(queryClient: QueryClient) {
  void queryClient.invalidateQueries({
    queryKey: [OFFICE_TOPOLOGY_QUERY_ROOT],
  });
  void queryClient.invalidateQueries({
    queryKey: [OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT],
  });
}

function retainOfficePushListener(queryClient: QueryClient): () => void {
  const existing = pushListenersByClient.get(queryClient);
  if (existing) {
    existing.refCount += 1;
    return () => releaseOfficePushListener(queryClient);
  }

  const entry: PushListenerEntry = {
    refCount: 1,
    cancelled: false,
    unlisten: null,
  };
  pushListenersByClient.set(queryClient, entry);

  void backendListen(OPERATIONS_DESK_CHANGED_EVENT, () => {
    invalidateOfficeQueries(queryClient);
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

  return () => releaseOfficePushListener(queryClient);
}

function releaseOfficePushListener(queryClient: QueryClient) {
  const entry = pushListenersByClient.get(queryClient);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount > 0) return;
  entry.cancelled = true;
  entry.unlisten?.();
  pushListenersByClient.delete(queryClient);
}

function useOfficeQueryClient() {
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
    inherited: Boolean(inheritedClient),
  };
}

export function useOfficeTopology(
  projectId?: string | null,
  options: { enabled?: boolean } = {}
) {
  const { queryClient, inherited } = useOfficeQueryClient();
  const normalizedProjectId = projectId?.trim() || null;
  const enabled = Boolean(normalizedProjectId) && (options.enabled ?? true);

  useEffect(() => {
    if (!enabled) return;
    return retainOfficePushListener(queryClient);
  }, [enabled, queryClient]);

  const query = useQuery<OfficeTopologySnapshot | null>(
    {
      queryKey: officeTopologyQueryKey(normalizedProjectId),
      enabled,
      queryFn: async () => {
        if (!normalizedProjectId) return null;
        return operationsDeskApi.getOfficeTopology(normalizedProjectId);
      },
      staleTime: inherited ? 10_000 : 0,
      retry: inherited ? 1 : false,
    },
    queryClient
  );

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: [OFFICE_TOPOLOGY_QUERY_ROOT],
    });

  const createWork = useMutation(
    {
      mutationFn: (params: OpsDeskCreateWorkParams) =>
        operationsDeskApi.createWork(params),
      onSuccess: () => {
        invalidateOfficeQueries(queryClient);
      },
    },
    queryClient
  );

  return {
    topology: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
    invalidate,
    createWork,
  };
}

export interface OfficeProjectBadgeCounts {
  pendingApprovals: number;
  activeWorkItems: number;
}

/**
 * Resolves member display names for the selected project from the shared
 * `operationsDeskSnapshot` cache (no extra request when the project nav
 * badges already loaded it). Falls back to the raw member id at render time.
 */
export function useOfficeMemberNames(
  projectId?: string | null
): Record<string, string> {
  const { queryClient, inherited } = useOfficeQueryClient();
  const normalizedProjectId = projectId?.trim() || null;
  const query = useQuery<OperationsDeskSnapshot | null>(
    {
      queryKey: operationsDeskSnapshotQueryKey(normalizedProjectId, false),
      enabled: Boolean(normalizedProjectId),
      queryFn: async () => {
        if (!normalizedProjectId) return null;
        return operationsDeskApi.getSnapshot(normalizedProjectId, false);
      },
      staleTime: inherited ? 15_000 : 0,
      retry: inherited ? 1 : false,
    },
    queryClient
  );

  return useMemo(() => {
    const map: Record<string, string> = {};
    for (const bot of query.data?.available_bots ?? []) {
      if (bot.id && bot.name) map[bot.id] = bot.name;
    }
    return map;
  }, [query.data]);
}

/**
 * Exposes the shared `OperationsDeskSnapshot` for a single project (reusing
 * the exact same React Query cache entry as `useOfficeMemberNames` and
 * `useOfficeProjectBadges` at zero extra request cost).
 */
export function useOfficeProjectSnapshot(projectId?: string | null) {
  const { queryClient, inherited } = useOfficeQueryClient();
  const normalizedProjectId = projectId?.trim() || null;

  return useQuery<OperationsDeskSnapshot | null>(
    {
      queryKey: operationsDeskSnapshotQueryKey(
        normalizedProjectId ?? 'none',
        false
      ),
      enabled: Boolean(normalizedProjectId),
      queryFn: async () => {
        if (!normalizedProjectId) return null;
        return operationsDeskApi.getSnapshot(normalizedProjectId, false);
      },
      staleTime: inherited ? 15_000 : 0,
      retry: inherited ? 1 : false,
    },
    queryClient
  );
}

/**
 * Lightweight per-project count badges for the Offices project navigation.
 * Shares the `operationsDeskSnapshot` query cache with the rest of the app so
 * a project already loaded elsewhere costs zero extra requests.
 */
export function useOfficeProjectBadges(projectIds: readonly string[]) {
  const { queryClient, inherited } = useOfficeQueryClient();
  const stableIds = useMemo(
    () => projectIds.map((id) => id.trim()).filter(Boolean),
    [projectIds]
  );

  useEffect(() => {
    if (stableIds.length === 0) return;
    return retainOfficePushListener(queryClient);
  }, [queryClient, stableIds.length]);

  const queries = useQueries(
    {
      queries: stableIds.map((id) => ({
        queryKey: operationsDeskSnapshotQueryKey(id, false),
        queryFn: () => operationsDeskApi.getSnapshot(id, false),
        staleTime: inherited ? 15_000 : 0,
        retry: inherited ? 1 : false,
      })),
    },
    queryClient
  );

  const badges = useMemo(() => {
    const map: Record<string, OfficeProjectBadgeCounts> = {};
    stableIds.forEach((id, index) => {
      const snapshot: OperationsDeskSnapshot | undefined = queries[index]?.data;
      if (!snapshot) return;
      map[id] = {
        pendingApprovals: snapshot.pending_approval_count,
        activeWorkItems: snapshot.items.filter(
          (item) => item.status === 'active'
        ).length,
      };
    });
    return map;
  }, [stableIds, queries]);

  return badges;
}
