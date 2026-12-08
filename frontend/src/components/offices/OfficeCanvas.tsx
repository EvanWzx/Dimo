import { useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { MarkerType, ReactFlow, type ReactFlowInstance } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useTranslation } from 'react-i18next';
import { Network } from 'lucide-react';
import type { DeskStageSummary, OfficeTopologySnapshot } from 'shared/types';
import { EmptyState } from '@/components/ui/empty-state';
import { CanvasDotBackground } from '@/components/kanban/canvas/CanvasDotBackground';
import {
  BOARD_DOT_GAP,
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
} from '@/components/kanban/canvas/canvasModel';
import { DeskFlowEdge, type DeskStageFlowEdge } from './DeskFlowEdge';
import { DeskStageNode, type DeskStageFlowNode } from './DeskStageNode';

const nodeTypes = { deskStage: DeskStageNode };
const edgeTypes = { deskFlow: DeskFlowEdge };

interface OfficeCanvasProps {
  projectId: string;
  stages: OfficeTopologySnapshot['stages'];
  edges: OfficeTopologySnapshot['edges'];
  selectedStageKey: string | null;
  focusNonce?: number;
  onSelectStage: (stageKey: string) => void;
  /** Opens the I6 floating Desk group-chat window. */
  onOpenDesk?: (stageKey: string) => void;
  /** Opens the Desk right-click context menu (group chat, members, deliverables, Master). */
  onDeskContextMenu?: (
    event: MouseEvent<HTMLDivElement>,
    stageKey: string
  ) => void;
  /** Opens the I6 deliverable review window. */
  onOpenDeliverable?: (edgeId: string) => void;
}

function toFlowNode(
  stage: DeskStageSummary,
  selectedStageKey: string | null,
  onSelectStage: (stageKey: string) => void,
  onOpenDesk?: (stageKey: string) => void,
  onDeskContextMenu?: (
    event: MouseEvent<HTMLDivElement>,
    stageKey: string
  ) => void
): DeskStageFlowNode {
  return {
    id: stage.stage_key,
    type: 'deskStage',
    position: { x: stage.position.x, y: stage.position.y },
    data: {
      stage,
      selected: stage.stage_key === selectedStageKey,
      onSelect: onSelectStage,
      onOpenDesk,
      onContextMenu: onDeskContextMenu,
    },
    draggable: false,
    connectable: false,
    selectable: false,
    style: { pointerEvents: 'all' },
  };
}

/**
 * Read-only infinite canvas rendering the project's DeskStage topology.
 * Pan/zoom only in I5; online editing arrives with I8.
 */
export function OfficeCanvas({
  projectId,
  stages,
  edges,
  selectedStageKey,
  focusNonce = 0,
  onSelectStage,
  onOpenDesk,
  onDeskContextMenu,
  onOpenDeliverable,
}: OfficeCanvasProps) {
  const { t } = useTranslation('panels');
  const flowInstanceRef = useRef<ReactFlowInstance<
    DeskStageFlowNode,
    DeskStageFlowEdge
  > | null>(null);

  useEffect(() => {
    if (focusNonce <= 0 || !selectedStageKey) return;
    const instance = flowInstanceRef.current;
    if (!instance || !stages.some((s) => s.stage_key === selectedStageKey)) {
      return;
    }
    try {
      void instance.fitView({
        nodes: [{ id: selectedStageKey }],
        duration: 240,
        padding: 0.45,
        maxZoom: 1.1,
      });
    } catch {
      // Ignore in mocked/headless tests where viewport measurement is unavailable.
    }
  }, [focusNonce, selectedStageKey, stages]);

  const flowNodes = useMemo<DeskStageFlowNode[]>(
    () =>
      stages.map((stage) =>
        toFlowNode(
          stage,
          selectedStageKey,
          onSelectStage,
          onOpenDesk,
          onDeskContextMenu
        )
      ),
    [stages, selectedStageKey, onSelectStage, onOpenDesk, onDeskContextMenu]
  );

  const flowEdges = useMemo<DeskStageFlowEdge[]>(
    () =>
      edges.map((edge) => {
        const linkedToSelection =
          selectedStageKey !== null &&
          (edge.source_stage_key === selectedStageKey ||
            edge.target_stage_key === selectedStageKey);
        const stroke = linkedToSelection
          ? 'hsl(var(--primary))'
          : 'color-mix(in oklab, var(--text-muted) 72%, transparent)';
        return {
          id: edge.id,
          source: edge.source_stage_key,
          target: edge.target_stage_key,
          // Loop feedback edges anchor at the invisible bottom handles so
          // their bezier dips below the stage row; flow edges keep the
          // default left/right side handles.
          ...(edge.edge_kind === 'loop'
            ? { sourceHandle: 'loop-out', targetHandle: 'loop-in' }
            : {}),
          type: 'deskFlow',
          data: {
            deliverableLabel: edge.deliverable_label,
            requiresApproval: edge.requires_approval,
            edgeKind: edge.edge_kind,
            highlighted: linkedToSelection,
            onOpenDeliverable,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: linkedToSelection ? 2 : 1.5,
            ...(edge.edge_kind === 'loop' ? { strokeDasharray: '6 4' } : {}),
          },
        };
      }),
    [edges, onOpenDeliverable, selectedStageKey]
  );

  if (stages.length === 0) {
    return (
      <div
        data-testid="office-canvas-empty"
        className="flex h-full w-full items-center justify-center bg-background"
      >
        <EmptyState
          size="compact"
          icon={<Network />}
          title={t('offices.canvas.emptyTitle')}
          description={t('offices.canvas.emptyHint')}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="office-canvas"
      aria-label={t('offices.canvas.ariaLabel')}
      className="h-full w-full bg-background"
    >
      <ReactFlow
        key={projectId}
        onInit={(instance) => {
          flowInstanceRef.current = instance;
        }}
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
        minZoom={CANVAS_MIN_ZOOM}
        maxZoom={CANVAS_MAX_ZOOM}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        zoomOnDoubleClick={false}
        deleteKeyCode={null}
        proOptions={{ hideAttribution: true }}
      >
        <CanvasDotBackground gap={BOARD_DOT_GAP} size={1.5} />
      </ReactFlow>
    </div>
  );
}
