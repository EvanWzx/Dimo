import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import type { DeskStageSummary, GanttBar, WorkGanttRow } from 'shared/types';
import {
  MemberBotAvatar,
  resolveMemberBotAvatar,
} from '@/features/collaboration/MemberBotAvatar';
import { cn } from '@/lib/utils';
import { dateTimestamp, formatDateShortWithTime } from '@/utils/date';
import {
  officeToneDotClass,
  officeToneFillClass,
  officeToneTextClass,
  workItemStatusLabelKey,
  workItemStatusTone,
} from './officeStatusMeta';

interface OfficeGanttProps {
  works: WorkGanttRow[];
  stages: DeskStageSummary[];
  selectedStageKey: string | null;
  selectedWorkId: string | null;
  focusNonce?: number;
  onSelectBar: (stageKey: string, workId: string) => void;
  memberNames: Record<string, string>;
}

interface PositionedBar {
  bar: GanttBar;
  startMs: number;
  endMs: number;
}

interface StageLane {
  stageId: string;
  stageKey: string;
  stageName: string;
  orderIndex: number;
  scheduled: PositionedBar[];
  unscheduled: GanttBar[];
}

const LANE_LABEL_WIDTH = 'w-36';

function firstTimestamp(
  ...values: Array<string | null | undefined>
): string | null {
  for (const value of values) {
    if (value) return value;
  }
  return null;
}

/**
 * Resolves the honestly-known time span of a bar using only timestamps present
 * in the data. Returns null when the bar carries no schedule at all — callers
 * must place those bars in the unscheduled track rather than inventing dates.
 */
export function resolveBarTimeSpan(
  bar: GanttBar
): { startMs: number; endMs: number } | null {
  const start = firstTimestamp(
    bar.started_at,
    bar.planned_start_at,
    bar.completed_at,
    bar.planned_end_at
  );
  const end = firstTimestamp(
    bar.completed_at,
    bar.planned_end_at,
    bar.started_at,
    bar.planned_start_at
  );
  if (!start || !end) return null;
  const startMs = dateTimestamp(start);
  const endMs = dateTimestamp(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  return startMs <= endMs
    ? { startMs, endMs }
    : { startMs: endMs, endMs: startMs };
}

function buildStageLanes(
  bars: GanttBar[],
  stages: DeskStageSummary[]
): StageLane[] {
  const stageById = new Map(
    stages.map((stage, index) => [stage.id, { stage, index }])
  );
  const lanes = new Map<string, StageLane>();

  for (const bar of bars) {
    const known = stageById.get(bar.desk_stage_id);
    const key = bar.desk_stage_id;
    let lane = lanes.get(key);
    if (!lane) {
      lane = {
        stageId: bar.desk_stage_id,
        stageKey: known?.stage.stage_key ?? bar.desk_stage_id,
        stageName: known?.stage.name ?? bar.desk_stage_id,
        orderIndex: known?.index ?? Number.MAX_SAFE_INTEGER,
        scheduled: [],
        unscheduled: [],
      };
      lanes.set(key, lane);
    }
    const span = resolveBarTimeSpan(bar);
    if (span) {
      lane.scheduled.push({ bar, startMs: span.startMs, endMs: span.endMs });
    } else {
      lane.unscheduled.push(bar);
    }
  }

  return [...lanes.values()].sort((a, b) => a.orderIndex - b.orderIndex);
}

function computeTimeDomain(works: WorkGanttRow[]): {
  minMs: number;
  maxMs: number;
} | null {
  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  for (const work of works) {
    for (const bar of work.bars) {
      const span = resolveBarTimeSpan(bar);
      if (!span) continue;
      minMs = Math.min(minMs, span.startMs);
      maxMs = Math.max(maxMs, span.endMs);
    }
  }
  if (
    !Number.isFinite(minMs) ||
    !Number.isFinite(maxMs) ||
    minMs === Number.POSITIVE_INFINITY
  ) {
    return null;
  }
  return { minMs, maxMs };
}

function claimedMemberLabel(
  bar: GanttBar,
  memberNames: Record<string, string>
): { primaryId: string; primaryName: string; extraCount: number } | null {
  if (bar.claimed_member_ids.length === 0) return null;
  const first = bar.claimed_member_ids[0];
  return {
    primaryId: first.member_id,
    primaryName: memberNames[first.member_id] ?? first.member_id,
    extraCount: bar.claimed_member_ids.length - 1,
  };
}

interface GanttBarBlockProps {
  bar: GanttBar;
  stageKey: string;
  workId: string;
  selected: boolean;
  memberNames: Record<string, string>;
  style?: React.CSSProperties;
  className?: string;
  onSelect: (stageKey: string, workId: string) => void;
  statusLabel: string;
  pendingLabel?: string;
}

function GanttBarBlock({
  bar,
  stageKey,
  workId,
  selected,
  memberNames,
  style,
  className,
  onSelect,
  statusLabel,
  pendingLabel,
}: GanttBarBlockProps) {
  const tone = workItemStatusTone(bar.status);
  const claimed = claimedMemberLabel(bar, memberNames);

  return (
    <button
      type="button"
      data-testid={`office-gantt-bar-${bar.work_item_id}`}
      data-stage-key={stageKey}
      data-work-id={workId}
      data-selected={selected ? 'true' : 'false'}
      aria-pressed={selected}
      title={`${bar.title} · ${statusLabel}`}
      onClick={() => onSelect(stageKey, workId)}
      style={style}
      className={cn(
        'flex h-6 min-w-0 items-center gap-1.5 overflow-hidden rounded-md border px-1.5 text-left text-2xs transition-colors',
        officeToneFillClass(tone),
        selected
          ? 'border-primary ring-1 ring-primary/40'
          : 'border-border hover:border-primary/40',
        className
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-1.5 w-1.5 shrink-0 rounded-full',
          officeToneDotClass(tone)
        )}
      />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
        {bar.title}
      </span>
      {bar.pending_artifact_count > 0 ? (
        <span
          data-testid={`office-gantt-pending-${bar.work_item_id}`}
          title={pendingLabel}
          className="inline-flex shrink-0 items-center gap-0.5 text-warning"
        >
          <ShieldCheck className="h-3 w-3" />
          <span className="tabular-nums">{bar.pending_artifact_count}</span>
        </span>
      ) : null}
      {claimed ? (
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
          <MemberBotAvatar
            config={resolveMemberBotAvatar({
              identityMemberId: claimed.primaryId,
            })}
            animated={false}
            className="h-3.5 w-3.5"
          />
          <span className="max-w-20 truncate tabular-nums">
            {claimed.primaryName}
            {claimed.extraCount > 0 ? ` +${claimed.extraCount}` : ''}
          </span>
        </span>
      ) : null}
    </button>
  );
}

/**
 * Multi-work Gantt: one row per `Work`, stage-grouped lanes ordered by
 * the topology stage order, plus a clearly labeled unscheduled track for bars
 * that carry no real timestamps.
 */
export function OfficeGantt({
  works,
  stages,
  selectedStageKey,
  selectedWorkId,
  focusNonce = 0,
  onSelectBar,
  memberNames,
}: OfficeGanttProps) {
  const { t } = useTranslation('panels');
  const workRowRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (focusNonce <= 0 || !selectedWorkId) return;
    const rowEl = workRowRefs.current.get(selectedWorkId);
    if (rowEl && typeof rowEl.scrollIntoView === 'function') {
      rowEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [focusNonce, selectedWorkId, works]);

  const lanesByWork = useMemo(
    () =>
      new Map(
        works.map(
          (work) => [work.id, buildStageLanes(work.bars, stages)] as const
        )
      ),
    [works, stages]
  );
  const domain = useMemo(() => computeTimeDomain(works), [works]);
  // When `domain` is null every bar landed in the unscheduled track, so no
  // scheduled lane renders and this fallback is never actually used.
  const domainMinMs = domain?.minMs ?? 0;
  const domainSpanMs = domain ? Math.max(domain.maxMs - domain.minMs, 1) : 1;

  return (
    <div
      data-testid="office-gantt"
      aria-label={t('offices.gantt.ariaLabel')}
      className="flex h-full w-full flex-col overflow-y-auto bg-background"
    >
      {domain ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1">
          <div className={cn('shrink-0', LANE_LABEL_WIDTH)} />
          <div className="flex min-w-0 flex-1 items-center justify-between text-2xs tabular-nums text-muted-foreground">
            <span data-testid="office-gantt-domain-start">
              {formatDateShortWithTime(new Date(domain.minMs).toISOString())}
            </span>
            <span data-testid="office-gantt-domain-end">
              {formatDateShortWithTime(new Date(domain.maxMs).toISOString())}
            </span>
          </div>
        </div>
      ) : null}

      {works.map((work) => {
        const lanes = lanesByWork.get(work.id) ?? [];
        const unscheduledBars = lanes.flatMap((lane) => lane.unscheduled);
        const workTone = workItemStatusTone(work.status);
        const workSelected = work.id === selectedWorkId;

        return (
          <section
            key={work.id}
            ref={(el) => {
              if (el) {
                workRowRefs.current.set(work.id, el);
              } else {
                workRowRefs.current.delete(work.id);
              }
            }}
            data-testid={`office-gantt-work-${work.id}`}
            data-selected={workSelected ? 'true' : 'false'}
            className={cn(
              'shrink-0 border-b border-border px-3 py-2',
              workSelected && 'bg-accent/30'
            )}
          >
            <div className="mb-1.5 flex items-center gap-2">
              <span className="min-w-0 truncate text-sm font-semibold text-foreground">
                {work.title}
              </span>
              <span
                data-testid={`office-gantt-work-status-${work.id}`}
                className={cn(
                  'inline-flex items-center rounded-full px-1.5 py-0.5 text-2xs font-medium',
                  officeToneFillClass(workTone),
                  officeToneTextClass(workTone)
                )}
              >
                {t(workItemStatusLabelKey(work.status))}
              </span>
            </div>

            {lanes.every(
              (lane) =>
                lane.scheduled.length === 0 && lane.unscheduled.length === 0
            ) ? (
              <p className="py-1 text-2xs text-muted-foreground">
                {t('offices.gantt.emptyWork')}
              </p>
            ) : null}

            {lanes.map((lane) =>
              lane.scheduled.length === 0 ? null : (
                <div
                  key={lane.stageId}
                  data-testid={`office-gantt-lane-${work.id}-${lane.stageKey}`}
                  data-stage-key={lane.stageKey}
                  className="flex items-center gap-2 py-0.5"
                >
                  <div
                    className={cn(
                      'shrink-0 truncate text-2xs',
                      LANE_LABEL_WIDTH,
                      lane.stageKey === selectedStageKey
                        ? 'font-semibold text-foreground'
                        : 'text-muted-foreground'
                    )}
                    title={lane.stageName}
                  >
                    {lane.stageName}
                  </div>
                  <div className="relative h-6 min-w-0 flex-1">
                    {lane.scheduled.map(({ bar, startMs, endMs }) => {
                      const left =
                        ((startMs - domainMinMs) / domainSpanMs) * 100;
                      const width = Math.max(
                        ((endMs - startMs) / domainSpanMs) * 100,
                        0
                      );
                      return (
                        <GanttBarBlock
                          key={bar.work_item_id}
                          bar={bar}
                          stageKey={lane.stageKey}
                          workId={work.id}
                          selected={lane.stageKey === selectedStageKey}
                          memberNames={memberNames}
                          onSelect={onSelectBar}
                          statusLabel={t(workItemStatusLabelKey(bar.status))}
                          pendingLabel={t('offices.gantt.pendingArtifacts', {
                            count: bar.pending_artifact_count,
                          })}
                          className="absolute top-0"
                          style={{
                            left: `${Math.min(Math.max(left, 0), 100)}%`,
                            width: `${Math.min(Math.max(width, 1.5), 100)}%`,
                            minWidth: '3rem',
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
              )
            )}

            {unscheduledBars.length > 0 ? (
              <div className="flex items-start gap-2 py-0.5">
                <div
                  className={cn(
                    'shrink-0 pt-0.5 text-2xs font-medium text-muted-foreground',
                    LANE_LABEL_WIDTH
                  )}
                  data-testid={`office-gantt-unscheduled-label-${work.id}`}
                >
                  {t('offices.gantt.unscheduledTrack')}
                </div>
                <div
                  data-testid={`office-gantt-unscheduled-${work.id}`}
                  className="flex min-w-0 flex-1 flex-wrap gap-1"
                >
                  {unscheduledBars.map((bar) => {
                    const lane = lanes.find(
                      (entry) => entry.stageId === bar.desk_stage_id
                    );
                    const stageKey = lane?.stageKey ?? bar.desk_stage_id;
                    return (
                      <GanttBarBlock
                        key={bar.work_item_id}
                        bar={bar}
                        stageKey={stageKey}
                        workId={work.id}
                        selected={stageKey === selectedStageKey}
                        memberNames={memberNames}
                        onSelect={onSelectBar}
                        statusLabel={t(workItemStatusLabelKey(bar.status))}
                        pendingLabel={t('offices.gantt.pendingArtifacts', {
                          count: bar.pending_artifact_count,
                        })}
                        className="w-44 shrink-0"
                      />
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
