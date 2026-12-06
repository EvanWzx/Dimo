import { PANEL_IDS } from '@/stores/useLayoutStore';

import type { WorkspaceConfigPanelId } from '@/lib/workspaceConfigPanels';

/**
 * Request channel for opening workspace config panels.
 *
 * Every request has its own id and names its target window label. Remote
 * requests are one localStorage slot per id (`…:request:<target>:<id>`), so
 * concurrent writers never read-modify-write a shared queue. Only the window
 * whose label equals the target claims a slot, and it answers with an ACK slot
 * per id (`…:ack:<id>`). A requester resolves only on an ACK naming its own id,
 * and only the consumer decides the outcome. In-document requests stay in
 * memory and never reach storage, so other tabs cannot observe or claim them.
 */

/** Hard deadline for the consumer to open the panel (dockview may be warming up). */
export const WORKSPACE_CONFIG_PANEL_CONSUMER_DEADLINE_MS = 8_000;
/** Requester gives up after this; it must stay above the consumer deadline so ACKs arrive first. */
export const WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS = 10_000;

const REQUEST_SLOT_PREFIX = 'dimo:workspace-config-panel-request:';
const ACK_SLOT_PREFIX = 'dimo:workspace-config-panel-ack:';
const ACK_RETENTION_MS = 60_000;

const KNOWN_PANEL_IDS: readonly WorkspaceConfigPanelId[] = [
  PANEL_IDS.AGENT_CONFIG,
  PANEL_IDS.SKILLS_CONFIG,
  PANEL_IDS.MCP_CONFIG,
  PANEL_IDS.ASSET_PACKAGES,
];

export type WorkspaceConfigPanelFailureReason =
  | 'no-window'
  | 'storage-error'
  | 'timeout'
  | 'no-project'
  | 'dockview-not-ready'
  | 'panel-unavailable'
  | 'superseded'
  | 'unavailable';

export type WorkspaceConfigPanelOutcome =
  | { status: 'opened' }
  | { status: 'failed'; reason: WorkspaceConfigPanelFailureReason };

/** Per-request focus carried to the consumer (agent diagnostics, etc.). */
export type WorkspaceConfigPanelContext = {
  agentId: string;
  focusDiagnostics: boolean;
} | null;

export type WorkspaceConfigPanelRequest = {
  id: string;
  panelId: WorkspaceConfigPanelId;
  pluginId: string | null;
  context: WorkspaceConfigPanelContext;
  target: string;
  createdAt: number;
  expiresAt: number;
};

export type WorkspaceConfigPanelSettle = (outcome: WorkspaceConfigPanelOutcome) => void;

export type WorkspaceConfigPanelConsumer = (
  request: WorkspaceConfigPanelRequest,
  settle: WorkspaceConfigPanelSettle
) => void;

type Waiter = {
  target: string;
  remote: boolean;
  settle: (outcome: WorkspaceConfigPanelOutcome) => void;
};

const consumers = new Map<string, WorkspaceConfigPanelConsumer>();
const localQueue = new Map<string, WorkspaceConfigPanelRequest>();
const claimedByTarget = new Map<string, Set<string>>();
const remoteClaimIds = new Set<string>();
const waiters = new Map<string, Waiter>();

export function workspaceConfigPanelRequestSlotKey(target: string, id: string): string {
  return `${REQUEST_SLOT_PREFIX}${target}:${id}`;
}

export function workspaceConfigPanelAckSlotKey(id: string): string {
  return `${ACK_SLOT_PREFIX}${id}`;
}

function requestSlotPrefix(target: string): string {
  return `${REQUEST_SLOT_PREFIX}${target}:`;
}

function createRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createWorkspaceConfigPanelRequest(input: {
  panelId: WorkspaceConfigPanelId;
  pluginId: string | null;
  context: WorkspaceConfigPanelContext;
  target: string;
  deadlineMs?: number;
}): WorkspaceConfigPanelRequest {
  const now = Date.now();
  return {
    id: createRequestId(),
    panelId: input.panelId,
    pluginId: input.pluginId?.trim() || null,
    context: input.context ?? null,
    target: input.target,
    createdAt: now,
    expiresAt: now + (input.deadlineMs ?? WORKSPACE_CONFIG_PANEL_CONSUMER_DEADLINE_MS),
  };
}

/* ── storage access: every operation is guarded, a failure is reported, never thrown ── */

function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // The slot stays; its expiry sweep or the requester's timeout removes it later.
  }
}

function listStorageKeys(prefix: string): string[] {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}

function parseRequest(raw: string): WorkspaceConfigPanelRequest | null {
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceConfigPanelRequest>;
    if (
      typeof parsed.id !== 'string' ||
      typeof parsed.target !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      typeof parsed.createdAt !== 'number' ||
      !KNOWN_PANEL_IDS.includes(parsed.panelId as WorkspaceConfigPanelId)
    ) {
      return null;
    }
    return {
      id: parsed.id,
      panelId: parsed.panelId as WorkspaceConfigPanelId,
      pluginId: typeof parsed.pluginId === 'string' ? parsed.pluginId : null,
      context: parsed.context ?? null,
      target: parsed.target,
      createdAt: parsed.createdAt,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

function parseAck(raw: string): { id: string; outcome: WorkspaceConfigPanelOutcome } | null {
  try {
    const parsed = JSON.parse(raw) as { id?: unknown; outcome?: unknown };
    if (typeof parsed.id !== 'string' || !parsed.outcome) return null;
    return { id: parsed.id, outcome: parsed.outcome as WorkspaceConfigPanelOutcome };
  } catch {
    return null;
  }
}

function writeAck(id: string, outcome: WorkspaceConfigPanelOutcome): void {
  safeSetItem(
    workspaceConfigPanelAckSlotKey(id),
    JSON.stringify({ id, outcome, at: Date.now() })
  );
}

/** Drops request and ACK slots nobody will read any more. */
function sweepStaleSlots(now = Date.now()): void {
  for (const key of listStorageKeys(REQUEST_SLOT_PREFIX)) {
    const raw = safeGetItem(key);
    const request = raw ? parseRequest(raw) : null;
    if (!raw || !request || request.expiresAt < now - WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS) {
      safeRemoveItem(key);
    }
  }
  for (const key of listStorageKeys(ACK_SLOT_PREFIX)) {
    const raw = safeGetItem(key);
    let at = 0;
    try {
      at = raw ? (JSON.parse(raw) as { at?: number }).at ?? 0 : 0;
    } catch {
      at = 0;
    }
    if (!raw || at < now - ACK_RETENTION_MS) safeRemoveItem(key);
  }
}

/* ── requester side ───────────────────────────────────────── */

/** Writes a remote request slot for the target window. Returns false when storage refuses it. */
export function publishWorkspaceConfigPanelRequestRemote(
  request: WorkspaceConfigPanelRequest
): boolean {
  sweepStaleSlots();
  return safeSetItem(
    workspaceConfigPanelRequestSlotKey(request.target, request.id),
    JSON.stringify(request)
  );
}

/**
 * Waits for the outcome of one request id. In-document requests resolve when
 * a consumer settles them; remote requests resolve only on an ACK whose id
 * matches. On timeout the request is withdrawn so it cannot open later.
 */
export function awaitWorkspaceConfigPanelOutcome(
  request: WorkspaceConfigPanelRequest,
  options: { remote: boolean; timeoutMs: number }
): Promise<WorkspaceConfigPanelOutcome> {
  return new Promise<WorkspaceConfigPanelOutcome>((resolve) => {
    let finished = false;
    let onStorage: ((event: StorageEvent) => void) | null = null;
    const ackKey = workspaceConfigPanelAckSlotKey(request.id);

    const finish = (outcome: WorkspaceConfigPanelOutcome) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (onStorage) window.removeEventListener('storage', onStorage);
      waiters.delete(request.id);
      resolve(outcome);
    };

    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      if (options.remote) {
        safeRemoveItem(workspaceConfigPanelRequestSlotKey(request.target, request.id));
        safeRemoveItem(ackKey);
      } else {
        localQueue.delete(request.id);
      }
      finish({ status: 'failed', reason: 'timeout' });
    }, options.timeoutMs);

    waiters.set(request.id, {
      target: request.target,
      remote: options.remote,
      settle: finish,
    });

    if (options.remote) {
      onStorage = (event: StorageEvent) => {
        if (event.key !== ackKey || event.newValue === null) return;
        const ack = parseAck(event.newValue);
        if (!ack || ack.id !== request.id) return;
        safeRemoveItem(ackKey);
        finish(ack.outcome);
      };
      window.addEventListener('storage', onStorage);
    }
  });
}

/** Ends a request from the requester side with an explicit reason; storage is cleaned up. */
export function abandonWorkspaceConfigPanelRequest(
  id: string,
  reason: WorkspaceConfigPanelFailureReason
): void {
  const waiter = waiters.get(id);
  localQueue.delete(id);
  if (waiter?.remote) {
    // Withdraw the slot in the target's namespace before reporting.
    for (const key of listStorageKeys(requestSlotPrefix(waiter.target))) {
      if (key.endsWith(`:${id}`)) safeRemoveItem(key);
    }
    safeRemoveItem(workspaceConfigPanelAckSlotKey(id));
  }
  waiter?.settle({ status: 'failed', reason });
}

/* ── in-document delivery ─────────────────────────────────── */

export function hasWorkspaceConfigPanelConsumer(target: string): boolean {
  return consumers.has(target);
}

export function inspectQueuedWorkspaceConfigPanelRequests(): WorkspaceConfigPanelRequest[] {
  return Array.from(localQueue.values());
}

function claim(target: string, id: string, remote: boolean): void {
  let set = claimedByTarget.get(target);
  if (!set) {
    set = new Set<string>();
    claimedByTarget.set(target, set);
  }
  set.add(id);
  if (remote) remoteClaimIds.add(id);
}

function runConsumer(
  target: string,
  handler: WorkspaceConfigPanelConsumer,
  request: WorkspaceConfigPanelRequest,
  remote: boolean
): void {
  claim(target, request.id, remote);
  const settle: WorkspaceConfigPanelSettle = (outcome) =>
    settleWorkspaceConfigPanelRequest(request.id, outcome);
  try {
    handler(request, settle);
  } catch {
    // A consumer fault must still answer the requester, never leave it waiting.
    settle({ status: 'failed', reason: 'unavailable' });
  }
}

/** Hands an in-document request to its target consumer, or keeps it until one registers. */
export function deliverWorkspaceConfigPanelRequestLocally(
  request: WorkspaceConfigPanelRequest
): void {
  const handler = consumers.get(request.target);
  if (!handler) {
    localQueue.set(request.id, request);
    return;
  }
  runConsumer(request.target, handler, request, false);
}

/**
 * Settles a claimed request. The first settlement wins: a request that was
 * already settled or withdrawn cannot be answered again.
 */
export function settleWorkspaceConfigPanelRequest(
  id: string,
  outcome: WorkspaceConfigPanelOutcome
): void {
  for (const set of claimedByTarget.values()) set.delete(id);
  localQueue.delete(id);
  const remote = remoteClaimIds.delete(id);
  if (remote) writeAck(id, outcome);
  const waiter = waiters.get(id);
  if (waiter && !waiter.remote) waiter.settle(outcome);
}

/* ── consumer side (target window) ────────────────────────── */

function claimRemoteSlot(target: string, key: string): void {
  const raw = safeGetItem(key);
  if (raw === null) return;
  // Claim by removing the slot first; a second reader then sees nothing.
  safeRemoveItem(key);
  const request = parseRequest(raw);
  if (!request || request.target !== target) return;
  if (Date.now() >= request.expiresAt) {
    writeAck(request.id, { status: 'failed', reason: 'timeout' });
    return;
  }
  const handler = consumers.get(target);
  if (!handler) {
    // Consumer went away between the event and the claim: leave the slot for it.
    safeSetItem(key, raw);
    return;
  }
  runConsumer(target, handler, request, true);
}

/**
 * Registers the consumer for a window label. Drains in-document requests and
 * remote slots already waiting for that label. Unregistering settles requests
 * this consumer claimed but never answered, so no requester waits forever.
 */
export function registerWorkspaceConfigPanelConsumer(
  target: string,
  handler: WorkspaceConfigPanelConsumer
): () => void {
  consumers.set(target, handler);
  const onStorage = (event: StorageEvent) => {
    if (!event.key || !event.key.startsWith(requestSlotPrefix(target))) return;
    if (event.newValue === null) return;
    claimRemoteSlot(target, event.key);
  };
  window.addEventListener('storage', onStorage);
  sweepStaleSlots();

  for (const request of Array.from(localQueue.values())) {
    if (request.target !== target) continue;
    localQueue.delete(request.id);
    runConsumer(target, handler, request, false);
  }
  for (const key of listStorageKeys(requestSlotPrefix(target))) {
    claimRemoteSlot(target, key);
  }

  return () => {
    if (consumers.get(target) === handler) consumers.delete(target);
    window.removeEventListener('storage', onStorage);
    const claimed = Array.from(claimedByTarget.get(target) ?? []);
    claimedByTarget.delete(target);
    for (const id of claimed) {
      settleWorkspaceConfigPanelRequest(id, { status: 'failed', reason: 'unavailable' });
    }
  };
}

/** Test-only: forgets every consumer, queued request and waiter. */
export function resetWorkspaceConfigPanelChannelForTests(): void {
  consumers.clear();
  localQueue.clear();
  claimedByTarget.clear();
  remoteClaimIds.clear();
  waiters.clear();
}
