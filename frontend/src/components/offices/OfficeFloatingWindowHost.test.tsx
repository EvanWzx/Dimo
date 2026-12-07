import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  OfficeFloatingWindowHost,
  type OfficeFloatingWindowItem,
} from './OfficeFloatingWindowHost';

describe('OfficeFloatingWindowHost', () => {
  it('renders open windows, docks minimized windows, and fires restore/close actions', async () => {
    const user = userEvent.setup();
    const onFocus = vi.fn();
    const onMinimize = vi.fn();
    const onRestore = vi.fn();
    const onToggleMaximize = vi.fn();
    const onClose = vi.fn();
    const onMove = vi.fn();
    const onResize = vi.fn();

    const windows: OfficeFloatingWindowItem[] = [
      {
        id: 'desk-1',
        kind: 'desk_chat',
        title: '数据收集组',
        subtitle: 'Desk 多 Bot 协作群聊',
        minimized: false,
        maximized: false,
        zIndex: 11,
        position: { x: 40, y: 40 },
        content: <div>Desk Chat Body</div>,
      },
      {
        id: 'deliverable-1',
        kind: 'deliverable_review',
        title: '裁决报告',
        minimized: true,
        zIndex: 10,
        position: { x: 80, y: 80 },
        content: <div>Deliverable Body</div>,
      },
    ];

    render(
      <OfficeFloatingWindowHost
        windows={windows}
        onFocus={onFocus}
        onMinimize={onMinimize}
        onRestore={onRestore}
        onToggleMaximize={onToggleMaximize}
        onClose={onClose}
        onMove={onMove}
        onResize={onResize}
      />
    );

    expect(
      screen.getByTestId('office-floating-window-desk-1')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('office-floating-resize-se-desk-1')
    ).toBeInTheDocument();
    expect(screen.getByText('Desk Chat Body')).toBeInTheDocument();
    expect(
      screen.queryByTestId('office-floating-window-deliverable-1')
    ).not.toBeInTheDocument();

    await user.click(screen.getByTestId('office-floating-maximize-desk-1'));
    expect(onToggleMaximize).toHaveBeenCalledWith('desk-1');

    // Minimized window is docked at the bottom.
    expect(screen.getByTestId('office-floating-dock')).toBeInTheDocument();
    await user.click(
      screen.getByTestId('office-floating-restore-deliverable-1')
    );
    expect(onRestore).toHaveBeenCalledWith('deliverable-1');

    await user.click(screen.getByTestId('office-floating-minimize-desk-1'));
    expect(onMinimize).toHaveBeenCalledWith('desk-1');

    await user.click(screen.getByTestId('office-floating-close-desk-1'));
    expect(onClose).toHaveBeenCalledWith('desk-1');
  });
});
