import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeskFlowEdge } from './DeskFlowEdge';

const { baseEdgeSpy, smoothStepSpy } = vi.hoisted(() => ({
  baseEdgeSpy: vi.fn(),
  smoothStepSpy: vi.fn(),
}));

vi.mock('@xyflow/react', () => ({
  BaseEdge: (props: { id: string; path: string }) => {
    baseEdgeSpy(props);
    return <div data-testid={`base-edge-${props.id}`} data-path={props.path} />;
  },
  EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) => children,
  getSmoothStepPath: (args: unknown) => {
    smoothStepSpy(args);
    return ['SMOOTH_STEP_PATH', 50, 40];
  },
}));

function renderEdge(data: Record<string, unknown>, coords?: Partial<{
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
}>) {
  const props = {
    id: 'edge-test',
    sourceX: 932,
    sourceY: 31,
    targetX: -4,
    targetY: 31,
    sourcePosition: 'right',
    targetPosition: 'left',
    style: {},
    markerEnd: undefined,
    data,
    ...coords,
  } as unknown as React.ComponentProps<typeof DeskFlowEdge>;
  return render(<DeskFlowEdge {...props} />);
}

describe('DeskFlowEdge', () => {
  it('keeps the smooth-step rendering for flow edges', () => {
    baseEdgeSpy.mockClear();
    smoothStepSpy.mockClear();

    renderEdge({
      edgeKind: 'flow',
      deliverableLabel: '因子清单',
      requiresApproval: true,
    });

    expect(smoothStepSpy).toHaveBeenCalledTimes(1);
    const lastCall = baseEdgeSpy.mock.calls.at(-1)?.[0] as { path: string };
    expect(lastCall.path).toBe('SMOOTH_STEP_PATH');
  });

  it('renders loop edges as a cubic bezier dipping below the node row', () => {
    baseEdgeSpy.mockClear();
    smoothStepSpy.mockClear();

    renderEdge({
      edgeKind: 'loop',
      deliverableLabel: '打回修订',
      requiresApproval: false,
    });

    // Smooth-step is reserved for flow edges only.
    expect(smoothStepSpy).not.toHaveBeenCalled();
    const lastCall = baseEdgeSpy.mock.calls.at(-1)?.[0] as { path: string };
    // Endpoints at (932,31) -> (-4,31) with LOOP_EDGE_DEPTH 120: control
    // points at y 151, so the arc clears the row instead of flattening.
    expect(lastCall.path).toBe('M 932,31 C 932,151 -4,151 -4,31');
  });

  it('positions the loop deliverable label on the curve midpoint below the row', () => {
    const { getByTestId } = renderEdge({
      edgeKind: 'loop',
      deliverableLabel: '打回修订',
      requiresApproval: false,
    });

    const label = getByTestId('office-edge-label-edge-test');
    // t = 0.5 on the curve: x = 464, y = 31 + 0.75 * 120 = 121.
    expect(label.style.transform).toBe(
      'translate(-50%, -50%) translate(464px, 121px)'
    );
  });

  it('positions the flow label at the smooth-step midpoint as before', () => {
    const { getByTestId } = renderEdge({
      edgeKind: 'flow',
      deliverableLabel: '因子清单',
      requiresApproval: false,
    });

    const label = getByTestId('office-edge-label-edge-test');
    expect(label.style.transform).toBe(
      'translate(-50%, -50%) translate(50px, 40px)'
    );
  });
});
