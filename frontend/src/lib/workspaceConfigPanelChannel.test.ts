import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  abandonWorkspaceConfigPanelRequest,
  awaitWorkspaceConfigPanelOutcome,
  createWorkspaceConfigPanelRequest,
  deliverWorkspaceConfigPanelRequestLocally,
  hasWorkspaceConfigPanelConsumer,
  inspectQueuedWorkspaceConfigPanelRequests,
  publishWorkspaceConfigPanelRequestRemote,
  registerWorkspaceConfigPanelConsumer,
  resetWorkspaceConfigPanelChannelForTests,
  settleWorkspaceConfigPanelRequest,
  WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
  workspaceConfigPanelAckSlotKey,
  workspaceConfigPanelRequestSlotKey,
  type WorkspaceConfigPanelOutcome,
  type WorkspaceConfigPanelRequest,
} from './workspaceConfigPanelChannel';

const OPENED: WorkspaceConfigPanelOutcome = { status: 'opened' };

function failed(
  reason: Extract<WorkspaceConfigPanelOutcome, { status: 'failed' }>['reason']
): WorkspaceConfigPanelOutcome {
  return { status: 'failed', reason };
}

function makeRequest(
  panelId: 'agent-config' | 'mcp-config' | 'skills-config',
  target = 'main',
  pluginId: string | null = null
): WorkspaceConfigPanelRequest {
  return createWorkspaceConfigPanelRequest({
    panelId,
    pluginId,
    context: null,
    target,
  });
}

/** Relays an ACK the way another window's storage event would deliver it. */
function relayAck(id: string) {
  const key = workspaceConfigPanelAckSlotKey(id);
  const value = localStorage.getItem(key);
  if (value === null) throw new Error(`no ACK written for ${id}`);
  window.dispatchEvent(
    new StorageEvent('storage', { key, newValue: value })
  );
}

function storageListenerCounts(
  added: ReturnType<typeof vi.spyOn>,
  removed: ReturnType<typeof vi.spyOn>
) {
  return {
    added: added.mock.calls.filter(([type]) => type === 'storage').length,
    removed: removed.mock.calls.filter(([type]) => type === 'storage').length,
  };
}

describe('workspaceConfigPanelChannel', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkspaceConfigPanelChannelForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    resetWorkspaceConfigPanelChannelForTests();
  });

  it('delivers in-document requests only to the consumer registered for their target', () => {
    const appConsumer = vi.fn();
    const mainConsumer = vi.fn((_request, settle) => settle(OPENED));
    const unregisterApp = registerWorkspaceConfigPanelConsumer(
      'app-1',
      appConsumer
    );

    const request = makeRequest('agent-config', 'main');
    deliverWorkspaceConfigPanelRequestLocally(request);

    expect(appConsumer).not.toHaveBeenCalled();
    expect(inspectQueuedWorkspaceConfigPanelRequests()).toEqual([request]);

    const unregisterMain = registerWorkspaceConfigPanelConsumer(
      'main',
      mainConsumer
    );
    expect(mainConsumer).toHaveBeenCalledWith(
      request,
      expect.any(Function)
    );
    expect(appConsumer).not.toHaveBeenCalled();
    expect(inspectQueuedWorkspaceConfigPanelRequests()).toEqual([]);
    unregisterMain();
    unregisterApp();
  });

  it('matches concurrent in-document outcomes by request id when they settle out of order', async () => {
    const settles = new Map<string, (outcome: WorkspaceConfigPanelOutcome) => void>();
    const unregister = registerWorkspaceConfigPanelConsumer(
      'main',
      (request, settle) => settles.set(request.id, settle)
    );
    const first = makeRequest('agent-config');
    const second = makeRequest('mcp-config');
    const firstOutcome = awaitWorkspaceConfigPanelOutcome(first, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    const secondOutcome = awaitWorkspaceConfigPanelOutcome(second, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(first);
    deliverWorkspaceConfigPanelRequestLocally(second);

    settles.get(second.id)?.(OPENED);
    await expect(secondOutcome).resolves.toEqual(OPENED);

    let firstSettled = false;
    void firstOutcome.then(() => {
      firstSettled = true;
    });
    await Promise.resolve();
    expect(firstSettled).toBe(false);

    settles.get(first.id)?.(failed('no-project'));
    await expect(firstOutcome).resolves.toEqual(failed('no-project'));
    unregister();
  });

  it('claims a remote request only in the window whose label is its target', () => {
    const forApp = makeRequest('agent-config', 'app-1');
    expect(publishWorkspaceConfigPanelRequestRemote(forApp)).toBe(true);

    const onMain = vi.fn();
    const unregister = registerWorkspaceConfigPanelConsumer('main', onMain);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: workspaceConfigPanelRequestSlotKey('app-1', forApp.id),
        newValue: localStorage.getItem(
          workspaceConfigPanelRequestSlotKey('app-1', forApp.id)
        ),
      })
    );

    expect(onMain).not.toHaveBeenCalled();
    expect(
      localStorage.getItem(workspaceConfigPanelRequestSlotKey('app-1', forApp.id))
    ).not.toBeNull();
    unregister();
  });

  it('acknowledges concurrent remote requests per id and never lets another id resolve a waiter', async () => {
    const claimed: string[] = [];
    const settles = new Map<string, (outcome: WorkspaceConfigPanelOutcome) => void>();
    const first = makeRequest('agent-config');
    const second = makeRequest('mcp-config');
    const firstOutcome = awaitWorkspaceConfigPanelOutcome(first, {
      remote: true,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    const secondOutcome = awaitWorkspaceConfigPanelOutcome(second, {
      remote: true,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    expect(publishWorkspaceConfigPanelRequestRemote(first)).toBe(true);
    expect(publishWorkspaceConfigPanelRequestRemote(second)).toBe(true);

    // The target window claims both slots, then settles them in reverse order.
    const unregister = registerWorkspaceConfigPanelConsumer(
      'main',
      (request, settle) => {
        claimed.push(request.id);
        settles.set(request.id, settle);
      }
    );
    expect(claimed.sort()).toEqual([first.id, second.id].sort());
    expect(
      localStorage.getItem(workspaceConfigPanelRequestSlotKey('main', first.id))
    ).toBeNull();

    settles.get(second.id)?.(OPENED);
    // A stale ACK naming another request must not resolve the first waiter.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: workspaceConfigPanelAckSlotKey(first.id),
        newValue: JSON.stringify({ id: second.id, outcome: OPENED }),
      })
    );
    relayAck(second.id);
    await expect(secondOutcome).resolves.toEqual(OPENED);

    let firstSettled = false;
    void firstOutcome.then(() => {
      firstSettled = true;
    });
    await Promise.resolve();
    expect(firstSettled).toBe(false);

    settles.get(first.id)?.(failed('dockview-not-ready'));
    relayAck(first.id);
    await expect(firstOutcome).resolves.toEqual(failed('dockview-not-ready'));
    unregister();
  });

  it('reports a failed publish as an explicit storage error instead of throwing', () => {
    const setItem = vi
      .spyOn(localStorage, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('quota exceeded', 'QuotaExceededError');
      });

    let published: boolean | undefined;
    expect(() => {
      published = publishWorkspaceConfigPanelRequestRemote(
        makeRequest('mcp-config')
      );
    }).not.toThrow();
    expect(setItem).toHaveBeenCalled();
    expect(published).toBe(false);
  });

  it('removes its request on timeout, ignores a late settlement, and balances storage listeners', async () => {
    vi.useFakeTimers();
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const request = makeRequest('skills-config');
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: true,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    publishWorkspaceConfigPanelRequestRemote(request);

    await vi.advanceTimersByTimeAsync(WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS);

    await expect(outcome).resolves.toEqual(failed('timeout'));
    expect(
      localStorage.getItem(workspaceConfigPanelRequestSlotKey('main', request.id))
    ).toBeNull();
    expect(() =>
      settleWorkspaceConfigPanelRequest(request.id, OPENED)
    ).not.toThrow();
    const counts = storageListenerCounts(added, removed);
    expect(counts.added).toBeGreaterThan(0);
    expect(counts.removed).toBe(counts.added);
  });

  it('expires a claimed request whose consumer deadline has passed instead of opening it', () => {
    const request = createWorkspaceConfigPanelRequest({
      panelId: 'mcp-config',
      pluginId: null,
      context: null,
      target: 'main',
      deadlineMs: -1,
    });
    publishWorkspaceConfigPanelRequestRemote(request);

    const consumer = vi.fn();
    const unregister = registerWorkspaceConfigPanelConsumer('main', consumer);

    expect(consumer).not.toHaveBeenCalled();
    expect(
      localStorage.getItem(workspaceConfigPanelRequestSlotKey('main', request.id))
    ).toBeNull();
    unregister();
  });

  it('keeps in-document requests out of storage so other tabs can never observe or claim them', async () => {
    const setItem = vi.spyOn(localStorage, 'setItem');
    const unregister = registerWorkspaceConfigPanelConsumer(
      'main',
      (_request, settle) => settle(OPENED)
    );
    const request = makeRequest('agent-config');
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    deliverWorkspaceConfigPanelRequestLocally(request);

    await expect(outcome).resolves.toEqual(OPENED);
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    unregister();
  });

  it('abandons a request explicitly and reports the reason to its waiter', async () => {
    const request = makeRequest('agent-config');
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    abandonWorkspaceConfigPanelRequest(request.id, 'no-window');
    await expect(outcome).resolves.toEqual(failed('no-window'));
    expect(hasWorkspaceConfigPanelConsumer('main')).toBe(false);
  });

  it('settles a request claimed by a consumer as unavailable when that consumer unregisters', async () => {
    const request = makeRequest('mcp-config');
    const outcome = awaitWorkspaceConfigPanelOutcome(request, {
      remote: false,
      timeoutMs: WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
    });
    const unregister = registerWorkspaceConfigPanelConsumer(
      'main',
      () => undefined // claimed, never settled by this consumer
    );
    deliverWorkspaceConfigPanelRequestLocally(request);
    unregister();

    // Answered rather than lost: the requester learns the window went away.
    await expect(outcome).resolves.toEqual(failed('unavailable'));
    expect(hasWorkspaceConfigPanelConsumer('main')).toBe(false);
  });
});
