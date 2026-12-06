import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const desktopShellCall = vi.hoisted(() => vi.fn());
const isTauriClient = vi.hoisted(() => vi.fn(() => false));
const getDesktopWindowLabel = vi.hoisted(() => vi.fn(() => 'main'));
const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/lib/desktopShell', () => ({
  desktopShellCall,
  getDesktopWindowLabel,
  isTauriClient,
}));

vi.mock('@/components/ui/toast', () => ({
  toast: { error: toastError },
}));

import {
  inspectQueuedWorkspaceConfigPanelRequests,
  registerWorkspaceConfigPanelConsumer,
  resetWorkspaceConfigPanelChannelForTests,
  workspaceConfigPanelAckSlotKey,
  workspaceConfigPanelRequestSlotKey,
  type WorkspaceConfigPanelOutcome,
  type WorkspaceConfigPanelRequest,
  type WorkspaceConfigPanelSettle,
} from './workspaceConfigPanelChannel';
import {
  openWorkspaceConfigPanelForSettingsPath,
  requestWorkspaceConfigPanel,
  WORKSPACE_CONFIG_PANEL_HANDOFF_TIMEOUT_MS,
} from './workspaceConfigPanelHandoff';

const OPENED: WorkspaceConfigPanelOutcome = { status: 'opened' };

/** The Settings window's storage event for a slot another window wrote. */
function dispatchSlotWritten(key: string) {
  window.dispatchEvent(
    new StorageEvent('storage', { key, newValue: localStorage.getItem(key) })
  );
}

/** The workspace window's ACK, delivered to the Settings window as a storage event. */
function relayAck(id: string) {
  const key = workspaceConfigPanelAckSlotKey(id);
  const value = localStorage.getItem(key);
  if (value === null) throw new Error(`no ACK for ${id}`);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
}

function keysWithPrefix(prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function slotKeysFor(target: string): string[] {
  return keysWithPrefix(workspaceConfigPanelRequestSlotKey(target, ''));
}

/** Waits for the Settings window to publish its request, then returns the request. */
async function waitForPublishedRequest(target: string): Promise<WorkspaceConfigPanelRequest> {
  await vi.waitFor(() => expect(slotKeysFor(target)).toHaveLength(1));
  const [key] = slotKeysFor(target);
  return JSON.parse(localStorage.getItem(key ?? '') ?? 'null') as WorkspaceConfigPanelRequest;
}

describe('requestWorkspaceConfigPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkspaceConfigPanelChannelForTests();
    desktopShellCall.mockReset();
    isTauriClient.mockReturnValue(false);
    getDesktopWindowLabel.mockReturnValue('main');
    toastError.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    resetWorkspaceConfigPanelChannelForTests();
  });

  it('publishes a Settings-window request to the label the main process resolved, per id', async () => {
    isTauriClient.mockReturnValue(true);
    getDesktopWindowLabel.mockReturnValue('settings');
    desktopShellCall.mockResolvedValue('main');
    const settles: WorkspaceConfigPanelSettle[] = [];
    const seen: WorkspaceConfigPanelRequest[] = [];
    const unregister = registerWorkspaceConfigPanelConsumer('main', (request, settle) => {
      seen.push(request);
      settles.push(settle);
    });

    const result = requestWorkspaceConfigPanel({
      panelId: 'mcp-config',
      pluginId: 'dev.dimo.research',
    });

    const request = await waitForPublishedRequest('main');
    expect(desktopShellCall).toHaveBeenCalledWith('reveal_workspace_window');
    expect(request).toMatchObject({
      panelId: 'mcp-config',
      pluginId: 'dev.dimo.research',
      target: 'main',
    });
    // The slot is namespaced by target and id; no untargeted shared key exists.
    expect(localStorage.getItem(`dimo:workspace-config-panel-request:${request.id}`)).toBeNull();

    dispatchSlotWritten(workspaceConfigPanelRequestSlotKey('main', request.id));
    expect(seen.map((item) => item.id)).toEqual([request.id]);
    settles[0]?.(OPENED);
    relayAck(request.id);

    await expect(result).resolves.toEqual(OPENED);
    expect(toastError).not.toHaveBeenCalled();
    unregister();
  });

  it('keeps concurrent Settings requests for different panels apart and resolves each by its own ACK', async () => {
    isTauriClient.mockReturnValue(true);
    getDesktopWindowLabel.mockReturnValue('settings');
    desktopShellCall.mockResolvedValue('main');
    const settles = new Map<string, WorkspaceConfigPanelSettle>();
    const unregister = registerWorkspaceConfigPanelConsumer('main', (request, settle) => {
      settles.set(request.panelId, settle);
    });

    const agent = requestWorkspaceConfigPanel({ panelId: 'agent-config' });
    const mcp = requestWorkspaceConfigPanel({ panelId: 'mcp-config' });
    await vi.waitFor(() => expect(slotKeysFor('main')).toHaveLength(2));
    for (const key of slotKeysFor('main')) dispatchSlotWritten(key);
    expect(settles.size).toBe(2);

    // Reverse order: MCP fails, Agent opens.
    settles.get('mcp-config')?.({ status: 'failed', reason: 'dockview-not-ready' });
    settles.get('agent-config')?.(OPENED);
    const acks = keysWithPrefix('dimo:workspace-config-panel-ack:');
    expect(acks).toHaveLength(2);
    for (const key of acks) {
      window.dispatchEvent(
        new StorageEvent('storage', { key, newValue: localStorage.getItem(key) })
      );
    }

    await expect(agent).resolves.toEqual(OPENED);
    await expect(mcp).resolves.toEqual({ status: 'failed', reason: 'dockview-not-ready' });
    unregister();
  });

  it('reports no-window with a recoverable toast when the main process has no workspace to reveal', async () => {
    isTauriClient.mockReturnValue(true);
    getDesktopWindowLabel.mockReturnValue('settings-host-a');
    desktopShellCall.mockResolvedValue(null);

    await expect(requestWorkspaceConfigPanel({ panelId: 'agent-config' })).resolves.toEqual({
      status: 'failed',
      reason: 'no-window',
    });
    expect(slotKeysFor('host-a')).toEqual([]);
    expect(toastError).toHaveBeenCalledOnce();
  });

  it('reports storage-error without throwing when the request slot cannot be written', async () => {
    isTauriClient.mockReturnValue(true);
    getDesktopWindowLabel.mockReturnValue('settings');
    desktopShellCall.mockResolvedValue('main');
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('quota exceeded', 'QuotaExceededError');
    });

    await expect(requestWorkspaceConfigPanel({ panelId: 'mcp-config' })).resolves.toEqual({
      status: 'failed',
      reason: 'storage-error',
    });
    expect(toastError).toHaveBeenCalledOnce();
  });

  it('keeps a Host-family request out of the local-family workspace slot', async () => {
    vi.useFakeTimers();
    isTauriClient.mockReturnValue(true);
    getDesktopWindowLabel.mockReturnValue('settings-host-a');
    desktopShellCall.mockResolvedValue('host-a');
    const localConsumer = vi.fn();
    const unregister = registerWorkspaceConfigPanelConsumer('main', localConsumer);

    const result = requestWorkspaceConfigPanel({ panelId: 'mcp-config' });
    await vi.advanceTimersByTimeAsync(0);
    expect(slotKeysFor('host-a')).toHaveLength(1);
    expect(slotKeysFor('main')).toEqual([]);
    expect(localConsumer).not.toHaveBeenCalled();
    expect(desktopShellCall).toHaveBeenCalledWith('reveal_workspace_window');

    await vi.advanceTimersByTimeAsync(WORKSPACE_CONFIG_PANEL_HANDOFF_TIMEOUT_MS + 1);
    await expect(result).resolves.toEqual({ status: 'failed', reason: 'timeout' });
    unregister();
  });

  it('navigates a web window to the workspace and opens the panel once the workspace consumes it', async () => {
    const navigate = vi.fn();
    const consumed: string[] = [];
    const result = requestWorkspaceConfigPanel(
      { panelId: 'agent-config' },
      { navigate }
    );

    expect(navigate).toHaveBeenCalledWith('/local-projects');
    expect(inspectQueuedWorkspaceConfigPanelRequests()).toHaveLength(1);

    // The workspace mounts and registers its consumer.
    const unregister = registerWorkspaceConfigPanelConsumer(
      'main',
      (request, settle) => {
        consumed.push(request.panelId);
        settle(OPENED);
      }
    );
    await expect(result).resolves.toEqual(OPENED);
    expect(consumed).toEqual(['agent-config']);
    expect(localStorage.length).toBe(0);
    unregister();
  });

  it('reports no-window in a window with no workspace and no navigation, without leaving a request queued', async () => {
    await expect(requestWorkspaceConfigPanel({ panelId: 'mcp-config' })).resolves.toEqual({
      status: 'failed',
      reason: 'no-window',
    });
    expect(inspectQueuedWorkspaceConfigPanelRequests()).toEqual([]);
    expect(toastError).toHaveBeenCalledOnce();
  });

  it('never delivers a request to a workspace consumer registered for another label', async () => {
    getDesktopWindowLabel.mockReturnValue('app-1');
    const mainConsumer = vi.fn();
    const unregister = registerWorkspaceConfigPanelConsumer('main', mainConsumer);

    const result = requestWorkspaceConfigPanel({ panelId: 'skills-config' });
    expect(mainConsumer).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ status: 'failed', reason: 'no-window' });
    unregister();
  });

  it('withdraws an unclaimed request on timeout so a later workspace cannot open it, and reports timeout', async () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    const result = requestWorkspaceConfigPanel({ panelId: 'mcp-config' }, { navigate });
    expect(inspectQueuedWorkspaceConfigPanelRequests()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(WORKSPACE_CONFIG_PANEL_HANDOFF_TIMEOUT_MS + 5_000);

    await expect(result).resolves.toEqual({ status: 'failed', reason: 'timeout' });
    expect(inspectQueuedWorkspaceConfigPanelRequests()).toEqual([]);
    expect(toastError).toHaveBeenCalledOnce();
    const consumed: string[] = [];
    const unregister = registerWorkspaceConfigPanelConsumer('main', (request) => {
      consumed.push(request.panelId);
    });
    expect(consumed).toEqual([]);
    unregister();
  });

  it('opens a config path from a Settings page and treats non-config paths as not handled', () => {
    const navigate = vi.fn();
    expect(
      openWorkspaceConfigPanelForSettingsPath('/settings/mcp?plugin=dev.dimo.research', {
        navigate,
      })
    ).toBe(true);
    expect(navigate).toHaveBeenCalledWith('/local-projects');
    expect(inspectQueuedWorkspaceConfigPanelRequests()[0]).toMatchObject({
      panelId: 'mcp-config',
      pluginId: 'dev.dimo.research',
    });

    expect(
      openWorkspaceConfigPanelForSettingsPath('/settings/general', { navigate: vi.fn() })
    ).toBe(false);
  });
});
