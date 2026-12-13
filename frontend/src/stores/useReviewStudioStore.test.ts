import { beforeEach, describe, expect, it } from 'vitest';

import {
  isLegacySessionWorkItemId,
  useReviewStudioStore,
} from './useReviewStudioStore';

function resetStore() {
  useReviewStudioStore.setState({
    workItemId: null,
    initialArtifactId: null,
    initialFilePath: null,
    pendingOpenRequest: null,
  });
}

describe('useReviewStudioStore', () => {
  beforeEach(() => {
    resetStore();
  });

  it('recognizes legacy virtual work item ids', () => {
    expect(
      isLegacySessionWorkItemId('legacy-session:11111111-1111-1111-1111-111111111111')
    ).toBe(true);
    expect(isLegacySessionWorkItemId('wi-real')).toBe(false);
  });

  it('records the review target and emits a fresh open request', () => {
    useReviewStudioStore.getState().requestOpenStudio({
      workItemId: 'wi-1',
      initialArtifactId: 'art-1',
      initialFilePath: 'reports/x.md',
    });

    const state = useReviewStudioStore.getState();
    expect(state.workItemId).toBe('wi-1');
    expect(state.initialArtifactId).toBe('art-1');
    expect(state.initialFilePath).toBe('reports/x.md');
    expect(state.pendingOpenRequest).not.toBeNull();
    expect(state.pendingOpenRequest?.workItemId).toBe('wi-1');

    useReviewStudioStore.getState().requestOpenStudio({ workItemId: 'wi-2' });
    const next = useReviewStudioStore.getState();
    expect(next.pendingOpenRequest!.nonce).toBeGreaterThan(
      state.pendingOpenRequest!.nonce
    );
    expect(next.initialArtifactId).toBeNull();
    expect(next.initialFilePath).toBeNull();
  });

  it('clears a pending open request only when the nonce matches', () => {
    useReviewStudioStore.getState().requestOpenStudio({ workItemId: 'wi-1' });
    const nonce = useReviewStudioStore.getState().pendingOpenRequest!.nonce;

    useReviewStudioStore.getState().clearPendingOpenRequest(nonce + 99);
    expect(useReviewStudioStore.getState().pendingOpenRequest).not.toBeNull();

    useReviewStudioStore.getState().clearPendingOpenRequest(nonce);
    expect(useReviewStudioStore.getState().pendingOpenRequest).toBeNull();
  });

  it('updates the review target without emitting a new open request', () => {
    useReviewStudioStore.getState().setReviewTarget('wi-7', {
      initialFilePath: 'charts/nav.png',
    });

    const state = useReviewStudioStore.getState();
    expect(state.workItemId).toBe('wi-7');
    expect(state.initialFilePath).toBe('charts/nav.png');
    expect(state.pendingOpenRequest).toBeNull();
  });

  it('replaces a materialized legacy id in place', () => {
    const legacyId = 'legacy-session:11111111-1111-1111-1111-111111111111';
    useReviewStudioStore.getState().requestOpenStudio({ workItemId: legacyId });

    const replaced = useReviewStudioStore
      .getState()
      .replaceWorkItemId(legacyId, 'wi-real');

    expect(replaced).toBe(true);
    const state = useReviewStudioStore.getState();
    expect(state.workItemId).toBe('wi-real');
    expect(state.pendingOpenRequest?.workItemId).toBe('wi-real');
  });

  it('does not rewrite unrelated targets on materialization', () => {
    useReviewStudioStore.getState().setReviewTarget('wi-other');

    const replaced = useReviewStudioStore
      .getState()
      .replaceWorkItemId('legacy-session:abc', 'wi-real');

    expect(replaced).toBe(false);
    expect(useReviewStudioStore.getState().workItemId).toBe('wi-other');
  });

  it('ignores no-op replacement pairs', () => {
    useReviewStudioStore.getState().setReviewTarget('wi-real');
    const replaced = useReviewStudioStore
      .getState()
      .replaceWorkItemId('wi-real', 'wi-real');
    expect(replaced).toBe(false);
  });

  it('clears the review target', () => {
    useReviewStudioStore.getState().requestOpenStudio({
      workItemId: 'wi-1',
      initialArtifactId: 'art-1',
    });
    useReviewStudioStore.getState().clearReviewTarget();

    const state = useReviewStudioStore.getState();
    expect(state.workItemId).toBeNull();
    expect(state.initialArtifactId).toBeNull();
    expect(state.initialFilePath).toBeNull();
  });
});
