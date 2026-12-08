import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Bot,
  FileText,
  Lock,
  Plus,
  Sparkles,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  OperationsDeskBotSummary,
  WorkItemArtifactSourceKind,
  WorkItemStatus,
  WorkItemView,
} from 'shared/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  artifactKindLabelKey,
  departmentLabelKey,
  getAllowedTransitions,
} from './workItemMeta';

interface WorkItemCardProps {
  item: WorkItemView;
  availableBots: OperationsDeskBotSummary[];
  isMutating?: boolean;
  onTransition: (
    workItemId: string,
    targetStatus: WorkItemStatus,
    approvalNote?: string
  ) => Promise<boolean> | boolean;
  onAssignBot: (
    workItemId: string,
    memberId: string
  ) => Promise<boolean> | boolean;
  onReleaseBot: (
    workItemId: string,
    memberId: string
  ) => Promise<boolean> | boolean;
  onAddArtifact: (payload: {
    workItemId: string;
    sourceKind: WorkItemArtifactSourceKind;
    title: string;
    relativePath: string;
  }) => Promise<boolean> | boolean;
  headerContextSlot?: ReactNode;
  extraActions?: ReactNode;
  onReviewArtifacts?: (item: WorkItemView) => void;
}

export function WorkItemCard({
  item,
  availableBots,
  isMutating = false,
  onTransition,
  onAssignBot,
  onReleaseBot,
  onAddArtifact,
  headerContextSlot,
  extraActions,
  onReviewArtifacts,
}: WorkItemCardProps) {
  const { t } = useTranslation('panels');
  const [showAssignPicker, setShowAssignPicker] = useState(false);
  const [showArtifactForm, setShowArtifactForm] = useState(false);
  const [rejectTargetStatus, setRejectTargetStatus] =
    useState<WorkItemStatus | null>(null);
  const [approvalNoteDraft, setApprovalNoteDraft] = useState('');
  const [artifactTitle, setArtifactTitle] = useState('');
  const [artifactPath, setArtifactPath] = useState('');
  const [artifactKind, setArtifactKind] =
    useState<WorkItemArtifactSourceKind>('artifact');

  const assignedIds = new Set(item.assignments.map((a) => a.member_id));
  const unassignedBots = availableBots.filter((b) => !assignedIds.has(b.id));
  const transitions = getAllowedTransitions(item.status);
  const isPendingApproval = item.status === 'pending_approval';
  const isChangesRequested = item.status === 'changes_requested';

  const handleTransitionClick = (
    targetStatus: WorkItemStatus,
    requiresOptionalNote?: boolean
  ) => {
    if (requiresOptionalNote) {
      setRejectTargetStatus(targetStatus);
      return;
    }
    void onTransition(item.id, targetStatus);
  };

  const handleConfirmReject = async () => {
    if (!rejectTargetStatus) return;
    const ok = await onTransition(
      item.id,
      rejectTargetStatus,
      approvalNoteDraft.trim() || undefined
    );
    if (ok !== false) {
      setRejectTargetStatus(null);
      setApprovalNoteDraft('');
    }
  };

  const handleSaveArtifact = async () => {
    if (!artifactTitle.trim() || !artifactPath.trim()) return;
    const ok = await onAddArtifact({
      workItemId: item.id,
      sourceKind: artifactKind,
      title: artifactTitle.trim(),
      relativePath: artifactPath.trim(),
    });
    if (ok !== false) {
      setArtifactTitle('');
      setArtifactPath('');
      setShowArtifactForm(false);
    }
  };

  const { artifact_summary: summary } = item;

  return (
    <article
      data-testid={`work-item-card-${item.id}`}
      data-work-item-status={item.status}
      className={cn(
        'flex flex-col gap-2.5 rounded-xl border bg-[var(--surface-card-strong)] p-3 text-card-foreground shadow-xs transition-colors',
        isPendingApproval
          ? 'border-warning/70 ring-1 ring-warning/35'
          : isChangesRequested
            ? 'border-destructive/50'
            : 'border-border'
      )}
    >
      {/* Top badges & title */}
      <div className="space-y-1">
        {headerContextSlot ? (
          <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
            {headerContextSlot}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {isPendingApproval ? (
              <Badge className="bg-warning/15 text-warning hover:bg-warning/20 text-[10px]">
                {t('operationsDesk.card.pendingBadge')}
              </Badge>
            ) : null}
            {item.is_legacy_projected ? (
              <Badge
                variant="outline"
                className="text-[10px] text-muted-foreground"
                title={t('operationsDesk.card.legacyTooltip')}
              >
                {t('operationsDesk.card.legacyBadge')}
              </Badge>
            ) : null}
            {!headerContextSlot && item.desk_stage_id ? (
              <Badge variant="secondary" className="text-[10px]">
                {item.desk_stage_id}
              </Badge>
            ) : null}
          </div>
          <span className="font-mono text-[10px] text-muted-foreground">
            {item.id.startsWith('legacy-session:')
              ? `legacy:${item.id.slice('legacy-session:'.length, 'legacy-session:'.length + 6)}`
              : item.id.slice(0, 8)}
          </span>
        </div>

        <h3 className="text-sm font-semibold leading-snug text-foreground">
          {item.title}
        </h3>
        {item.summary ? (
          <p className="line-clamp-2 text-xs text-muted-foreground">
            {item.summary}
          </p>
        ) : null}
      </div>

      {/* Approval / rejection note callout */}
      {item.approval_note ? (
        <div className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{item.approval_note}</span>
        </div>
      ) : null}

      {/* Multi-Bot concurrent assignments */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {item.assignments.length === 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <Bot className="h-3 w-3" />
              {t('operationsDesk.card.noBots')}
            </span>
          ) : (
            item.assignments.map((assignment) => (
              <span
                key={assignment.id}
                data-testid={`work-item-assignment-${assignment.member_id}`}
                className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 py-0.5 text-[11px] text-foreground"
                title={`${assignment.member_name} · ${t(departmentLabelKey(assignment.department))}`}
              >
                <span className="font-medium">{assignment.member_name}</span>
                {assignment.write_access === 'read_only' ? (
                  <Lock
                    className="h-2.5 w-2.5 text-muted-foreground"
                    aria-label={t('operationsDesk.card.readOnly')}
                  />
                ) : null}
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() =>
                    void onReleaseBot(item.id, assignment.member_id)
                  }
                  className="ml-0.5 rounded-xs text-muted-foreground hover:text-destructive"
                  aria-label={t('operationsDesk.card.removeBotAria', {
                    name: assignment.member_name,
                  })}
                  title={t('operationsDesk.card.removeBotTitle')}
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))
          )}

          {unassignedBots.length > 0 && item.status !== 'archived' ? (
            <button
              type="button"
              disabled={isMutating}
              onClick={() => setShowAssignPicker((prev) => !prev)}
              data-testid={`work-item-assign-toggle-${item.id}`}
              className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            >
              <UserPlus className="h-2.5 w-2.5" />
              {t('operationsDesk.card.assignBot')}
            </button>
          ) : null}
        </div>

        {showAssignPicker ? (
          <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-muted/30 p-1.5">
            {unassignedBots.map((bot) => (
              <Button
                key={bot.id}
                type="button"
                variant="outline"
                size="sm"
                disabled={isMutating}
                data-testid={`assign-bot-option-${item.id}-${bot.id}`}
                className="h-6 px-2 text-[11px]"
                onClick={() => {
                  setShowAssignPicker(false);
                  void onAssignBot(item.id, bot.id);
                }}
              >
                + {bot.name}
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Aggregated deliverables count + quick register */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span
            data-testid={`work-item-artifacts-badge-${item.id}`}
            className="inline-flex items-center gap-1"
          >
            <FileText className="h-3 w-3" />
            {summary.total_count === 0 ? (
              <span>{t('operationsDesk.card.noArtifacts')}</span>
            ) : (
              <span>
                {t('operationsDesk.card.artifactSummary', {
                  total: summary.total_count,
                })}
                {summary.collection_count > 0
                  ? t('operationsDesk.card.artifactCollectionPart', {
                      count: summary.collection_count,
                    })
                  : ''}
                {summary.diff_count > 0
                  ? t('operationsDesk.card.artifactDiffPart', {
                      count: summary.diff_count,
                    })
                  : ''}
                {summary.artifact_count > 0
                  ? t('operationsDesk.card.artifactItemPart', {
                      count: summary.artifact_count,
                    })
                  : ''}
                {summary.file_count > 0
                  ? t('operationsDesk.card.artifactFilePart', {
                      count: summary.file_count,
                    })
                  : ''}
              </span>
            )}
            {onReviewArtifacts && item.artifacts.length > 0 ? (
              <button
                type="button"
                data-testid={`work-item-review-artifacts-${item.id}`}
                onClick={() => onReviewArtifacts(item)}
                className="ml-1 rounded px-1 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/10"
              >
                {t('approvalInbox.reviewDeliverables')}
              </button>
            ) : null}
          </span>

          {item.status !== 'archived' && item.status !== 'completed' ? (
            <button
              type="button"
              disabled={isMutating}
              onClick={() => setShowArtifactForm((prev) => !prev)}
              className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-2.5 w-2.5" />
              {t('operationsDesk.card.addArtifact')}
            </button>
          ) : null}
        </div>

        {showArtifactForm ? (
          <div className="space-y-1.5 rounded-lg border border-border bg-muted/25 p-2">
            <div className="flex items-center gap-1">
              {(
                [
                  'artifact',
                  'collection',
                  'diff',
                  'file',
                ] as WorkItemArtifactSourceKind[]
              ).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setArtifactKind(kind)}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] border transition-colors',
                    artifactKind === kind
                      ? 'border-primary bg-primary/10 text-foreground font-medium'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t(artifactKindLabelKey(kind))}
                </button>
              ))}
            </div>
            <Input
              placeholder={t('operationsDesk.card.artifactTitlePlaceholder')}
              value={artifactTitle}
              onChange={(e) => setArtifactTitle(e.target.value)}
              className="h-7 text-xs"
            />
            <Input
              placeholder={t('operationsDesk.card.artifactPathPlaceholder')}
              value={artifactPath}
              onChange={(e) => setArtifactPath(e.target.value)}
              className="h-7 font-mono text-xs"
            />
            <div className="flex justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => setShowArtifactForm(false)}
              >
                {t('operationsDesk.actions.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-[11px]"
                disabled={
                  !artifactTitle.trim() || !artifactPath.trim() || isMutating
                }
                onClick={() => void handleSaveArtifact()}
              >
                {t('operationsDesk.card.confirmArtifact')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Optional rejection note inline composer */}
      {rejectTargetStatus ? (
        <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2">
          <Input
            data-testid={`work-item-reject-note-${item.id}`}
            placeholder={t('operationsDesk.actions.rejectNotePlaceholder')}
            value={approvalNoteDraft}
            onChange={(e) => setApprovalNoteDraft(e.target.value)}
            className="h-7 bg-background text-xs"
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => {
                setRejectTargetStatus(null);
                setApprovalNoteDraft('');
              }}
            >
              {t('operationsDesk.actions.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isMutating}
              data-testid={`work-item-confirm-reject-${item.id}`}
              className="h-6 px-2 text-[11px]"
              onClick={() => void handleConfirmReject()}
            >
              {t('operationsDesk.actions.confirmReject')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* State machine action buttons */}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {transitions.map((action) => (
          <Button
            key={action.targetStatus}
            type="button"
            variant={
              action.tone === 'primary'
                ? 'default'
                : action.tone === 'warning'
                  ? 'outline'
                  : 'secondary'
            }
            size="sm"
            disabled={isMutating}
            data-testid={`work-item-action-${item.id}-${action.targetStatus}`}
            className={cn(
              'h-6 px-2 text-[11px]',
              action.tone === 'warning' &&
                'border-warning/50 text-warning hover:bg-warning/10'
            )}
            onClick={() =>
              handleTransitionClick(
                action.targetStatus,
                action.requiresOptionalNote
              )
            }
          >
            {t(action.labelKey)}
          </Button>
        ))}
        {extraActions}
      </div>

      {/* Reserved card footer slot for per-work-item usage metering */}
      <div
        data-testid="work-item-usage-badge-slot"
        className="flex items-center justify-between border-t border-border/50 pt-1.5 text-[10px] text-muted-foreground"
      >
        <span className="inline-flex items-center gap-1">
          <Sparkles className="h-2.5 w-2.5" />
          {t('operationsDesk.card.usageSlot')}
        </span>
        <span>
          {t('operationsDesk.card.botCount', {
            count: item.assignments.length,
          })}
        </span>
      </div>
    </article>
  );
}
