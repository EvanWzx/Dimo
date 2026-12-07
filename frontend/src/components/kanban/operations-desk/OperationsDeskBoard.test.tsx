import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationsDeskSnapshot, WorkItemView } from 'shared/types';
import { OPERATIONS_DESK_CHANGED_EVENT } from '@/hooks/useOperationsDesk';
import { OperationsDeskBoard } from './OperationsDeskBoard';

const { pushListeners, mockApi, mockBackendListen } = vi.hoisted(() => ({
  pushListeners: new Map<string, Set<(payload: unknown) => void>>(),
  mockApi: {
    getSnapshot: vi.fn(),
    createWorkItem: vi.fn(),
    transitionWorkItem: vi.fn(),
    assignBot: vi.fn(),
    releaseBot: vi.fn(),
    addArtifact: vi.fn(),
  },
  mockBackendListen: vi.fn(),
}));

vi.mock('@/lib/api/operationsDesk', () => ({
  operationsDeskApi: mockApi,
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

function buildSnapshot(overrides?: Partial<OperationsDeskSnapshot>): OperationsDeskSnapshot {
  const pendingItem: WorkItemView = {
    id: 'wi-pending-1',
    project_id: 'proj-quant',
    desk_stage_id: null,
    title: '量化风控 ADR 方案审阅',
    summary: '检查未来函数与样本外隔离条款',
    status: 'pending_approval',
    legacy_session_id: null,
    is_legacy_projected: false,
    approval_note: null,
    created_by: 'user',
    created_at: '2026-12-05T08:00:00Z',
    updated_at: '2026-12-05T08:10:00Z',
    assignments: [
      {
        id: 'a-rev',
        work_item_id: 'wi-pending-1',
        member_id: 'bot-rev',
        member_name: '独立审查员',
        member_avatar: null,
        department: 'review_qa',
        agent_session_id: null,
        agent_task_id: null,
        workspace_id: null,
        override_skills: [],
        override_mcps: [],
        write_access: 'read_only',
        claim_state: 'claimed',
        created_at: '2026-12-05T08:00:00Z',
        updated_at: '2026-12-05T08:00:00Z',
      },
    ],
    artifact_summary: {
      total_count: 2,
      artifact_count: 1,
      collection_count: 1,
      diff_count: 0,
      file_count: 0,
      pending_count: 2,
      approved_count: 0,
    },
    artifacts: [],
  };

  const legacyTodoItem: WorkItemView = {
    id: 'legacy-session:11111111-1111-1111-1111-111111111111',
    project_id: 'proj-quant',
    desk_stage_id: null,
    title: '历史因子回测会话',
    summary: '旧版单会话兼容投影卡片',
    status: 'queued',
    legacy_session_id: '11111111-1111-1111-1111-111111111111',
    is_legacy_projected: true,
    approval_note: null,
    created_by: 'legacy_session',
    created_at: '2026-12-05T07:00:00Z',
    updated_at: '2026-12-05T07:30:00Z',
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
  };

  const activeItem: WorkItemView = {
    id: 'wi-active-1',
    project_id: 'proj-quant',
    desk_stage_id: null,
    title: '因子防泄露实现',
    summary: '实现 Point-in-Time 切分守卫',
    status: 'active',
    legacy_session_id: null,
    is_legacy_projected: false,
    approval_note: null,
    created_by: 'user',
    created_at: '2026-12-05T08:00:00Z',
    updated_at: '2026-12-05T08:05:00Z',
    assignments: [
      {
        id: 'a-dev',
        work_item_id: 'wi-active-1',
        member_id: 'bot-dev',
        member_name: '研发工程师',
        member_avatar: null,
        department: 'engineering',
        agent_session_id: null,
        agent_task_id: null,
        workspace_id: null,
        override_skills: [],
        override_mcps: [],
        write_access: 'write_isolated',
        claim_state: 'running',
        created_at: '2026-12-05T08:00:00Z',
        updated_at: '2026-12-05T08:00:00Z',
      },
    ],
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
  };

  return {
    project_id: 'proj-quant',
    pending_approval_count: 1,
    total_count: 3,
    legacy_session_count: 1,
    items: [pendingItem, activeItem, legacyTodoItem],
    available_bots: [
      {
        id: 'bot-dev',
        name: '研发工程师',
        avatar: null,
        role_id: null,
        department: 'engineering',
        write_access: 'write_isolated',
      },
      {
        id: 'bot-rev',
        name: '独立审查员',
        avatar: null,
        role_id: null,
        department: 'review_qa',
        write_access: 'read_only',
      },
    ],
    ...overrides,
  };
}

function renderBoard(onSwitchToCanvas = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    onSwitchToCanvas,
    ...render(
      <QueryClientProvider client={client}>
        <OperationsDeskBoard
          projectId="proj-quant"
          projectName="quant-system"
          onSwitchToCanvas={onSwitchToCanvas}
        />
      </QueryClientProvider>
    ),
  };
}

describe('OperationsDeskBoard', () => {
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
    mockApi.getSnapshot.mockResolvedValue(buildSnapshot());
    mockApi.createWorkItem.mockResolvedValue(buildSnapshot().items[0]);
    mockApi.transitionWorkItem.mockResolvedValue({
      ...buildSnapshot().items[0],
      status: 'completed',
    });
    mockApi.assignBot.mockResolvedValue(buildSnapshot().items[1]);
    mockApi.releaseBot.mockResolvedValue(buildSnapshot().items[1]);
    mockApi.addArtifact.mockResolvedValue(buildSnapshot().items[1]);
  });

  it('renders 5 WorkItemStatus columns, pins pending_approval, projects legacy sessions, and reserves lane and usage slots', async () => {
    renderBoard();

    await waitFor(() => {
      expect(screen.getByTestId('work-item-card-wi-pending-1')).toBeInTheDocument();
    });

    for (const status of [
      'queued',
      'active',
      'pending_approval',
      'changes_requested',
      'completed',
    ]) {
      expect(screen.getByTestId(`ops-desk-column-${status}`)).toBeInTheDocument();
    }

    expect(screen.getByTestId('ops-desk-pinned-approvals')).toBeInTheDocument();
    expect(screen.getByTestId('ops-desk-pending-badge')).toHaveTextContent(
      '待审批 1'
    );
    expect(screen.getByText('历史会话兼容')).toBeInTheDocument();
    expect(screen.getByLabelText('只读')).toBeInTheDocument();
    expect(screen.getByTestId('work-item-artifacts-badge-wi-pending-1')).toHaveTextContent(
      '2 项产出 · 1 合集 · 1 制品'
    );
    expect(screen.getByTestId('ops-desk-lane-switcher-slot')).toHaveTextContent(
      '状态视图'
    );
    expect(screen.queryByText(/I6|I8/)).not.toBeInTheDocument();
    expect(screen.getAllByTestId('work-item-usage-badge-slot')).toHaveLength(3);
  });

  it('switches copy cleanly between zh-CN and en locales', async () => {
    const i18n = (await import('@/i18n')).default;
    try {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
      renderBoard();

      await waitFor(() => {
        expect(screen.getByText('Offices · Operations Desk')).toBeInTheDocument();
        expect(
          screen.getByTestId('work-item-card-wi-pending-1')
        ).toBeInTheDocument();
      });
      expect(screen.getByText('Status View')).toBeInTheDocument();
      expect(screen.getByText('Drill Down to Canvas')).toBeInTheDocument();
      expect(screen.getAllByText('Usage ledger')).toHaveLength(3);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('zh-CN');
      });
    }
  });

  it('preserves dialog draft inputs and surfaces inline error when createWorkItem fails', async () => {
    const user = userEvent.setup();
    mockApi.createWorkItem.mockRejectedValueOnce(
      new Error('Bot belongs to another project')
    );
    renderBoard();

    await waitFor(() => {
      expect(screen.getByTestId('work-item-card-wi-active-1')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('ops-desk-create-btn'));
    await user.type(
      screen.getByTestId('create-work-item-title'),
      '保留草稿验证任务'
    );
    await user.type(
      screen.getByTestId('create-work-item-summary'),
      '失败时不应清空草稿'
    );
    await user.click(screen.getByTestId('create-work-item-submit'));

    await waitFor(() => {
      expect(
        screen.getByText('Bot belongs to another project')
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId('create-work-item-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('create-work-item-title')).toHaveValue(
      '保留草稿验证任务'
    );
    expect(screen.getByTestId('create-work-item-summary')).toHaveValue(
      '失败时不应清空草稿'
    );
  });

  it('supports creating a WorkItem with initial Bot selection, concurrent Bot assign, transition, and one-click Canvas return', async () => {
    const user = userEvent.setup();
    const { onSwitchToCanvas } = renderBoard();

    await waitFor(() => {
      expect(screen.getByTestId('work-item-card-wi-active-1')).toBeInTheDocument();
    });

    // 1. Create dialog flow
    await user.click(screen.getByTestId('ops-desk-create-btn'));
    expect(screen.getByTestId('create-work-item-dialog')).toBeInTheDocument();
    await user.type(
      screen.getByTestId('create-work-item-title'),
      '新增回测压力测试'
    );
    await user.type(
      screen.getByTestId('create-work-item-summary'),
      '验证极端滑点下的净值曲线'
    );
    await user.click(
      within(screen.getByTestId('create-work-item-dialog')).getByText(
        '独立审查员'
      )
    );
    await user.click(screen.getByText('创建后立即置为「执行中 (active)」'));
    await user.click(screen.getByTestId('create-work-item-submit'));

    await waitFor(() => {
      expect(mockApi.createWorkItem).toHaveBeenCalledWith({
        projectId: 'proj-quant',
        title: '新增回测压力测试',
        summary: '验证极端滑点下的净值曲线',
        initialMemberIds: ['bot-rev'],
        autoActivate: true,
      });
    });

    // 2. Concurrent Bot assignment on active item
    await user.click(
      screen.getByTestId('work-item-assign-toggle-wi-active-1')
    );
    await user.click(
      screen.getByTestId('assign-bot-option-wi-active-1-bot-rev')
    );
    expect(mockApi.assignBot).toHaveBeenCalledWith({
      workItemId: 'wi-active-1',
      memberId: 'bot-rev',
    });

    // 3. Reject pending_approval item with boss note
    await user.click(
      screen.getByTestId('work-item-action-wi-pending-1-changes_requested')
    );
    await user.type(
      screen.getByTestId('work-item-reject-note-wi-pending-1'),
      '补充样本外测试'
    );
    await user.click(
      screen.getByTestId('work-item-confirm-reject-wi-pending-1')
    );
    expect(mockApi.transitionWorkItem).toHaveBeenCalledWith({
      workItemId: 'wi-pending-1',
      targetStatus: 'changes_requested',
      approvalNote: '补充样本外测试',
    });

    // 4. HostEventBus push invalidation refetches snapshot
    const initialCalls = mockApi.getSnapshot.mock.calls.length;
    await act(async () => {
      for (const listener of pushListeners.get(OPERATIONS_DESK_CHANGED_EVENT) ?? []) {
        listener({ project_id: 'proj-quant' });
      }
    });
    await waitFor(() => {
      expect(mockApi.getSnapshot.mock.calls.length).toBeGreaterThan(
        initialCalls
      );
    });

    // 5. One-click return to Canvas
    await user.click(screen.getByTestId('ops-desk-switch-canvas'));
    expect(onSwitchToCanvas).toHaveBeenCalledTimes(1);
  });
});
