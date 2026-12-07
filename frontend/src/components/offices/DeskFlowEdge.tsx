import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { loopEdgePath } from './loopEdgePath';

export interface DeskFlowEdgeData {
  deliverableLabel: string;
  requiresApproval: boolean;
  edgeKind: 'flow' | 'loop';
  onOpenDeliverable?: (edgeId: string) => void;
  [key: string]: unknown;
}

export type DeskStageFlowEdge = Edge<DeskFlowEdgeData, 'deskFlow'>;

/**
 * Read-only topology connector. `flow` edges are solid arrows left-to-right;
 * `loop` feedback edges leave the bottom of the source node, arc below the
 * stage row on a fixed-depth cubic bezier, and re-enter the bottom of the
 * target node (never crossing node bodies). The deliverable label rides the
 * curve midpoint with a gate marker when the hand-off requires approval.
 */
export const DeskFlowEdge = memo(function DeskFlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  data,
}: EdgeProps<DeskStageFlowEdge>) {
  const { t } = useTranslation('panels');
  const isLoop = data?.edgeKind === 'loop';

  let edgePath: string;
  let labelX: number;
  let labelY: number;
  if (isLoop) {
    const loop = loopEdgePath(
      { x: sourceX, y: sourceY },
      { x: targetX, y: targetY }
    );
    edgePath = loop.path;
    labelX = loop.labelX;
    labelY = loop.labelY;
  } else {
    [edgePath, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 14,
      offset: 22,
    });
  }

  const deliverableLabel = data?.deliverableLabel?.trim() ?? '';
  const requiresApproval = Boolean(data?.requiresApproval);
  if (!deliverableLabel && !requiresApproval) {
    return <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />;
  }

  const onOpenDeliverable = data?.onOpenDeliverable;

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      <EdgeLabelRenderer>
        <button
          type="button"
          data-testid={`office-edge-label-${id}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpenDeliverable?.(id);
          }}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
          className={cn(
            'nodrag nopan pointer-events-auto absolute flex items-center gap-1 rounded-full border border-border bg-popover px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors',
            isLoop && 'border-dashed',
            onOpenDeliverable &&
              'cursor-pointer hover:border-primary/60 hover:text-foreground'
          )}
        >
          {requiresApproval ? (
            <ShieldCheck
              aria-label={t('offices.canvas.approvalGate')}
              className="h-3 w-3 text-warning"
            />
          ) : null}
          {deliverableLabel ? (
            <span className="max-w-40 truncate">{deliverableLabel}</span>
          ) : null}
        </button>
      </EdgeLabelRenderer>
    </>
  );
});
