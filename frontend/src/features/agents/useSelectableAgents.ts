import { useEffect, useState } from 'react';
import type {
  AgentId,
  AgentLifecycleState,
  AgentManagementView,
  AgentSettingsFeature,
} from 'shared/types';

import { agentManagementApi } from '@/features/agent-management';
import { backendListen } from '@/lib/backendTransport';

export type SelectableAgent = {
  agentId: AgentId;
  displayName: string;
  iconLight: string | null;
  iconDark: string | null;
  iconSvg: string | null;
  enabled: boolean;
  lifecycle: AgentLifecycleState;
  runnable: boolean;
  settingsFeatures: AgentSettingsFeature[];
};

function toSelectableAgent(agent: AgentManagementView): SelectableAgent {
  return {
    agentId: agent.agent_id,
    displayName: agent.display_name,
    iconLight: agent.icon_light,
    iconDark: agent.icon_dark,
    iconSvg: agent.icon_svg,
    enabled: agent.enabled,
    lifecycle: agent.lifecycle,
    runnable:
      agent.enabled &&
      agent.lifecycle === 'ready' &&
      agent.active_operation === null,
    settingsFeatures: agent.settings_features ?? [],
  };
}

/**
 * The management projection is the sole source for session eligibility.
 * It already joins membership, enabled state, verified local Runtime, ACP
 * handshake and active operations, so selectors must not reconstruct those
 * decisions from the public Registry or a closed built-in list.
 */
export function useSelectableAgents(refreshKey?: unknown): SelectableAgent[] {
  const [agents, setAgents] = useState<SelectableAgent[]>([]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    const loadAgents = () => {
      void agentManagementApi
        .bar()
        .then((rows) => {
          if (active) setAgents(rows.map(toSelectableAgent));
        })
        .catch(() => {
          if (active) setAgents([]);
        });
    };

    void (async () => {
      try {
        const dispose = await backendListen<void>(
          'agent-management-snapshot-invalidated',
          () => {
            if (!active) return;
            agentManagementApi.invalidateBarCache?.();
            loadAgents();
          }
        );
        if (active) unlisten = dispose;
        else dispose();
      } catch {
        // Ignore in non-host/test environments where backendListen is unavailable.
      } finally {
        if (active) loadAgents();
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [refreshKey]);

  return agents;
}
