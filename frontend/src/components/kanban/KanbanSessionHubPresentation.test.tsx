import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { KanbanSessionHub } from './KanbanSessionHub';

vi.mock('@/contexts/ProjectContext', () => ({
  useProject: () => ({
    projectId: 'proj-quant',
    project: { id: 'proj-quant', name: 'quant-system', is_git: false },
  }),
}));

vi.mock('@/contexts/WorktreeContext', () => ({
  useWorktree: () => ({ activeWorktreeId: null }),
}));

vi.mock('@/components/ConfigProvider', () => ({
  useUserSystem: () => ({ profiles: {}, config: {} }),
}));

vi.mock('@/contexts/KanbanSessionContext', () => ({
  useKanbanSessionContext: () => ({
    goToSessionHub: vi.fn(),
    rightSession: null,
    monitorSessions: [],
    lastActiveWorkspaceId: null,
    canUseRightPanelForSessions: false,
    openSessionFromList: vi.fn(),
    placeCreatedSession: vi.fn(),
    replaceRightSession: vi.fn(),
    activateExecutionSession: vi.fn(),
    cancelMonitorSession: vi.fn(),
    pruneSessions: vi.fn(),
    isLayoutHydrated: true,
  }),
}));

vi.mock('@/hooks/useKanbanProjectSessions', () => ({
  kanbanSessionFromCreated: vi.fn(),
  useKanbanProjectSessions: () => ({
    sessions: [],
    sessionsResolved: true,
    workspaces: [],
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useTaskAttempt', () => ({
  useTaskAttempt: () => ({ data: undefined }),
  useTaskAttemptWithSession: () => ({ data: undefined }),
}));

vi.mock('@/hooks', () => ({
  useProjectRepos: () => ({ data: [], isPending: false }),
  useRepoBranchSelection: () => ({
    configs: [],
    setRepoBranch: vi.fn(),
    resetForNewBase: vi.fn(),
  }),
}));

vi.mock('@/hooks/useRepoBranches', () => ({
  useRepoBranches: () => ({ data: [], isPending: false }),
}));

vi.mock('@/features/collaboration/space/SpaceStoreContext', () => ({
  useOptionalCollaborationSpaceStore: () => null,
}));

vi.mock('./session-hub/useKanbanSessionMutations', () => ({
  useKanbanSessionMutations: () => ({
    createSessionMutation: {
      isPending: false,
      error: null,
      reset: vi.fn(),
      mutateAsync: vi.fn(),
    },
    handleSubmitCreateSession: vi.fn(),
    handleToggleDeleteMode: vi.fn(),
    handleCancelDeleteMode: vi.fn(),
    handleToggleSessionSelection: vi.fn(),
    handleSessionClick: vi.fn(),
    handleDeleteSession: vi.fn(),
    handleSessionStatusChange: vi.fn(),
    handleRestoreArchivedSession: vi.fn(),
    handlePinSession: vi.fn(),
    handleArchiveViewChange: vi.fn(),
    handleResetViewState: vi.fn(),
    renameListedSession: vi.fn(),
  }),
}));

vi.mock('./session-hub/SessionHubSidebar', () => ({
  SessionHubSidebar: () => <div data-testid="mock-hub-sidebar" />,
}));

vi.mock('./session-hub/SessionHubMonitor', () => ({
  SessionHubMonitor: () => <div data-testid="mock-hub-monitor" />,
}));

vi.mock('./canvas/SessionCanvasView', () => ({
  SessionCanvasView: () => <div data-testid="mock-session-canvas-view" />,
}));

vi.mock('./PulseDeckView', () => ({
  PulseDeckView: () => <div data-testid="mock-pulse-deck-view" />,
}));

function renderHub(presentation: 'canvas' | 'fixed', workspaceStage = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <KanbanSessionHub
          presentation={presentation}
          workspaceStage={workspaceStage}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('KanbanSessionHub presentation modes', () => {
  it('mounts the session canvas in canvas mode for both workspace and non-workspace mounts', async () => {
    const { unmount } = renderHub('canvas', true);
    await waitFor(() => {
      expect(screen.getByTestId('mock-session-canvas-view')).toBeInTheDocument();
    });
    unmount();

    renderHub('canvas', false);
    await waitFor(() => {
      expect(screen.getByTestId('mock-session-canvas-view')).toBeInTheDocument();
    });
  });

  it('renders the legacy zone layout in fixed mode', () => {
    renderHub('fixed');

    expect(screen.getByTestId('mock-hub-sidebar')).toBeInTheDocument();
    expect(
      screen.queryByTestId('mock-session-canvas-view')
    ).not.toBeInTheDocument();
  });

  it('no longer exposes any I4 operations-desk surface controls', async () => {
    renderHub('canvas', false);
    await waitFor(() => {
      expect(screen.getByTestId('mock-session-canvas-view')).toBeInTheDocument();
    });

    expect(
      screen.queryByTestId('hub-switch-operations-desk')
    ).not.toBeInTheDocument();
  });
});
