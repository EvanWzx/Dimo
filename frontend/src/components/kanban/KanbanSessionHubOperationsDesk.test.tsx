import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

vi.mock('./operations-desk/OperationsDeskBoard', () => ({
  OperationsDeskBoard: ({
    projectId,
    onSwitchToCanvas,
  }: {
    projectId?: string | null;
    onSwitchToCanvas?: () => void;
  }) => (
    <div
      data-testid="mock-operations-desk-board"
      data-project-id={projectId ?? ''}
    >
      {onSwitchToCanvas ? (
        <button
          type="button"
          data-testid="ops-desk-switch-canvas"
          onClick={onSwitchToCanvas}
        >
          切回画布 (Canvas)
        </button>
      ) : null}
    </div>
  ),
}));

function renderHub(
  presentation: 'operations_desk' | 'canvas' | 'fixed',
  workspaceStage = false
) {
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

describe('KanbanSessionHub <-> OperationsDesk surface switching', () => {
  it('mounts OperationsDesk in operations_desk mode and toggles to Canvas and back cleanly', async () => {
    const user = userEvent.setup();
    renderHub('operations_desk');

    const board = screen.getByTestId('mock-operations-desk-board');
    expect(board).toHaveAttribute('data-project-id', 'proj-quant');
    expect(
      screen.queryByTestId('mock-session-canvas-view')
    ).not.toBeInTheDocument();

    await user.click(screen.getByTestId('ops-desk-switch-canvas'));

    await waitFor(() => {
      expect(screen.getByTestId('mock-session-canvas-view')).toBeInTheDocument();
    });
    expect(screen.getByTestId('hub-switch-operations-desk')).toBeInTheDocument();

    await user.click(screen.getByTestId('hub-switch-operations-desk'));
    expect(screen.getByTestId('mock-operations-desk-board')).toBeInTheDocument();
  });

  it('keeps SessionCanvasView pure on Zone B workspaceStage (no overlay switch) while offering overlay in non-workspace canvas', async () => {
    const user = userEvent.setup();
    const { unmount } = renderHub('canvas', true);

    await waitFor(() => {
      expect(screen.getByTestId('mock-session-canvas-view')).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId('hub-switch-operations-desk')
    ).not.toBeInTheDocument();
    unmount();

    renderHub('canvas', false);
    await waitFor(() => {
      expect(screen.getByTestId('mock-session-canvas-view')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('hub-switch-operations-desk'));
    expect(screen.getByTestId('mock-operations-desk-board')).toBeInTheDocument();
  });

  it('preserves fixed presentation mode distinctly without clobbering legacy zone layout', () => {
    renderHub('fixed');

    expect(screen.getByTestId('mock-hub-sidebar')).toBeInTheDocument();
    expect(
      screen.queryByTestId('mock-operations-desk-board')
    ).not.toBeInTheDocument();
  });
});
