import { create } from 'zustand';

/**
 * Legacy virtual work-item id prefix projected by `ops_desk.inbox.list` for
 * sessions that were never materialized into `work_items`. Mirrors
 * `LEGACY_SESSION_WORK_ITEM_PREFIX` in
 * `crates/conversations/src/operations_desk/mod.rs`.
 */
export const LEGACY_SESSION_WORK_ITEM_PREFIX = 'legacy-session:' as const;

export function isLegacySessionWorkItemId(id: string): boolean {
  return id.startsWith(LEGACY_SESSION_WORK_ITEM_PREFIX);
}

export interface ReviewStudioOpenRequest {
  workItemId: string;
  initialArtifactId: string | null;
  initialFilePath: string | null;
  nonce: number;
}

interface ReviewStudioState {
  /** Currently reviewed work item (real id or legacy virtual id). */
  workItemId: string | null;
  initialArtifactId: string | null;
  initialFilePath: string | null;
  /**
   * One-shot open/reuse signal consumed by the dockview host: clicking a
   * queue row bumps the nonce so an already-open `review-studio` panel can
   * be focused and re-targeted instead of duplicated.
   */
  pendingOpenRequest: ReviewStudioOpenRequest | null;
  /** Select a review target and emit the open/reuse signal. */
  requestOpenStudio: (params: {
    workItemId: string;
    initialArtifactId?: string | null;
    initialFilePath?: string | null;
  }) => void;
  /** Acknowledge a consumed open request (matched by nonce). */
  clearPendingOpenRequest: (nonce: number) => void;
  /** Update the current selection without emitting the open signal. */
  setReviewTarget: (
    workItemId: string | null,
    initial?: {
      initialArtifactId?: string | null;
      initialFilePath?: string | null;
    }
  ) => void;
  /**
   * Replace a legacy virtual id with the real `work_item_id` in place once
   * the backend materializes it on first write. Returns whether any stored
   * reference was rewritten.
   */
  replaceWorkItemId: (
    legacyWorkItemId: string,
    realWorkItemId: string
  ) => boolean;
  clearReviewTarget: () => void;
}

let nextOpenNonce = 1;

export const useReviewStudioStore = create<ReviewStudioState>((set) => ({
  workItemId: null,
  initialArtifactId: null,
  initialFilePath: null,
  pendingOpenRequest: null,

  requestOpenStudio: (params) =>
    set({
      workItemId: params.workItemId,
      initialArtifactId: params.initialArtifactId ?? null,
      initialFilePath: params.initialFilePath ?? null,
      pendingOpenRequest: {
        workItemId: params.workItemId,
        initialArtifactId: params.initialArtifactId ?? null,
        initialFilePath: params.initialFilePath ?? null,
        nonce: (nextOpenNonce += 1),
      },
    }),

  clearPendingOpenRequest: (nonce) =>
    set((state) =>
      state.pendingOpenRequest?.nonce === nonce
        ? { pendingOpenRequest: null }
        : state
    ),

  setReviewTarget: (workItemId, initial) =>
    set({
      workItemId,
      initialArtifactId: initial?.initialArtifactId ?? null,
      initialFilePath: initial?.initialFilePath ?? null,
    }),

  replaceWorkItemId: (legacyWorkItemId, realWorkItemId) => {
    let replaced = false;
    set((state) => {
      if (!legacyWorkItemId || legacyWorkItemId === realWorkItemId) {
        return state;
      }
      const next: Partial<ReviewStudioState> = {};
      if (state.workItemId === legacyWorkItemId) {
        next.workItemId = realWorkItemId;
        replaced = true;
      }
      if (state.pendingOpenRequest?.workItemId === legacyWorkItemId) {
        next.pendingOpenRequest = {
          ...state.pendingOpenRequest,
          workItemId: realWorkItemId,
        };
        replaced = true;
      }
      return replaced ? { ...state, ...next } : state;
    });
    return replaced;
  },

  clearReviewTarget: () =>
    set({
      workItemId: null,
      initialArtifactId: null,
      initialFilePath: null,
    }),
}));
