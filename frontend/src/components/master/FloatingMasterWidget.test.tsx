import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';
import { FloatingMasterWidget } from './FloatingMasterWidget';

const { mockCollaborationCall } = vi.hoisted(() => ({
  mockCollaborationCall: vi.fn(),
}));

vi.mock('@/features/collaboration/collaborationApi', () => ({
  collaborationCall: mockCollaborationCall,
}));

vi.mock('@/features/collaboration/space/SpaceContext', () => ({
  CollaborationSpaceProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => <div data-testid="mock-master-space-provider">{children}</div>,
}));

vi.mock('@/features/collaboration/CollaborationSpacePage', () => ({
  CollaborationSpaceLayout: () => (
    <div data-testid="mock-master-space-layout">Master Live Chat</div>
  ),
}));

describe('FloatingMasterWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    useFloatingMasterStore.setState({
      open: false,
      position: { x: 800, y: 500 },
      injectedContext: null,
    });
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

  it('opens and collapses the Master chat panel when toggling the floating orb', async () => {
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
    expect(
      screen.queryByTestId('floating-master-panel')
    ).not.toBeInTheDocument();

    // Open via keyboard Enter (deterministic without pointer capture quirks)
    orb.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(screen.getByTestId('floating-master-panel')).toBeInTheDocument();
      expect(
        screen.getByTestId('mock-master-space-layout')
      ).toBeInTheDocument();
    });
    expect(screen.getByText('首席总管')).toBeInTheDocument();

    await user.click(screen.getByTestId('floating-master-collapse'));
    expect(
      screen.queryByTestId('floating-master-panel')
    ).not.toBeInTheDocument();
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
