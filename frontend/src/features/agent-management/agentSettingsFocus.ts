import { requestWorkspaceConfigPanel } from '@/lib/workspaceConfigPanelHandoff';
import { PANEL_IDS } from '@/stores/useLayoutStore';

export const AGENT_SETTINGS_FOCUS_KEY = 'dimo:settings-agent-focus';

export type AgentSettingsFocus = {
  agentId: string;
  focusDiagnostics: boolean;
};

type AgentConfigNavigate = (path: string) => void;

function requestAgentConfigPanel(
  focus: AgentSettingsFocus,
  navigate?: AgentConfigNavigate
): void {
  // Pass the focus as per-request context so the target window's shell
  // consumer writes `AGENT_SETTINGS_FOCUS_KEY`, opens the panel, dispatches
  // `AGENT_CONFIG_FOCUS_EVENT`, and rolls back cleanly if opening fails.
  void requestWorkspaceConfigPanel(
    {
      panelId: PANEL_IDS.AGENT_CONFIG,
      context: focus,
    },
    { navigate }
  );
}

export function openAgentDiagnostics(
  agentId: string,
  navigate?: AgentConfigNavigate
): void {
  requestAgentConfigPanel({ agentId, focusDiagnostics: true }, navigate);
}

export function openAgentSettings(
  agentId: string,
  navigate?: AgentConfigNavigate
): void {
  requestAgentConfigPanel({ agentId, focusDiagnostics: false }, navigate);
}

export function consumeAgentSettingsFocus(): AgentSettingsFocus | null {
  const raw = localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY);
  if (!raw) return null;
  localStorage.removeItem(AGENT_SETTINGS_FOCUS_KEY);
  try {
    const parsed = JSON.parse(raw) as Partial<AgentSettingsFocus>;
    if (typeof parsed.agentId !== 'string' || parsed.agentId.length === 0) {
      return null;
    }
    return {
      agentId: parsed.agentId,
      focusDiagnostics: parsed.focusDiagnostics === true,
    };
  } catch {
    return null;
  }
}
