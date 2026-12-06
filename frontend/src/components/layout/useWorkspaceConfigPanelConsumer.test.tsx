import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const windowProjects = vi.hoisted(() => ({ openProjectIds: [] as string[] }));

vi.mock('@/stores/useWindowProjectsStore', () => ({
  useWindowProjectsStore: {
    getState: () => ({ openProjectIds: windowProjects.openProjectIds }),
  },
}));

import { AGENT_SETTINGS_FOCUS_KEY } from '@/features/agent-management/agentSettingsFocus';
import {
  awaitWorkspaceConfigPanelOutcome,
  createWorkspaceConfigPanelRequest,
  deliverWorkspaceConfigPanelRequestLocally,
  resetWorkspaceConfigPanelChannelForTests,
  WORKSPACE_CONFIG_PANEL_CONSUMER_DEADLINE_MS,
  WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
  type WorkspaceConfigPanelContext,
} from '@/lib/workspaceConfigPanelChannel';
import {
  setWorkspaceConfigPanelPluginFocus,
  useWorkspaceConfigPanelPluginFocus,
  type WorkspaceConfigPanelId,
} from '@/lib/workspaceConfigPanels';
import { PANEL_IDS } from '@/stores/useLayoutStore';

import { useWorkspaceConfigPanelConsumer } from './useWorkspaceConfigPanelConsumer';

type Api = { getPanel: (id: string) => { id: string } | undefined };

function fakeDockview(panels: Set<string>): Api {
  return {
    getPanel: (id) => (panels.has(id) ? { id } : undefined),
  };
}

type Props = {
  windowLabel?: string;
  hasProject?: boolean;
  projectId?: string | null;
  activeTab?: string;
  ready?: Api | null;
  openPanel?: (id: string, title: string) => void;
  showWorkspaceTab?: () => void;
};

function renderConsumer(initial: Props = {}) {
  const panels = new Set<string>();
  const openPanel =
    initial.openPanel ??
    vi.fn((id: string) => {
      panels.add(id);
    });
  const showWorkspaceTab = initial.showWorkspaceTab ?? vi.fn();
  const base: Props = {
    windowLabel: 'main',
    hasProject: true,
    projectId: 'p1',
    activeTab: 'workspace',
    ready: null,
    ...initial,
    openPanel,
    showWorkspaceTab,
  };
  const hook = renderHook(
    (props: Props) => {
      useWorkspaceConfigPanelConsumer({
        windowLabel: props.windowLabel ?? 'main',
        hasProject: props.hasProject ?? false,
        projectId: props.projectId ?? null,
        activeTab: props.activeTab ?? 'workspace',
        readyDockviewApi: (props.ready ?? null) as never,
        openPanel: props.openPanel ?? openPanel,
        showWorkspaceTab: props.showWorkspaceTab ?? showWorkspaceTab,
        revealEditorArea: vi.fn(),
      });
      return useLocation();
    },
    {
      initialProps: base,
      wrapper: ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={['/local-projects']}>{children}</MemoryRouter>
      ),
    }
  );
  return { ...hook, panels, openPanel, showWorkspaceTab, base };
}

function requestFor(
  panelId: WorkspaceConfigPanelId,
  context: WorkspaceConfigPanelContext = null,
  pluginId: string | null = null
) {
  return createWorkspaceConfigPanelRequest({
    panelId,
    pluginId,
    context,
    target: 'main',
  });
}

describe('useWorkspaceConfigPanelConsumer', () => {
  beforeEach(() => {
    localStorage.clear();
    windowProjects.openProjectIds = ['p1'];
    resetWorkspaceConfigPanelChannelForTests();
    setWorkspaceConfigPanelPluginFocus(PANEL_IDS.MCP_CONFIG, null);
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    resetWorkspaceConfigPanelChannelForTests();
  });

  it('does not acknowledge while dockview is not ready, then opens and acknowledges once it is ready', async () => {
    const panels = new Set<string>();
    const openPanel = vi.fn((id: string) => panels.add(id));
    const { rerender } = renderConsumer({ openPanel });
    const request = requestFor(PANEL_IDS.AGENT_CONFIG, {
      agentId: 'codex',
      focusDiagnostics: true,
    });
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });

    deliverWorkspaceConfigPanelRequestLocally(request);
    await act(async () => {
      await Promise.resolve();
    });
    // Not ready: nothing was opened and nothing was acknowledged.
    expect(openPanel).not.toHaveBeenCalled();

    rerender({
      windowLabel: 'main',
      hasProject: true,
      projectId: 'p1',
      activeTab: 'workspace',
      ready: fakeDockview(panels),
      openPanel,
      showWorkspaceTab: vi.fn(),
    });
    await expect(outcome).resolves.toEqual({ status: 'opened' });
    expect(openPanel).toHaveBeenCalledWith(PANEL_IDS.AGENT_CONFIG, expect.any(String));
    // The agent context is applied to the Agent panel's focus slot, not dropped.
    expect(JSON.parse(localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY) ?? 'null')).toEqual({
      agentId: 'codex',
      focusDiagnostics: true,
    });
  });

  it('reports panel-unavailable instead of success when a ready dockview never materialises the panel', async () => {
    vi.useFakeTimers();
    const panels = new Set<string>();
    // openPanel is a silent no-op, as the real shell is when its target is missing.
    const openPanel = vi.fn();
    renderConsumer({ ready: fakeDockview(panels), openPanel });
    const request = requestFor(PANEL_IDS.MCP_CONFIG);
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });

    deliverWorkspaceConfigPanelRequestLocally(request);
    expect(openPanel).toHaveBeenCalledWith(PANEL_IDS.MCP_CONFIG, expect.any(String));
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONFIG_PANEL_CONSUMER_DEADLINE_MS);

    await expect(outcome).resolves.toEqual({
      status: 'failed',
      reason: 'panel-unavailable',
    });
  });

  it('fails with dockview-not-ready at the consumer deadline when dockview never becomes ready', async () => {
    vi.useFakeTimers();
    renderConsumer({ ready: null });
    const request = requestFor(PANEL_IDS.SKILLS_CONFIG);
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });

    deliverWorkspaceConfigPanelRequestLocally(request);
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONFIG_PANEL_CONSUMER_DEADLINE_MS);

    await expect(outcome).resolves.toEqual({
      status: 'failed',
      reason: 'dockview-not-ready',
    });
  });

  it('switches a Kanban or Offices window back to the workspace before opening the panel', async () => {
    for (const tab of ['kanban', 'offices']) {
      const panels = new Set<string>();
      const openPanel = vi.fn((id: string) => panels.add(id));
      const showWorkspaceTab = vi.fn();
      const { rerender, unmount } = renderConsumer({
        activeTab: tab,
        ready: fakeDockview(panels),
        openPanel,
        showWorkspaceTab,
      });
      const request = requestFor(PANEL_IDS.MCP_CONFIG);
      const outcome = awaitWorkspaceConfigPanelOutcome(request, {
        remote: false,
        timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
      });

      deliverWorkspaceConfigPanelRequestLocally(request);
      expect(showWorkspaceTab).toHaveBeenCalled();
      expect(openPanel).not.toHaveBeenCalled();

      rerender({
        windowLabel: 'main',
        hasProject: true,
        projectId: 'p1',
        activeTab: 'workspace',
        ready: fakeDockview(panels),
        openPanel,
        showWorkspaceTab,
      });
      await expect(outcome).resolves.toEqual({ status: 'opened' });
      unmount();
    }
  });

  it('re-acquires an open project for a window without one, and fails with no-project when none is open', async () => {
    windowProjects.openProjectIds = ['p9'];
    const panels = new Set<string>();
    const first = renderConsumer({
      hasProject: false,
      projectId: null,
      ready: fakeDockview(panels),
    });
    const request = requestFor(PANEL_IDS.MCP_CONFIG);
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });

    deliverWorkspaceConfigPanelRequestLocally(request);
    await waitFor(() =>
      expect(first.result.current.pathname).toBe('/local-projects/p9/sessions')
    );

    // Going away answers the claimed request as unavailable rather than leaving it waiting.
    first.unmount();
    await expect(outcome).resolves.toEqual({ status: 'failed', reason: 'unavailable' });

    windowProjects.openProjectIds = [];
    const second = renderConsumer({ hasProject: false, projectId: null, ready: fakeDockview(new Set()) });
    const orphan = requestFor(PANEL_IDS.MCP_CONFIG);
    const secondOutcome = awaitWorkspaceConfigPanelOutcome(orphan, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(orphan);
    await expect(secondOutcome).resolves.toEqual({ status: 'failed', reason: 'no-project' });
    second.unmount();
  });

  it('supersedes a still-pending request for the same panel with a different context, and opens both when contexts match', async () => {
    const panels = new Set<string>();
    const openPanel = vi.fn((id: string) => panels.add(id));
    const { rerender } = renderConsumer({ ready: null, openPanel });

    const first = requestFor(PANEL_IDS.AGENT_CONFIG, { agentId: 'codex', focusDiagnostics: false });
    const second = requestFor(PANEL_IDS.AGENT_CONFIG, { agentId: 'claude_code', focusDiagnostics: false });
    const firstOutcome = awaitWorkspaceConfigPanelOutcome(first, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    const secondOutcome = awaitWorkspaceConfigPanelOutcome(second, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(first);
    deliverWorkspaceConfigPanelRequestLocally(second);
    await expect(firstOutcome).resolves.toEqual({ status: 'failed', reason: 'superseded' });

    const sameA = requestFor(PANEL_IDS.MCP_CONFIG);
    const sameB = requestFor(PANEL_IDS.MCP_CONFIG);
    const sameAOutcome = awaitWorkspaceConfigPanelOutcome(sameA, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    const sameBOutcome = awaitWorkspaceConfigPanelOutcome(sameB, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(sameA);
    deliverWorkspaceConfigPanelRequestLocally(sameB);

    rerender({
      windowLabel: 'main',
      hasProject: true,
      projectId: 'p1',
      activeTab: 'workspace',
      ready: fakeDockview(panels),
      openPanel,
      showWorkspaceTab: vi.fn(),
    });
    await expect(secondOutcome).resolves.toEqual({ status: 'opened' });
    await expect(sameAOutcome).resolves.toEqual({ status: 'opened' });
    await expect(sameBOutcome).resolves.toEqual({ status: 'opened' });
  });

  it('applies different panels independently and keeps each plugin focus on its own panel', async () => {
    const panels = new Set<string>();
    const openPanel = vi.fn((id: string) => panels.add(id));
    renderConsumer({ ready: fakeDockview(panels), openPanel });

    const mcp = requestFor(PANEL_IDS.MCP_CONFIG, null, 'dev.dimo.research');
    const agent = requestFor(PANEL_IDS.AGENT_CONFIG, { agentId: 'codex', focusDiagnostics: false });
    const mcpOutcome = awaitWorkspaceConfigPanelOutcome(mcp, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    const agentOutcome = awaitWorkspaceConfigPanelOutcome(agent, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(agent);
    deliverWorkspaceConfigPanelRequestLocally(mcp);

    await expect(mcpOutcome).resolves.toEqual({ status: 'opened' });
    await expect(agentOutcome).resolves.toEqual({ status: 'opened' });
    const focus = renderHook(() => useWorkspaceConfigPanelPluginFocus(PANEL_IDS.MCP_CONFIG));
    expect(focus.result.current).toBe('dev.dimo.research');
  });

  it('answers requests it claimed as unavailable when it unmounts, and stops consuming afterwards', async () => {
    const panels = new Set<string>();
    const { unmount } = renderConsumer({ ready: null });
    const request = requestFor(PANEL_IDS.MCP_CONFIG);
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(request);

    unmount();

    await expect(outcome).resolves.toEqual({
      status: 'failed',
      reason: 'unavailable',
    });
    expect(panels.size).toBe(0);
  });
});
