import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, MessageSquare, Sparkles, Users } from 'lucide-react';
import type { DeskStageSummary } from 'shared/types';
import { Button } from '@/components/ui/button';
import {
  MemberBotAvatar,
  resolveMemberBotAvatar,
} from '@/features/collaboration/MemberBotAvatar';
import { CollaborationSpaceLayout } from '@/features/collaboration/CollaborationSpacePage';
import { CollaborationSpaceProvider } from '@/features/collaboration/space/SpaceContext';
import type { SpaceInitialTarget } from '@/features/collaboration/space/types';
import { FloatingPanelActionsBridge } from '@/components/master/FloatingDetailPopupHost';
import '@/components/master/floatingCollabEmbed.css';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import { getErrorMessage } from '@/lib/modals';
import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';

interface DeskGroupChatWindowProps {
  projectId: string;
  projectName: string;
  workspaceId: string | null;
  stage: DeskStageSummary;
  memberNames: Record<string, string>;
}

/**
 * Multi-Bot Desk group chat floating window.
 * Idempotently links `desk_stages.group_space_id` via `ops_desk.stage.ensure_group_space`
 * and directly mounts `CollaborationSpaceLayout` (100% single-component reuse),
 * with quick `@Bot` hints and a one-click "Ask Master" button.
 */
export function DeskGroupChatWindow({
  projectId,
  projectName,
  workspaceId,
  stage,
  memberNames,
}: DeskGroupChatWindowProps) {
  const { t } = useTranslation('panels');
  const openMasterWithContext = useFloatingMasterStore(
    (s) => s.openWithContext
  );
  const [groupSpaceId, setGroupSpaceId] = useState<string | null>(
    stage.group_space_id ?? null
  );
  const [loading, setLoading] = useState(!stage.group_space_id);
  const [error, setError] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);

  useEffect(() => {
    if (stage.group_space_id) {
      setGroupSpaceId(stage.group_space_id);
      setLoading(false);
      setError(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    void operationsDeskApi
      .ensureStageGroupSpace({
        projectId,
        stageKey: stage.stage_key,
        workspaceId,
      })
      .then((res) => {
        if (!active) return;
        setGroupSpaceId(res.group_space_id);
      })
      .catch((cause) => {
        if (!active) return;
        setError(getErrorMessage(cause, t('offices.deskChat.initFailed')));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, stage.group_space_id, stage.stage_key, workspaceId, retrySeed, t]);

  const groupTarget = useMemo<SpaceInitialTarget | null>(() => {
    if (!groupSpaceId) return null;
    return {
      targetType: 'group',
      spaceId: groupSpaceId,
      spaceName: stage.name,
    };
  }, [groupSpaceId, stage.name]);

  const handleAskMaster = () => {
    openMasterWithContext({
      kind: 'desk',
      projectId,
      projectName,
      stageKey: stage.stage_key,
      stageName: stage.name,
      title: `${projectName} · ${stage.name}`,
      promptPrefill: `请汇报项目「${projectName}」中「${stage.name}」当前的推进进度、阻塞点与各 Bot 分工状态。`,
    });
  };

  return (
    <div
      data-testid={`desk-group-chat-${stage.stage_key}`}
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {stage.member_ids.length > 0 ? (
            stage.member_ids.map((memberId) => {
              const label =
                memberNames[memberId]?.trim() ||
                t('offices.deskChat.memberFallback');
              return (
                <span
                  key={memberId}
                  data-testid={`desk-chat-member-${memberId}`}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-1.5 py-0.5 text-2xs text-foreground"
                >
                  <MemberBotAvatar
                    config={resolveMemberBotAvatar({
                      identityMemberId: memberId,
                    })}
                    animated={false}
                    className="h-3.5 w-3.5"
                  />
                  <span>@{label}</span>
                </span>
              );
            })
          ) : (
            <span className="text-2xs text-muted-foreground">
              {t('offices.deskChat.noMembersHint')}
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-6 gap-1 px-2 text-2xs"
          data-testid={`desk-chat-ask-master-${stage.stage_key}`}
          onClick={handleAskMaster}
        >
          <Sparkles className="h-3 w-3 text-primary" />
          {t('offices.deskChat.askMaster')}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            {t('offices.deskChat.loading')}
          </div>
        ) : error ? (
          <div
            data-testid="desk-chat-error"
            className="flex flex-1 flex-col items-center justify-center gap-2 p-5 text-center"
          >
            <AlertCircle className="h-5 w-5 text-warning" />
            <p className="max-w-sm text-xs text-muted-foreground">{error}</p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setRetrySeed((v) => v + 1)}
              >
                {t('offices.error.retry')}
              </Button>
              <Button type="button" size="sm" onClick={handleAskMaster}>
                {t('offices.deskChat.askMaster')}
              </Button>
            </div>
          </div>
        ) : groupTarget && workspaceId ? (
          <FloatingPanelActionsBridge active>
            <div className="floating-collab-embed flex min-h-0 flex-1 flex-col">
              <CollaborationSpaceProvider
                key={`${workspaceId}:${groupTarget.spaceId}`}
                workspaceId={workspaceId}
                initialTarget={groupTarget}
              >
                <CollaborationSpaceLayout hideSpacesPane />
              </CollaborationSpaceProvider>
            </div>
          </FloatingPanelActionsBridge>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-5 text-center text-xs text-muted-foreground">
            <MessageSquare className="h-5 w-5 text-muted-foreground" />
            <p>{t('offices.deskChat.workspaceRequired')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
