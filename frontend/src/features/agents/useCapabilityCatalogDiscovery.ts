import { useEffect, useRef, useState } from 'react';
import type { AgentSessionControlsSnapshot } from 'shared/types';

import { agentsApi } from './api';
import { normalizeAgentType } from './sessionControlsQuery';

export function useCapabilityCatalogDiscovery({
  agentId,
  providerInstanceId = null,
  enabled = true,
  catalogFetched,
  catalogError,
  catalogData,
  hasFallbackSnapshot = false,
  needsStaleRefresh = false,
  onRefreshed,
}: {
  agentId: string | null | undefined;
  providerInstanceId?: string | null;
  enabled?: boolean;
  catalogFetched: boolean;
  catalogError?: unknown;
  catalogData: AgentSessionControlsSnapshot | null | undefined;
  hasFallbackSnapshot?: boolean;
  needsStaleRefresh?: boolean;
  onRefreshed?: () => void | Promise<void>;
}): {
  isDiscovering: boolean;
  discoveryError: unknown;
} {
  const normalizedAgentId = normalizeAgentType(agentId);
  const trimmedInstance = providerInstanceId?.trim() ?? '';
  const scopedInstance =
    trimmedInstance.length > 0 && trimmedInstance.toLowerCase() !== 'local'
      ? trimmedInstance
      : undefined;
  const scopeKey = normalizedAgentId
    ? `${normalizedAgentId}:${scopedInstance ?? 'local'}`
    : '';

  const [discoveringScope, setDiscoveringScope] = useState<string | null>(null);
  const [discoveryError, setDiscoveryError] = useState<unknown>(null);
  const attemptedScopeRef = useRef<string | null>(null);
  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const onRefreshedRef = useRef(onRefreshed);
  onRefreshedRef.current = onRefreshed;

  useEffect(() => {
    attemptedScopeRef.current = null;
    setDiscoveryError(null);
  }, [scopeKey]);

  const needsUncachedDiscovery = Boolean(
    enabled &&
      normalizedAgentId &&
      catalogFetched &&
      !catalogError &&
      catalogData === null &&
      !hasFallbackSnapshot
  );

  useEffect(() => {
    if (
      !enabled ||
      !normalizedAgentId ||
      !scopeKey ||
      (!needsUncachedDiscovery && !needsStaleRefresh) ||
      attemptedScopeRef.current === scopeKey
    ) {
      return;
    }

    attemptedScopeRef.current = scopeKey;
    const targetScope = scopeKey;
    const targetAgent = normalizedAgentId;
    const targetInstance = scopedInstance;
    const isUncachedDiscovery = needsUncachedDiscovery;

    if (isUncachedDiscovery) {
      setDiscoveringScope(targetScope);
    }

    const refreshPromise = targetInstance
      ? agentsApi.refreshCapabilityCatalog(targetAgent, targetInstance)
      : agentsApi.refreshCapabilityCatalog(targetAgent);

    void Promise.resolve(refreshPromise)
      .then(async (refreshed) => {
        if (activeScopeRef.current !== targetScope) return;
        if (!refreshed) {
          if (isUncachedDiscovery) {
            setDiscoveryError(
              new Error('Agent session controls discovery failed')
            );
          }
          return;
        }
        setDiscoveryError(null);
        await onRefreshedRef.current?.();
      })
      .catch((error: unknown) => {
        if (activeScopeRef.current !== targetScope) return;
        if (isUncachedDiscovery) {
          setDiscoveryError(error);
        }
      })
      .finally(() => {
        if (isUncachedDiscovery) {
          setDiscoveringScope((current) =>
            current === targetScope ? null : current
          );
        }
      });
  }, [
    enabled,
    needsStaleRefresh,
    needsUncachedDiscovery,
    normalizedAgentId,
    scopeKey,
    scopedInstance,
  ]);

  return {
    isDiscovering: Boolean(scopeKey && discoveringScope === scopeKey),
    discoveryError,
  };
}
