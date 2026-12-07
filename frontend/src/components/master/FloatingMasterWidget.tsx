import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Minus, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  DEFAULT_MASTER_BOT_AVATAR,
  MemberBotAvatar,
  readMemberBotAvatars,
  type MemberBotAvatarConfig,
} from '@/features/collaboration/MemberBotAvatar';
import { collaborationCall } from '@/features/collaboration/collaborationApi';
import { CollaborationSpaceLayout } from '@/features/collaboration/CollaborationSpacePage';
import { CollaborationSpaceProvider } from '@/features/collaboration/space/SpaceContext';
import type { SpaceInitialTarget } from '@/features/collaboration/space/types';
import { loadSidebarPage } from '@/features/collaboration/threadApi';
import {
  useFloatingMasterStore,
  type FloatingMasterContext,
  type FloatingOrbPosition,
} from '@/stores/useFloatingMasterStore';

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

const ORB_SIZE = 48;
const VIEWPORT_MARGIN = 16;
const PANEL_WIDTH = 420;
const PANEL_HEIGHT = 540;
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

function computePanelRect(orb: FloatingOrbPosition): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  if (typeof window === 'undefined') {
    return {
      left: Math.max(VIEWPORT_MARGIN, orb.x - PANEL_WIDTH - 12),
      top: Math.max(VIEWPORT_MARGIN, orb.y - PANEL_HEIGHT + ORB_SIZE),
      width: PANEL_WIDTH,
      height: PANEL_HEIGHT,
    };
  }
  const width = Math.min(PANEL_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2);
  const height = Math.min(
    PANEL_HEIGHT,
    window.innerHeight - VIEWPORT_MARGIN * 2 - 40
  );
  const preferLeft = orb.x - width - 12;
  const preferRight = orb.x + ORB_SIZE + 12;
  const left =
    preferLeft >= VIEWPORT_MARGIN
      ? preferLeft
      : Math.min(preferRight, window.innerWidth - width - VIEWPORT_MARGIN);
  const rawTop = orb.y + ORB_SIZE - height;
  const top = Math.min(
    Math.max(rawTop, VIEWPORT_MARGIN + 40),
    window.innerHeight - height - VIEWPORT_MARGIN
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

/**
 * Global draggable floating `Master` robot orb + collapsible chat panel.
 * Mounted once at root in `IDELayout` so `Master` is reachable across
 * `Workspace`, `Offices`, and `Kanban` while reusing custom Master avatar config
 * and `CollaborationSpaceLayout`.
 */
export function FloatingMasterWidget({
  workspaceId,
  projectId,
}: FloatingMasterWidgetProps) {
  const { t } = useTranslation('panels');
  const open = useFloatingMasterStore((s) => s.open);
  const storedPosition = useFloatingMasterStore((s) => s.position);
  const injectedContext = useFloatingMasterStore((s) => s.injectedContext);
  const setOpen = useFloatingMasterStore((s) => s.setOpen);
  const toggle = useFloatingMasterStore((s) => s.toggle);
  const setPosition = useFloatingMasterStore((s) => s.setPosition);
  const clearContext = useFloatingMasterStore((s) => s.clearContext);

  const [orbPosition, setOrbPosition] = useState<FloatingOrbPosition>(() =>
    clampOrbPosition(storedPosition ?? defaultOrbPosition())
  );
  const [supervisor, setSupervisor] = useState<SupervisorIdentity | null>(null);
  const supervisorWorkspaceRef = useRef<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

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
          directThreadId: match?.thread_id,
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

  const masterAvatar = supervisor?.avatar ?? DEFAULT_MASTER_BOT_AVATAR;
  const masterName = supervisor?.nickname ?? 'Master';

  const masterTarget = useMemo<SpaceInitialTarget | null>(() => {
    if (!supervisor?.memberId) return null;
    return {
      targetType: 'direct',
      memberId: supervisor.memberId,
      memberNickname: supervisor.nickname,
      threadId: supervisor.directThreadId,
      conversationId: supervisor.conversationId,
    };
  }, [supervisor]);

  const contextPrompt = useMemo(
    () => (injectedContext ? buildContextPrompt(injectedContext) : ''),
    [injectedContext]
  );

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

  const panelRect = computePanelRect(orbPosition);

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
          style={{
            left: `${panelRect.left}px`,
            top: `${panelRect.top}px`,
            width: `${panelRect.width}px`,
            height: `${panelRect.height}px`,
          }}
          className="pointer-events-auto fixed flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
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
                  {t('floatingMaster.subtitle')}
                </p>
              </div>
            </div>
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
          </header>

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
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedPrompt
                      ? t('floatingMaster.copied')
                      : t('floatingMaster.copyPrompt')}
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
              <CollaborationSpaceProvider
                key={`${workspaceId}:${masterTarget.memberId}`}
                workspaceId={workspaceId}
                initialTarget={masterTarget}
              >
                <CollaborationSpaceLayout hideSpacesPane />
              </CollaborationSpaceProvider>
            ) : (
              <div
                data-testid="floating-master-empty"
                className="flex flex-1 flex-col items-center justify-center gap-2 p-5 text-center"
              >
                <MemberBotAvatar
                  config={masterAvatar}
                  animated={false}
                  className="h-12 w-12"
                />
                <p className="text-sm font-medium text-foreground">
                  {t('floatingMaster.readyTitle', { name: masterName })}
                </p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  {projectId
                    ? t('floatingMaster.readyHintWithProject')
                    : t('floatingMaster.readyHintNoProject')}
                </p>
              </div>
            )}
          </div>
        </section>
      ) : null}

      <button
        type="button"
        data-testid="floating-master-orb"
        aria-expanded={open}
        aria-label={
          open
            ? t('floatingMaster.collapse')
            : t('floatingMaster.open', { name: masterName })
        }
        title={
          open
            ? t('floatingMaster.collapse')
            : t('floatingMaster.open', { name: masterName })
        }
        style={{
          left: `${orbPosition.x}px`,
          top: `${orbPosition.y}px`,
          width: `${ORB_SIZE}px`,
          height: `${ORB_SIZE}px`,
        }}
        onPointerDown={handleOrbPointerDown}
        onPointerMove={handleOrbPointerMove}
        onPointerUp={handleOrbPointerUp}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        }}
        className={cn(
          'pointer-events-auto fixed flex cursor-grab items-center justify-center rounded-full border border-border bg-background p-1.5 shadow-lg transition-shadow active:cursor-grabbing',
          open
            ? 'ring-2 ring-primary'
            : 'hover:border-primary/60 hover:shadow-xl'
        )}
      >
        <MemberBotAvatar
          config={masterAvatar}
          animated={false}
          className="h-8 w-8"
        />
        {injectedContext && !open ? (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-background bg-primary"
          />
        ) : null}
      </button>
    </div>
  );
}
