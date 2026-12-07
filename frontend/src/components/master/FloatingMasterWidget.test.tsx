import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MasterTalkSummary } from 'shared/types';
import {
  DEFAULT_MASTER_PANEL_SIZE,
  DEFAULT_MASTER_TALK_ID,
  useFloatingMasterStore,
} from '@/stores/useFloatingMasterStore';
import { useFloatingPopupStore } from '@/stores/useFloatingPopupStore';
import { useOptionalPanelActionsContext } from '@/contexts/PanelActionsContext';
import { FloatingMasterWidget } from './FloatingMasterWidget';

const {
  mockCollaborationCall,
  mockListenSpaceChanged,
  mockBackendListen,
  mockListMasterTalks,
  mockCreateMasterTalk,
  mockRenameMasterTalk,
  mockArchiveMasterTalk,
  mockDeleteMasterTalk,
  capturedSpaceProviderProps,
} = vi.hoisted(() => ({
  mockCollaborationCall: vi.fn(),
  mockListenSpaceChanged: vi.fn(),
  mockBackendListen: vi.fn(),
  mockListMasterTalks: vi.fn(),
  mockCreateMasterTalk: vi.fn(),
  mockRenameMasterTalk: vi.fn(),
  mockArchiveMasterTalk: vi.fn(),
  mockDeleteMasterTalk: vi.fn(),
  capturedSpaceProviderProps: {
    last: null as Record<string, unknown> | null,
  },
}));

let spaceChangedHandler: ((payload: unknown) => void) | null = null;
let agentEventHandler: ((payload: unknown) => void) | null = null;

vi.mock('@/features/collaboration/collaborationApi', () => ({
  collaborationCall: mockCollaborationCall,
  listenCollaborationSpaceChanged: (handler: (payload: unknown) => void) => {
    spaceChangedHandler = handler;
    return mockListenSpaceChanged(handler);
  },
}));

vi.mock('@/lib/backendTransport', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/backendTransport')>();
  return {
    ...actual,
    backendListen: (channel: string, handler: (payload: unknown) => void) => {
      agentEventHandler = handler;
      return mockBackendListen(channel, handler);
    },
  };
});

vi.mock('@/lib/api/operationsDesk', () => ({
  operationsDeskApi: {
    listMasterTalks: mockListMasterTalks,
    createMasterTalk: mockCreateMasterTalk,
    renameMasterTalk: mockRenameMasterTalk,
    archiveMasterTalk: mockArchiveMasterTalk,
    deleteMasterTalk: mockDeleteMasterTalk,
  },
}));

vi.mock('@/features/collaboration/space/SpaceContext', () => ({
  CollaborationSpaceProvider: (props: {
    children: React.ReactNode;
    initialTarget?: unknown;
    messageContextPrefix?: string | null;
    defaultRecipients?: readonly string[];
  }) => {
    capturedSpaceProviderProps.last = {
      initialTarget: props.initialTarget,
      messageContextPrefix: props.messageContextPrefix,
      defaultRecipients: props.defaultRecipients,
    };
    return <div data-testid="mock-master-space-provider">{props.children}</div>;
  },
}));

vi.mock('@/features/collaboration/CollaborationSpacePage', () => ({
  CollaborationSpaceLayout: function MockCollaborationSpaceLayout() {
    const panelActions = useOptionalPanelActionsContext();
    return (
      <div data-testid="mock-master-space-layout">
        <span>Master Live Chat</span>
        <button
          type="button"
          data-testid="mock-open-bot-settings"
          onClick={() =>
            panelActions?.openOrFocusPanel('space-collection:direct:master-1', 'Bot Settings', {
              variant: 'assistant',
              spaceId: 'direct:master-1',
              __component: 'space-collection',
            })
          }
        >
          Open Bot Settings
        </button>
      </div>
    );
  },
}));

describe('FloatingMasterWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    spaceChangedHandler = null;
    agentEventHandler = null;
    capturedSpaceProviderProps.last = null;

    useFloatingPopupStore.setState({ popups: [], nextZIndex: 60 });
    useFloatingMasterStore.setState({
      open: false,
      maximized: false,
      position: { x: 800, y: 500 },
      panelSize: DEFAULT_MASTER_PANEL_SIZE,
      injectedContext: null,
      activeTalkId: DEFAULT_MASTER_TALK_ID,
      unreadTalkIds: [],
      surfaceContext: {
        activeTab: 'offices',
        projectId: 'proj-1',
        projectName: 'quant-analysis',
        stageKey: 'macro_micro',
        stageName: '宏微观分析组',
        workId: null,
        workTitle: null,
      },
      includeLocationContext: true,
    });

    mockListenSpaceChanged.mockResolvedValue(() => {});
    mockBackendListen.mockResolvedValue(() => {});
    mockListMasterTalks.mockResolvedValue([]);
    mockCollaborationCall.mockResolvedValue({
      supervisor_member_id: 'master-1',
      items: [
        {
          kind: 'direct',
          thread_id: 'direct:master-1',
          member: {
            member_id: 'master-1',
            name: '首席总管',
            is_supervisor: true,
            conversation_id: 'conv-master-1',
          },
        },
      ],
    });
  });

  it('opens, maximizes, collapses, and displays live omni-location context', async () => {
    const user = userEvent.setup();
    render(
      <FloatingMasterWidget
        workspaceId="ws-1"
        projectId="proj-1"
        collaborationEnabled
      />
    );

    const orb = screen.getByTestId('floating-master-orb');
    expect(orb).toHaveAttribute('aria-expanded', 'false');

    orb.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(screen.getByTestId('floating-master-panel')).toBeInTheDocument();
      expect(
        screen.getByTestId('mock-master-space-layout')
      ).toBeInTheDocument();
    });
    expect(screen.getByText('首席总管')).toBeInTheDocument();
    expect(
      screen.getByTestId('floating-master-location-value')
    ).toHaveTextContent('quant-analysis');
    expect(
      screen.getByTestId('floating-master-location-value')
    ).toHaveTextContent('宏微观分析组');
    expect(capturedSpaceProviderProps.last?.messageContextPrefix).toContain(
      'quant-analysis'
    );
    expect(capturedSpaceProviderProps.last?.messageContextPrefix).toContain(
      '宏微观分析组'
    );

    // Toggle maximize on and off
    await user.click(screen.getByTestId('floating-master-maximize'));
    expect(screen.getByTestId('floating-master-panel')).toHaveAttribute(
      'data-maximized',
      'true'
    );
    await user.click(screen.getByTestId('floating-master-maximize'));
    expect(screen.getByTestId('floating-master-panel')).toHaveAttribute(
      'data-maximized',
      'false'
    );

    await user.click(screen.getByTestId('floating-master-collapse'));
    expect(
      screen.queryByTestId('floating-master-panel')
    ).not.toBeInTheDocument();
  });

  it('supports multi-session Master talks: create, rename, archive/restore, close, and delete', async () => {
    const user = userEvent.setup();
    const talk1: MasterTalkSummary = {
      id: 'talk-1',
      workspace_id: 'ws-1',
      project_id: 'proj-1',
      title: '对话 1',
      space_id: 'space-talk-1',
      archived_at: null,
      created_at: '2026-12-07T00:00:00Z',
      updated_at: '2026-12-07T00:00:00Z',
      message_count: 0,
      last_agent_seq: 0,
    };
    mockCreateMasterTalk.mockResolvedValue(talk1);
    mockRenameMasterTalk.mockResolvedValue({ ...talk1, title: '量化策略讨论' });
    mockArchiveMasterTalk
      .mockResolvedValueOnce({
        ...talk1,
        title: '量化策略讨论',
        archived_at: '2026-12-07T01:00:00Z',
      })
      .mockResolvedValueOnce({
        ...talk1,
        title: '量化策略讨论',
        archived_at: null,
      });
    mockDeleteMasterTalk.mockResolvedValue(undefined);

    render(
      <FloatingMasterWidget
        workspaceId="ws-1"
        projectId="proj-1"
        collaborationEnabled
      />
    );

    act(() => {
      useFloatingMasterStore.getState().setOpen(true);
    });
    await screen.findByTestId('mock-master-space-layout');

    // Create a new Master talk
    await user.click(screen.getByTestId('floating-master-new-talk'));
    await waitFor(() => {
      expect(mockCreateMasterTalk).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        projectId: 'proj-1',
      });
      expect(useFloatingMasterStore.getState().activeTalkId).toBe('talk-1');
    });

    // Open history drawer and rename the talk
    await user.click(screen.getByTestId('floating-master-history-toggle'));
    await user.click(screen.getByTestId('floating-master-rename-talk-1'));
    const renameInput = screen.getByTestId(
      'floating-master-rename-input-talk-1'
    );
    await user.clear(renameInput);
    await user.type(renameInput, '量化策略讨论');
    await user.click(screen.getByTestId('floating-master-rename-save-talk-1'));
    await waitFor(() => {
      expect(mockRenameMasterTalk).toHaveBeenCalledWith('talk-1', '量化策略讨论');
    });

    // Close active extra talk returns to default Main Talk
    await user.click(screen.getByTestId('floating-master-close-talk'));
    expect(useFloatingMasterStore.getState().activeTalkId).toBe(
      DEFAULT_MASTER_TALK_ID
    );

    // Archive, expand archived section, restore, then delete
    await user.click(screen.getByTestId('floating-master-archive-talk-1'));
    await waitFor(() => {
      expect(mockArchiveMasterTalk).toHaveBeenCalledWith('talk-1', true);
    });
    await user.click(screen.getByTestId('floating-master-archived-toggle'));
    await user.click(screen.getByTestId('floating-master-restore-talk-1'));
    await waitFor(() => {
      expect(mockArchiveMasterTalk).toHaveBeenCalledWith('talk-1', false);
    });
    await user.click(screen.getByTestId('floating-master-delete-talk-1'));
    await waitFor(() => {
      expect(mockDeleteMasterTalk).toHaveBeenCalledWith('talk-1');
    });
  });

  it('shows top-right unread reply count badge when Master completes replies while collapsed', async () => {
    const talk1: MasterTalkSummary = {
      id: 'talk-1',
      workspace_id: 'ws-1',
      project_id: 'proj-1',
      title: '财报复盘',
      space_id: 'space-talk-1',
      archived_at: null,
      created_at: '2026-12-07T00:00:00Z',
      updated_at: '2026-12-07T00:00:00Z',
      message_count: 0,
      last_agent_seq: 0,
    };
    mockListMasterTalks.mockResolvedValue([talk1]);

    render(
      <FloatingMasterWidget
        workspaceId="ws-1"
        projectId="proj-1"
        collaborationEnabled
      />
    );

    await waitFor(() => {
      expect(spaceChangedHandler).not.toBeNull();
      expect(agentEventHandler).not.toBeNull();
    });

    // Two distinct Master sessions complete replies while collapsed -> badge shows 2
    act(() => {
      agentEventHandler?.({
        session_id: 'conv-master-1',
        event: { kind: 'turn_completed' },
      });
      spaceChangedHandler?.({
        workspaceId: 'ws-1',
        spaceId: 'space-talk-1',
        kind: 'reply_completed',
      });
    });

    const badge = await screen.findByTestId('floating-master-unread-badge');
    expect(badge).toHaveTextContent('2');

    // Opening Master views default talk -> badge drops to 1
    act(() => {
      useFloatingMasterStore.getState().setOpen(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId('floating-master-unread-badge')).toHaveTextContent(
        '1'
      );
    });

    // Switching to talk-1 clears the remaining unread count
    act(() => {
      useFloatingMasterStore.getState().setActiveTalk('talk-1');
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId('floating-master-unread-badge')
      ).not.toBeInTheDocument();
    });
  });

  it('routes Bot Settings to FloatingDetailPopupStore when in Offices or Kanban', async () => {
    const user = userEvent.setup();
    render(
      <FloatingMasterWidget
        workspaceId="ws-1"
        projectId="proj-1"
        collaborationEnabled
      />
    );

    act(() => {
      useFloatingMasterStore.getState().setOpen(true);
    });
    await screen.findByTestId('mock-open-bot-settings');
    await user.click(screen.getByTestId('mock-open-bot-settings'));

    const popups = useFloatingPopupStore.getState().popups;
    expect(popups).toHaveLength(1);
    expect(popups[0].component).toBe('space-collection');
    expect(popups[0].params.variant).toBe('assistant');
  });

  it('opens with injected deliverable context and allows clearing context', async () => {
    const user = userEvent.setup();
    render(
      <FloatingMasterWidget
        workspaceId="ws-1"
        projectId="proj-1"
        collaborationEnabled
      />
    );

    act(() => {
      useFloatingMasterStore.getState().openWithContext({
        kind: 'deliverable',
        projectId: 'proj-1',
        artifactId: 'art-42',
        title: '裁决报告',
        artifactPath: 'reports/verdict.md',
      });
    });

    const banner = await screen.findByTestId('floating-master-context-banner');
    expect(banner).toHaveTextContent('裁决报告');
    expect(banner).toHaveTextContent('artifact_id: art-42');

    await user.click(screen.getByTestId('floating-master-clear-context'));
    expect(
      screen.queryByTestId('floating-master-context-banner')
    ).not.toBeInTheDocument();
  });
});
