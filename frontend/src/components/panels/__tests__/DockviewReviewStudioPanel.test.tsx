import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDockviewPanelProps } from 'dockview-react';

import { useReviewStudioStore } from '@/stores/useReviewStudioStore';
import {
  DockviewReviewStudioPanel,
  type ReviewStudioPanelParams,
} from '../DockviewReviewStudioPanel';

const reviewStudioContentMock = vi.hoisted(() => vi.fn());
const updateParametersMock = vi.hoisted(() => vi.fn());

vi.mock('@/components/review/ReviewStudioContent', async () => {
  const React = await import('react');
  return {
    ReviewStudioContent: (props: {
      container: 'dockview' | 'office_window';
      workItemId: string;
      onWorkItemMaterialized?: (realWorkItemId: string) => void;
    }) => {
      reviewStudioContentMock(props);
      return React.createElement('div', {
        'data-testid': 'review-studio-content-stub',
        'data-work-item-id': props.workItemId,
      });
    },
  };
});

function buildPanelProps(
  params: ReviewStudioPanelParams
): IDockviewPanelProps<ReviewStudioPanelParams> {
  return {
    params,
    api: {
      onDidParametersChange: vi.fn(() => ({ dispose: vi.fn() })),
      updateParameters: updateParametersMock,
    } as unknown as IDockviewPanelProps<ReviewStudioPanelParams>['api'],
    containerApi:
      {} as IDockviewPanelProps<ReviewStudioPanelParams>['containerApi'],
  };
}

function resetStudioStore() {
  useReviewStudioStore.setState({
    workItemId: null,
    initialArtifactId: null,
    initialFilePath: null,
    pendingOpenRequest: null,
  });
}

describe('DockviewReviewStudioPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStudioStore();
  });

  it('shows the empty state when no work item id is supplied', () => {
    render(<DockviewReviewStudioPanel {...buildPanelProps({})} />);

    expect(screen.getByTestId('review-studio-empty')).toHaveTextContent(
      '从左栏选择一条待审'
    );
    expect(reviewStudioContentMock).not.toHaveBeenCalled();
  });

  it('renders ReviewStudioContent in dockview mode when a work item id is supplied', () => {
    render(
      <DockviewReviewStudioPanel
        {...buildPanelProps({
          workItemId: 'wi-1',
          initialArtifactId: 'art-1',
          initialFilePath: 'reports/x.md',
        })}
      />
    );

    expect(screen.getByTestId('review-studio-content-stub')).toHaveAttribute(
      'data-work-item-id',
      'wi-1'
    );
    expect(reviewStudioContentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        container: 'dockview',
        workItemId: 'wi-1',
        initialArtifactId: 'art-1',
        initialFilePath: 'reports/x.md',
      })
    );
  });

  it('rewrites the panel params when a legacy work item materializes', () => {
    const legacyWorkItemId = 'legacy-session:one';
    render(
      <DockviewReviewStudioPanel
        {...buildPanelProps({ workItemId: legacyWorkItemId })}
      />
    );
    const contentProps = reviewStudioContentMock.mock.calls.at(-1)?.[0] as {
      onWorkItemMaterialized?: (realWorkItemId: string) => void;
    };

    act(() => {
      contentProps.onWorkItemMaterialized?.('wi-real-1');
    });

    expect(updateParametersMock).toHaveBeenCalledWith(
      expect.objectContaining({ workItemId: 'wi-real-1' })
    );
  });

  it('ignores a stale materialization callback after the tab is retargeted', () => {
    const panelProps = buildPanelProps({ workItemId: 'legacy-session:one' });
    const { rerender } = render(
      <DockviewReviewStudioPanel {...panelProps} />
    );
    const staleContentProps = reviewStudioContentMock.mock.calls.at(-1)
      ?.[0] as {
      onWorkItemMaterialized?: (realWorkItemId: string) => void;
    };

    rerender(
      <DockviewReviewStudioPanel
        {...panelProps}
        params={{ workItemId: 'wi-other' }}
      />
    );
    updateParametersMock.mockClear();
    act(() => {
      staleContentProps.onWorkItemMaterialized?.('wi-real-1');
    });

    expect(updateParametersMock).not.toHaveBeenCalled();
  });
});
