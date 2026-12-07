import { useContext, useState } from 'react';
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import type { Project } from 'shared/types';
import { projectsApi } from '@/lib/api/projects';
import { OFFICE_TOPOLOGY_QUERY_ROOT } from './useOfficeTopology';
import { OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT } from './useOperationsDesk';

export const ARCHIVED_PROJECTS_QUERY_KEY = ['projects', 'archived'] as const;

function useFallbackQueryClient() {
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

/**
 * Project archive library and lifecycle mutations (duplicate, archive, restore,
 * permanent delete) for the `Offices` left project rail.
 */
export function useOfficeProjects() {
  const { queryClient, inherited } = useFallbackQueryClient();

  const archivedQuery = useQuery<Project[]>(
    {
      queryKey: ARCHIVED_PROJECTS_QUERY_KEY,
      queryFn: async () => {
        const list = await projectsApi.listArchived();
        return Array.isArray(list) ? list : [];
      },
      staleTime: inherited ? 10_000 : 0,
      retry: false,
    },
    queryClient
  );

  const invalidateProjectLists = () => {
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({
      queryKey: ARCHIVED_PROJECTS_QUERY_KEY,
    });
    void queryClient.invalidateQueries({
      queryKey: [OFFICE_TOPOLOGY_QUERY_ROOT],
    });
    void queryClient.invalidateQueries({
      queryKey: [OPERATIONS_DESK_SNAPSHOT_QUERY_ROOT],
    });
  };

  const archiveProject = useMutation(
    {
      mutationFn: (id: string) => projectsApi.archive(id),
      onSuccess: () => invalidateProjectLists(),
    },
    queryClient
  );

  const restoreProject = useMutation(
    {
      mutationFn: (id: string) => projectsApi.restore(id),
      onSuccess: () => invalidateProjectLists(),
    },
    queryClient
  );

  const duplicateProject = useMutation(
    {
      mutationFn: (params: { id: string; name: string }) =>
        projectsApi.duplicate(params.id, params.name),
      onSuccess: () => invalidateProjectLists(),
    },
    queryClient
  );

  const deleteProject = useMutation(
    {
      mutationFn: (id: string) => projectsApi.removePermanently(id),
      onSuccess: () => invalidateProjectLists(),
    },
    queryClient
  );

  return {
    archivedProjects: archivedQuery.data ?? [],
    isLoadingArchived: archivedQuery.isLoading,
    refetchArchived: archivedQuery.refetch,
    archiveProject,
    restoreProject,
    duplicateProject,
    deleteProject,
  };
}
