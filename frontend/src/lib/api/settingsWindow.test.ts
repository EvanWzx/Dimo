import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '@/i18n';

const desktopShellCall = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const isTauriClient = vi.hoisted(() => vi.fn(() => true));
const getDesktopWindowLabel = vi.hoisted(() => vi.fn(() => 'main'));

vi.mock('@/lib/desktopShell', () => ({
  desktopShellCall,
  getDesktopWindowLabel,
  isTauriClient,
}));

import {
  inspectQueuedWorkspaceConfigPanelRequests,
  resetWorkspaceConfigPanelChannelForTests,
  workspaceConfigPanelRequestSlotKey,
} from '@/lib/workspaceConfigPanelChannel';

import { openSettingsSurface, settingsWindowApi } from './settingsWindow';

function publishedRemoteRequestsFor(target: string) {
  const prefix = workspaceConfigPanelRequestSlotKey(target, '');
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix)) continue;
    out.push(JSON.parse(localStorage.getItem(key) ?? 'null'));
  }
  return out;
}

describe('settingsWindowApi', () => {
  beforeEach(() => {
    desktopShellCall.mockReset();
    desktopShellCall.mockResolvedValue(undefined);
    isTauriClient.mockReturnValue(true);
    getDesktopWindowLabel.mockReturnValue('main');
    localStorage.clear();
    resetWorkspaceConfigPanelChannelForTests();
  });

  it('opens the settings window with the Chinese title', async () => {
    await i18n.changeLanguage('zh-CN');

    await settingsWindowApi.open();

    expect(desktopShellCall).toHaveBeenCalledWith('open_settings_window', {
      title: '设置',
    });
  });

  it('opens the settings window with the English title', async () => {
    await i18n.changeLanguage('en');

    await settingsWindowApi.open();

    expect(desktopShellCall).toHaveBeenCalledWith('open_settings_window', {
      title: 'Settings',
    });
  });

  it('keeps Settings in a dedicated window on the local desktop', () => {
    const navigate = vi.fn();
    openSettingsSurface(navigate);
    expect(desktopShellCall).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens a companion Settings window from a bound Host window', () => {
    const navigate = vi.fn();
    openSettingsSurface(navigate);
    expect(desktopShellCall).toHaveBeenCalledWith('open_settings_window', {
      title: expect.any(String),
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('can open Settings on a specific page', async () => {
    await i18n.changeLanguage('zh-CN');
    await settingsWindowApi.open('/settings/web-service');
    expect(desktopShellCall).toHaveBeenCalledWith('open_settings_window', {
      title: '设置',
      path: '/settings/web-service',
    });
  });

  it('keeps app-update notifications from replacing the current desktop window', () => {
    const appSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../App.tsx'),
      'utf8'
    );
    const badgeSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../components/layout/UpdateAvailableBadge.tsx'
      ),
      'utf8'
    );
    expect(appSource).not.toContain("navigate('/settings/system')");
    expect(badgeSource).not.toContain("navigate('/settings/system')");
  });

  it('keeps the MCP status bar from replacing the main window with plugins', () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../components/layout/StatusBarMcp.tsx'
      ),
      'utf8'
    );
    expect(source).toContain("openSettingsSurface(navigate, '/plugins')");
    expect(source).not.toContain("navigate('/plugins')");
  });

  it('opens a specific Settings page in a dedicated window on the desktop', () => {
    const navigate = vi.fn();
    openSettingsSurface(navigate, '/settings/system');
    expect(desktopShellCall).toHaveBeenCalledWith('open_settings_window', {
      title: expect.any(String),
      path: '/settings/system',
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('navigates in-place when Settings is not a desktop window', () => {
    isTauriClient.mockReturnValue(false);
    const navigate = vi.fn();
    openSettingsSurface(navigate);
    expect(navigate).toHaveBeenCalledWith('/settings');
    expect(desktopShellCall).not.toHaveBeenCalled();
  });

  it('navigates in-place to a specific page on web', () => {
    isTauriClient.mockReturnValue(false);
    const navigate = vi.fn();
    openSettingsSurface(navigate, '/settings/system');
    expect(navigate).toHaveBeenCalledWith('/settings/system');
    expect(desktopShellCall).not.toHaveBeenCalled();
  });

  it('hands the Agent panel from a Settings window to the workspace window instead of opening Settings', async () => {
    getDesktopWindowLabel.mockReturnValue('settings');
    desktopShellCall.mockResolvedValue('main');
    const navigate = vi.fn();

    openSettingsSurface(navigate, '/settings/agents');

    expect(desktopShellCall).toHaveBeenCalledWith('reveal_workspace_window');
    expect(desktopShellCall).not.toHaveBeenCalledWith(
      'open_settings_window',
      expect.anything()
    );
    expect(navigate).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(publishedRemoteRequestsFor('main')).toHaveLength(1)
    );
    expect(publishedRemoteRequestsFor('main')[0]).toMatchObject({
      panelId: 'agent-config',
      pluginId: null,
      target: 'main',
    });
  });

  it('carries the MCP plugin from a Settings link into the workspace MCP panel', async () => {
    getDesktopWindowLabel.mockReturnValue('settings-host-a');
    desktopShellCall.mockResolvedValue('host-a');

    openSettingsSurface(vi.fn(), '/settings/mcp?plugin=dev.dimo.research');

    expect(desktopShellCall).toHaveBeenCalledWith('reveal_workspace_window');
    await vi.waitFor(() =>
      expect(publishedRemoteRequestsFor('host-a')).toHaveLength(1)
    );
    expect(publishedRemoteRequestsFor('host-a')[0]).toMatchObject({
      panelId: 'mcp-config',
      pluginId: 'dev.dimo.research',
      target: 'host-a',
    });
  });

  it('navigates a web window to the workspace for a config panel, not to the removed Settings page', () => {
    isTauriClient.mockReturnValue(false);
    const navigate = vi.fn();

    openSettingsSurface(navigate, '/settings/skills');

    expect(navigate).toHaveBeenCalledWith('/local-projects');
    expect(navigate).not.toHaveBeenCalledWith('/settings/skills');
    expect(inspectQueuedWorkspaceConfigPanelRequests()[0]).toMatchObject({
      panelId: 'skills-config',
      pluginId: null,
    });
  });
});
