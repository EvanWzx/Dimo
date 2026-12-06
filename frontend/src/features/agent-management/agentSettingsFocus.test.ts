import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestWorkspaceConfigPanel = vi.hoisted(() => vi.fn());

vi.mock('@/lib/workspaceConfigPanelHandoff', () => ({
  requestWorkspaceConfigPanel,
}));

import { PANEL_IDS } from '@/stores/useLayoutStore';

import {
  AGENT_SETTINGS_FOCUS_KEY,
  consumeAgentSettingsFocus,
  openAgentDiagnostics,
  openAgentSettings,
} from './agentSettingsFocus';

describe('agent settings focus', () => {
  beforeEach(() => {
    localStorage.clear();
    requestWorkspaceConfigPanel.mockReset();
    requestWorkspaceConfigPanel.mockResolvedValue({ status: 'opened' });
  });

  it('passes diagnostics focus context to the workspace Agent panel handoff without pre-writing storage', () => {
    openAgentDiagnostics('claude_code');

    expect(requestWorkspaceConfigPanel).toHaveBeenCalledWith(
      {
        panelId: PANEL_IDS.AGENT_CONFIG,
        context: {
          agentId: 'claude_code',
          focusDiagnostics: true,
        },
      },
      { navigate: undefined }
    );
    expect(localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY)).toBeNull();
  });

  it('opens the matching Agent settings panel for an ACP update, using the caller navigation', () => {
    const navigate = vi.fn();
    openAgentSettings('codex', navigate);

    expect(requestWorkspaceConfigPanel).toHaveBeenCalledWith(
      {
        panelId: PANEL_IDS.AGENT_CONFIG,
        context: {
          agentId: 'codex',
          focusDiagnostics: false,
        },
      },
      { navigate }
    );
    expect(localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY)).toBeNull();
  });

  it('reads and clears stored agent settings focus once consumed', () => {
    localStorage.setItem(
      AGENT_SETTINGS_FOCUS_KEY,
      JSON.stringify({ agentId: 'claude_code', focusDiagnostics: true })
    );

    expect(consumeAgentSettingsFocus()).toEqual({
      agentId: 'claude_code',
      focusDiagnostics: true,
    });
    expect(localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY)).toBeNull();
  });

  it('leaves no focus in storage when handoff fails', async () => {
    requestWorkspaceConfigPanel.mockResolvedValue({
      status: 'failed',
      reason: 'no-window',
    });
    openAgentSettings('codex');

    await vi.waitFor(() =>
      expect(localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY)).toBeNull()
    );
  });
});
