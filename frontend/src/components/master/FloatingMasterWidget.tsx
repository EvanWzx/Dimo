import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  History,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { MasterTalkSummary } from 'shared/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { backendListen } from '@/lib/backendTransport';
import { AGENT_EVENTS_CHANNEL } from '@/features/agents/events';
import {
  DEFAULT_MASTER_BOT_AVATAR,
  MemberBotAvatar,
  readMemberBotAvatars,
  type MemberBotAvatarConfig,
} from '@/features/collaboration/MemberBotAvatar';
import {
  collaborationCall,
  listenCollaborationSpaceChanged,
} from '@/features/collaboration/collaborationApi';
import { CollaborationSpaceLayout } from '@/features/collaboration/CollaborationSpacePage';
import { CollaborationSpaceProvider } from '@/features/collaboration/space/SpaceContext';
import type { SpaceInitialTarget } from '@/features/collaboration/space/types';
import { parseSpaceChangedEvent } from '@/features/collaboration/spaceModel';
import { loadSidebarPage } from '@/features/collaboration/threadApi';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import {
  DEFAULT_MASTER_TALK_ID,
  useFloatingMasterStore,
  type FloatingMasterContext,
  type FloatingMasterPanelSize,
  type FloatingMasterSurfaceContext,
  type FloatingOrbPosition,
} from '@/stores/useFloatingMasterStore';
import {
  FloatingPanelActionsBridge,
  type PanelOpenTransformResult,
} from './FloatingDetailPopupHost';
import './floatingCollabEmbed.css';

interface FloatingMasterWidgetProps {
  workspaceId: string | null;
  projectId: string | null;
  collaborationEnabled?: boolean;
}

interface SupervisorIdentity {
  memberId: string;
  nickname: string;
  conversationId?: string;
  directThreadId?: string;
  avatar: MemberBotAvatarConfig;
}

type MasterResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'se';

const ORB_SIZE = 48;
const VIEWPORT_MARGIN = 16;
const MIN_PANEL_WIDTH = 360;
const MIN_PANEL_HEIGHT = 360;
const DRAG_THRESHOLD_PX = 4;

function defaultOrbPosition(): FloatingOrbPosition {
  if (typeof window === 'undefined') {
    return { x: 1120, y: 620 };
  }
  return {
    x: Math.max(VIEWPORT_MARGIN, window.innerWidth - ORB_SIZE - 24),
    y: Math.max(VIEWPORT_MARGIN, window.innerHeight - ORB_SIZE - 52),
  };
}

function clampOrbPosition(pos: FloatingOrbPosition): FloatingOrbPosition {
  if (typeof window === 'undefined') return pos;
  const maxX = Math.max(
    VIEWPORT_MARGIN,
    window.innerWidth - ORB_SIZE - VIEWPORT_MARGIN
  );
  const maxY = Math.max(
    VIEWPORT_MARGIN,
    window.innerHeight - ORB_SIZE - VIEWPORT_MARGIN
  );
  return {
    x: Math.min(Math.max(pos.x, VIEWPORT_MARGIN), maxX),
    y: Math.min(Math.max(pos.y, VIEWPORT_MARGIN), maxY),
  };
}

function computePanelRect(
  orb: FloatingOrbPosition,
  desiredSize: FloatingMasterPanelSize
): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  if (typeof window === 'undefined') {
    return {
      left: Math.max(VIEWPORT_MARGIN, orb.x - desiredSize.width - 12),
      top: Math.max(VIEWPORT_MARGIN, orb.y - desiredSize.height + ORB_SIZE),
      width: desiredSize.width,
      height: desiredSize.height,
    };
  }
  const width = Math.min(
    Math.max(MIN_PANEL_WIDTH, desiredSize.width),
    window.innerWidth - VIEWPORT_MARGIN * 2
  );
  const height = Math.min(
    Math.max(MIN_PANEL_HEIGHT, desiredSize.height),
    window.innerHeight - VIEWPORT_MARGIN * 2 - 40
  );
  const preferLeft = orb.x - width - 12;
  const preferRight = orb.x + ORB_SIZE + 12;
  const left =
    preferLeft >= VIEWPORT_MARGIN
      ? preferLeft
      : Math.max(
          VIEWPORT_MARGIN,
          Math.min(preferRight, window.innerWidth - width - VIEWPORT_MARGIN)
        );
  const rawTop = orb.y + ORB_SIZE - height;
  const top = Math.min(
    Math.max(rawTop, VIEWPORT_MARGIN + 40),
    Math.max(VIEWPORT_MARGIN + 40, window.innerHeight - height - VIEWPORT_MARGIN)
  );
  return { left, top, width, height };
}

function buildContextPrompt(context: FloatingMasterContext): string {
  if (context.promptPrefill?.trim()) {
    return context.promptPrefill.trim();
  }
  const lines: string[] = [];
  if (context.kind === 'deliverable') {
    lines.push(`请帮我查证交付物「${context.title}」的产出依据与关键结论。`);
    if (context.artifactId) {
      lines.push(
        `请调用 ops_inspect_artifact_provenance(artifact_id="${context.artifactId}"${
          context.projectId ? `, project_id="${context.projectId}"` : ''
        }) 查看产出该交付物的 Desk 群聊记录与执行 Bot 轨迹后回答。`
      );
    }
  } else if (context.kind === 'desk') {
    lines.push(
      `请汇报「${context.stageName ?? context.title}」当前的工作进度、卡点与下一步建议。`
    );
  } else {
    lines.push(`关于「${context.title}」，请帮我汇总当前进展并给出建议。`);
  }
  if (context.artifactPath) {
    lines.push(`路径：${context.artifactPath}`);
  }
  return lines.join('\n');
}

export function buildSurfaceLocationPrefix(
  surface: FloatingMasterSurfaceContext,
  fallbackProjectId: string | null
): string {
  const tabLabel =
    surface.activeTab === 'offices'
      ? '办公室(Offices)'
      : surface.activeTab === 'kanban'
        ? '看板(Kanban)'
        : '工作区(Workspace)';
  const parts: string[] = [`视图=${tabLabel}`];
  const resolvedProjectId = surface.projectId ?? fallbackProjectId;
  if (surface.projectName || resolvedProjectId) {
    const label = surface.projectName
      ? resolvedProjectId
        ? `${surface.projectName} (project_id=${resolvedProjectId})`
        : surface.projectName
      : `project_id=${resolvedProjectId}`;
    parts.push(`项目=${label}`);
  }
  if (surface.stageName || surface.stageKey) {
    const deskLabel =
      surface.stageName && surface.stageKey
        ? `${surface.stageName} (stage_key=${surface.stageKey})`
        : (surface.stageName ?? surface.stageKey ?? '');
    if (deskLabel) parts.push(`工位=${deskLabel}`);
  }
  if (surface.workTitle || surface.workId) {
    const workLabel =
      surface.workTitle && surface.workId
        ? `${surface.workTitle} (work_id=${surface.workId})`
        : (surface.workTitle ?? surface.workId ?? '');
    if (workLabel) parts.push(`Work=${workLabel}`);
  }
  return `[当前位置上下文: ${parts.join(' | ')}]`;
}

/**
 * Global draggable floating `Master` robot orb + resizable/maximizable
 * multi-session chat panel. Mounted once at root in `IDELayout` so `Master`
 * is reachable across `Workspace`, `Offices`, and `Kanban`, tracks live
 * surface location context, shows unread completed replies on the orb, and
 * routes Bot Settings into floating popups when outside `Workspace`.
 */
export function FloatingMasterWidget({
  workspaceId,
  projectId,
}: FloatingMasterWidgetProps) {
  const { t } = useTranslation('panels');
  const open = useFloatingMasterStore((s) => s.open);
  const maximized = useFloatingMasterStore((s) => s.maximized);
  const storedPosition = useFloatingMasterStore((s) => s.position);
  const panelSize = useFloatingMasterStore((s) => s.panelSize);
  const injectedContext = useFloatingMasterStore((s) => s.injectedContext);
  const activeTalkId = useFloatingMasterStore((s) => s.activeTalkId);
  const unreadTalkIds = useFloatingMasterStore((s) => s.unreadTalkIds);
  const surfaceContext = useFloatingMasterStore((s) => s.surfaceContext);
  const includeLocationContext = useFloatingMasterStore(
    (s) => s.includeLocationContext
  );
  const setOpen = useFloatingMasterStore((s) => s.setOpen);
  const toggle = useFloatingMasterStore((s) => s.toggle);
  const toggleMaximized = useFloatingMasterStore((s) => s.toggleMaximized);
  const setPosition = useFloatingMasterStore((s) => s.setPosition);
  const setPanelSize = useFloatingMasterStore((s) => s.setPanelSize);
  const clearContext = useFloatingMasterStore((s) => s.clearContext);
  const setActiveTalk = useFloatingMasterStore((s) => s.setActiveTalk);
  const markTalkUnread = useFloatingMasterStore((s) => s.markTalkUnread);
  const markTalkRead = useFloatingMasterStore((s) => s.markTalkRead);
  const setIncludeLocationContext = useFloatingMasterStore(
    (s) => s.setIncludeLocationContext
  );

  const [orbPosition, setOrbPosition] = useState<FloatingOrbPosition>(() =>
    clampOrbPosition(storedPosition ?? defaultOrbPosition())
  );
  const [supervisor, setSupervisor] = useState<SupervisorIdentity | null>(null);
  const supervisorWorkspaceRef = useRef<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Multi-session Master talks state
  const [talks, setTalks] = useState<MasterTalkSummary[]>([]);
  const [talksLoading, setTalksLoading] = useState(false);
  const [creatingTalk, setCreatingTalk] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [renamingTalkId, setRenamingTalkId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [resizing, setResizing] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const resizeRef = useRef<{
    pointerId: number;
    edge: MasterResizeEdge;
    startX: number;
    startY: number;
    originW: number;
    originH: number;
  } | null>(null);

  const lastSeqBySpaceRef = useRef<Record<string, number>>({});
  const openRef = useRef(open);
  openRef.current = open;
  const activeTalkIdRef = useRef(activeTalkId);
  activeTalkIdRef.current = activeTalkId;

  useEffect(() => {
    if (storedPosition) {
      setOrbPosition(clampOrbPosition(storedPosition));
    }
  }, [storedPosition]);

  useEffect(() => {
    const handleResize = () => {
      setOrbPosition((prev) => clampOrbPosition(prev));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Load live Master (supervisor) identity & custom avatar whenever workspaceId
  // changes or the user opens the floating panel before Master finished seeding.
  useEffect(() => {
    if (!workspaceId) {
      supervisorWorkspaceRef.current = null;
      setSupervisor(null);
      return;
    }
    if (!open && supervisorWorkspaceRef.current === workspaceId) {
      return;
    }
    let active = true;
    void loadSidebarPage(collaborationCall, workspaceId)
      .then((page) => {
        if (!active) return;
        const items = page.items ?? [];
        const match =
          (page.supervisorMemberId
            ? items.find(
                (item) =>
                  item.kind === 'direct' &&
                  (item.member?.member_id === page.supervisorMemberId ||
                    item.member?.identity_member_id === page.supervisorMemberId)
              )
            : undefined) ??
          items.find(
            (item) => item.kind === 'direct' && item.member?.is_supervisor
          );
        const memberId =
          match?.member?.member_id ??
          match?.member?.identity_member_id ??
          page.supervisorMemberId ??
          null;
        if (!memberId) {
          supervisorWorkspaceRef.current = null;
          setSupervisor(null);
          return;
        }
        const nickname = match?.member?.name?.trim() || 'Master';
        const conversationId = match?.member?.conversation_id ?? undefined;
        const storedAvatars = readMemberBotAvatars();
        const storedCustom =
          storedAvatars[memberId] ??
          storedAvatars[nickname] ??
          (conversationId ? storedAvatars[conversationId] : undefined);
        supervisorWorkspaceRef.current = workspaceId;
        setSupervisor({
          memberId,
          nickname,
          conversationId,
          directThreadId: match?.thread_id ?? `direct:${memberId}`,
          avatar: storedCustom ?? DEFAULT_MASTER_BOT_AVATAR,
        });
      })
      .catch(() => {
        if (active) {
          supervisorWorkspaceRef.current = null;
          setSupervisor(null);
        }
      });
    return () => {
      active = false;
    };
  }, [workspaceId, open]);

  // Load multi-session Master talks for the current workspace.
  const refreshTalks = useCallback(async () => {
    if (!workspaceId) {
      setTalks([]);
      return;
    }
    setTalksLoading(true);
    try {
      const list = await operationsDeskApi.listMasterTalks(workspaceId, true);
      setTalks(list);
    } catch {
      // Keep previous list on transient transport errors.
    } finally {
      setTalksLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) {
      setTalks([]);
      return;
    }
    void refreshTalks();
  }, [workspaceId, refreshTalks]);

  // Reset activeTalkId back to default if the active talk was deleted or archived.
  const activeTalk = useMemo(
    () =>
      activeTalkId === DEFAULT_MASTER_TALK_ID
        ? null
        : (talks.find((talk) => talk.id === activeTalkId && !talk.archived_at) ??
          null),
    [activeTalkId, talks]
  );

  useEffect(() => {
    if (
      activeTalkId !== DEFAULT_MASTER_TALK_ID &&
      talks.length > 0 &&
      !activeTalk
    ) {
      setActiveTalk(DEFAULT_MASTER_TALK_ID);
    }
  }, [activeTalk, activeTalkId, setActiveTalk, talks.length]);

  // Mark active talk as read whenever the panel is open and viewing it.
  useEffect(() => {
    if (open) {
      markTalkRead(activeTalkId);
    }
  }, [open, activeTalkId, markTalkRead]);

  // Track completed replies across all Master sessions (default direct + extra
  // Master talks) and increment the top-right unread badge on the orb whenever
  // Master completes a reply while collapsed or in a background session.
  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    let unlistenSpace: (() => void) | null = null;
    let unlistenAgent: (() => void) | null = null;

    const spaceToTalkId = new Map<string, string>();
    const defaultSpaceId =
      supervisor?.directThreadId ??
      (supervisor?.memberId ? `direct:${supervisor.memberId}` : null);
    if (defaultSpaceId) {
      spaceToTalkId.set(defaultSpaceId, DEFAULT_MASTER_TALK_ID);
    }
    for (const talk of talks) {
      if (!talk.archived_at && talk.space_id) {
        spaceToTalkId.set(talk.space_id, talk.id);
      }
    }

    void listenCollaborationSpaceChanged((payload) => {
      if (cancelled) return;
      const event = parseSpaceChangedEvent(payload);
      if (!event || event.workspaceId !== workspaceId) return;
      const talkId = spaceToTalkId.get(event.spaceId);
      if (!talkId) return;

      const isCurrentlyVisible =
        openRef.current && activeTalkIdRef.current === talkId;
      if (isCurrentlyVisible) {
        if (typeof event.seq === 'number') {
          lastSeqBySpaceRef.current[event.spaceId] = Math.max(
            lastSeqBySpaceRef.current[event.spaceId] ?? 0,
            event.seq
          );
        }
        return;
      }

      const kind = (event.kind ?? '').toLowerCase();
      if (
        kind === 'turn_completed' ||
        kind === 'reply_completed' ||
        kind === 'assistant_reply'
      ) {
        markTalkUnread(talkId);
        return;
      }

      if (typeof event.seq === 'number') {
        const prevSeq = lastSeqBySpaceRef.current[event.spaceId] ?? 0;
        if (event.seq <= prevSeq) return;
        lastSeqBySpaceRef.current[event.spaceId] = event.seq;
        void collaborationCall<{
          messages?: Array<{
            seq?: number;
            streaming?: boolean;
            envelope?: {
              sender?: string;
              kind?: string;
              streaming?: boolean;
            } | null;
          }>;
        }>('collaboration', 'space.listMessages', {
          spaceId: event.spaceId,
          limit: 1,
        })
          .then((res) => {
            if (cancelled) return;
            const latest = res?.messages?.[res.messages.length - 1];
            const sender = (latest?.envelope?.sender ?? '').trim();
            const envelopeKind = (latest?.envelope?.kind ?? '').toLowerCase();
            const streaming =
              Boolean(latest?.streaming) || Boolean(latest?.envelope?.streaming);
            if (
              !streaming &&
              sender &&
              sender !== 'Person' &&
              sender.toLowerCase() !== 'system' &&
              envelopeKind !== 'system'
            ) {
              markTalkUnread(talkId);
            }
          })
          .catch(() => {});
      }
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenSpace = stop;
    });

    if (supervisor?.conversationId) {
      const masterConversationId = supervisor.conversationId;
      void backendListen<{
        session_id?: string;
        event?: { kind?: string };
      }>(AGENT_EVENTS_CHANNEL, (payload) => {
        if (cancelled) return;
        if (
          payload?.session_id === masterConversationId &&
          payload?.event?.kind === 'turn_completed'
        ) {
          const isViewingDefault =
            openRef.current &&
            activeTalkIdRef.current === DEFAULT_MASTER_TALK_ID;
          if (!isViewingDefault) {
            markTalkUnread(DEFAULT_MASTER_TALK_ID);
          }
        }
      }).then((stop) => {
        if (cancelled) stop();
        else unlistenAgent = stop;
      });
    }

    return () => {
      cancelled = true;
      unlistenSpace?.();
      unlistenAgent?.();
    };
  }, [
    workspaceId,
    supervisor?.directThreadId,
    supervisor?.memberId,
    supervisor?.conversationId,
    talks,
    markTalkUnread,
  ]);

  const handleOrbPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: orbPosition.x,
        originY: orbPosition.y,
        moved: false,
      };
    },
    [orbPosition.x, orbPosition.y]
  );

  const handleOrbPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
        drag.moved = true;
      }
      if (drag.moved) {
        setOrbPosition(
          clampOrbPosition({
            x: drag.originX + dx,
            y: drag.originY + dy,
          })
        );
      }
    },
    []
  );

  const handleOrbPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      if (drag.moved) {
        const finalPos = clampOrbPosition({
          x: drag.originX + (event.clientX - drag.startX),
          y: drag.originY + (event.clientY - drag.startY),
        });
        setOrbPosition(finalPos);
        setPosition(finalPos);
      } else {
        toggle();
      }
    },
    [setPosition, toggle]
  );

  const startPanelResize = useCallback(
    (edge: MasterResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || maximized) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setResizing(true);
      resizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        originW: panelSize.width,
        originH: panelSize.height,
      };
    },
    [maximized, panelSize.height, panelSize.width]
  );

  const handlePanelResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      let width = state.originW;
      let height = state.originH;

      if (state.edge === 'w' || state.edge === 'nw') {
        width = Math.max(MIN_PANEL_WIDTH, state.originW - dx);
      }
      if (state.edge === 'e' || state.edge === 'se') {
        width = Math.max(MIN_PANEL_WIDTH, state.originW + dx);
      }
      if (state.edge === 'n' || state.edge === 'nw') {
        height = Math.max(MIN_PANEL_HEIGHT, state.originH - dy);
      }
      if (state.edge === 's' || state.edge === 'se') {
        height = Math.max(MIN_PANEL_HEIGHT, state.originH + dy);
      }
      setPanelSize({ width, height });
    },
    [setPanelSize]
  );

  const handlePanelResizeUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      resizeRef.current = null;
      setResizing(false);
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    },
    []
  );

  // Multi-session CRUD handlers
  const handleCreateTalk = useCallback(async () => {
    if (!workspaceId || creatingTalk) return;
    setCreatingTalk(true);
    try {
      const created = await operationsDeskApi.createMasterTalk({
        workspaceId,
        projectId: surfaceContext.projectId ?? projectId,
      });
      setTalks((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setActiveTalk(created.id);
      setHistoryOpen(false);
    } catch {
      // Ignore error; user stays on current talk.
    } finally {
      setCreatingTalk(false);
    }
  }, [workspaceId, creatingTalk, surfaceContext.projectId, projectId, setActiveTalk]);

  const handleStartRename = useCallback((talk: MasterTalkSummary) => {
    setRenamingTalkId(talk.id);
    setRenameDraft(talk.title);
  }, []);

  const handleCommitRename = useCallback(
    async (talkId: string) => {
      const trimmed = renameDraft.trim();
      setRenamingTalkId(null);
      if (!trimmed) return;
      try {
        const updated = await operationsDeskApi.renameMasterTalk(talkId, trimmed);
        setTalks((prev) =>
          prev.map((item) => (item.id === talkId ? updated : item))
        );
      } catch {
        // Ignore rename failure.
      }
    },
    [renameDraft]
  );

  const handleArchiveTalk = useCallback(
    async (talkId: string, archived: boolean) => {
      try {
        const updated = await operationsDeskApi.archiveMasterTalk(
          talkId,
          archived
        );
        setTalks((prev) =>
          prev.map((item) => (item.id === talkId ? updated : item))
        );
        if (archived && activeTalkId === talkId) {
          setActiveTalk(DEFAULT_MASTER_TALK_ID);
        }
        if (!archived) {
          setActiveTalk(talkId);
        }
      } catch {
        // Ignore archive failure.
      }
    },
    [activeTalkId, setActiveTalk]
  );

  const handleDeleteTalk = useCallback(
    async (talkId: string) => {
      try {
        await operationsDeskApi.deleteMasterTalk(talkId);
        setTalks((prev) => prev.filter((item) => item.id !== talkId));
        markTalkRead(talkId);
        if (activeTalkId === talkId) {
          setActiveTalk(DEFAULT_MASTER_TALK_ID);
        }
      } catch {
        // Ignore delete failure.
      }
    },
    [activeTalkId, markTalkRead, setActiveTalk]
  );

  const masterAvatar = supervisor?.avatar ?? DEFAULT_MASTER_BOT_AVATAR;
  const masterName = supervisor?.nickname ?? 'Master';

  const masterTarget = useMemo<SpaceInitialTarget | null>(() => {
    if (activeTalk) {
      return {
        targetType: 'group',
        spaceId: activeTalk.space_id,
        spaceName: activeTalk.title,
      };
    }
    if (!supervisor?.memberId) return null;
    return {
      targetType: 'direct',
      memberId: supervisor.memberId,
      memberNickname: supervisor.nickname,
      threadId: supervisor.directThreadId,
      conversationId: supervisor.conversationId,
    };
  }, [activeTalk, supervisor]);

  // Ensure clicking Master's top-left Settings icon in an extra Master Talk
  // still opens Master's Bot Settings (assistant variant) cleanly.
  const transformMasterPanelOpen = useCallback(
    (
      panelId: string,
      title: string,
      params?: Record<string, unknown>
    ): PanelOpenTransformResult => {
      const isExtraTalkCollection =
        Boolean(activeTalk) &&
        params?.__component === 'space-collection' &&
        params?.spaceId === activeTalk?.space_id &&
        Boolean(supervisor?.memberId);
      if (isExtraTalkCollection && supervisor) {
        return {
          panelId: `space-collection:${supervisor.directThreadId ?? `direct:${supervisor.memberId}`}`,
          title: `${masterName} · ${t('floatingMaster.botSettings')}`,
          params: {
            ...params,
            variant: 'assistant',
            spaceId: supervisor.directThreadId ?? `direct:${supervisor.memberId}`,
            spaceName: masterName,
            memberId: supervisor.memberId,
            conversationId: supervisor.conversationId ?? '',
            memberAvatar: masterAvatar,
            spaceAvatars: [masterAvatar],
            __component: 'space-collection',
          },
        };
      }
      return { panelId, title, params };
    },
    [activeTalk, masterAvatar, masterName, supervisor, t]
  );

  const contextPrompt = useMemo(
    () => (injectedContext ? buildContextPrompt(injectedContext) : ''),
    [injectedContext]
  );

  const locationContextPrefix = useMemo(
    () =>
      includeLocationContext
        ? buildSurfaceLocationPrefix(surfaceContext, projectId)
        : null,
    [includeLocationContext, projectId, surfaceContext]
  );

  const locationDisplayText = useMemo(() => {
    const tabName =
      surfaceContext.activeTab === 'offices'
        ? t('floatingMaster.surface.offices')
        : surfaceContext.activeTab === 'kanban'
          ? t('floatingMaster.surface.kanban')
          : t('floatingMaster.surface.workspace');
    const segments = [tabName];
    if (surfaceContext.projectName) {
      segments.push(surfaceContext.projectName);
    }
    if (surfaceContext.stageName) {
      segments.push(surfaceContext.stageName);
    }
    if (surfaceContext.workTitle) {
      segments.push(surfaceContext.workTitle);
    }
    return segments.join(' · ');
  }, [surfaceContext, t]);

  const handleCopyPrompt = useCallback(async () => {
    if (!contextPrompt) return;
    try {
      await navigator.clipboard?.writeText(contextPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // Ignore clipboard failures in headless environments.
    }
  }, [contextPrompt]);

  const activeTalks = useMemo(
    () => talks.filter((talk) => !talk.archived_at),
    [talks]
  );
  const archivedTalks = useMemo(
    () => talks.filter((talk) => Boolean(talk.archived_at)),
    [talks]
  );

  const unreadCount = unreadTalkIds.length;
  const panelRect = computePanelRect(orbPosition, panelSize);
  const panelStyle = maximized
    ? {
        left: `${VIEWPORT_MARGIN}px`,
        top: '48px',
        width: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
        height: 'calc(100vh - 80px)',
      }
    : {
        left: `${panelRect.left}px`,
        top: `${panelRect.top}px`,
        width: `${panelRect.width}px`,
        height: `${panelRect.height}px`,
      };

  const defaultRecipients = useMemo(
    () => (activeTalk && supervisor?.nickname ? [supervisor.nickname] : undefined),
    [activeTalk, supervisor?.nickname]
  );

  return (
    <div
      data-testid="floating-master-root"
      className="pointer-events-none fixed inset-0 z-50"
    >
      {open ? (
        <section
          role="dialog"
          aria-label={t('floatingMaster.dialogAria', { name: masterName })}
          data-testid="floating-master-panel"
          data-maximized={maximized ? 'true' : 'false'}
          style={panelStyle}
          className={cn(
            'pointer-events-auto fixed flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl',
            resizing && 'select-none'
          )}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <MemberBotAvatar
                config={masterAvatar}
                animated={false}
                className="h-6 w-6 shrink-0"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">
                  {masterName}
                </p>
                <p className="truncate text-2xs text-muted-foreground">
                  {activeTalk
                    ? activeTalk.title
                    : t('floatingMaster.defaultTalkTitle')}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                disabled={!workspaceId || creatingTalk}
                data-testid="floating-master-new-talk"
                aria-label={t('floatingMaster.sessions.newTalk')}
                title={t('floatingMaster.sessions.newTalk')}
                onClick={() => void handleCreateTalk()}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant={historyOpen ? 'secondary' : 'ghost'}
                size="icon"
                className="relative h-7 w-7"
                data-testid="floating-master-history-toggle"
                aria-label={t('floatingMaster.sessions.history')}
                title={t('floatingMaster.sessions.history')}
                onClick={() => setHistoryOpen((prev) => !prev)}
              >
                <History className="h-3.5 w-3.5" />
                {unreadCount > 0 ? (
                  <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />
                ) : null}
              </Button>
              {activeTalk ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  data-testid="floating-master-close-talk"
                  aria-label={t('floatingMaster.sessions.closeTalk')}
                  title={t('floatingMaster.sessions.closeTalk')}
                  onClick={() => setActiveTalk(DEFAULT_MASTER_TALK_ID)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                data-testid="floating-master-maximize"
                aria-label={
                  maximized
                    ? t('offices.windows.restoreSize')
                    : t('offices.windows.maximize')
                }
                title={
                  maximized
                    ? t('offices.windows.restoreSize')
                    : t('offices.windows.maximize')
                }
                onClick={toggleMaximized}
              >
                {maximized ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                data-testid="floating-master-collapse"
                aria-label={t('floatingMaster.collapse')}
                title={t('floatingMaster.collapse')}
                onClick={() => setOpen(false)}
              >
                <Minus className="h-3.5 w-3.5" />
              </Button>
            </div>
          </header>

          {/* Omni-location awareness indicator bar */}
          <div
            data-testid="floating-master-location-bar"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3 py-1 text-2xs"
          >
            <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <Compass className="h-3 w-3 shrink-0 text-primary" />
              <span className="shrink-0 font-medium text-foreground/80">
                {t('floatingMaster.locationLabel')}
              </span>
              <span
                data-testid="floating-master-location-value"
                className="truncate text-foreground"
                title={locationDisplayText}
              >
                {locationDisplayText}
              </span>
            </div>
            <button
              type="button"
              data-testid="floating-master-location-toggle"
              aria-pressed={includeLocationContext}
              onClick={() => setIncludeLocationContext(!includeLocationContext)}
              className={cn(
                'shrink-0 rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors',
                includeLocationContext
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              )}
              title={t('floatingMaster.locationToggleHint')}
            >
              {includeLocationContext
                ? t('floatingMaster.locationSynced')
                : t('floatingMaster.locationOff')}
            </button>
          </div>

          {/* Multi-session history drawer */}
          {historyOpen ? (
            <div
              data-testid="floating-master-history-drawer"
              className="max-h-56 shrink-0 overflow-y-auto border-b border-border bg-muted/30 px-2.5 py-2"
            >
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('floatingMaster.sessions.listTitle')}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 gap-1 px-2 text-2xs"
                  disabled={!workspaceId || creatingTalk}
                  onClick={() => void handleCreateTalk()}
                >
                  <MessageSquarePlus className="h-3 w-3" />
                  {t('floatingMaster.sessions.newTalk')}
                </Button>
              </div>

              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  data-testid="floating-master-talk-default"
                  onClick={() => {
                    setActiveTalk(DEFAULT_MASTER_TALK_ID);
                    setHistoryOpen(false);
                  }}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    activeTalkId === DEFAULT_MASTER_TALK_ID
                      ? 'bg-primary/10 font-medium text-foreground'
                      : 'text-foreground hover:bg-muted'
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    {unreadTalkIds.includes(DEFAULT_MASTER_TALK_ID) ? (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                    ) : null}
                    <span className="truncate">
                      {t('floatingMaster.defaultTalkTitle')}
                    </span>
                  </span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                    {t('floatingMaster.sessions.pinned')}
                  </span>
                </button>

                {talksLoading && activeTalks.length === 0 ? (
                  <p className="px-2 py-1 text-2xs text-muted-foreground">
                    {t('floatingMaster.sessions.loading')}
                  </p>
                ) : null}

                {activeTalks.map((talk) => {
                  const isActive = activeTalkId === talk.id;
                  const isUnread = unreadTalkIds.includes(talk.id);
                  const isRenaming = renamingTalkId === talk.id;
                  return (
                    <div
                      key={talk.id}
                      data-testid={`floating-master-talk-${talk.id}`}
                      className={cn(
                        'group flex items-center justify-between gap-1 rounded-md px-2 py-1 text-xs transition-colors',
                        isActive
                          ? 'bg-primary/10 font-medium text-foreground'
                          : 'text-foreground hover:bg-muted'
                      )}
                    >
                      {isRenaming ? (
                        <form
                          className="flex min-w-0 flex-1 items-center gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleCommitRename(talk.id);
                          }}
                        >
                          <Input
                            data-testid={`floating-master-rename-input-${talk.id}`}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            className="h-6 flex-1 px-1.5 text-xs"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                setRenamingTalkId(null);
                              }
                            }}
                          />
                          <Button
                            type="submit"
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6"
                            data-testid={`floating-master-rename-save-${talk.id}`}
                            aria-label={t('floatingMaster.sessions.saveRename')}
                          >
                            <Check className="h-3 w-3" />
                          </Button>
                        </form>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTalk(talk.id);
                              setHistoryOpen(false);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-1.5 truncate py-0.5 text-left"
                          >
                            {isUnread ? (
                              <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                            ) : null}
                            <span className="truncate">{talk.title}</span>
                          </button>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              data-testid={`floating-master-rename-${talk.id}`}
                              aria-label={t('floatingMaster.sessions.rename')}
                              title={t('floatingMaster.sessions.rename')}
                              onClick={() => handleStartRename(talk)}
                            >
                              <Pencil className="h-3 w-3" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              data-testid={`floating-master-archive-${talk.id}`}
                              aria-label={t('floatingMaster.sessions.archive')}
                              title={t('floatingMaster.sessions.archive')}
                              onClick={() => void handleArchiveTalk(talk.id, true)}
                            >
                              <Archive className="h-3 w-3" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-destructive hover:text-destructive"
                              data-testid={`floating-master-delete-${talk.id}`}
                              aria-label={t('floatingMaster.sessions.delete')}
                              title={t('floatingMaster.sessions.delete')}
                              onClick={() => void handleDeleteTalk(talk.id)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}

                {archivedTalks.length > 0 ? (
                  <div className="mt-1 border-t border-border/60 pt-1">
                    <button
                      type="button"
                      data-testid="floating-master-archived-toggle"
                      onClick={() => setArchivedExpanded((prev) => !prev)}
                      className="flex w-full items-center gap-1 px-1 py-1 text-2xs font-medium text-muted-foreground hover:text-foreground"
                    >
                      {archivedExpanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                      <span>
                        {t('floatingMaster.sessions.archivedSection', {
                          count: archivedTalks.length,
                        })}
                      </span>
                    </button>
                    {archivedExpanded ? (
                      <div className="mt-0.5 flex flex-col gap-0.5">
                        {archivedTalks.map((talk) => (
                          <div
                            key={talk.id}
                            data-testid={`floating-master-archived-talk-${talk.id}`}
                            className="flex items-center justify-between gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground"
                          >
                            <span className="min-w-0 flex-1 truncate">
                              {talk.title}
                            </span>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                data-testid={`floating-master-restore-${talk.id}`}
                                aria-label={t('floatingMaster.sessions.restore')}
                                title={t('floatingMaster.sessions.restore')}
                                onClick={() =>
                                  void handleArchiveTalk(talk.id, false)
                                }
                              >
                                <ArchiveRestore className="h-3 w-3" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 text-destructive hover:text-destructive"
                                data-testid={`floating-master-delete-${talk.id}`}
                                aria-label={t('floatingMaster.sessions.delete')}
                                title={t('floatingMaster.sessions.delete')}
                                onClick={() => void handleDeleteTalk(talk.id)}
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {injectedContext ? (
            <div
              data-testid="floating-master-context-banner"
              className="shrink-0 border-b border-border bg-accent/40 px-3 py-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
                    <Sparkles className="h-3 w-3 shrink-0 text-primary" />
                    <span className="truncate">
                      {t(`floatingMaster.contextKind.${injectedContext.kind}`)}：
                      {injectedContext.title}
                    </span>
                  </div>
                  {injectedContext.artifactId ? (
                    <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                      artifact_id: {injectedContext.artifactId}
                    </p>
                  ) : null}
                  {contextPrompt ? (
                    <p className="mt-1 line-clamp-2 text-2xs text-muted-foreground">
                      {contextPrompt}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 gap-1 px-2 text-2xs"
                    data-testid="floating-master-copy-prompt"
                    onClick={() => void handleCopyPrompt()}
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="h-3 w-3 text-success" />
                        {t('floatingMaster.copied')}
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        {t('floatingMaster.copyPrompt')}
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    data-testid="floating-master-clear-context"
                    aria-label={t('floatingMaster.clearContext')}
                    onClick={clearContext}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {workspaceId && masterTarget ? (
              <FloatingPanelActionsBridge
                active={surfaceContext.activeTab !== 'workspace'}
                transformPanelOpen={transformMasterPanelOpen}
              >
                <div className="floating-collab-embed flex min-h-0 flex-1 flex-col">
                  <CollaborationSpaceProvider
                    key={`${workspaceId}:${activeTalk ? activeTalk.space_id : (supervisor?.memberId ?? 'default')}`}
                    workspaceId={workspaceId}
                    initialTarget={masterTarget}
                    messageContextPrefix={locationContextPrefix}
                    defaultRecipients={defaultRecipients}
                  >
                    <CollaborationSpaceLayout hideSpacesPane />
                  </CollaborationSpaceProvider>
                </div>
              </FloatingPanelActionsBridge>
            ) : (
              <div
                data-testid="floating-master-fallback"
                className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
              >
                <MemberBotAvatar
                  config={masterAvatar}
                  animated={false}
                  className="h-12 w-12"
                />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    {t('floatingMaster.unavailableTitle', { name: masterName })}
                  </p>
                  <p className="max-w-xs text-xs text-muted-foreground">
                    {projectId
                      ? t('floatingMaster.unavailableHint')
                      : t('floatingMaster.selectProjectHint')}
                  </p>
                </div>
              </div>
            )}
          </div>

          {!maximized ? (
            <>
              <div
                data-testid="floating-master-resize-w"
                onPointerDown={startPanelResize('w')}
                onPointerMove={handlePanelResizeMove}
                onPointerUp={handlePanelResizeUp}
                className="absolute left-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
              />
              <div
                data-testid="floating-master-resize-e"
                onPointerDown={startPanelResize('e')}
                onPointerMove={handlePanelResizeMove}
                onPointerUp={handlePanelResizeUp}
                className="absolute right-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
              />
              <div
                data-testid="floating-master-resize-n"
                onPointerDown={startPanelResize('n')}
                onPointerMove={handlePanelResizeMove}
                onPointerUp={handlePanelResizeUp}
                className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize"
              />
              <div
                data-testid="floating-master-resize-s"
                onPointerDown={startPanelResize('s')}
                onPointerMove={handlePanelResizeMove}
                onPointerUp={handlePanelResizeUp}
                className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize"
              />
              <div
                data-testid="floating-master-resize-nw"
                onPointerDown={startPanelResize('nw')}
                onPointerMove={handlePanelResizeMove}
                onPointerUp={handlePanelResizeUp}
                className="absolute left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize"
                title={t('offices.windows.resize')}
              />
              <div
                data-testid="floating-master-resize-se"
                onPointerDown={startPanelResize('se')}
                onPointerMove={handlePanelResizeMove}
                onPointerUp={handlePanelResizeUp}
                className="absolute right-0 bottom-0 h-3.5 w-3.5 cursor-nwse-resize"
                title={t('offices.windows.resize')}
              />
            </>
          ) : null}
        </section>
      ) : null}

      <button
        type="button"
        data-testid="floating-master-orb"
        aria-label={t('floatingMaster.orbAria', { name: masterName })}
        aria-expanded={open}
        title={t('floatingMaster.orbTitle', { name: masterName })}
        onPointerDown={handleOrbPointerDown}
        onPointerMove={handleOrbPointerMove}
        onPointerUp={handleOrbPointerUp}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        }}
        style={{
          left: `${orbPosition.x}px`,
          top: `${orbPosition.y}px`,
          width: `${ORB_SIZE}px`,
          height: `${ORB_SIZE}px`,
        }}
        className={cn(
          'pointer-events-auto fixed flex cursor-grab items-center justify-center rounded-full border border-border bg-background shadow-lg ring-2 ring-primary/25 transition-shadow hover:shadow-xl hover:ring-primary/50 active:cursor-grabbing',
          open && 'ring-primary'
        )}
      >
        <MemberBotAvatar
          config={masterAvatar}
          animated={false}
          className="h-9 w-9 pointer-events-none"
        />
        {unreadCount > 0 ? (
          <span
            data-testid="floating-master-unread-badge"
            aria-label={t('floatingMaster.unreadBadgeAria', {
              count: unreadCount,
            })}
            className="pointer-events-none absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold leading-none text-destructive-foreground shadow-sm ring-2 ring-background tabular-nums"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        ) : null}
      </button>
    </div>
  );
}
