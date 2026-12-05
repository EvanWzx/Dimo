import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DeskStageSummary } from 'shared/types';
import { DeskStageNode } from './DeskStageNode';

vi.mock('@xyflow/react', () => ({
  Handle: () => null,
  Position: { Left: 'left', Right: 'right' },
}));

function makeStage(overrides: Partial<DeskStageSummary>): DeskStageSummary {
  return {
    id: 'stage-analysis',
    stage_key: 'analysis',
    name: '分析台',
    status: 'waiting_gate',
    group_space_id: null,
    member_ids: ['bot-a', 'bot-b', 'bot-c', 'bot-d', 'bot-e'],
    position: { x: 0, y: 0 },
    exit_contract: null,
    pending_artifact_count: 3,
    ...overrides,
  };
}

function renderNode(data: {
  stage: DeskStageSummary;
  selected: boolean;
  onSelect?: (stageKey: string) => void;
}) {
  // The React Flow node wrapper passes `data` straight through; rendering the
  // memoized node component directly keeps the test free of canvas plumbing.
  return render(
    <DeskStageNode
      {...({ data } as unknown as React.ComponentProps<typeof DeskStageNode>)}
    />
  );
}

describe('DeskStageNode', () => {
  it('renders the stage name, i18n status pill, pending badge, and avatar overflow', () => {
    renderNode({ stage: makeStage({}), selected: false });

    expect(screen.getByTestId('office-desk-node-analysis')).toBeInTheDocument();
    expect(screen.getByText('分析台')).toBeInTheDocument();
    // Status pill uses the i18n label for waiting_gate.
    expect(screen.getByText('等待审批门')).toBeInTheDocument();
    // Pending deliverable badge count.
    expect(screen.getByTestId('office-desk-pending-analysis')).toHaveTextContent(
      '3'
    );
    // Avatar stack caps at 4 visible + overflow counter for the 5th member.
    expect(screen.getByText('+1')).toBeInTheDocument();
  });

  it('marks the selected state and forwards clicks to onSelect', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderNode({ stage: makeStage({}), selected: true, onSelect });

    expect(screen.getByTestId('office-desk-node-analysis')).toHaveAttribute(
      'data-selected',
      'true'
    );
    await user.click(screen.getByTestId('office-desk-node-button-analysis'));
    expect(onSelect).toHaveBeenCalledWith('analysis');
  });

  it('hides the pending badge when nothing awaits approval', () => {
    renderNode({
      stage: makeStage({ pending_artifact_count: 0, member_ids: [] }),
      selected: false,
    });

    expect(
      screen.queryByTestId('office-desk-pending-analysis')
    ).not.toBeInTheDocument();
  });
});
