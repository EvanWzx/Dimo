import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Activity,
  BarChart3,
  BookOpenText,
  Bot,
  ClipboardCheck,
  Code2,
  Columns3,
  Combine,
  FolderOpen,
  GitBranch,
  LayoutGrid,
  MessagesSquare,
  Package,
  PlugZap,
  Puzzle,
  Search,
  type LucideIcon,
} from 'lucide-react';

import { contributionIconComponent } from '@/components/plugins/contributionIcon';
import { useOptionalKanbanSessionContext } from '@/contexts/KanbanSessionContext';
import { usePanelActionsContext } from '@/contexts/PanelActionsContext';
import { useKanbanViews } from '@/hooks/useKanbanViews';
import { useOperationsDeskInbox } from '@/hooks/useOperationsDesk';
import { useKanbanBoardStyle } from '@/lib/kanbanBoardStyle';
import { resolveKanbanViewId } from '@/lib/kanbanViews';
import { cn } from '@/lib/utils';
import {
  type ActivityRailItemId,
  moveActivityRailItem,
  setActivityRailOrder,
  useActivityRailOrder,
} from '@/lib/activityRailOrder';
import { PANEL_IDS } from '@/stores/useLayoutStore';
import type { WorkspaceConfigPanelId } from '@/lib/workspaceConfigPanels';
import {
  boxContains,
  ghostBoxForZone,
  resolveLeftPanelDropZone,
  type Box,
  type LeftPanelDropZone,
  type Point,
} from '@/lib/leftPanelSplit';

const RAIL_ICONS: Record<ActivityRailItemId, LucideIcon> = {
  [PANEL_IDS.FILE_TREE]: FolderOpen,
  [PANEL_IDS.GIT]: GitBranch,
  [PANEL_IDS.SEARCH]: Search,
  [PANEL_IDS.SESSION_LIST]: MessagesSquare,
  [PANEL_IDS.BOTS]: Bot,
  [PANEL_IDS.REVIEW_QUEUE]: ClipboardCheck,
};

const BUILTIN_KANBAN_RAIL_ICONS: Record<string, LucideIcon> = {
  'builtin:usage': BarChart3,
  'builtin:pulse': Activity,
  'builtin:sessions': MessagesSquare,
  'builtin:canvas': LayoutGrid,
  'builtin:columns': Columns3,
};

const BUILTIN_KANBAN_RAIL_FALLBACKS: Record<string, string> = {
  'builtin:usage': '计量统计',
  'builtin:pulse': '自动化任务',
  'builtin:sessions': '会话',
  'builtin:canvas': '画布',
  'builtin:columns': '任务面板',
};

export function WorkspaceActivityRail({
  isEditorAreaVisible,
  onToggleEditorArea,
  mode = 'workspace',
}: {
  isEditorAreaVisible: boolean;
  onToggleEditorArea: () => void;
  mode?: 'workspace' | 'kanban';
}) {
  if (mode === 'kanban') {
    return <KanbanActivityRail />;
  }
  return (
    <WorkspacePanelActivityRail
      isEditorAreaVisible={isEditorAreaVisible}
      onToggleEditorArea={onToggleEditorArea}
    />
  );
}

function KanbanActivityRail() {
  const { t } = useTranslation('panels');
  const kanbanContext = useOptionalKanbanSessionContext();
  const activeViewId = kanbanContext?.activeViewId ?? 'builtin:usage';
  const setActiveViewId = kanbanContext?.setActiveViewId;
  const views = useKanbanViews();
  const boardStyle = useKanbanBoardStyle();
  const currentViewId =
    resolveKanbanViewId(activeViewId, views, boardStyle) ?? activeViewId;

  return (
    <nav
      aria-label={t('ideLayout.activityRailAria')}
      data-rail-mode="kanban"
      className="workspace-activity-rail workspace-chrome relative flex w-9 shrink-0 flex-col items-center gap-0.5 pt-2"
    >
      {views.map((view) => {
        const label = t(view.titleKey, {
          defaultValue: BUILTIN_KANBAN_RAIL_FALLBACKS[view.id] ?? view.titleKey,
        });
        const isActive = currentViewId === view.id;
        const Icon =
          BUILTIN_KANBAN_RAIL_ICONS[view.id] ??
          contributionIconComponent(view.icon, Puzzle);
        return (
          <button
            key={view.id}
            type="button"
            data-testid={`kanban-rail-${view.id}`}
            data-basic-guide={
              view.id === 'builtin:usage' ? 'kanban-next-page' : undefined
            }
            aria-label={label}
            aria-pressed={isActive}
            title={label}
            onClick={() => setActiveViewId?.(view.id)}
            className={cn(
              'workspace-side-rail-button flex h-7 w-7 items-center justify-center',
              isActive && 'is-active'
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        );
      })}
    </nav>
  );
}

function WorkspacePanelActivityRail({
  isEditorAreaVisible,
  onToggleEditorArea,
}: {
  isEditorAreaVisible: boolean;
  onToggleEditorArea: () => void;
}) {
  const { t } = useTranslation('panels');
  const {
    toggleFileTree,
    toggleGitPanel,
    toggleSearchPanel,
    toggleSessionList,
    toggleBotsPanel,
    toggleReviewQueue,
    openOrFocusPanel,
    isPanelOpen,
    placeLeftDockPanel,
    resolveShellNavDropTarget,
    measureLeftDock,
    isLeftDockSplit,
    unsplitLeftDock,
  } = usePanelActionsContext();

  const { inbox: operationsDeskInbox } = useOperationsDeskInbox();
  const reviewQueuePendingCount =
    operationsDeskInbox?.pending_approval_count ?? 0;

  const configPanelItems = useMemo(
    () =>
      [
        {
          id: PANEL_IDS.AGENT_CONFIG,
          label: t('panelRegistry.agentConfig', 'Agent 配置'),
          Icon: Bot,
          guideId: 'rail-agent-config',
        },
        {
          id: PANEL_IDS.SKILLS_CONFIG,
          label: t('panelRegistry.skillsConfig', 'Skills 技能'),
          Icon: BookOpenText,
          guideId: 'rail-skills-config',
        },
        {
          id: PANEL_IDS.MCP_CONFIG,
          label: t('panelRegistry.mcpConfig', 'MCP 服务'),
          Icon: PlugZap,
          guideId: 'rail-mcp-config',
        },
        {
          id: PANEL_IDS.ASSET_PACKAGES,
          label: t('panelRegistry.assetPackages', '资产包'),
          Icon: Package,
          guideId: 'rail-asset-packages',
        },
      ] as const,
    [t]
  );

  const openWorkspaceConfigTab = useCallback(
    (panelId: WorkspaceConfigPanelId) => {
      const target = configPanelItems.find((item) => item.id === panelId);
      if (!target) return;
      if (!isEditorAreaVisible) {
        onToggleEditorArea();
      }
      openOrFocusPanel(target.id, target.label);
    },
    [
      configPanelItems,
      isEditorAreaVisible,
      onToggleEditorArea,
      openOrFocusPanel,
    ]
  );
  const persistedOrder = useActivityRailOrder();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );
  const [order, setOrder] = useState(persistedOrder);
  const [activeId, setActiveId] = useState<ActivityRailItemId | null>(null);
  const [dropZone, setDropZone] = useState<LeftPanelDropZone | null>(null);
  const [dockBox, setDockBox] = useState<Box | null>(null);
  const orderRef = useRef(order);
  const originRef = useRef<ActivityRailItemId[] | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const dropZoneRef = useRef<LeftPanelDropZone | null>(null);
  const dockBoxRef = useRef<Box | null>(null);
  const dropSideRef = useRef<'left' | 'right'>('left');
  const dropTargetPanelRef = useRef<ActivityRailItemId | undefined>(undefined);
  orderRef.current = order;
  dropZoneRef.current = dropZone;
  dockBoxRef.current = dockBox;
  const persistedKey = persistedOrder.join('|');

  useEffect(() => {
    if (originRef.current) return;
    setOrder(persistedOrder);
  }, [persistedKey, persistedOrder]);

  const labels = useMemo(
    () =>
      ({
        [PANEL_IDS.FILE_TREE]: t('ideLayout.files'),
        [PANEL_IDS.GIT]: t('ideLayout.git'),
        [PANEL_IDS.SEARCH]: t('ideLayout.search'),
        [PANEL_IDS.SESSION_LIST]: t('panelRegistry.sessionList'),
        [PANEL_IDS.BOTS]: t('panelRegistry.bots', 'Bot 助手'),
        [PANEL_IDS.REVIEW_QUEUE]: t('panelRegistry.reviewQueue', '审阅队列'),
      }) satisfies Record<ActivityRailItemId, string>,
    [t]
  );

  const toggles = useMemo(
    () =>
      ({
        [PANEL_IDS.FILE_TREE]: toggleFileTree,
        [PANEL_IDS.GIT]: toggleGitPanel,
        [PANEL_IDS.SEARCH]: toggleSearchPanel,
        [PANEL_IDS.SESSION_LIST]: toggleSessionList,
        [PANEL_IDS.BOTS]: toggleBotsPanel,
        [PANEL_IDS.REVIEW_QUEUE]: toggleReviewQueue,
      }) satisfies Record<ActivityRailItemId, () => void>,
    [
      toggleBotsPanel,
      toggleFileTree,
      toggleGitPanel,
      toggleReviewQueue,
      toggleSearchPanel,
      toggleSessionList,
    ]
  );

  const persistOrder = useCallback((next: ActivityRailItemId[] | null) => {
    if (!next) return;
    setOrder(next);
    setActivityRailOrder(next);
  }, []);

  const handleDragStart = useCallback(
    ({ active }: DragStartEvent) => {
      originRef.current = orderRef.current;
      setActiveId(String(active.id) as ActivityRailItemId);
      const box = measureLeftDock();
      dockBoxRef.current = box;
      setDockBox(box);
      dropZoneRef.current = null;
      dropSideRef.current = 'left';
      dropTargetPanelRef.current = undefined;
      setDropZone(null);
    },
    [measureLeftDock]
  );

  const finishDrag = useCallback((next: ActivityRailItemId[] | null) => {
    const origin = originRef.current;
    originRef.current = null;
    setActiveId(null);
    dropZoneRef.current = null;
    dropSideRef.current = 'left';
    dropTargetPanelRef.current = undefined;
    setDropZone(null);
    dockBoxRef.current = null;
    setDockBox(null);
    if (!next) {
      if (origin) setOrder(origin);
      return;
    }
    setOrder(next);
    if (origin && next.join('|') !== origin.join('|')) {
      setActivityRailOrder(next);
    }
  }, []);

  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const pointer = args.pointerCoordinates;
    const box = dockBoxRef.current;
    if (
      pointer &&
      (dropZoneRef.current || (box && boxContains(box, pointer)))
    ) {
      return [];
    }
    return closestCenter(args);
  }, []);

  const handleDragMove = useCallback(
    (event: DragMoveEvent) => {
      const pointer = pointerFromDrag(event);
      const railBox = boxFromElement(railRef.current);
      if (!pointer || (railBox && boxContains(railBox, pointer))) {
        if (dropZoneRef.current !== null) {
          dropZoneRef.current = null;
          dropSideRef.current = 'left';
          dropTargetPanelRef.current = undefined;
          setDropZone(null);
        }
        return;
      }

      const target = resolveShellNavDropTarget(
        pointer,
        String(event.active.id) as ActivityRailItemId
      );
      if (target) {
        dockBoxRef.current = target.containerBox;
        setDockBox(target.containerBox);
        dropSideRef.current = target.side;
        dropTargetPanelRef.current = target.targetPanelId;
        if (target.zone !== dropZoneRef.current) {
          dropZoneRef.current = target.zone;
          setDropZone(target.zone);
        }
        return;
      }

      const fallbackBox = measureLeftDock() ?? dockBoxRef.current;
      const next = fallbackBox
        ? resolveLeftPanelDropZone(pointer, fallbackBox)
        : null;
      if (next && fallbackBox) {
        dockBoxRef.current = fallbackBox;
        setDockBox(fallbackBox);
      }
      dropSideRef.current = 'left';
      dropTargetPanelRef.current = undefined;
      if (next !== dropZoneRef.current) {
        dropZoneRef.current = next;
        setDropZone(next);
      }
    },
    [measureLeftDock, resolveShellNavDropTarget]
  );

  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      const origin = originRef.current ?? orderRef.current;
      const zone = dropZoneRef.current;
      const side = dropSideRef.current;
      const targetPanelId = dropTargetPanelRef.current;
      const panelId = String(active.id) as ActivityRailItemId;
      if (zone) {
        finishDrag(origin);
        if (side === 'right' || targetPanelId) {
          placeLeftDockPanel(panelId, zone, { side, targetPanelId });
        } else {
          placeLeftDockPanel(panelId, zone);
        }
        return;
      }
      if (!over) {
        finishDrag(null);
        return;
      }
      finishDrag(
        moveActivityRailItem(origin, panelId, String(over.id)) ?? origin
      );
    },
    [finishDrag, placeLeftDockPanel]
  );

  const handleDragCancel = useCallback(() => {
    finishDrag(null);
  }, [finishDrag]);

  const handleNudge = useCallback(
    (itemId: ActivityRailItemId, direction: -1 | 1) => {
      if (itemId === PANEL_IDS.SEARCH) return;
      const visible = order.filter((id) => id !== PANEL_IDS.SEARCH);
      const from = visible.indexOf(itemId);
      const target = from < 0 ? undefined : visible[from + direction];
      if (!target) return;
      persistOrder(moveActivityRailItem(order, itemId, target));
    },
    [order, persistOrder]
  );

  return (
    <nav
      ref={railRef}
      aria-label={t('ideLayout.activityRailAria')}
      className="workspace-activity-rail workspace-chrome relative flex w-9 shrink-0 flex-col items-center gap-0.5 pt-2"
    >
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext
          items={order.filter((itemId) => itemId !== PANEL_IDS.SEARCH)}
          strategy={verticalListSortingStrategy}
        >
          {order
            .filter((itemId) => itemId !== PANEL_IDS.SEARCH)
            .map((itemId) => (
              <ActivityRailItem
                key={itemId}
                itemId={itemId}
                label={labels[itemId]}
                Icon={RAIL_ICONS[itemId]}
                active={isPanelOpen(itemId)}
                badgeCount={
                  itemId === PANEL_IDS.REVIEW_QUEUE
                    ? reviewQueuePendingCount
                    : 0
                }
                onSelect={toggles[itemId]}
                onNudge={handleNudge}
              />
            ))}
        </SortableContext>
        <DragOverlay dropAnimation={null}>
          {activeId ? (
            <ActivityRailMark
              label={labels[activeId]}
              Icon={RAIL_ICONS[activeId]}
              active={isPanelOpen(activeId)}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
      {activeId && dockBox && dropZone
        ? createPortal(
            <div
              className="left-panel-split-overlay"
              style={{
                top: dockBox.y,
                left: dockBox.x,
                width: dockBox.width,
                height: dockBox.height,
              }}
            >
              <div
                className="left-panel-split-ghost"
                style={ghostStyle(dockBox, dropZone)}
              />
            </div>,
            document.body
          )
        : null}
      <div
        className="my-1 h-px w-4 shrink-0 bg-border/70"
        role="separator"
        aria-orientation="horizontal"
      />
      {configPanelItems.map(({ id, label, Icon, guideId }) => {
        const active = isPanelOpen(id);
        return (
          <button
            key={id}
            type="button"
            data-basic-guide={guideId}
            aria-label={label}
            aria-pressed={active}
            title={label}
            className={cn(
              'workspace-side-rail-button flex h-7 w-7 items-center justify-center',
              active && 'is-active'
            )}
            onClick={() => openWorkspaceConfigTab(id)}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        );
      })}
      {isLeftDockSplit() ? (
        <button
          type="button"
          onClick={unsplitLeftDock}
          title={t('ideLayout.unsplitLeftDock')}
          aria-label={t('ideLayout.unsplitLeftDock')}
          className="workspace-side-rail-button flex h-7 w-7 items-center justify-center"
        >
          <Combine className="h-3.5 w-3.5" />
        </button>
      ) : null}
      <button
        type="button"
        onClick={onToggleEditorArea}
        className={`workspace-side-rail-button hidden h-7 w-7 items-center justify-center ${
          isEditorAreaVisible ? 'is-active' : ''
        }`}
        title={
          isEditorAreaVisible
            ? t('ideLayout.hideEditorAndTerminal')
            : t('ideLayout.showEditorAndTerminal')
        }
        aria-pressed={isEditorAreaVisible}
      >
        <Code2 className="h-3.5 w-3.5" />
      </button>
    </nav>
  );
}

function ActivityRailItem({
  itemId,
  label,
  Icon,
  active,
  badgeCount = 0,
  onSelect,
  onNudge,
}: {
  itemId: ActivityRailItemId;
  label: string;
  Icon: LucideIcon;
  active: boolean;
  badgeCount?: number;
  onSelect: () => void;
  onNudge: (itemId: ActivityRailItemId, direction: -1 | 1) => void;
}) {
  const { t } = useTranslation('panels');
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: itemId,
  });
  const { onKeyDown: dragKeyDown, ...dragListeners } = listeners ?? {};

  return (
    <button
      type="button"
      ref={setNodeRef}
      {...attributes}
      {...dragListeners}
      data-basic-guide={
        itemId === PANEL_IDS.SESSION_LIST
          ? 'rail-session-list'
          : itemId === PANEL_IDS.BOTS
            ? 'rail-bots'
            : itemId === PANEL_IDS.FILE_TREE
              ? 'rail-file-tree'
              : itemId === PANEL_IDS.GIT
                ? 'rail-git'
                : undefined
      }
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn(
        'workspace-side-rail-button relative flex h-7 w-7 items-center justify-center',
        active && 'is-active',
        isDragging && 'is-placeholder'
      )}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      onClick={onSelect}
      onKeyDown={(event) => {
        dragKeyDown?.(event);
        if (!event.altKey) return;
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          onNudge(itemId, -1);
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          onNudge(itemId, 1);
        }
      }}
    >
      <Icon className="h-3.5 w-3.5" />
      {badgeCount > 0 ? (
        <span
          data-testid={`rail-badge-${itemId}`}
          aria-hidden="true"
          className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold leading-none text-primary-foreground tabular-nums"
        >
          {badgeCount}
        </span>
      ) : null}
      <span className="sr-only">{t('ideLayout.reorderHint')}</span>
    </button>
  );
}

function pointerFromDrag(event: DragMoveEvent | DragEndEvent): Point | null {
  const start = event.activatorEvent;
  if (!start || !('clientX' in start) || !('clientY' in start)) return null;
  const { clientX, clientY } = start as { clientX: unknown; clientY: unknown };
  if (typeof clientX !== 'number' || typeof clientY !== 'number') return null;
  return {
    x: clientX + event.delta.x,
    y: clientY + event.delta.y,
  };
}

function boxFromElement(element: HTMLElement | null): Box | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function ghostStyle(box: Box, zone: LeftPanelDropZone) {
  const ghost = ghostBoxForZone(box, zone);
  return {
    top: ghost.y - box.y,
    left: ghost.x - box.x,
    width: ghost.width,
    height: ghost.height,
  };
}

function ActivityRailMark({
  label,
  Icon,
  active,
}: {
  label: string;
  Icon: LucideIcon;
  active: boolean;
}) {
  return (
    <div
      className={cn(
        'workspace-side-rail-button is-dragging flex h-7 w-7 items-center justify-center',
        active && 'is-active'
      )}
      aria-hidden="true"
    >
      <Icon className="h-3.5 w-3.5" />
      <span className="sr-only">{label}</span>
    </div>
  );
}
