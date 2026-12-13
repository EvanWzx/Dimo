import { fireEvent, render, screen } from '@testing-library/react';
import { kanbanViewRegistry } from '@dimoai/plugin-sdk';
import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PANEL_IDS } from '@/stores/useLayoutStore';
import {
  ACTIVITY_RAIL_ITEMS,
  getDefaultActivityRailPanelId,
  resetActivityRailOrder,
} from '@/lib/activityRailOrder';
import { LEFT_PANEL_IDS } from '@/utils/dockviewGroupPolicy';
import { ShellNavPanelDragHandle } from './ShellNavPanelDragHandle';
import { WorkspaceActivityRail } from './WorkspaceActivityRail';

const mocks = vi.hoisted(() => {
  let activeKanbanViewId = 'builtin:pulse';
  const listeners = new Set<() => void>();
  const setActiveKanbanViewIdSpy = vi.fn((nextId: string) => {
    activeKanbanViewId = nextId;
    for (const listener of listeners) {
      listener();
    }
  });
  return {
    toggleFileTree: vi.fn(),
    toggleGitPanel: vi.fn(),
    toggleSearchPanel: vi.fn(),
    toggleSessionList: vi.fn(),
    toggleBotsPanel: vi.fn(),
    toggleReviewQueue: vi.fn(),
    openOrFocusPanel: vi.fn(),
    placeLeftDockPanel: vi.fn(),
    swapLeftDockPanels: vi.fn(),
    resolveShellNavDropTarget: vi.fn(),
    measureShellNavPanels: vi.fn(),
    persistFrontendPreference: vi.fn(),
    useOperationsDeskInbox: vi.fn(),
    setActiveKanbanViewId: setActiveKanbanViewIdSpy,
    getActiveKanbanViewId: () => activeKanbanViewId,
    resetActiveKanbanViewId: (nextId = 'builtin:pulse') => {
      activeKanbanViewId = nextId;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribeKanbanViewId: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

vi.mock('@/lib/frontendPreferences', () => ({
  persistFrontendPreference: mocks.persistFrontendPreference,
}));

vi.mock('@/hooks/useOperationsDesk', () => ({
  useOperationsDeskInbox: mocks.useOperationsDeskInbox,
}));

vi.mock('@/contexts/KanbanSessionContext', () => ({
  useOptionalKanbanSessionContext: () => {
    const activeViewId = useSyncExternalStore(
      mocks.subscribeKanbanViewId,
      mocks.getActiveKanbanViewId
    );
    return {
      activeViewId,
      setActiveViewId: mocks.setActiveKanbanViewId,
    };
  },
}));

vi.mock('@/contexts/PanelActionsContext', () => ({
  usePanelActionsContext: () => ({
    toggleFileTree: mocks.toggleFileTree,
    toggleGitPanel: mocks.toggleGitPanel,
    toggleSearchPanel: mocks.toggleSearchPanel,
    toggleSessionList: mocks.toggleSessionList,
    toggleBotsPanel: mocks.toggleBotsPanel,
    toggleReviewQueue: mocks.toggleReviewQueue,
    openOrFocusPanel: mocks.openOrFocusPanel,
    placeLeftDockPanel: mocks.placeLeftDockPanel,
    swapLeftDockPanels: mocks.swapLeftDockPanels,
    resolveShellNavDropTarget: mocks.resolveShellNavDropTarget,
    measureShellNavPanels: mocks.measureShellNavPanels,
    measureLeftDock: () => null,
    isLeftDockSplit: () => false,
    unsplitLeftDock: vi.fn(),
    isPanelOpen: (panelId: string) => panelId === PANEL_IDS.FILE_TREE,
  }),
}));

describe('WorkspaceActivityRail', () => {
  beforeEach(() => {
    resetActivityRailOrder();
    mocks.toggleFileTree.mockReset();
    mocks.toggleGitPanel.mockReset();
    mocks.toggleSearchPanel.mockReset();
    mocks.toggleSessionList.mockReset();
    mocks.toggleBotsPanel.mockReset();
    mocks.toggleReviewQueue.mockReset();
    mocks.useOperationsDeskInbox.mockReset();
    mocks.useOperationsDeskInbox.mockReturnValue({
      inbox: null,
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    mocks.openOrFocusPanel.mockReset();
    mocks.placeLeftDockPanel.mockReset();
    mocks.swapLeftDockPanels.mockReset();
    mocks.resolveShellNavDropTarget.mockReset();
    mocks.measureShellNavPanels.mockReset();
    mocks.measureShellNavPanels.mockReturnValue([]);
    mocks.resolveShellNavDropTarget.mockReturnValue(null);
    mocks.persistFrontendPreference.mockReset();
    mocks.resetActiveKanbanViewId('builtin:pulse');
    mocks.setActiveKanbanViewId.mockClear();
  });

  it('renders the workspace panels in default order', () => {
    render(
      <WorkspaceActivityRail isEditorAreaVisible onToggleEditorArea={vi.fn()} />
    );

    expect(screen.getByRole('navigation')).toHaveClass('workspace-chrome');
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => button.getAttribute('aria-label'))
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      '会话列表',
      'Bot 助手',
      '审阅队列',
      '文件',
      'Git',
      'Agent 配置',
      'Skills 技能',
      'MCP 服务',
      '资产包',
    ]);
    expect(screen.getByRole('button', { name: '会话列表' })).toHaveAttribute(
      'data-basic-guide',
      'rail-session-list'
    );
    expect(screen.getByRole('button', { name: 'Bot 助手' })).toHaveAttribute(
      'data-basic-guide',
      'rail-bots'
    );
    expect(screen.getByRole('button', { name: '文件' })).toHaveAttribute(
      'data-basic-guide',
      'rail-file-tree'
    );
    expect(screen.getByRole('button', { name: 'Git' })).toHaveAttribute(
      'data-basic-guide',
      'rail-git'
    );
    expect(
      screen.queryByRole('button', { name: '取消分割' })
    ).not.toBeInTheDocument();
  });

  it('opens a panel on click without requiring a drag', () => {
    render(
      <WorkspaceActivityRail isEditorAreaVisible onToggleEditorArea={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('button', { name: '会话列表' }));
    expect(mocks.toggleSessionList).toHaveBeenCalledOnce();
  });

  it('registers review-queue in the activity rail items and the left panel group', () => {
    expect(ACTIVITY_RAIL_ITEMS).toContain(PANEL_IDS.REVIEW_QUEUE);
    expect(LEFT_PANEL_IDS.has(PANEL_IDS.REVIEW_QUEUE)).toBe(true);
  });

  it('shows the pending-approval count as a tabular-nums badge on the review queue rail item', () => {
    mocks.useOperationsDeskInbox.mockReturnValue({
      inbox: {
        pending_approval_count: 3,
        completed_count: 0,
        pending_artifact_count: 0,
        total_count: 3,
        changes_requested_count: 0,
        items: [],
        bots_by_project: {},
      },
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });

    render(
      <WorkspaceActivityRail isEditorAreaVisible onToggleEditorArea={vi.fn()} />
    );

    const badge = screen.getByTestId('rail-badge-review-queue');
    expect(badge).toHaveTextContent('3');
    expect(badge).toHaveClass('tabular-nums');
    expect(
      screen.getByRole('button', { name: '审阅队列' })
    ).toContainElement(badge);
  });

  it('hides the review queue badge when the pending-approval count is zero', () => {
    mocks.useOperationsDeskInbox.mockReturnValue({
      inbox: {
        pending_approval_count: 0,
        completed_count: 2,
        pending_artifact_count: 0,
        total_count: 2,
        changes_requested_count: 1,
        items: [],
        bots_by_project: {},
      },
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });

    render(
      <WorkspaceActivityRail isEditorAreaVisible onToggleEditorArea={vi.fn()} />
    );

    expect(
      screen.queryByTestId('rail-badge-review-queue')
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '审阅队列' })
    ).toBeInTheDocument();
  });

  it('nudges an icon with Alt+Arrow and makes it the default panel', () => {
    render(
      <WorkspaceActivityRail isEditorAreaVisible onToggleEditorArea={vi.fn()} />
    );

    fireEvent.keyDown(screen.getByRole('button', { name: '文件' }), {
      key: 'ArrowUp',
      altKey: true,
    });
    fireEvent.keyDown(screen.getByRole('button', { name: '文件' }), {
      key: 'ArrowUp',
      altKey: true,
    });
    fireEvent.keyDown(screen.getByRole('button', { name: '文件' }), {
      key: 'ArrowUp',
      altKey: true,
    });

    expect(
      screen
        .getAllByRole('button')
        .filter((button) => button.getAttribute('aria-label'))
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      '文件',
      '会话列表',
      'Bot 助手',
      '审阅队列',
      'Git',
      'Agent 配置',
      'Skills 技能',
      'MCP 服务',
      '资产包',
    ]);
    expect(getDefaultActivityRailPanelId()).toBe(PANEL_IDS.FILE_TREE);
  });

  it('opens Agents, Skills, and MCP as workspace Dockview tabs below Git', () => {
    const onToggleEditorArea = vi.fn();
    render(
      <WorkspaceActivityRail
        isEditorAreaVisible={false}
        onToggleEditorArea={onToggleEditorArea}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '审阅队列' }));
    expect(mocks.toggleReviewQueue).toHaveBeenCalledOnce();
    expect(onToggleEditorArea).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Agent 配置' }));
    expect(onToggleEditorArea).toHaveBeenCalledTimes(1);
    expect(mocks.openOrFocusPanel).toHaveBeenCalledWith(
      PANEL_IDS.AGENT_CONFIG,
      'Agent 配置'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Skills 技能' }));
    expect(mocks.openOrFocusPanel).toHaveBeenCalledWith(
      PANEL_IDS.SKILLS_CONFIG,
      'Skills 技能'
    );

    fireEvent.click(screen.getByRole('button', { name: 'MCP 服务' }));
    expect(mocks.openOrFocusPanel).toHaveBeenCalledWith(
      PANEL_IDS.MCP_CONFIG,
      'MCP 服务'
    );

    fireEvent.click(screen.getByRole('button', { name: '资产包' }));
    expect(mocks.openOrFocusPanel).toHaveBeenCalledWith(
      PANEL_IDS.ASSET_PACKAGES,
      '资产包'
    );
  });

  it('renders usage, automation tasks, and operations desk views when mode is kanban (no workflow studio rail entry) and switches zh-CN <-> en cleanly', async () => {
    const i18n = (await import('@/i18n')).default;
    const { act } = await import('@testing-library/react');
    try {
      await act(async () => {
        await i18n.changeLanguage('zh-CN');
      });
      const { rerender } = render(
        <WorkspaceActivityRail
          isEditorAreaVisible={false}
          onToggleEditorArea={vi.fn()}
          mode="kanban"
        />
      );

      expect(
        screen
          .getAllByRole('button')
          .filter((button) => button.getAttribute('aria-label'))
          .map((button) => button.getAttribute('aria-label'))
      ).toEqual(['计量统计', '自动化任务']);
      expect(
        screen.queryByTestId('kanban-rail-builtin:workflows')
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId('kanban-rail-builtin:operations_desk')
      ).not.toBeInTheDocument();

      await act(async () => {
        await i18n.changeLanguage('en');
      });
      rerender(
        <WorkspaceActivityRail
          isEditorAreaVisible={false}
          onToggleEditorArea={vi.fn()}
          mode="kanban"
        />
      );

      expect(
        screen
          .getAllByRole('button')
          .filter((button) => button.getAttribute('aria-label'))
          .map((button) => button.getAttribute('aria-label'))
      ).toEqual(['Usage', 'Automation Tasks']);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('zh-CN');
      });
    }
  });

  it('switches independent kanban pages and plugin kanban views via left sidebar buttons', () => {
    const disposePluginView = kanbanViewRegistry.register(
      {
        pluginId: 'acme.demo',
        id: 'roadmap',
        title: 'Roadmap',
        icon: 'flag',
        hidesBottomDock: true,
      },
      'acme.demo'
    );

    try {
      render(
        <WorkspaceActivityRail
          isEditorAreaVisible={false}
          onToggleEditorArea={vi.fn()}
          mode="kanban"
        />
      );

      const usageButton = screen.getByTestId('kanban-rail-builtin:usage');
      const pulseButton = screen.getByTestId('kanban-rail-builtin:pulse');
      const pluginButton = screen.getByTestId(
        'kanban-rail-plugin:acme.demo/roadmap'
      );

      expect(pulseButton).toHaveAttribute('aria-pressed', 'true');
      expect(pulseButton).toHaveClass('is-active');
      expect(usageButton).toHaveAttribute('aria-pressed', 'false');
      expect(usageButton).toHaveAttribute(
        'data-basic-guide',
        'kanban-next-page'
      );

      fireEvent.click(usageButton);
      expect(mocks.setActiveKanbanViewId).toHaveBeenCalledWith('builtin:usage');
      expect(usageButton).toHaveAttribute('aria-pressed', 'true');
      expect(usageButton).toHaveClass('is-active');
      expect(pulseButton).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(pluginButton);
      expect(mocks.setActiveKanbanViewId).toHaveBeenCalledWith(
        'plugin:acme.demo/roadmap'
      );
      expect(pluginButton).toHaveAttribute('aria-pressed', 'true');
      expect(pluginButton).toHaveClass('is-active');
      expect(usageButton).toHaveAttribute('aria-pressed', 'false');
      expect(pulseButton).toHaveAttribute('aria-pressed', 'false');
    } finally {
      disposePluginView();
    }
  });

  it('drags a Zone A panel handle with floating + ghost preview and auto-swaps on >50% overlap', () => {
    const fileTreeBox = { x: 40, y: 80, width: 200, height: 600 };
    const sessionListBox = { x: 240, y: 80, width: 280, height: 600 };
    mocks.measureShellNavPanels.mockReturnValue([
      { panelId: PANEL_IDS.FILE_TREE, side: 'left', box: fileTreeBox },
      { panelId: PANEL_IDS.SESSION_LIST, side: 'left', box: sessionListBox },
    ]);
    mocks.swapLeftDockPanels.mockReturnValue(true);

    render(<ShellNavPanelDragHandle panelId={PANEL_IDS.FILE_TREE} />);

    const handle = screen.getByTestId(
      `shell-nav-drag-handle-${PANEL_IDS.FILE_TREE}`
    );
    fireEvent.pointerDown(handle, { button: 0, clientX: 220, clientY: 95 });

    // Move 60px right (30% overlap -> shows swap ghost preview, no auto-swap yet)
    fireEvent.pointerMove(window, { clientX: 280, clientY: 95 });
    expect(
      screen.getByTestId(`shell-nav-floating-preview-${PANEL_IDS.FILE_TREE}`)
    ).toBeInTheDocument();
    expect(screen.getByTestId('shell-nav-drop-ghost')).toBeInTheDocument();
    expect(mocks.swapLeftDockPanels).not.toHaveBeenCalled();

    // Move 120px right (60% width & 100% height overlap -> triggers automatic swap)
    fireEvent.pointerMove(window, { clientX: 340, clientY: 95 });
    expect(mocks.swapLeftDockPanels).toHaveBeenCalledWith(
      PANEL_IDS.FILE_TREE,
      PANEL_IDS.SESSION_LIST
    );

    fireEvent.pointerUp(window);
    expect(mocks.placeLeftDockPanel).not.toHaveBeenCalled();
  });
});
