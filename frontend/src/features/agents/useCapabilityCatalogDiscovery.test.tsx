import { useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionControlsSnapshot } from 'shared/types';

import { renderWithQueryClient as render } from '@/test/QueryClientHarness';
import { useCapabilityCatalogDiscovery } from './useCapabilityCatalogDiscovery';

const capabilityCatalog = vi.fn();
const refreshCapabilityCatalog = vi.fn();

vi.mock('./api', () => ({
  agentsApi: {
    capabilityCatalog: (...args: unknown[]) => capabilityCatalog(...args),
    refreshCapabilityCatalog: (...args: unknown[]) =>
      refreshCapabilityCatalog(...args),
  },
}));

const DEVIN_CONTROLS: AgentSessionControlsSnapshot = {
  modes: [
    { id: 'accept-edits', label: 'Code', description: null },
    { id: 'plan', label: 'Plan', description: null },
  ],
  current_mode: 'accept-edits',
  config_options: [
    {
      key: 'model',
      label: 'Model',
      description: null,
      category: 'model',
      value: 'claude-haiku-5-5-medium',
      choices: [
        {
          value: 'claude-haiku-5-5-medium',
          label: 'Claude Haiku 5.5',
          description: null,
        },
        {
          value: 'claude-opus-4-6',
          label: 'Claude Opus 4.6',
          description: null,
        },
      ],
      dependency: null,
    },
  ],
};

function Harness({
  agentId,
  providerInstanceId = null,
  enabled = true,
  needsStaleRefresh = false,
}: {
  agentId: string;
  providerInstanceId?: string | null;
  enabled?: boolean;
  needsStaleRefresh?: boolean;
}) {
  const catalogQuery = useQuery({
    queryKey: ['test-catalog', agentId, providerInstanceId],
    queryFn: () =>
      providerInstanceId
        ? capabilityCatalog(agentId, providerInstanceId)
        : capabilityCatalog(agentId),
    retry: false,
  });

  const { isDiscovering, discoveryError } = useCapabilityCatalogDiscovery({
    agentId,
    providerInstanceId,
    enabled,
    catalogFetched: catalogQuery.isFetched,
    catalogError: catalogQuery.error,
    catalogData: catalogQuery.data,
    needsStaleRefresh,
    onRefreshed: async () => {
      await catalogQuery.refetch();
    },
  });

  return (
    <div>
      <span data-testid="discovering">{String(isDiscovering)}</span>
      <span data-testid="error">
        {discoveryError instanceof Error ? discoveryError.message : ''}
      </span>
      <span data-testid="models">
        {(catalogQuery.data as AgentSessionControlsSnapshot | null | undefined)
          ?.config_options?.[0]?.choices?.length ?? 0}
      </span>
    </div>
  );
}

describe('useCapabilityCatalogDiscovery', () => {
  beforeEach(() => {
    capabilityCatalog.mockReset();
    refreshCapabilityCatalog.mockReset();
  });

  it('discovers and refetches controls when initial catalog is null', async () => {
    capabilityCatalog
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(DEVIN_CONTROLS);
    let resolveRefresh!: (value: boolean) => void;
    refreshCapabilityCatalog.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRefresh = resolve;
        })
    );

    render(<Harness agentId="devin" />);

    await waitFor(() => {
      expect(refreshCapabilityCatalog).toHaveBeenCalledWith('devin');
    });
    expect(screen.getByTestId('discovering')).toHaveTextContent('true');

    resolveRefresh(true);

    await waitFor(() => {
      expect(screen.getByTestId('models')).toHaveTextContent('2');
    });
    expect(screen.getByTestId('discovering')).toHaveTextContent('false');
    expect(screen.getByTestId('error')).toHaveTextContent('');
  });

  it('stops loading and exposes error without looping when refresh fails', async () => {
    capabilityCatalog.mockResolvedValue(null);
    refreshCapabilityCatalog.mockResolvedValue(false);

    render(<Harness agentId="devin" />);

    await waitFor(() => {
      expect(screen.getByTestId('error')).toHaveTextContent(
        'Agent session controls discovery failed'
      );
    });
    expect(screen.getByTestId('discovering')).toHaveTextContent('false');
    expect(refreshCapabilityCatalog).toHaveBeenCalledTimes(1);
  });

  it('forwards custom providerInstanceId when refreshing', async () => {
    capabilityCatalog
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(DEVIN_CONTROLS);
    refreshCapabilityCatalog.mockResolvedValue(true);

    render(<Harness agentId="devin" providerInstanceId="work" />);

    await waitFor(() => {
      expect(refreshCapabilityCatalog).toHaveBeenCalledWith('devin', 'work');
    });
    await waitFor(() => {
      expect(screen.getByTestId('models')).toHaveTextContent('2');
    });
  });

  it('skips discovery when enabled is false', async () => {
    capabilityCatalog.mockResolvedValue(null);

    render(<Harness agentId="antigravity" enabled={false} />);

    await waitFor(() => {
      expect(capabilityCatalog).toHaveBeenCalledTimes(1);
    });
    expect(refreshCapabilityCatalog).not.toHaveBeenCalled();
  });
});
