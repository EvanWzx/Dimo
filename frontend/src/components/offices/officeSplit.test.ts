import { describe, expect, it } from 'vitest';
import {
  clampSplitRatio,
  OFFICE_SPLIT_RATIO_DEFAULT,
  OFFICE_SPLIT_RATIO_MAX,
  OFFICE_SPLIT_RATIO_MIN,
} from './officeSplit';
import { resolveBarTimeSpan } from './OfficeGantt';
import type { GanttBar } from 'shared/types';

describe('clampSplitRatio', () => {
  it('passes through in-range ratios', () => {
    expect(clampSplitRatio(0.55)).toBe(0.55);
    expect(clampSplitRatio(OFFICE_SPLIT_RATIO_MIN)).toBe(OFFICE_SPLIT_RATIO_MIN);
    expect(clampSplitRatio(OFFICE_SPLIT_RATIO_MAX)).toBe(OFFICE_SPLIT_RATIO_MAX);
  });

  it('clamps out-of-range ratios to the 25-80% contract', () => {
    expect(clampSplitRatio(0.05)).toBe(OFFICE_SPLIT_RATIO_MIN);
    expect(clampSplitRatio(0.99)).toBe(OFFICE_SPLIT_RATIO_MAX);
  });

  it('falls back to the default for non-finite input', () => {
    expect(clampSplitRatio(Number.NaN)).toBe(OFFICE_SPLIT_RATIO_DEFAULT);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(
      OFFICE_SPLIT_RATIO_DEFAULT
    );
  });
});

function makeBar(overrides: Partial<GanttBar>): GanttBar {
  return {
    work_item_id: 'wi-x',
    desk_stage_id: 'stage-x',
    title: 'x',
    status: 'queued',
    planned_start_at: null,
    planned_end_at: null,
    started_at: null,
    completed_at: null,
    claimed_member_ids: [],
    pending_artifact_count: 0,
    ...overrides,
  };
}

describe('resolveBarTimeSpan', () => {
  it('returns null when every timestamp is null (unscheduled track)', () => {
    expect(resolveBarTimeSpan(makeBar({}))).toBeNull();
  });

  it('resolves a span from real timestamps without fabricating dates', () => {
    const span = resolveBarTimeSpan(
      makeBar({
        started_at: '2026-01-10T09:00:00Z',
        completed_at: '2026-01-12T09:00:00Z',
      })
    );
    expect(span).not.toBeNull();
    expect(span!.endMs).toBeGreaterThan(span!.startMs);
  });

  it('uses planned timestamps when actuals are absent', () => {
    const span = resolveBarTimeSpan(
      makeBar({
        planned_start_at: '2026-01-13T09:00:00Z',
        planned_end_at: '2026-01-15T09:00:00Z',
      })
    );
    expect(span).not.toBeNull();
  });

  it('anchors single-sided timestamps into a valid zero-length span', () => {
    const span = resolveBarTimeSpan(
      makeBar({ started_at: '2026-01-10T09:00:00Z' })
    );
    expect(span).not.toBeNull();
    expect(span!.startMs).toBeLessThanOrEqual(span!.endMs);
  });
});
