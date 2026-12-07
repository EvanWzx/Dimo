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
  Check,
  Compass,
  Copy,
  History,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  Sparkles,
  X,
} from 'lucide-react';
import type { MasterTalkSummary } from 'shared/types';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { FloatingWindowFrame } from '@/components/shared/FloatingWindowFrame';
import { cn } from '@/lib/utils';
import { getErrorMessage } from '@/lib/modals';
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
import {
  loadSidebarPage,
  markThreadRead,
} from '@/features/collaboration/threadApi';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import {
  DEFAULT_MASTER_TALK_ID,
  useFloatingMasterStore,
  type FloatingOrbPosition,
} from '@/stores/useFloatingMasterStore';
import {
  FloatingPanelActionsBridge,
  type PanelOpenTransformResult,
} from './FloatingDetailPopupHost';
import { MasterTalksHistoryDrawer } from './MasterTalksHistoryDrawer';
import {
  DRAG_THRESHOLD_PX,
  MIN_PANEL_HEIGHT,
  MIN_PANEL_WIDTH,
  ORB_SIZE,
  VIEWPORT_MARGIN,
  buildContextPrompt,
  buildSurfaceLocationContext,
  clampOrbPosition,
  computeDefaultPanelRect,
  defaultOrbPosition,
} from './floatingMasterUtils';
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
  defaultUnreadCount?: number;
  avatar: MemberBotAvatarConfig;
}

/**
 * Global draggable floating `Master` orb + resizable/maximizable multi-talk
 * chat panel. Reuses `FloatingWindowFrame` for frame chrome, tracks
 * per-workspace persisted unread replies, syncs live surface location without
 * polluting chat bubbles, and prefills context questions directly into composer.
 */
export function FloatingMasterWidget({
  workspaceId,
  projectId,
}: FloatingMasterWidgetProps) {
  const { t } = useTranslation('panels');
  const open = useFloatingMasterStore((s) => s.open);
  const maximized = useFloatingMasterStore((s) => s.maximized);
  const storedPosition = useFloatingMasterStore((s) => s.position);
  const panelPosition = useFloatingMasterStore((s) => s.panelPosition);
  const panelSize = useFloatingMasterStore((s) => s.panelSize);
  const injectedContext = useFloatingMasterStore((s) => s.injectedContext);
  const injectedContextNonce = useFloatingMasterStore(
    (s) => s.injectedContextNonce
  );
  const activeTalkId = useFloatingMasterStore((s) => s.activeTalkId);
  const unreadTalkIdsByWorkspace = useFloatingMasterStore(
    (s) => s.unreadTalkIdsByWorkspace
  );
  const surfaceContext = useFloatingMasterStore((s) => s.surfaceContext);
  const includeLocationContext = useFloatingMasterStore(
    (s) => s.includeLocationContext
  );
  const setOpen = useFloatingMasterStore((s) => s.setOpen);
  const toggle = useFloatingMasterStore((s) => s.toggle);
  const toggleMaximized = useFloatingMasterStore((s) => s.toggleMaximized);
  const setPosition = useFloatingMasterStore((s) => s.setPosition);
  const setPanelPosition = useFloatingMasterStore((s) => s.setPanelPosition);
  const setPanelSize = useFloatingMasterStore((s) => s.setPanelSize);
  const setActiveWorkspaceId = useFloatingMasterStore(
    (s) => s.setActiveWorkspaceId
  );
  const clearContext = useFloatingMasterStore((s) => s.clearContext);
  const setActiveTalk = useFloatingMasterStore((s) => s.setActiveTalk);
  const markTalkUnread = useFloatingMasterStore((s) => s.markTalkUnread);
  const markTalkRead = useFloatingMasterStore((s) => s.markTalkRead);
  const syncWorkspaceUnreadTalks = useFloatingMasterStore(
    (s) => s.syncWorkspaceUnreadTalks
  );
  const setIncludeLocationContext = useFloatingMasterStore(
    (s) => s.setIncludeLocationContext
  );

  const [orbPosition, setOrbPosition] = useState<FloatingOrbPosition>(() =>
    clampOrbPosition(storedPosition ?? defaultOrbPosition())
  );
  const [supervisor, setSupervisor] = useState<SupervisorIdentity | null>(null);
  const [talks, setTalks] = useState<MasterTalkSummary[]>([]);
  const [talksLoading, setTalksLoading] = useState(false);
  const [creatingTalk, setCreatingTalk] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const lastSeqBySpaceRef = useRef<Record<string, number>>({});
  const openRef = useRef(open);
  openRef.current = open;
  const activeTalkIdRef = useRef(activeTalkId);
  activeTalkIdRef.current = activeTalkId;

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId, setActiveWorkspaceId]);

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

  // Load Master identity + persisted unread counts for the active workspace once per workspace change.
  const refreshMasterMetadata = useCallback(
    async (wsId: string) => {
      const [sidebarRes, talksRes] = await Promise.allSettled([
        loadSidebarPage(collaborationCall, wsId),
        operationsDeskApi.listMasterTalks(wsId, true),
      ]);

      let nextSupervisor: SupervisorIdentity | null = null;
      let defaultUnread = false;

      if (sidebarRes.status === 'fulfilled') {
        const page = sidebarRes.value;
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
        if (memberId) {
          const nickname = match?.member?.name?.trim() || 'Master';
          const conversationId = match?.member?.conversation_id ?? undefined;
          const storedAvatars = readMemberBotAvatars();
          const storedCustom =
            storedAvatars[memberId] ??
            storedAvatars[nickname] ??
            (conversationId ? storedAvatars[conversationId] : undefined);
          const unreadCount = Number(match?.unread_count ?? 0);
          defaultUnread = unreadCount > 0;
          nextSupervisor = {
            memberId,
            nickname,
            conversationId,
            directThreadId: match?.thread_id ?? `direct:${memberId}`,
            defaultUnreadCount: unreadCount,
            avatar: storedCustom ?? DEFAULT_MASTER_BOT_AVATAR,
          };
        }
      }
      setSupervisor(nextSupervisor);

      const loadedTalks =
        talksRes.status === 'fulfilled' ? talksRes.value : [];
      if (talksRes.status === 'fulfilled') {
        setTalks(loadedTalks);
      }

      // Hydrate persisted workspace unread badge excluding the currently visible talk.
      const unreadIds: string[] = [];
      const currentVisible = openRef.current ? activeTalkIdRef.current : null;
      if (defaultUnread && currentVisible !== DEFAULT_MASTER_TALK_ID) {
        unreadIds.push(DEFAULT_MASTER_TALK_ID);
      }
      for (const talk of loadedTalks) {
        if (!talk.archived_at && talk.unread_count > 0 && currentVisible !== talk.id) {
          unreadIds.push(talk.id);
        }
      }
      syncWorkspaceUnreadTalks(wsId, unreadIds);
    },
    [syncWorkspaceUnreadTalks]
  );

  useEffect(() => {
    if (!workspaceId) {
      setSupervisor(null);
      setTalks([]);
      return;
    }
    setTalksLoading(true);
    void refreshMasterMetadata(workspaceId).finally(() => {
      setTalksLoading(false);
    });
  }, [workspaceId, refreshMasterMetadata]);

  // If the user opens the panel before supervisor seeding finished, retry once.
  useEffect(() => {
    if (open && workspaceId && !supervisor) {
      void refreshMasterMetadata(workspaceId);
    }
  }, [open, workspaceId, supervisor, refreshMasterMetadata]);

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

  // Persist read cursor (`collaboration_thread_reads`) whenever viewing an active Master talk.
  useEffect(() => {
    if (!open || !workspaceId) return;
    markTalkRead(workspaceId, activeTalkId);
    const threadId = activeTalk
      ? activeTalk.space_id
      : (supervisor?.directThreadId ??
        (supervisor?.memberId ? `direct:${supervisor.memberId}` : null));
    if (threadId) {
      void markThreadRead(collaborationCall, threadId);
    }
  }, [
    open,
    workspaceId,
    activeTalkId,
    activeTalk,
    supervisor?.directThreadId,
    supervisor?.memberId,
    markTalkRead,
  ]);

  // Live unread reply tracking: always fetches latest message (`latest: true, limit: 1`),
  // only advances sequence cursor after confirming response, and keys by workspaceId.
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

      if (typeof event.seq === 'number') {
        const prevSeq = lastSeqBySpaceRef.current[event.spaceId] ?? 0;
        if (event.seq <= prevSeq) return;
        const probeSeq = event.seq;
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
          latest: true,
          limit: 1,
        })
          .then((res) => {
            if (cancelled) return;
            const latest = res?.messages?.[res.messages.length - 1];
            const confirmedSeq =
              typeof latest?.seq === 'number'
                ? Math.max(probeSeq, latest.seq)
                : probeSeq;
            lastSeqBySpaceRef.current[event.spaceId] = Math.max(
              lastSeqBySpaceRef.current[event.spaceId] ?? 0,
              confirmedSeq
            );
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
              markTalkUnread(workspaceId, talkId);
            }
          })
          .catch(() => {
            // Do NOT advance lastSeqBySpaceRef on transient failures so next event retries.
          });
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
            markTalkUnread(workspaceId, DEFAULT_MASTER_TALK_ID);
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

  const resetOrbDrag = useCallback((el?: HTMLElement | null, pointerId?: number) => {
    dragRef.current = null;
    if (el && typeof pointerId === 'number') {
      try {
        if (el.hasPointerCapture?.(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors on detached orb.
      }
    }
  }, []);

  const handleOrbPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      resetOrbDrag(event.currentTarget, event.pointerId);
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
    [resetOrbDrag, setPosition, toggle]
  );

  const handleOrbPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      resetOrbDrag(event.currentTarget, event.pointerId);
    },
    [resetOrbDrag]
  );

  const handleCreateTalk = useCallback(async () => {
    if (!workspaceId || creatingTalk) return;
    setCreatingTalk(true);
    try {
      const created = await operationsDeskApi.createMasterTalk({
        workspaceId,
        projectId: surfaceContext.projectId ?? projectId,
        title: t('floatingMaster.talks.defaultNewTitle'),
      });
      setTalks((prev) => [
        created,
        ...prev.filter((item) => item.id !== created.id),
      ]);
      setActiveTalk(created.id);
      setHistoryOpen(false);
    } catch (cause) {
      toast.error(getErrorMessage(cause, t('floatingMaster.talks.errors.create')));
    } finally {
      setCreatingTalk(false);
    }
  }, [workspaceId, creatingTalk, surfaceContext.projectId, projectId, t, setActiveTalk]);

  const handleRenameTalk = useCallback(
    async (talkId: string, nextTitle: string) => {
      try {
        const updated = await operationsDeskApi.renameMasterTalk(
          talkId,
          nextTitle
        );
        setTalks((prev) =>
          prev.map((item) => (item.id === talkId ? updated : item))
        );
      } catch (cause) {
        toast.error(getErrorMessage(cause, t('floatingMaster.talks.errors.rename')));
      }
    },
    [t]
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
      } catch (cause) {
        toast.error(getErrorMessage(cause, t('floatingMaster.talks.errors.archive')));
      }
    },
    [activeTalkId, setActiveTalk, t]
  );

  const handleDeleteTalk = useCallback(
    async (talkId: string) => {
      try {
        await operationsDeskApi.deleteMasterTalk(talkId);
        setTalks((prev) => prev.filter((item) => item.id !== talkId));
        if (workspaceId) {
          markTalkRead(workspaceId, talkId);
        }
        if (activeTalkId === talkId) {
          setActiveTalk(DEFAULT_MASTER_TALK_ID);
        }
      } catch (cause) {
        toast.error(getErrorMessage(cause, t('floatingMaster.talks.errors.delete')));
      }
    },
    [activeTalkId, markTalkRead, setActiveTalk, t, workspaceId]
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
            spaceId:
              supervisor.directThreadId ?? `direct:${supervisor.memberId}`,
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
    () => (injectedContext ? buildContextPrompt(injectedContext, t) : ''),
    [injectedContext, t]
  );

  const draftPrefill = useMemo(
    () =>
      injectedContext && contextPrompt && injectedContextNonce > 0
        ? { nonce: injectedContextNonce, text: contextPrompt }
        : null,
    [contextPrompt, injectedContext, injectedContextNonce]
  );

  const surfaceLocationContext = useMemo(
    () =>
      includeLocationContext
        ? buildSurfaceLocationContext(surfaceContext, projectId, t)
        : null,
    [includeLocationContext, projectId, surfaceContext, t]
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

  const workspaceUnreadIds = workspaceId
    ? (unreadTalkIdsByWorkspace[workspaceId] ?? [])
    : [];
  const unreadCount = workspaceUnreadIds.length;

  const defaultRect = computeDefaultPanelRect(orbPosition, panelSize);
  const resolvedPosition = panelPosition ?? {
    x: defaultRect.left,
    y: defaultRect.top,
  };
  const resolvedSize = panelPosition
    ? panelSize
    : { width: defaultRect.width, height: defaultRect.height };

  const defaultRecipients = useMemo(
    () =>
      activeTalk && supervisor?.nickname ? [supervisor.nickname] : undefined,
    [activeTalk, supervisor?.nickname]
  );

  return (
    <div
      data-testid="floating-master-root"
      className="pointer-events-none fixed inset-0 z-50"
    >
      {open ? (
        <FloatingWindowFrame
          ariaLabel={t('floatingMaster.dialogAria', { name: masterName })}
          dataWindowKind="floating_master"
          positioning="fixed"
          margin={VIEWPORT_MARGIN}
          viewportTopInset={VIEWPORT_MARGIN + 40}
          minWidth={MIN_PANEL_WIDTH}
          minHeight={MIN_PANEL_HEIGHT}
          position={resolvedPosition}
          size={resolvedSize}
          maximized={maximized}
          zIndex={50}
          frameTestId="floating-master-panel"
          resizeTestIdPrefix="floating-master-resize"
          enableTopEdges
          onMove={setPanelPosition}
          onResize={(rect) => {
            setPanelPosition({ x: rect.x, y: rect.y });
            setPanelSize({ width: rect.width, height: rect.height });
          }}
          renderHeader={(dragHandlers) => (
            <header
              onPointerDown={dragHandlers.onPointerDown}
              onPointerMove={dragHandlers.onPointerMove}
              onPointerUp={dragHandlers.onPointerUp}
              onPointerCancel={dragHandlers.onPointerCancel}
              onLostPointerCapture={dragHandlers.onLostPointerCapture}
              onDoubleClick={toggleMaximized}
              className={cn(
                'flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2',
                !maximized && 'cursor-grab active:cursor-grabbing'
              )}
            >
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
                  aria-label={t('floatingMaster.talks.newTalk')}
                  title={t('floatingMaster.talks.newTalk')}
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
                  aria-label={t('floatingMaster.talks.history')}
                  title={t('floatingMaster.talks.history')}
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
                    aria-label={t('floatingMaster.talks.closeTalk')}
                    title={t('floatingMaster.talks.closeTalk')}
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
          )}
        >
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
              onClick={() =>
                setIncludeLocationContext(!includeLocationContext)
              }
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

          {historyOpen ? (
            <MasterTalksHistoryDrawer
              workspaceId={workspaceId}
              talksLoading={talksLoading}
              creatingTalk={creatingTalk}
              activeTalkId={activeTalkId}
              unreadTalkIds={workspaceUnreadIds}
              activeTalks={activeTalks}
              archivedTalks={archivedTalks}
              onCreateTalk={handleCreateTalk}
              onSelectTalk={setActiveTalk}
              onRenameTalk={handleRenameTalk}
              onArchiveTalk={handleArchiveTalk}
              onDeleteTalk={handleDeleteTalk}
              onCloseDrawer={() => setHistoryOpen(false)}
            />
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
                    postSurfaceContext={surfaceLocationContext}
                    defaultRecipients={defaultRecipients}
                    draftPrefill={draftPrefill}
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
        </FloatingWindowFrame>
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
        onPointerCancel={handleOrbPointerCancel}
        onLostPointerCapture={() => resetOrbDrag()}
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
          className="pointer-events-none h-9 w-9"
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
