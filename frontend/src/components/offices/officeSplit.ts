export const OFFICE_SPLIT_RATIO_DEFAULT = 0.55;
export const OFFICE_SPLIT_RATIO_MIN = 0.25;
export const OFFICE_SPLIT_RATIO_MAX = 0.8;

export type OfficePaneMode = 'split' | 'canvas_only' | 'gantt_only';

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return OFFICE_SPLIT_RATIO_DEFAULT;
  return Math.min(
    OFFICE_SPLIT_RATIO_MAX,
    Math.max(OFFICE_SPLIT_RATIO_MIN, ratio)
  );
}
