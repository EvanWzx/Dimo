import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  FolderOpen,
  GitCompare,
  MessageSquareText,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type {
  ArtifactProvenanceView,
  WorkItemArtifactApprovalState,
  WorkItemArtifactSourceKind,
  WorkItemArtifactView,
} from 'shared/types';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import { getErrorMessage } from '@/lib/modals';
import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';

interface DeliverableReviewWindowProps {
  projectId: string;
  projectName: string;
  title: string;
  stageId?: string | null;
  stageName?: string | null;
  workItemId?: string | null;
  initialArtifactId?: string | null;
  artifacts: readonly WorkItemArtifactView[];
  onReviewed?: () => void;
}

function sourceKindIcon(kind: WorkItemArtifactSourceKind) {
  switch (kind) {
    case 'collection':
      return FolderOpen;
    case 'diff':
      return GitCompare;
    case 'file':
    case 'artifact':
    default:
      return FileText;
  }
}

function approvalBadgeClass(state: WorkItemArtifactApprovalState): string {
  switch (state) {
    case 'approved':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'changes_requested':
      return 'bg-destructive/15 text-destructive';
    case 'pending':
    default:
      return 'bg-warning/20 text-warning';
  }
}

/**
 * Deliverable review & approval gate floating window.
 * Lists deliverables for the clicked edge/stage/work-item, loads read-only
 * provenance (producing Desk GroupSpace messages + Bot execution traces),
 * injects artifact context into global floating `Master` on "Ask Master",
 * and persists Approve / Request Changes via `ops_desk.artifact.review`.
 */
export function DeliverableReviewWindow({
  projectId,
  projectName,
  title,
  stageName,
  initialArtifactId,
  artifacts,
  onReviewed,
}: DeliverableReviewWindowProps) {
  const { t } = useTranslation('panels');
  const openMasterWithContext = useFloatingMasterStore(
    (s) => s.openWithContext
  );

  const [selectedId, setSelectedId] = useState<string | null>(
    initialArtifactId ?? artifacts[0]?.id ?? null
  );
  const [provenance, setProvenance] = useState<ArtifactProvenanceView | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (
      initialArtifactId &&
      artifacts.some((item) => item.id === initialArtifactId)
    ) {
      setSelectedId(initialArtifactId);
      return;
    }
    if (selectedId && artifacts.some((item) => item.id === selectedId)) {
      return;
    }
    setSelectedId(artifacts[0]?.id ?? null);
  }, [artifacts, initialArtifactId, selectedId]);

  const activeArtifact = useMemo(
    () => artifacts.find((item) => item.id === selectedId) ?? null,
    [artifacts, selectedId]
  );

  const loadProvenance = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    if (!selectedId) {
      setProvenance(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setProvenance(null);
    setLoadError(null);
    try {
      const view = await operationsDeskApi.getArtifactProvenance({
        artifactId: selectedId,
        projectId,
      });
      if (requestSeqRef.current !== seq) return;
      setProvenance(view);
    } catch (cause) {
      if (requestSeqRef.current !== seq) return;
      setLoadError(
        getErrorMessage(cause, t('offices.deliverable.provenanceError'))
      );
    } finally {
      if (requestSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [projectId, selectedId, t]);

  useEffect(() => {
    void loadProvenance();
  }, [loadProvenance]);

  const matchingProvenance =
    provenance && provenance.artifact.id === selectedId ? provenance : null;

  const handleAskMaster = () => {
    const target = matchingProvenance?.artifact ?? activeArtifact;
    openMasterWithContext({
      kind: 'deliverable',
      projectId,
      projectName,
      stageName: matchingProvenance?.desk_stage_name ?? stageName ?? undefined,
      workId: matchingProvenance?.work_id ?? undefined,
      workTitle: matchingProvenance?.work_title ?? undefined,
      workItemId: matchingProvenance?.work_item_id ?? target?.work_item_id,
      artifactId: target?.id,
      artifactPath: target?.relative_path,
      title: target?.title ?? title,
      promptPrefill: target
        ? `请帮我查证项目「${projectName}」的交付物「${target.title}」（路径：${target.relative_path}，artifact_id：${target.id}）。请调用 ops_inspect_artifact_provenance 查阅产出该交付物的 Desk 群聊讨论与执行 Bot 记录后回答我的疑问。`
        : `请汇报项目「${projectName}」中环节「${stageName ?? title}」的交付物产出进度。`,
    });
  };

  const handleDecision = async (decision: 'approved' | 'changes_requested') => {
    if (!selectedId || submitting) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await operationsDeskApi.reviewArtifact({
        artifactId: selectedId,
        decision,
        approvalNote: note.trim() || null,
        transitionWorkItem: true,
      });
      setNote('');
      await loadProvenance();
      onReviewed?.();
    } catch (cause) {
      setActionError(
        getErrorMessage(cause, t('offices.deliverable.reviewFailed'))
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (artifacts.length === 0) {
    return (
      <div
        data-testid="deliverable-review-empty"
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <ShieldCheck className="h-6 w-6 text-muted-foreground" />
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            {t('offices.deliverable.emptyHint')}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="gap-1.5"
          data-testid="deliverable-ask-master-btn"
          onClick={handleAskMaster}
        >
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          {t('offices.deliverable.askMaster')}
        </Button>
      </div>
    );
  }

  const displayArtifact = matchingProvenance?.artifact ?? activeArtifact;

  return (
    <div
      data-testid="deliverable-review-window"
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      {artifacts.length > 1 ? (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-muted/20 px-3 py-1.5">
          {artifacts.map((item) => {
            const Icon = sourceKindIcon(item.source_kind);
            const active = item.id === selectedId;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`deliverable-tab-${item.id}`}
                onClick={() => setSelectedId(item.id)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
                  active
                    ? 'border-primary bg-primary/10 font-medium text-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                )}
              >
                <Icon className="h-3 w-3" />
                <span className="max-w-36 truncate">{item.title}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {displayArtifact ? (
          <div className="rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">
                  {displayArtifact.title}
                </p>
                <p className="mt-0.5 break-all font-mono text-2xs text-muted-foreground">
                  {displayArtifact.relative_path}
                </p>
              </div>
              <span
                data-testid="deliverable-approval-badge"
                className={cn(
                  'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-2xs font-medium',
                  approvalBadgeClass(displayArtifact.approval_state)
                )}
              >
                {t(
                  `offices.deliverable.approvalState.${displayArtifact.approval_state}`
                )}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                {matchingProvenance?.work_title ? (
                  <span>
                    {t('offices.deliverable.workLabel')}：
                    {matchingProvenance.work_title}
                  </span>
                ) : null}
                {matchingProvenance?.desk_stage_name ? (
                  <span>
                    {t('offices.deliverable.deskLabel')}：
                    {matchingProvenance.desk_stage_name}
                  </span>
                ) : null}
                {displayArtifact.source_member_name ? (
                  <span>
                    {t('offices.deliverable.sourceBotLabel')}：
                    {displayArtifact.source_member_name}
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 gap-1 px-2 text-2xs"
                disabled={loading}
                data-testid="deliverable-ask-master-btn"
                onClick={handleAskMaster}
              >
                <Sparkles className="h-3 w-3 text-primary" />
                {t('offices.deliverable.askMaster')}
              </Button>
            </div>
          </div>
        ) : null}

        {loading ? (
          <p className="text-xs text-muted-foreground">
            {t('offices.deliverable.loadingProvenance')}
          </p>
        ) : loadError ? (
          <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        ) : matchingProvenance ? (
          <>
            <section className="space-y-1.5">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <UserCheck className="h-3.5 w-3.5 text-muted-foreground" />
                {t('offices.deliverable.botTraceTitle')}
              </h3>
              {matchingProvenance.assignments.length === 0 ? (
                <p className="text-2xs text-muted-foreground">
                  {t('offices.deliverable.noBotTrace')}
                </p>
              ) : (
                <div className="space-y-1">
                  {matchingProvenance.assignments.map((item) => (
                    <div
                      key={item.assignment_id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-2xs"
                    >
                      <span className="font-medium text-foreground">
                        {item.member_name ?? item.member_id}
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {item.agent_session_id
                          ? `session:${item.agent_session_id.slice(0, 8)}`
                          : t('offices.deliverable.noSessionTrace')}
                        {item.agent_task_id
                          ? ` · task:${item.agent_task_id.slice(0, 8)}`
                          : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="space-y-1.5">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <MessageSquareText className="h-3.5 w-3.5 text-muted-foreground" />
                {t('offices.deliverable.deskExcerptTitle')}
              </h3>
              {matchingProvenance.group_space_messages.length === 0 ? (
                <p className="text-2xs text-muted-foreground">
                  {t('offices.deliverable.noDeskExcerpt')}
                </p>
              ) : (
                <div
                  data-testid="deliverable-provenance-messages"
                  className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-border bg-muted/15 p-2"
                >
                  {matchingProvenance.group_space_messages.map((msg) => (
                    <div key={msg.id} className="text-2xs">
                      <span className="font-semibold text-foreground">
                        {msg.sender_name}：
                      </span>
                      <span className="text-muted-foreground">
                        {msg.content}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}
      </div>

      <footer className="shrink-0 space-y-2 border-t border-border bg-muted/20 p-3">
        <Textarea
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('offices.deliverable.notePlaceholder')}
          data-testid="deliverable-review-note"
          className="min-h-14 text-xs"
        />
        {actionError ? (
          <p className="text-2xs text-destructive" role="alert">
            {actionError}
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2 pr-14">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting || loading || !selectedId}
            data-testid="deliverable-request-changes-btn"
            className="gap-1 text-xs"
            onClick={() => void handleDecision('changes_requested')}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('offices.deliverable.requestChanges')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={
              submitting || loading || Boolean(loadError) || !selectedId
            }
            data-testid="deliverable-approve-btn"
            className="gap-1 text-xs"
            onClick={() => void handleDecision('approved')}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t('offices.deliverable.approve')}
          </Button>
        </div>
      </footer>
    </div>
  );
}
