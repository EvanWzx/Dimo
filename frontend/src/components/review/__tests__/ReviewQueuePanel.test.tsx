import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  OperationsDeskInboxItem,
  OperationsDeskInboxResponse,
  WorkItemAssignmentView,
  WorkItemStatus,
  WorkItemView,
} from 'shared/types';

import { ReviewQueuePanel } from '../ReviewQueuePanel';
import { ReviewQueueRow } from '../ReviewQueueRow';

const useOperationsDeskInboxMock = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useOperationsDesk', () => ({
  useOperationsDeskInbox: useOperationsDeskInboxMock,
}));

function assignment(name: string): WorkItemAssignmentView {
  return {
    id: `assignment-${name}`,
    work_item_id: 'wi-1',
    member_id: `member-${name}`,
    member_name: name,
    member_avatar: null,
    department: 'research',
    agent_session_id: null,
    agent_task_id: null,
    workspace_id: null,
    override_skills: [],
    override_mcps: [],
    write_access: 'write_isolated',
    claim_state: 'completed',
    created_at: '2026-12-08T01:00:00Z',
    updated_at: '2026-12-08T01:30:00Z',
  };
}

function workItem(
  id: string,
  status: WorkItemStatus,
  overrides: Partial<WorkItemView> = {}
): WorkItemView {
  return {
    id,
    project_id: 'proj-1',
    title: `${id} 标题`,
    summary: '',
    status,
    is_legacy_projected: false,
    created_by: 'bot-1',
    created_at: '2026-12-08T01:00:00Z',
    updated_at: '2026-12-08T02:00:00Z',
    assignments: [assignment('分析 Bot')],
    artifact_summary: {
      total_count: 2,
      artifact_count: 2,
      collection_count: 0,
      diff_count: 0,
      file_count: 0,
      pending_count: 1,
      approved_count: 0,
    },
    artifacts: [],
    ...overrides,
  };
}

function inboxEntry(
  id: string,
  status: WorkItemStatus,
  overrides: Partial<OperationsDeskInboxItem> = {},
  itemOverrides: Partial<WorkItemView> = {}
): OperationsDeskInboxItem {
  return {
    work_item: workItem(id, status, itemOverrides),
    project_name: '公司 A',
    work_id: 'work-1',
    work_title: '工作一',
    desk_stage_key: 'analysis',
    desk_stage_name: '分析 Desk',
    open_annotation_count: 2,
    file_count: 4,
    current_review_round: 1,
    ...overrides,
  };
}

function inboxResponse(
  items: OperationsDeskInboxItem[]
): OperationsDeskInboxResponse {
  return {
    pending_approval_count: items.filter(
      (entry) => entry.work_item.status === 'pending_approval'
    ).length,
    completed_count: items.filter(
      (entry) => entry.work_item.status === 'completed'
    ).length,
    pending_artifact_count: 0,
    total_count: items.length,
    changes_requested_count: items.filter(
      (entry) => entry.work_item.status === 'changes_requested'
    ).length,
    items,
    bots_by_project: {},
  };
}

function mockInbox(items: OperationsDeskInboxItem[]) {
  useOperationsDeskInboxMock.mockReturnValue({
    inbox: inboxResponse(items),
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  });
}

function renderPanel(
  props: Partial<Parameters<typeof ReviewQueuePanel>[0]> = {}
) {
  return render(
    <ReviewQueuePanel
      activeWorkItemId={null}
      onSelectWorkItem={vi.fn()}
      onJumpToOffice={vi.fn()}
      {...props}
    />
  );
}

describe('ReviewQueuePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the three groups with counts and membership, excluding legacy completed rows from archive', () => {
    const pendingReal = inboxEntry('wi-pending-real', 'pending_approval');
    const pendingLegacy = inboxEntry(
      'legacy-session:pending',
      'pending_approval',
      { file_count: null },
      { is_legacy_projected: true }
    );
    const changesRequested = inboxEntry('wi-changes', 'changes_requested');
    const completedReal = inboxEntry('wi-complete', 'completed');
    const completedLegacy = inboxEntry(
      'legacy-session:done',
      'completed',
      { file_count: null },
      { is_legacy_projected: true }
    );
    mockInbox([
      pendingReal,
      pendingLegacy,
      changesRequested,
      completedReal,
      completedLegacy,
    ]);

    renderPanel();

    expect(
      screen.getByRole('button', { name: '待我审阅' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '已打回·等待重交' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '待归档' })).toBeInTheDocument();
    expect(
      screen.getByTestId('review-queue-group-count-pending_approval')
    ).toHaveTextContent('2');
    expect(
      screen.getByTestId('review-queue-group-count-changes_requested')
    ).toHaveTextContent('1');
    expect(
      screen.getByTestId('review-queue-group-count-completed')
    ).toHaveTextContent('1');
    expect(
      screen.getByTestId('review-queue-row-wi-pending-real')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('review-queue-row-legacy-session:pending')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('review-queue-row-wi-changes')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('review-queue-row-wi-complete')
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId('review-queue-row-legacy-session:done')
    ).not.toBeInTheDocument();
  });

  it('keeps empty group headers visible', () => {
    mockInbox([]);
    renderPanel();

    for (const label of ['待我审阅', '已打回·等待重交', '待归档']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(
      screen.getByTestId('review-queue-group-count-pending_approval')
    ).toHaveTextContent('0');
    expect(
      screen.getByTestId('review-queue-group-count-changes_requested')
    ).toHaveTextContent('0');
    expect(
      screen.getByTestId('review-queue-group-count-completed')
    ).toHaveTextContent('0');
  });

  it('omits the change-count segment for legacy rows whose file count is null', () => {
    const entry = inboxEntry(
      'legacy-session:pending',
      'pending_approval',
      { file_count: null, open_annotation_count: 3 },
      { is_legacy_projected: true }
    );

    render(
      <ReviewQueueRow
        entry={entry}
        active={false}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
      />
    );

    const row = screen.getByTestId('review-queue-row-legacy-session:pending');
    expect(row).toHaveTextContent('3 条批注');
    expect(row).not.toHaveTextContent('处修改');
  });

  it('highlights the active row', () => {
    const active = inboxEntry('wi-active', 'pending_approval');
    const inactive = inboxEntry('wi-inactive', 'pending_approval');
    mockInbox([active, inactive]);

    renderPanel({ activeWorkItemId: 'wi-active' });

    expect(screen.getByTestId('review-queue-row-wi-active')).toHaveAttribute(
      'data-active',
      'true'
    );
    expect(screen.getByTestId('review-queue-row-wi-active')).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(
      screen.getByTestId('review-queue-row-wi-inactive')
    ).not.toHaveAttribute('data-active');
  });

  it('calls onSelectWorkItem with the entry when a row is clicked', () => {
    const entry = inboxEntry('wi-select', 'pending_approval');
    const onSelectWorkItem = vi.fn();
    mockInbox([entry]);

    renderPanel({ onSelectWorkItem });
    fireEvent.click(screen.getByTestId('review-queue-row-wi-select'));

    expect(onSelectWorkItem).toHaveBeenCalledTimes(1);
    expect(onSelectWorkItem).toHaveBeenCalledWith(entry);
  });

  it('routes the queue-row context menu office action to onJumpToOffice', () => {
    const entry = inboxEntry('wi-menu', 'pending_approval');
    const onJumpToOffice = vi.fn();
    mockInbox([entry]);

    renderPanel({ onJumpToOffice });
    fireEvent.contextMenu(screen.getByTestId('review-queue-row-wi-menu'));
    fireEvent.click(screen.getByRole('menuitem', { name: '在办公室查看' }));

    expect(onJumpToOffice).toHaveBeenCalledTimes(1);
    expect(onJumpToOffice).toHaveBeenCalledWith(entry);
  });
});
