import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DeskStageEdge,
  DeskStageSummary,
  OfficeTopologySnapshot,
  OperationsDeskSnapshot,
  Project,
  WorkGanttRow,
} from 'shared/types';
import { AppContextMenuHost } from '@/components/context-menu';
import { OPERATIONS_DESK_CHANGED_EVENT } from '@/hooks/useOperationsDesk';
import { useFloatingPopupStore } from '@/stores/useFloatingPopupStore';
import { useOfficeNavigationStore } from '@/stores/useOfficeNavigationStore';
import { OfficesStage } from './OfficesStage';

const {
  pushListeners,
  mockApi,
  mockProjectsApi,
  mockBackendListen,
  mockUseProject,
  mockUseProjects,
  reviewStudioContentMock,
} = vi.hoisted(() => ({
  pushListeners: new Map<string, Set<(payload: unknown) => void>>(),
  mockApi: {
    getOfficeTopology: vi.fn(),
    createWork: vi.fn(),
    getSnapshot: vi.fn(),
    ensureStageGroupSpace: vi.fn(),
  },
  mockProjectsApi: {
    listArchived: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
    duplicate: vi.fn(),
    removePermanently: vi.fn(),
  },
  mockBackendListen: vi.fn(),
  mockUseProject: vi.fn(),
  mockUseProjects: vi.fn(),
  reviewStudioContentMock: vi.fn(),
}));

vi.mock('@/components/review/ReviewStudioContent', async () => {
  const React = await import('react');
  return {
    ReviewStudioContent: (props: {
      container: 'dockview' | 'office_window';
      workItemId: string;
      projectId?: string;
      projectName?: string;
      initialArtifactId?: string | null;
      onWorkItemMaterialized?: (realWorkItemId: string) => void;
      onSubmitted?: (res: unknown) => void;
    }) => {
      reviewStudioContentMock(props);
      return React.createElement('div', {
        'data-testid': 'review-studio-content-stub',
        'data-work-item-id': props.workItemId,
        'data-container': props.container,
      });
    },
  };
});

vi.mock('@/lib/api/operationsDesk', () => ({
  operationsDeskApi: mockApi,
}));

vi.mock('@/lib/api/projects', () => ({
  projectsApi: mockProjectsApi,
}));

vi.mock('@/lib/backendTransport', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/backendTransport')>();
  return {
    ...actual,
    backendListen: (event: string, cb: (payload: unknown) => void) =>
      mockBackendListen(event, cb),
  };
});

vi.mock('@/contexts/ProjectContext', () => ({
  useProject: () => mockUseProject(),
}));

vi.mock('@/hooks/useProjects', () => ({
  useProjects: () => mockUseProjects(),
}));

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    nodes,
    edges,
  }: {
    nodes: Array<{
      id: string;
      data: {
        stage: { name: string };
        selected: boolean;
        onSelect?: (stageKey: string) => void;
        onContextMenu?: (
          event: React.MouseEvent<HTMLElement>,
          stageKey: string
        ) => void;
      };
    }>;
    edges: Array<{
      id: string;
      data?: {
        edgeKind: string;
        deliverableLabel: string;
        highlighted?: boolean;
      };
    }>;
  }) => (
    <div data-testid="react-flow-mock">
      {nodes.map((node) => (
        <button
          key={node.id}
          type="button"
          data-testid={`rf-node-${node.id}`}
          data-selected={node.data.selected ? 'true' : 'false'}
          onClick={() => node.data.onSelect?.(node.id)}
          onContextMenu={(event) => node.data.onContextMenu?.(event, node.id)}
        >
          {node.data.stage.name}
        </button>
      ))}
      {edges.map((edge) => (
        <div
          key={edge.id}
          data-testid={`rf-edge-${edge.id}`}
          data-edge-kind={edge.data?.edgeKind ?? ''}
          data-highlighted={edge.data?.highlighted ? 'true' : 'false'}
        >
          {edge.data?.deliverableLabel ?? ''}
        </div>
      ))}
    </div>
  ),
  MarkerType: { ArrowClosed: 'arrowclosed' },
  Handle: () => null,
  Position: { Left: 'left', Right: 'right' },
  BaseEdge: () => null,
  EdgeLabelRenderer: ({ children }: { children: ReactNode }) => children,
  getBezierPath: () => ['', 0, 0],
  getSmoothStepPath: () => ['', 0, 0],
  useStoreApi: () => ({
    getState: () => ({ transform: [0, 0, 1] }),
    subscribe: () => () => {},
  }),
}));

function makeStage(overrides: Partial<DeskStageSummary>): DeskStageSummary {
  return {
    id: 'stage-x',
    stage_key: 'x',
    name: 'X',
    status: 'pending',
    group_space_id: null,
    member_ids: [],
    position: { x: 0, y: 0 },
    exit_contract: null,
    pending_artifact_count: 0,
    ...overrides,
  };
}

function makeEdge(overrides: Partial<DeskStageEdge>): DeskStageEdge {
  return {
    id: 'edge-x',
    source_stage_key: 'a',
    target_stage_key: 'b',
    edge_kind: 'flow',
    deliverable_label: '',
    requires_approval: false,
    ...overrides,
  };
}

function makeWork(overrides: Partial<WorkGanttRow>): WorkGanttRow {
  return {
    id: 'work-x',
    title: 'Work X',
    status: 'active',
    created_at: '2026-01-09T08:00:00Z',
    bars: [],
    ...overrides,
  };
}

function buildTopology(projectId: string): OfficeTopologySnapshot {
  return {
    project_id: projectId,
    flow_blueprint_ref: 'bp-quant',
    stages: [
      makeStage({
        id: 'stage-intake',
        stage_key: 'intake',
        name: '需求台',
        status: 'active',
        member_ids: ['bot-a', 'bot-b'],
        position: { x: 0, y: 0 },
      }),
      makeStage({
        id: 'stage-analysis',
        stage_key: 'analysis',
        name: '分析台',
        status: 'waiting_gate',
        member_ids: ['bot-c'],
        position: { x: 260, y: 0 },
        pending_artifact_count: 2,
      }),
      makeStage({
        id: 'stage-review',
        stage_key: 'review',
        name: '审查台',
        status: 'pending',
        position: { x: 520, y: 0 },
      }),
    ],
    edges: [
      makeEdge({
        id: 'edge-flow-1',
        source_stage_key: 'intake',
        target_stage_key: 'analysis',
        edge_kind: 'flow',
        deliverable_label: '因子清单',
        requires_approval: true,
      }),
      makeEdge({
        id: 'edge-loop-1',
        source_stage_key: 'analysis',
        target_stage_key: 'intake',
        edge_kind: 'loop',
        deliverable_label: '打回修订',
      }),
    ],
    works: [
      makeWork({
        id: 'work-1',
        title: '公司 A 量化分析',
        status: 'active',
        bars: [
          {
            work_item_id: 'wi-1',
            desk_stage_id: 'stage-intake',
            title: '收集财报数据',
            status: 'completed',
            planned_start_at: null,
            planned_end_at: null,
            started_at: '2026-01-10T09:00:00Z',
            completed_at: '2026-01-12T09:00:00Z',
            claimed_member_ids: [
              { member_id: 'bot-a', claim_state: 'completed' },
            ],
            pending_artifact_count: 0,
          },
          {
            work_item_id: 'wi-2',
            desk_stage_id: 'stage-analysis',
            title: '构建多因子模型',
            status: 'active',
            planned_start_at: '2026-01-13T09:00:00Z',
            planned_end_at: '2026-01-15T09:00:00Z',
            started_at: null,
            completed_at: null,
            claimed_member_ids: [
              { member_id: 'bot-c', claim_state: 'running' },
            ],
            pending_artifact_count: 2,
          },
          {
            work_item_id: 'wi-3',
            desk_stage_id: 'stage-review',
            title: '合规终审',
            status: 'queued',
            planned_start_at: null,
            planned_end_at: null,
            started_at: null,
            completed_at: null,
            claimed_member_ids: [],
            pending_artifact_count: 0,
          },
        ],
      }),
      makeWork({
        id: 'work-2',
        title: '公司 B 回测',
        status: 'queued',
      }),
    ],
  };
}

function buildSnapshot(projectId: string): OperationsDeskSnapshot {
  return {
    project_id: projectId,
    pending_approval_count: 2,
    total_count: 3,
    legacy_session_count: 0,
    items: [
      {
        id: 'wi-2',
        project_id: projectId,
        desk_stage_id: 'stage-analysis',
        title: '构建多因子模型',
        summary: '',
        status: 'active',
        legacy_session_id: null,
        is_legacy_projected: false,
        approval_note: null,
        created_by: 'user',
        created_at: '2026-01-13T09:00:00Z',
        updated_at: '2026-01-13T09:00:00Z',
        assignments: [],
        artifact_summary: {
          total_count: 0,
          artifact_count: 0,
          collection_count: 0,
          diff_count: 0,
          file_count: 0,
          pending_count: 0,
          approved_count: 0,
        },
        artifacts: [],
      },
    ],
    available_bots: [
      {
        id: 'bot-a',
        name: '数据员小北',
        avatar: null,
        role_id: null,
        department: 'research',
        write_access: 'read_only',
      },
      {
        id: 'bot-c',
        name: '分析师小量',
        avatar: null,
        role_id: null,
        department: 'research',
        write_access: 'write_isolated',
      },
    ],
  };
}

const PROJECTS: Project[] = [
  { id: 'proj-a', name: 'quant-system', is_home: false } as Project,
  { id: 'proj-b', name: 'alpha-lab', is_home: false } as Project,
];

const ARCHIVED_PROJECT: Project = {
  id: 'proj-archived-1',
  name: 'legacy-quant',
  archived_at: '2026-12-06T00:00:00Z',
  is_home: false,
} as Project;

function renderStage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <HotkeysProvider initiallyActiveScopes={['dialog', 'kanban', 'projects']}>
        <AppContextMenuHost>
          <OfficesStage />
        </AppContextMenuHost>
      </HotkeysProvider>
    </QueryClientProvider>
  );
}

describe('OfficesStage', () => {
  beforeEach(() => {
    pushListeners.clear();
    vi.clearAllMocks();
    mockBackendListen.mockImplementation(
      async (event: string, cb: (payload: unknown) => void) => {
        const set = pushListeners.get(event) ?? new Set();
        set.add(cb);
        pushListeners.set(event, set);
        return () => {
          set.delete(cb);
        };
      }
    );
    mockUseProject.mockReturnValue({ projectId: 'proj-a' });
    mockUseProjects.mockReturnValue({
      projects: PROJECTS,
      projectsById: Object.fromEntries(PROJECTS.map((p) => [p.id, p])),
      isLoading: false,
      isConnected: true,
      error: null,
    });
    mockApi.getOfficeTopology.mockImplementation(async (projectId: string) =>
      buildTopology(projectId)
    );
    mockApi.getSnapshot.mockImplementation(async (projectId: string) =>
      buildSnapshot(projectId)
    );
    mockApi.createWork.mockImplementation(
      async (params: { projectId: string; title: string }) => ({
        work_id: 'work-new',
        topology: buildTopology(params.projectId),
      })
    );
    mockProjectsApi.listArchived.mockResolvedValue([]);
    mockProjectsApi.archive.mockImplementation(async (id: string) => ({
      id,
      name: 'archived',
      archived_at: '2026-12-07T00:00:00Z',
    }));
    mockProjectsApi.restore.mockImplementation(async (id: string) => ({
      id,
      name: 'legacy-quant',
      archived_at: null,
    }));
    mockProjectsApi.duplicate.mockImplementation(
      async (_id: string, name: string) => ({
        id: 'proj-dup-1',
        name,
        archived_at: null,
      })
    );
    mockProjectsApi.removePermanently.mockResolvedValue(undefined);
  });

  it('renders project nav, canvas nodes with a loop edge, and grouped Gantt rows', async () => {
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    // Project navigation rows with count badges.
    expect(screen.getByTestId('office-project-row-proj-a')).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByTestId('office-project-pending-proj-a')
      ).toHaveTextContent('2');
    });

    // Topology nodes + loop edge.
    expect(screen.getByTestId('rf-node-intake')).toHaveTextContent('需求台');
    expect(screen.getByTestId('rf-node-analysis')).toHaveTextContent('分析台');
    expect(screen.getByTestId('rf-edge-edge-loop-1')).toHaveAttribute(
      'data-edge-kind',
      'loop'
    );
    expect(screen.getByTestId('rf-edge-edge-flow-1')).toHaveAttribute(
      'data-edge-kind',
      'flow'
    );

    // Gantt rows grouped by stage order: intake lane before analysis lane.
    const work1 = screen.getByTestId('office-gantt-work-work-1');
    const lanes = within(work1)
      .getAllByTestId(/^office-gantt-lane-/)
      .map((el) => el.getAttribute('data-stage-key'));
    expect(lanes).toEqual(['intake', 'analysis']);

    // NULL-time bar lands in the labeled unscheduled track, never fabricated.
    const unscheduled = screen.getByTestId('office-gantt-unscheduled-work-1');
    expect(
      within(unscheduled).getByTestId('office-gantt-bar-wi-3')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('office-gantt-unscheduled-label-work-1')
    ).toBeInTheDocument();

    // Work rows render ordering from the backend payload.
    expect(screen.getByTestId('office-gantt-work-work-2')).toBeInTheDocument();
  });

  it('switches projects and loads the newly selected topology', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });
    expect(mockApi.getOfficeTopology).toHaveBeenCalledWith('proj-a');

    await user.click(screen.getByTestId('office-project-row-proj-b'));

    await waitFor(() => {
      expect(mockApi.getOfficeTopology).toHaveBeenCalledWith('proj-b');
    });
    expect(screen.getByTestId('office-project-row-proj-b')).toHaveAttribute(
      'data-selected',
      'true'
    );
  });

  it('links selection in both directions between Gantt bars and canvas nodes', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    // Gantt -> canvas: clicking a bar selects the stage node.
    await user.click(screen.getByTestId('office-gantt-bar-wi-2'));
    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toHaveAttribute(
        'data-selected',
        'true'
      );
    });
    expect(screen.getByTestId('rf-edge-edge-flow-1')).toHaveAttribute(
      'data-highlighted',
      'true'
    );

    // Canvas -> Gantt: clicking a node highlights bars in that stage.
    await user.click(screen.getByTestId('rf-node-intake'));
    await waitFor(() => {
      expect(screen.getByTestId('office-gantt-bar-wi-1')).toHaveAttribute(
        'data-selected',
        'true'
      );
    });
    // Previous run-scoped selection is cleared when picking a fresh stage.
    expect(screen.getByTestId('rf-node-analysis')).toHaveAttribute(
      'data-selected',
      'false'
    );
  });

  it('collapses and restores panes and clamps the split ratio within 25-80%', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('office-collapse-canvas'));
    expect(screen.queryByTestId('office-canvas-pane')).not.toBeInTheDocument();
    expect(screen.getByTestId('office-gantt-pane')).toBeInTheDocument();

    await user.click(screen.getByTestId('office-restore-split'));
    expect(screen.getByTestId('office-canvas-pane')).toBeInTheDocument();
    expect(screen.getByTestId('office-split-handle')).toBeInTheDocument();

    const handle = screen.getByTestId('office-split-handle');
    handle.focus();
    // Drive the ratio far down: must clamp at 25.
    for (let i = 0; i < 40; i += 1) {
      await user.keyboard('{ArrowUp}');
    }
    expect(handle).toHaveAttribute('aria-valuenow', '25');
    // And far up: must clamp at 80.
    for (let i = 0; i < 60; i += 1) {
      await user.keyboard('{ArrowDown}');
    }
    expect(handle).toHaveAttribute('aria-valuenow', '80');

    await user.click(screen.getByTestId('office-collapse-gantt'));
    expect(screen.queryByTestId('office-gantt-pane')).not.toBeInTheDocument();
    expect(screen.getByTestId('office-canvas-pane')).toBeInTheDocument();
  });

  it('rejects blank work titles, creates valid works across projects, and refreshes topology', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });
    const topologyCallsBefore = mockApi.getOfficeTopology.mock.calls.length;

    await user.click(screen.getByTestId('office-create-work-btn'));
    const dialog = await screen.findByTestId('create-work-dialog');

    // Blank submission is rejected locally without hitting the backend.
    await user.click(within(dialog).getByTestId('create-work-submit'));
    expect(await screen.findByTestId('create-work-error')).toBeInTheDocument();
    expect(mockApi.createWork).not.toHaveBeenCalled();

    // Selecting a different project and submitting switches Offices to that project.
    await user.selectOptions(
      within(dialog).getByTestId('create-work-project'),
      'proj-b'
    );
    await user.type(
      within(dialog).getByTestId('create-work-title'),
      '  公司 C 压力测试  '
    );
    await user.click(within(dialog).getByTestId('create-work-submit'));
    await waitFor(() => {
      expect(mockApi.createWork).toHaveBeenCalledWith({
        projectId: 'proj-b',
        title: '公司 C 压力测试',
      });
    });
    await waitFor(() => {
      expect(mockApi.getOfficeTopology).toHaveBeenCalledWith('proj-b');
      expect(mockApi.getOfficeTopology.mock.calls.length).toBeGreaterThan(
        topologyCallsBefore
      );
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId('create-work-dialog')
      ).not.toBeInTheDocument();
    });
  });

  it('refreshes the topology when operations_desk.changed is pushed', async () => {
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });
    const callsBefore = mockApi.getOfficeTopology.mock.calls.length;

    act(() => {
      for (const listener of pushListeners.get(OPERATIONS_DESK_CHANGED_EVENT) ??
        []) {
        listener({ project_id: 'proj-a' });
      }
    });

    await waitFor(() => {
      expect(mockApi.getOfficeTopology.mock.calls.length).toBeGreaterThan(
        callsBefore
      );
    });
  });

  it('shows the empty-works state with a create CTA when no works exist', async () => {
    mockApi.getOfficeTopology.mockImplementation(async (projectId: string) => ({
      ...buildTopology(projectId),
      works: [],
    }));
    renderStage();

    await waitFor(() => {
      expect(
        screen.getByTestId('office-empty-create-work')
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId('react-flow-mock')).not.toBeInTheDocument();
  });

  it('surfaces load errors with a retry action', async () => {
    // Persistent rejection: the hook retries once when a QueryClientProvider
    // is present, so a one-shot rejection would recover before asserting.
    mockApi.getOfficeTopology.mockRejectedValue(new Error('boom'));
    renderStage();

    // The hook retries once with react-query's exponential backoff, so the
    // error state lands after roughly a second of retry delay.
    await waitFor(
      () => {
        expect(screen.getByTestId('office-topology-retry')).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
    expect(screen.getByText('boom')).toBeInTheDocument();
  });

  it('does not mount any I4 operations-desk board elements', async () => {
    const { container } = renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    const legacy = container.querySelectorAll('[data-testid^="ops-desk-"]');
    expect(legacy.length).toBe(0);
    expect(
      screen.queryByTestId('hub-switch-operations-desk')
    ).not.toBeInTheDocument();
  });

  it('supports right-click duplicate, archive, restore from Archive Library, and safe delete', async () => {
    const user = userEvent.setup();
    mockProjectsApi.listArchived.mockResolvedValue([ARCHIVED_PROJECT]);
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    // 1. Right-click active project -> Duplicate with custom name
    fireEvent.contextMenu(screen.getByTestId('office-project-row-proj-a'));
    await user.click(await screen.findByRole('menuitem', { name: '复制项目' }));

    const dupDialog = await screen.findByTestId('duplicate-project-dialog');
    const nameInput = within(dupDialog).getByTestId(
      'duplicate-project-name-input'
    );
    expect(nameInput).toHaveValue('quant-system（副本）');
    await user.clear(nameInput);
    await user.type(nameInput, 'quant-system-实验版');
    await user.click(within(dupDialog).getByTestId('duplicate-project-submit'));

    await waitFor(() => {
      expect(mockProjectsApi.duplicate).toHaveBeenCalledWith(
        'proj-a',
        'quant-system-实验版'
      );
      // Must hold selection on the newly duplicated project even while `projects` refreshes asynchronously.
      expect(mockApi.getOfficeTopology).toHaveBeenCalledWith('proj-dup-1');
    });

    // 2. Right-click active project -> Archive
    fireEvent.contextMenu(screen.getByTestId('office-project-row-proj-a'));
    await user.click(await screen.findByRole('menuitem', { name: '归档项目' }));
    await waitFor(() => {
      expect(mockProjectsApi.archive).toHaveBeenCalledWith('proj-a');
    });

    // 3. Expand Archive Library -> right-click archived project -> Restore
    expect(screen.getByTestId('office-archive-count')).toHaveTextContent('1');
    await user.click(screen.getByTestId('office-archive-toggle'));
    const archivedRow = await screen.findByTestId(
      `office-archived-row-${ARCHIVED_PROJECT.id}`
    );
    fireEvent.contextMenu(archivedRow);
    await user.click(await screen.findByRole('menuitem', { name: '恢复使用' }));
    await waitFor(() => {
      expect(mockProjectsApi.restore).toHaveBeenCalledWith(ARCHIVED_PROJECT.id);
    });

    // 4. Right-click active project -> Delete -> confirms disk-safe warning and deletes
    fireEvent.contextMenu(screen.getByTestId('office-project-row-proj-b'));
    await user.click(await screen.findByRole('menuitem', { name: '删除项目' }));
    const deleteDialog = await screen.findByTestId('delete-project-dialog');
    expect(deleteDialog).toHaveTextContent(
      '不会删除你本地磁盘上的代码仓库目录'
    );
    await user.click(
      within(deleteDialog).getByTestId('delete-project-confirm')
    );
    await waitFor(() => {
      expect(mockProjectsApi.removePermanently).toHaveBeenCalledWith('proj-b');
    });
  });

  it('keeps the project rail and Archive Library reachable when all projects are archived', async () => {
    mockUseProject.mockReturnValue({ projectId: null });
    mockUseProjects.mockReturnValue({
      projects: [],
      projectsById: {},
      isLoading: false,
      isConnected: true,
      error: null,
    });
    mockProjectsApi.listArchived.mockResolvedValue([ARCHIVED_PROJECT]);
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('office-archive-count')).toHaveTextContent('1');
    });
    expect(screen.getByTestId('office-project-nav')).toBeInTheDocument();
  });

  it('keeps duplicated project selected after projects stream delivers it without snapping back to routeProjectId', async () => {
    const user = userEvent.setup();
    const duplicatedProject: Project = {
      ...PROJECTS[0],
      id: 'proj-dup-1',
      name: 'quant-system-实验版',
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const renderTree = () => (
      <QueryClientProvider client={client}>
        <HotkeysProvider
          initiallyActiveScopes={['dialog', 'kanban', 'projects']}
        >
          <AppContextMenuHost>
            <OfficesStage />
          </AppContextMenuHost>
        </HotkeysProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(renderTree());

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    // Switch away from routeProjectId ('proj-a') to 'proj-b', then duplicate 'proj-b'.
    await user.click(screen.getByTestId('office-project-row-proj-b'));
    await waitFor(() => {
      expect(mockApi.getOfficeTopology).toHaveBeenCalledWith('proj-b');
    });

    fireEvent.contextMenu(screen.getByTestId('office-project-row-proj-b'));
    await user.click(await screen.findByRole('menuitem', { name: '复制项目' }));
    const dupDialog = await screen.findByTestId('duplicate-project-dialog');
    await user.click(within(dupDialog).getByTestId('duplicate-project-submit'));

    await waitFor(() => {
      expect(mockApi.getOfficeTopology).toHaveBeenCalledWith('proj-dup-1');
    });

    // Simulate projects-stream arriving with the newly duplicated project while routeProjectId is still 'proj-a'.
    const updatedProjects = [duplicatedProject, ...PROJECTS];
    mockUseProjects.mockReturnValue({
      projects: updatedProjects,
      projectsById: Object.fromEntries(updatedProjects.map((p) => [p.id, p])),
      isLoading: false,
      isConnected: true,
      error: null,
    });
    rerender(renderTree());

    await waitFor(() => {
      expect(
        screen.getByTestId('office-project-row-proj-dup-1')
      ).toHaveAttribute('data-selected', 'true');
    });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'quant-system-实验版'
    );
  });

  it('opens Project Settings from right-click menu as a floating window that minimizes to dock and restores', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    });

    fireEvent.contextMenu(screen.getByTestId('office-project-row-proj-a'));
    await user.click(await screen.findByRole('menuitem', { name: '项目设置' }));

    const winId = 'project-settings:proj-a';
    expect(
      await screen.findByTestId(`office-floating-window-${winId}`)
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('office-project-settings-flow')
    ).toHaveTextContent('bp-quant');

    // Minimize into the bottom dock bar, then restore cleanly.
    await user.click(screen.getByTestId(`office-floating-minimize-${winId}`));
    expect(
      screen.queryByTestId(`office-floating-window-${winId}`)
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('office-floating-dock')).toBeInTheDocument();

    await user.click(screen.getByTestId(`office-floating-restore-${winId}`));
    expect(
      await screen.findByTestId(`office-floating-window-${winId}`)
    ).toBeInTheDocument();
  });

  it('opens Desk right-click context menu and launches Group & Members popup on members tab', async () => {
    const user = userEvent.setup();
    useFloatingPopupStore.setState({ popups: [], nextZIndex: 60 });
    mockApi.ensureStageGroupSpace.mockResolvedValue({
      stage_id: 'stage-analysis',
      group_space_id: 'space-desk-analysis',
      created: false,
    });
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toBeInTheDocument();
    });

    fireEvent.contextMenu(screen.getByTestId('rf-node-analysis'));
    expect(
      await screen.findByRole('menuitem', { name: '打开工作群' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '查看交付物与审批' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '问 Master 本工位进度' })
    ).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: '群聊与成员管理' }));

    await waitFor(() => {
      expect(mockApi.ensureStageGroupSpace).toHaveBeenCalledWith({
        projectId: 'proj-a',
        stageKey: 'analysis',
        workspaceId: null,
      });
      const popups = useFloatingPopupStore.getState().popups;
      expect(popups).toHaveLength(1);
      expect(popups[0].component).toBe('space-collection');
      expect(popups[0].params.spaceId).toBe('space-desk-analysis');
      expect(popups[0].params.variant).toBe('group');
      expect(popups[0].params.initialTab).toBe('members');
    });
  });

  it('mounts ReviewStudioContent in the deliverable_review window with office_window props', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toBeInTheDocument();
    });

    fireEvent.contextMenu(screen.getByTestId('rf-node-analysis'));
    await user.click(
      await screen.findByRole('menuitem', { name: '查看交付物与审批' })
    );

    const winId = 'deliverable:proj-a:stage:analysis';
    expect(
      await screen.findByTestId(`office-floating-window-${winId}`)
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(reviewStudioContentMock).toHaveBeenCalledWith(
        expect.objectContaining({
          container: 'office_window',
          workItemId: 'wi-2',
          projectId: 'proj-a',
          projectName: 'quant-system',
        })
      );
    });
    const props = reviewStudioContentMock.mock.calls.at(-1)?.[0] as {
      initialArtifactId?: string | null;
      onJumpToOffice?: unknown;
      onWorkItemMaterialized?: (realWorkItemId: string) => void;
      onSubmitted?: unknown;
    };
    expect(props.initialArtifactId ?? null).toBeNull();
    // Already inside Offices: the studio header jump-back action is not wired.
    expect(props.onJumpToOffice).toBeUndefined();
    expect(typeof props.onWorkItemMaterialized).toBe('function');
    expect(typeof props.onSubmitted).toBe('function');
    expect(
      screen
        .getByTestId('review-studio-content-stub')
        .getAttribute('data-container')
    ).toBe('office_window');
  });

  it('keeps the chosen work item when other items at the same Desk change order', async () => {
    const user = userEvent.setup();
    const snapshot = buildSnapshot('proj-a');
    const first = snapshot.items[0];
    const second = { ...first, id: 'wi-alternate', title: '审阅另一份报告' };
    let items = [first, second];
    mockApi.getSnapshot.mockImplementation(async () => ({ ...snapshot, items }));
    renderStage();

    fireEvent.contextMenu(await screen.findByTestId('rf-node-analysis'));
    await user.click(
      await screen.findByRole('menuitem', { name: '查看交付物与审批' })
    );
    expect(screen.queryByTestId('review-studio-content-stub')).toBeNull();
    await user.click(await screen.findByRole('button', { name: first.title }));
    expect(await screen.findByTestId('review-studio-content-stub')).toHaveAttribute(
      'data-work-item-id',
      first.id
    );

    items = [{ ...second, status: 'pending_approval' }, { ...first, status: 'completed' }];
    const callsBefore = mockApi.getSnapshot.mock.calls.length;
    const props = reviewStudioContentMock.mock.calls.at(-1)?.[0] as { onSubmitted: () => void };
    act(() => props.onSubmitted());
    await waitFor(() =>
      expect(mockApi.getSnapshot.mock.calls.length).toBeGreaterThan(callsBefore)
    );
    expect(screen.getByTestId('review-studio-content-stub')).toHaveAttribute(
      'data-work-item-id',
      first.id
    );
  });

  it('replaces the stored work item id when a legacy virtual id materializes', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toBeInTheDocument();
    });

    fireEvent.contextMenu(screen.getByTestId('rf-node-analysis'));
    await user.click(
      await screen.findByRole('menuitem', { name: '查看交付物与审批' })
    );

    await waitFor(() => {
      expect(reviewStudioContentMock).toHaveBeenCalledWith(
        expect.objectContaining({ workItemId: 'wi-2' })
      );
    });

    const props = reviewStudioContentMock.mock.calls.at(-1)?.[0] as {
      onWorkItemMaterialized?: (realWorkItemId: string) => void;
    };
    act(() => {
      props.onWorkItemMaterialized?.('wi-real-9');
    });

    await waitFor(() => {
      expect(reviewStudioContentMock).toHaveBeenCalledWith(
        expect.objectContaining({ workItemId: 'wi-real-9' })
      );
    });
    expect(
      screen
        .getByTestId('review-studio-content-stub')
        .getAttribute('data-work-item-id')
    ).toBe('wi-real-9');
  });

  it('shows the empty state instead of the studio when the stage has no work item', async () => {
    const user = userEvent.setup();
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('rf-node-review')).toBeInTheDocument();
    });

    fireEvent.contextMenu(screen.getByTestId('rf-node-review'));
    await user.click(
      await screen.findByRole('menuitem', { name: '查看交付物与审批' })
    );

    const winId = 'deliverable:proj-a:stage:review';
    expect(
      await screen.findByTestId(`office-floating-window-${winId}`)
    ).toBeInTheDocument();
    expect(screen.getByTestId('deliverable-review-empty')).toBeInTheDocument();
    expect(reviewStudioContentMock).not.toHaveBeenCalled();
  });

  it('consumes Workspace -> Offices pendingFocus to switch project, restore split mode, highlight Desk + Work row, and jump back to Inbox', async () => {
    const user = userEvent.setup();
    useOfficeNavigationStore.setState({
      pendingFocus: null,
      pendingWorkspaceInboxNonce: 0,
    });
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toBeInTheDocument();
    });

    // Collapse canvas first to verify jump restores split mode so both Desk and Gantt show.
    await user.click(screen.getByTestId('office-collapse-canvas'));
    expect(screen.getByTestId('office-split-container')).toHaveAttribute(
      'data-pane-mode',
      'gantt_only'
    );

    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    act(() => {
      useOfficeNavigationStore.getState().requestFocusInOffices({
        projectId: 'proj-b',
        stageKey: 'analysis',
        workId: 'work-1',
        workItemId: 'wi-2',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('office-project-row-proj-b')).toHaveAttribute(
        'data-selected',
        'true'
      );
      expect(screen.getByTestId('rf-node-analysis')).toHaveAttribute(
        'data-selected',
        'true'
      );
      expect(screen.getByTestId('office-gantt-work-work-1')).toHaveAttribute(
        'data-selected',
        'true'
      );
    });
    expect(screen.getByTestId('office-split-container')).toHaveAttribute(
      'data-pane-mode',
      'split'
    );
    expect(useOfficeNavigationStore.getState().pendingFocus).toBeNull();
    expect(scrollSpy).toHaveBeenCalled();

    // Jump back to Workspace: the nonce switch is consumed by IDELayout,
    // which activates the review queue panel (the card inbox panel is retired).
    await user.click(screen.getByTestId('office-jump-approval-inbox'));
    expect(
      useOfficeNavigationStore.getState().pendingWorkspaceInboxNonce
    ).toBeGreaterThan(0);
  });

  it('clears pendingFocus on topologyError so subsequent manual project selection is never snapped back', async () => {
    const user = userEvent.setup();
    useOfficeNavigationStore.setState({
      pendingFocus: null,
      pendingWorkspaceInboxNonce: 0,
    });
    mockApi.getOfficeTopology.mockImplementation((projectId: string) => {
      if (projectId === 'proj-b') {
        return Promise.reject(new Error('topology unavailable'));
      }
      return Promise.resolve(buildTopology(projectId));
    });
    renderStage();

    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toBeInTheDocument();
    });

    act(() => {
      useOfficeNavigationStore.getState().requestFocusInOffices({
        projectId: 'proj-b',
        stageKey: 'analysis',
        workId: 'work-1',
      });
    });

    await waitFor(
      () => {
        expect(screen.getByTestId('office-topology-retry')).toBeInTheDocument();
        expect(useOfficeNavigationStore.getState().pendingFocus).toBeNull();
      },
      { timeout: 5000 }
    );

    // User manually switches back to proj-a — must NOT snap back to proj-b.
    await user.click(screen.getByTestId('office-project-row-proj-a'));
    await waitFor(() => {
      expect(screen.getByTestId('office-project-row-proj-a')).toHaveAttribute(
        'data-selected',
        'true'
      );
    });
    expect(useOfficeNavigationStore.getState().pendingFocus).toBeNull();
  });

  it('keeps user manual project switch during pending jump loading without snapping back', async () => {
    const user = userEvent.setup();
    useOfficeNavigationStore.setState({
      pendingFocus: null,
      pendingWorkspaceInboxNonce: 0,
    });

    let resolveProjB: ((val: OfficeTopologySnapshot) => void) | null = null;
    mockApi.getOfficeTopology.mockImplementation((projectId: string) => {
      if (projectId === 'proj-b') {
        return new Promise<OfficeTopologySnapshot>((resolve) => {
          resolveProjB = resolve;
        });
      }
      return Promise.resolve(buildTopology(projectId));
    });

    renderStage();
    await waitFor(() => {
      expect(screen.getByTestId('rf-node-analysis')).toBeInTheDocument();
    });

    act(() => {
      useOfficeNavigationStore.getState().requestFocusInOffices({
        projectId: 'proj-b',
        stageKey: 'analysis',
        workId: 'work-1',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('office-project-row-proj-b')).toHaveAttribute(
        'data-selected',
        'true'
      );
    });

    // User manually switches back to proj-a BEFORE proj-b topology finishes loading.
    await user.click(screen.getByTestId('office-project-row-proj-a'));
    await waitFor(() => {
      expect(screen.getByTestId('office-project-row-proj-a')).toHaveAttribute(
        'data-selected',
        'true'
      );
      expect(useOfficeNavigationStore.getState().pendingFocus).toBeNull();
    });

    // Even if proj-b's stale promise resolves later, selection stays on proj-a.
    act(() => {
      resolveProjB?.(buildTopology('proj-b'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('office-project-row-proj-a')).toHaveAttribute(
        'data-selected',
        'true'
      );
    });
  });
});
