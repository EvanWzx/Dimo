import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { MasterTalkSummary } from 'shared/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { DEFAULT_MASTER_TALK_ID } from '@/stores/useFloatingMasterStore';

interface MasterTalksHistoryDrawerProps {
  workspaceId: string | null;
  talksLoading: boolean;
  creatingTalk: boolean;
  activeTalkId: string;
  unreadTalkIds: readonly string[];
  activeTalks: readonly MasterTalkSummary[];
  archivedTalks: readonly MasterTalkSummary[];
  onCreateTalk: () => Promise<void>;
  onSelectTalk: (talkId: string) => void;
  onRenameTalk: (talkId: string, nextTitle: string) => Promise<void>;
  onArchiveTalk: (talkId: string, archived: boolean) => Promise<void>;
  onDeleteTalk: (talkId: string) => Promise<void>;
  onCloseDrawer: () => void;
}

/**
 * Multi-talk history drawer inside `FloatingMasterWidget`: switch between the
 * default Main Talk and isolated named Talks, inline-rename, archive/restore,
 * and two-step confirm delete.
 */
export function MasterTalksHistoryDrawer({
  workspaceId,
  talksLoading,
  creatingTalk,
  activeTalkId,
  unreadTalkIds,
  activeTalks,
  archivedTalks,
  onCreateTalk,
  onSelectTalk,
  onRenameTalk,
  onArchiveTalk,
  onDeleteTalk,
  onCloseDrawer,
}: MasterTalksHistoryDrawerProps) {
  const { t } = useTranslation('panels');
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [renamingTalkId, setRenamingTalkId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const commitRename = async (talkId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingTalkId(null);
    if (!trimmed) return;
    await onRenameTalk(talkId, trimmed);
  };

  return (
    <div
      data-testid="floating-master-history-drawer"
      className="max-h-56 shrink-0 overflow-y-auto border-b border-border bg-muted/30 px-2.5 py-2"
    >
      <div className="mb-1.5 flex items-center justify-between px-1">
        <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('floatingMaster.talks.listTitle')}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-6 gap-1 px-2 text-2xs"
          disabled={!workspaceId || creatingTalk}
          onClick={() => void onCreateTalk()}
        >
          <MessageSquarePlus className="h-3 w-3" />
          {t('floatingMaster.talks.newTalk')}
        </Button>
      </div>

      <div className="flex flex-col gap-1">
        <button
          type="button"
          data-testid="floating-master-talk-default"
          onClick={() => {
            onSelectTalk(DEFAULT_MASTER_TALK_ID);
            onCloseDrawer();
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
            {t('floatingMaster.talks.pinned')}
          </span>
        </button>

        {talksLoading && activeTalks.length === 0 ? (
          <p className="px-2 py-1 text-2xs text-muted-foreground">
            {t('floatingMaster.talks.loading')}
          </p>
        ) : null}

        {activeTalks.map((talk) => {
          const isActive = activeTalkId === talk.id;
          const isUnread = unreadTalkIds.includes(talk.id);
          const isRenaming = renamingTalkId === talk.id;
          const awaitingDelete = confirmDeleteId === talk.id;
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
                    void commitRename(talk.id);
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
                    aria-label={t('floatingMaster.talks.saveRename')}
                  >
                    <Check className="h-3 w-3" />
                  </Button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectTalk(talk.id);
                      onCloseDrawer();
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 truncate py-0.5 text-left"
                  >
                    {isUnread ? (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                    ) : null}
                    <span className="truncate">{talk.title}</span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {awaitingDelete ? (
                      <>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          className="h-6 px-1.5 text-2xs"
                          data-testid={`floating-master-confirm-delete-${talk.id}`}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            void onDeleteTalk(talk.id);
                          }}
                        >
                          {t('floatingMaster.talks.confirmDelete')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-2xs"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          ×
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          data-testid={`floating-master-rename-${talk.id}`}
                          aria-label={t('floatingMaster.talks.rename')}
                          title={t('floatingMaster.talks.rename')}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setRenamingTalkId(talk.id);
                            setRenameDraft(talk.title);
                          }}
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          data-testid={`floating-master-archive-${talk.id}`}
                          aria-label={t('floatingMaster.talks.archive')}
                          title={t('floatingMaster.talks.archive')}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            void onArchiveTalk(talk.id, true);
                          }}
                        >
                          <Archive className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 text-destructive hover:text-destructive"
                          data-testid={`floating-master-delete-${talk.id}`}
                          aria-label={t('floatingMaster.talks.delete')}
                          title={t('floatingMaster.talks.delete')}
                          onClick={() => setConfirmDeleteId(talk.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </>
                    )}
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
                {t('floatingMaster.talks.archivedSection', {
                  count: archivedTalks.length,
                })}
              </span>
            </button>
            {archivedExpanded ? (
              <div className="mt-0.5 flex flex-col gap-0.5">
                {archivedTalks.map((talk) => {
                  const awaitingDelete = confirmDeleteId === talk.id;
                  return (
                    <div
                      key={talk.id}
                      data-testid={`floating-master-archived-talk-${talk.id}`}
                      className="flex items-center justify-between gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground"
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {talk.title}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {awaitingDelete ? (
                          <>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="h-6 px-1.5 text-2xs"
                              data-testid={`floating-master-confirm-delete-${talk.id}`}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void onDeleteTalk(talk.id);
                              }}
                            >
                              {t('floatingMaster.talks.confirmDelete')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-2xs"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              ×
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              data-testid={`floating-master-restore-${talk.id}`}
                              aria-label={t('floatingMaster.talks.restore')}
                              title={t('floatingMaster.talks.restore')}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void onArchiveTalk(talk.id, false);
                              }}
                            >
                              <ArchiveRestore className="h-3 w-3" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-destructive hover:text-destructive"
                              data-testid={`floating-master-delete-${talk.id}`}
                              aria-label={t('floatingMaster.talks.delete')}
                              title={t('floatingMaster.talks.delete')}
                              onClick={() => setConfirmDeleteId(talk.id)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
