import { memo, type MouseEvent } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { MessageSquare } from 'lucide-react';
import type { DeskStageSummary } from 'shared/types';
import {
  MemberBotAvatar,
  resolveMemberBotAvatar,
} from '@/features/collaboration/MemberBotAvatar';
import { cn } from '@/lib/utils';
import {
  deskStageStatusLabelKey,
  deskStageStatusTone,
  officeToneDotClass,
  officeToneFillClass,
  officeToneTextClass,
} from './officeStatusMeta';

export interface DeskStageNodeData {
  stage: DeskStageSummary;
  selected: boolean;
  onSelect?: (stageKey: string) => void;
  onOpenDesk?: (stageKey: string) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>, stageKey: string) => void;
  [key: string]: unknown;
}

export type DeskStageFlowNode = Node<DeskStageNodeData, 'deskStage'>;

const MAX_VISIBLE_AVATARS = 4;

/**
 * Read-only topology node for one Desk (work group). Selection is visual
 * accent state only; editing the topology arrives with the I9 canvas editor.
 */
export const DeskStageNode = memo(function DeskStageNode({
  data,
}: NodeProps<DeskStageFlowNode>) {
  const { t } = useTranslation('panels');
  const { stage, selected, onSelect, onOpenDesk, onContextMenu } = data;
  const tone = deskStageStatusTone(stage.status);
  const visibleMembers = stage.member_ids.slice(0, MAX_VISIBLE_AVATARS);
  const overflowCount = stage.member_ids.length - visibleMembers.length;

  return (
    <div
      data-testid={`office-desk-node-${stage.stage_key}`}
      data-selected={selected ? 'true' : 'false'}
      onContextMenu={
        onContextMenu ? (event) => onContextMenu(event, stage.stage_key) : undefined
      }
      className={cn(
        'settings-surface pointer-events-auto relative w-52 rounded-lg border text-left shadow-none transition-shadow',
        selected
          ? 'border-primary ring-2 ring-primary/40'
          : 'border-border hover:border-primary/40'
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2 !w-2 !border-none !bg-muted-foreground/40"
      />
      <button
        type="button"
        data-testid={`office-desk-node-button-${stage.stage_key}`}
        aria-pressed={selected}
        onClick={(event) => {
          if (event.detail <= 1) {
            onSelect?.(stage.stage_key);
          }
        }}
        onDoubleClick={() => onOpenDesk?.(stage.stage_key)}
        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-lg px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={cn('h-2 w-2 shrink-0 rounded-full', officeToneDotClass(tone))}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {stage.name}
          </span>
          {stage.pending_artifact_count > 0 ? (
            <span
              data-testid={`office-desk-pending-${stage.stage_key}`}
              title={t('offices.canvas.pendingArtifacts', {
                count: stage.pending_artifact_count,
              })}
              className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-warning/25 px-1 text-2xs font-semibold tabular-nums text-warning"
            >
              {stage.pending_artifact_count}
            </span>
          ) : null}
          {onOpenDesk ? (
            <span className="h-5 w-5 shrink-0" aria-hidden="true" />
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span
            className={cn(
              'inline-flex items-center rounded-full px-1.5 py-0.5 text-2xs font-medium',
              officeToneFillClass(tone),
              officeToneTextClass(tone)
            )}
          >
            {t(deskStageStatusLabelKey(stage.status))}
          </span>
          {stage.member_ids.length > 0 ? (
            <span className="flex items-center">
              {visibleMembers.map((memberId) => (
                <span
                  key={memberId}
                  className="-ml-1 first:ml-0"
                  title={memberId}
                >
                  <MemberBotAvatar
                    config={resolveMemberBotAvatar({
                      identityMemberId: memberId,
                    })}
                    animated={false}
                    className="h-5 w-5"
                  />
                </span>
              ))}
              {overflowCount > 0 ? (
                <span className="-ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1 text-2xs font-medium tabular-nums text-muted-foreground">
                  +{overflowCount}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      </button>
      {onOpenDesk ? (
        <button
          type="button"
          data-testid={`office-desk-open-chat-${stage.stage_key}`}
          aria-label={t('offices.canvas.openDeskChat', { name: stage.name })}
          title={t('offices.canvas.openDeskChat', { name: stage.name })}
          onClick={(event) => {
            event.stopPropagation();
            onOpenDesk(stage.stage_key);
          }}
          className="nodrag nopan pointer-events-auto absolute right-2 top-2 z-10 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <MessageSquare className="h-3.5 w-3.5" />
        </button>
      ) : null}
      <Handle
        type="source"
        position={Position.Right}
        className="!h-2 !w-2 !border-none !bg-muted-foreground/40"
      />
      {/* Invisible bottom anchors: loop feedback edges attach here so their
          bezier can dip below the node row instead of crossing node bodies. */}
      <Handle
        type="source"
        id="loop-out"
        position={Position.Bottom}
        className="!h-2 !w-2 !border-none !opacity-0"
      />
      <Handle
        type="target"
        id="loop-in"
        position={Position.Bottom}
        className="!h-2 !w-2 !border-none !opacity-0"
      />
    </div>
  );
});
