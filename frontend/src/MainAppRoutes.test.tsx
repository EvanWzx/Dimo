import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MainAppRoutes } from './MainAppRoutes';
import { SettingsAppRoutes } from './SettingsAppRoutes';
import { isSettingsSurfacePath } from './lib/settingsPreload';
import {
  inspectQueuedWorkspaceConfigPanelRequests,
  resetWorkspaceConfigPanelChannelForTests,
} from './lib/workspaceConfigPanelChannel';

function queuedPanelRequest(): unknown {
  return inspectQueuedWorkspaceConfigPanelRequests()[0] ?? null;
}

afterEach(() => {
  localStorage.clear();
  resetWorkspaceConfigPanelChannelForTests();
});

vi.mock('@/components/legacy-design/LegacyDesignScope', () => ({
  LegacyDesignScope: ({ children }: { children: React.ReactNode }) => (
    <section data-testid="legacy-scope">{children}</section>
  ),
}));

vi.mock('@/components/layout/NormalLayout', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const { Outlet } =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );

  return {
    NormalLayout: () =>
      React.createElement(
        'div',
        { 'data-testid': 'normal-layout' },
        React.createElement(Outlet)
      ),
  };
});

vi.mock('@/components/layout/IDEWorkspaceRoute', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const { Outlet } =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );

  return {
    IDEWorkspaceRoute: () =>
      React.createElement(
        'div',
        { 'data-testid': 'ide-layout' },
        React.createElement(
          React.Suspense,
          { fallback: null },
          React.createElement(Outlet)
        )
      ),
  };
});

vi.mock('@/pages/settings/SettingsLayout', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const { Outlet } =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );

  return {
    SettingsLayout: () =>
      React.createElement(
        'div',
        { 'data-testid': 'settings-layout' },
        React.createElement(Outlet)
      ),
  };
});

vi.mock('@/pages/settings/AppearanceSettings', () => ({
  AppearanceSettings: () => <div data-testid="settings-appearance" />,
}));
vi.mock('@/pages/settings/ChatChannelSettings', () => ({
  ChatChannelSettings: () => <div data-testid="settings-chat-channels" />,
}));
vi.mock('@/pages/settings/EditorSettings', () => ({
  EditorSettings: () => <div data-testid="settings-editor" />,
}));
vi.mock('@/pages/settings/GeneralSettings', () => ({
  GeneralSettings: () => <div data-testid="settings-general" />,
}));
vi.mock('@/pages/settings/InstructionsSettings', () => ({
  InstructionsSettings: () => <div data-testid="settings-instructions" />,
}));
vi.mock('@/pages/settings/LogsSettings', () => ({
  LogsSettings: () => <div data-testid="settings-logs" />,
}));
vi.mock('@/pages/settings/ShortcutSettings', () => ({
  ShortcutSettings: () => <div data-testid="settings-shortcuts" />,
}));
vi.mock('@/pages/settings/SystemSettings', () => ({
  SystemSettings: () => <div data-testid="settings-system" />,
}));
vi.mock('@/pages/settings/VersionControlSettings', () => ({
  VersionControlSettings: () => <div data-testid="settings-version-control" />,
}));
vi.mock('@/pages/settings/WorktreeSettings', () => ({
  WorktreeSettings: () => <div data-testid="settings-worktrees" />,
}));
vi.mock('@/pages/settings/WebServiceSettings', () => ({
  WebServiceSettings: () => <div data-testid="settings-web-service" />,
}));

vi.mock('@/pages/ProjectTasks', () => ({
  ProjectTasks: () => <div data-testid="project-tasks-page" />,
}));

vi.mock('@/pages/FullAttemptLogs', () => ({
  FullAttemptLogsPage: () => <div data-testid="full-attempt-logs-page" />,
}));

vi.mock('@/pages/workflows/WorkflowInspector', () => ({
  WorkflowInspector: () => <div data-testid="workflow-inspector-page" />,
}));

vi.mock('@/pages/Plugins', () => ({
  PluginsPage: () => <div data-testid="plugins-page" />,
}));

vi.mock('@/pages/plugins/ProductPlugins', () => ({
  PluginDetailPage: () => <div data-testid="plugin-detail-page" />,
  MarketplacePluginDetailPage: () => (
    <div data-testid="marketplace-plugin-detail-page" />
  ),
}));

function ProductRoutes() {
  const { pathname } = useLocation();
  if (isSettingsSurfacePath(pathname)) {
    return <SettingsAppRoutes />;
  }
  return <MainAppRoutes />;
}

function RouteLocation() {
  const { pathname, search, hash } = useLocation();
  return (
    <output data-testid="route-location">{`${pathname}${search}${hash}`}</output>
  );
}

function renderAt(pathname: string) {
  render(
    <MemoryRouter initialEntries={[pathname]}>
      <ProductRoutes />
      <RouteLocation />
    </MemoryRouter>
  );
}

describe('MainAppRoutes', () => {
  it.each([
    [
      '/local-projects/project-1/workspaces/workspace-1/evidence/agent-runtime-status-zh.png',
      '/local-projects/project-1/workspaces/workspace-1',
    ],
    [
      '/local-projects/project-1/workspaces/workspace-1/evidence/image.png?view=canvas#message-1',
      '/local-projects/project-1/workspaces/workspace-1?view=canvas#message-1',
    ],
    ['/local-projects/project-1/unknown', '/local-projects/project-1/sessions'],
    ['/unknown', '/local-projects'],
  ])(
    'recovers unsupported address %s into a working shell',
    async (route, target) => {
      renderAt(route);

      expect(await screen.findByTestId('ide-layout')).toBeInTheDocument();
      expect(screen.getByTestId('route-location').textContent).toBe(target);
    }
  );

  it.each([
    '/',
    '/local-projects',
    '/local-projects/project-1',
    '/local-projects/project-1/sessions',
    '/local-projects/project-1/workspaces/workspace-1/sessions/session-1',
  ])('renders %s inside the unified IDE workspace shell', async (pathname) => {
    renderAt(pathname);

    expect(screen.getByTestId('ide-layout')).toBeInTheDocument();
    expect(screen.queryByTestId('normal-layout')).not.toBeInTheDocument();
    expect(screen.queryByTestId('route-fallback')).not.toBeInTheDocument();
    if (pathname.includes('/workspaces/')) {
      await screen.findByTestId('project-tasks-page');
    }
  });

  it('keeps workflow inspector inside NormalLayout', async () => {
    renderAt('/workflows/run-1');

    expect(await screen.findByTestId('normal-layout')).toBeInTheDocument();
    expect(
      await screen.findByTestId('workflow-inspector-page')
    ).toBeInTheDocument();
  });

  it('keeps full attempt logs outside the standard and IDE layout groups', async () => {
    renderAt('/local-projects/project-1/workspaces/workspace-1/full');

    expect(
      await screen.findByTestId('full-attempt-logs-page')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('normal-layout')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ide-layout')).not.toBeInTheDocument();
  });

  it('redirects settings index to general settings', async () => {
    renderAt('/settings');

    expect(await screen.findByTestId('settings-general')).toBeInTheDocument();
    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
  });

  it('redirects the standalone devices page to remote connection', async () => {
    renderAt('/settings/devices');

    expect(
      await screen.findByTestId('settings-web-service')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('settings-devices')).not.toBeInTheDocument();
  });

  it('keeps the product plugin module inside the settings layout', async () => {
    renderAt('/plugins');

    expect(await screen.findByTestId('plugins-page')).toBeInTheDocument();
    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
  });

  it('keeps the settings layout around an independent plugin detail page', async () => {
    renderAt('/plugins/dimo.office');

    expect(await screen.findByTestId('plugin-detail-page')).toBeInTheDocument();
    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
  });

  it('keeps the settings layout around a marketplace plugin detail page', async () => {
    renderAt('/plugins/marketplace/dimo/drawio');

    expect(
      await screen.findByTestId('marketplace-plugin-detail-page')
    ).toBeInTheDocument();
    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
  });

  it('redirects the legacy settings plugin path to the product module', async () => {
    renderAt('/settings/plugins');

    expect(await screen.findByTestId('plugins-page')).toBeInTheDocument();
    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
  });

  it('does not expose the removed model providers settings route', () => {
    renderAt('/settings/model-providers');

    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
    expect(
      screen.queryByTestId(/^settings-model-providers$/)
    ).not.toBeInTheDocument();
  });

  it('does not expose the removed automations settings route', () => {
    renderAt('/settings/automations');

    expect(screen.getByTestId('settings-layout')).toBeInTheDocument();
    expect(
      screen.queryByTestId(/^settings-automations$/)
    ).not.toBeInTheDocument();
  });

  // Removed Settings pages hand their panel to the workspace (queued request)
  // and land on it, instead of rendering General. The workspace rail is mocked
  // here, so the queued request is what proves the panel was requested.
  it.each([
    ['/settings/agents', 'agent-config'],
    ['/settings/skills', 'skills-config'],
    ['/settings/mcp', 'mcp-config'],
  ])(
    'hands removed settings page %s to the %s workspace panel',
    async (pathname, panelId) => {
      renderAt(pathname);

      expect(await screen.findByTestId('ide-layout')).toBeInTheDocument();
      expect(screen.getByTestId('route-location').textContent).toBe(
        '/local-projects'
      );
      expect(queuedPanelRequest()).toMatchObject({ panelId, pluginId: null });
    }
  );

  it('keeps the plugin context when a settings MCP link is handed off', async () => {
    renderAt('/settings/mcp?plugin=dev.dimo.research');

    expect(await screen.findByTestId('ide-layout')).toBeInTheDocument();
    expect(queuedPanelRequest()).toMatchObject({
      panelId: 'mcp-config',
      pluginId: 'dev.dimo.research',
    });
  });

  it('hands the legacy MCP server path to the workspace MCP panel', async () => {
    renderAt('/mcp-servers');

    expect(await screen.findByTestId('ide-layout')).toBeInTheDocument();
    expect(screen.getByTestId('route-location').textContent).toBe(
      '/local-projects'
    );
    expect(queuedPanelRequest()).toMatchObject({
      panelId: 'mcp-config',
      pluginId: null,
    });
  });

  it('redirects disabled new UI route families into the unified workspace shell', async () => {
    renderAt('/workspaces/workspace-1');

    expect(await screen.findByTestId('ide-layout')).toBeInTheDocument();
    expect(screen.queryByTestId('normal-layout')).not.toBeInTheDocument();
  });

  it('handles dimo:settings-navigate custom events in-memory without reloading', async () => {
    const { act } = await import('@testing-library/react');
    renderAt('/settings/general');

    expect(await screen.findByTestId('settings-general')).toBeInTheDocument();

    const validEvent = new CustomEvent('dimo:settings-navigate', {
      cancelable: true,
      detail: { path: '/settings/instructions?highlight=foo' },
    });
    act(() => {
      window.dispatchEvent(validEvent);
    });

    expect(validEvent.defaultPrevented).toBe(true);
    expect(
      await screen.findByTestId('settings-instructions')
    ).toBeInTheDocument();
    expect(screen.getByTestId('route-location').textContent).toBe(
      '/settings/instructions?highlight=foo'
    );

    const ignoredEvent = new CustomEvent('dimo:settings-navigate', {
      cancelable: true,
      detail: { path: '/local-projects' },
    });
    act(() => {
      window.dispatchEvent(ignoredEvent);
    });

    expect(ignoredEvent.defaultPrevented).toBe(false);
    expect(screen.getByTestId('route-location').textContent).toBe(
      '/settings/instructions?highlight=foo'
    );
  });
});
