import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hasDesktopShell: vi.fn(),
  getDesktopWindowLabel: vi.fn(),
  invoke: vi.fn(),
  listen: vi.fn(),
  requestWorkspaceConfigPanel: vi.fn(),
}));

vi.mock('@/lib/desktopShell', () => ({
  getDesktopShell: () => ({
    events: { listen: mocks.listen },
    invoke: mocks.invoke,
  }),
  getDesktopWindowLabel: mocks.getDesktopWindowLabel,
  hasDesktopShell: mocks.hasDesktopShell,
}));

vi.mock('@/lib/workspaceConfigPanelHandoff', () => ({
  requestWorkspaceConfigPanel: mocks.requestWorkspaceConfigPanel,
}));

// Only the event name is needed; the real module pulls in the whole import flow.
vi.mock('@/pages/settings/useAgentModelRouterImport', () => ({
  MODEL_ROUTER_IMPORT_EVENT: 'dimo://modelrouter-import',
}));

import { useModelRouterImportWorkspaceHandoff } from './useModelRouterImportWorkspaceHandoff';

describe('useModelRouterImportWorkspaceHandoff', () => {
  let emitImport: ((payload?: { id?: number }) => void) | undefined;
  const unlisten = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    emitImport = undefined;
    mocks.hasDesktopShell.mockReturnValue(true);
    mocks.getDesktopWindowLabel.mockReturnValue('main');
    mocks.requestWorkspaceConfigPanel.mockResolvedValue({ status: 'opened' });
    mocks.invoke.mockResolvedValue(null);
    mocks.listen.mockImplementation(
      async (_event: string, handler: (payload?: { id?: number }) => void) => {
        emitImport = handler;
        return unlisten;
      }
    );
  });

  it('opens the Agent config panel in the main window when an import arrives', async () => {
    const navigate = vi.fn();
    renderHook(() => useModelRouterImportWorkspaceHandoff(navigate));

    await vi.waitFor(() =>
      expect(mocks.listen).toHaveBeenCalledWith(
        'dimo://modelrouter-import',
        expect.any(Function)
      )
    );
    emitImport?.({ id: 1 });

    expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledOnce();
    expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledWith(
      { panelId: 'agent-config' },
      { navigate: expect.any(Function) }
    );
    // The handoff navigates through the caller's router, not a stale copy.
    const [, options] = mocks.requestWorkspaceConfigPanel.mock.calls[0] as [
      unknown,
      { navigate: (path: string) => void },
    ];
    options.navigate('/local-projects');
    expect(navigate).toHaveBeenCalledWith('/local-projects');
  });

  it('keeps the queued ticket when the Agent panel opens, for the panel to redeem', async () => {
    renderHook(() => useModelRouterImportWorkspaceHandoff(vi.fn()));
    await vi.waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());
    mocks.invoke.mockClear();

    emitImport?.({ id: 2 });
    await vi.waitFor(() =>
      expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledOnce()
    );
    await Promise.resolve();

    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('drops only the matching queued ticket when no workspace can host the Agent panel', async () => {
    mocks.requestWorkspaceConfigPanel.mockResolvedValue({
      status: 'failed',
      reason: 'no-project',
    });
    renderHook(() => useModelRouterImportWorkspaceHandoff(vi.fn()));
    await vi.waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());
    mocks.invoke.mockClear();

    emitImport?.({ id: 7 });

    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        'take_pending_model_router_import',
        { id: 7 }
      )
    );
  });

  it('recovers a cold-start queued ticket via non-destructive peek and deduplicates a duplicate event', async () => {
    mocks.invoke.mockResolvedValueOnce({ id: 11 });
    renderHook(() => useModelRouterImportWorkspaceHandoff(vi.fn()));

    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        'take_pending_model_router_import',
        { peek: true }
      )
    );
    await vi.waitFor(() =>
      expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledTimes(1)
    );

    // Same import id re-broadcast by did-finish-load is ignored.
    emitImport?.({ id: 11 });
    expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledTimes(1);

    // A second consecutive deep link with a new id triggers its own handoff.
    emitImport?.({ id: 12 });
    expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledTimes(2);
  });

  it('does not drop the ticket when superseded by a newer request', async () => {
    mocks.requestWorkspaceConfigPanel.mockResolvedValue({
      status: 'failed',
      reason: 'superseded',
    });
    renderHook(() => useModelRouterImportWorkspaceHandoff(vi.fn()));
    await vi.waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());
    mocks.invoke.mockClear();

    emitImport?.({ id: 15 });
    await vi.waitFor(() =>
      expect(mocks.requestWorkspaceConfigPanel).toHaveBeenCalledOnce()
    );
    await Promise.resolve();

    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('does not subscribe in a Settings window, where the import is not hosted', () => {
    mocks.getDesktopWindowLabel.mockReturnValue('settings');
    renderHook(() => useModelRouterImportWorkspaceHandoff(vi.fn()));

    expect(mocks.listen).not.toHaveBeenCalled();
  });

  it('does not subscribe outside the desktop shell', () => {
    mocks.hasDesktopShell.mockReturnValue(false);
    renderHook(() => useModelRouterImportWorkspaceHandoff(vi.fn()));

    expect(mocks.listen).not.toHaveBeenCalled();
  });

  it('removes the event subscription on unmount', async () => {
    const { unmount } = renderHook(() =>
      useModelRouterImportWorkspaceHandoff(vi.fn())
    );
    await vi.waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());

    unmount();

    // Whether unmount ran before or after the subscription settled, it must
    // end up released exactly once.
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
  });
});
