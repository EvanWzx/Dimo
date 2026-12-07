import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  FloatingMinimizedDock,
  FloatingWindowFrame,
  clampFloatingWindowRect,
} from './FloatingWindowFrame';

describe('FloatingWindowFrame', () => {
  it('clamps floating rects within viewport bounds and preserves minimum dimensions', () => {
    const clamped = clampFloatingWindowRect(
      { x: 1400, y: 900, width: 200, height: 150 },
      { minX: 16, minY: 44, maxWidth: 1000, maxHeight: 700 },
      360,
      320
    );
    expect(clamped).toEqual({
      x: 640,
      y: 380,
      width: 360,
      height: 320,
    });
  });

  it('guards onFocus by isTopMost and renders 6-edge or 4-edge resize handles', () => {
    const onFocusTop = vi.fn();
    const onFocusBack = vi.fn();
    const onMove = vi.fn();
    const onResize = vi.fn();

    const { rerender } = render(
      <FloatingWindowFrame
        ariaLabel="Top Window"
        frameTestId="frame-top"
        position={{ x: 40, y: 60 }}
        size={{ width: 420, height: 380 }}
        isTopMost
        enableTopEdges
        resizeTestIdPrefix="win-resize"
        onFocus={onFocusTop}
        onMove={onMove}
        onResize={onResize}
      >
        <div>Body</div>
      </FloatingWindowFrame>
    );

    expect(screen.getByTestId('win-resize-n')).toBeInTheDocument();
    expect(screen.getByTestId('win-resize-nw')).toBeInTheDocument();
    expect(screen.getByTestId('win-resize-se')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByTestId('frame-top'));
    expect(onFocusTop).not.toHaveBeenCalled();

    rerender(
      <FloatingWindowFrame
        ariaLabel="Back Window"
        frameTestId="frame-top"
        position={{ x: 40, y: 60 }}
        size={{ width: 420, height: 380 }}
        isTopMost={false}
        resizeTestIdPrefix="win-resize"
        onFocus={onFocusBack}
        onMove={onMove}
        onResize={onResize}
      >
        <div>Body</div>
      </FloatingWindowFrame>
    );

    expect(screen.queryByTestId('win-resize-n')).not.toBeInTheDocument();
    expect(screen.getByTestId('win-resize-se')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('frame-top'));
    expect(onFocusBack).toHaveBeenCalledTimes(1);
  });

  it('renders FloatingMinimizedDock and forwards restore/close actions', () => {
    const onRestore = vi.fn();
    const onClose = vi.fn();
    render(
      <FloatingMinimizedDock
        dockTestId="shared-dock"
        restoreTestIdPrefix="restore"
        closeTestIdPrefix="close"
        onRestore={onRestore}
        onClose={onClose}
        items={[
          {
            id: 'item-1',
            title: 'Win 1',
          },
        ]}
      />
    );
    fireEvent.click(screen.getByTestId('restore-item-1'));
    fireEvent.click(screen.getByTestId('close-item-1'));
    expect(onRestore).toHaveBeenCalledWith('item-1');
    expect(onClose).toHaveBeenCalledWith('item-1');
  });
});
