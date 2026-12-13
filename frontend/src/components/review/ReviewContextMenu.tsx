import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Copy,
  ExternalLink,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';

import { ProductContextMenu } from '@/components/context-menu/ProductContextMenu';
import type { ProductContextMenuItem } from '@/components/context-menu/contextMenuTypes';
import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';
import { writeTextToClipboard } from '@/utils/clipboard';
import {
  menuTargetArtifactId,
  menuTargetFilePath,
  menuTargetLocationText,
  type ReviewContextMenuTarget,
} from './reviewMenuTarget';

export interface ReviewContextMenuProps {
  surface: 'diff_or_image' | 'annotation_item' | 'queue_row';
  position: { x: number; y: number } | null;
  target: ReviewContextMenuTarget | null;
  onClose: () => void;
  onAddAnnotation?: () => void;
  onEditRegion?: () => void;
  onEditAnnotation?: (id: string) => void;
  onToggleResolve?: (id: string, next: 'open' | 'resolved') => void;
  onDeleteAnnotation?: (id: string) => void;
  onAskMaster?: () => void;
  onCopyLocation?: () => void;
  onOpenStudio?: () => void;
  onJumpToOffice?: () => void;
}

/** Cap for hunk/quote excerpts injected into the Master prompt prefill. */
const MASTER_EXCERPT_LIMIT = 1200;

function truncateExcerpt(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MASTER_EXCERPT_LIMIT) return trimmed;
  return `${trimmed.slice(0, MASTER_EXCERPT_LIMIT)}…`;
}

/**
 * Studio context menu for the three review surfaces. The default ask-Master
 * action opens the floating Master with file path, hunk/line context and the
 * work item id; the artifact id and the `ops_inspect_artifact_provenance`
 * hint are only injected when an artifact id exists (never for legacy items).
 * `onAskMaster` / `onCopyLocation` replace the default actions when provided.
 */
export function ReviewContextMenu({
  surface,
  position,
  target,
  onClose,
  onAddAnnotation,
  onEditRegion,
  onEditAnnotation,
  onToggleResolve,
  onDeleteAnnotation,
  onAskMaster,
  onCopyLocation,
  onOpenStudio,
  onJumpToOffice,
}: ReviewContextMenuProps) {
  const { t } = useTranslation('panels');
  const openMasterWithContext = useFloatingMasterStore(
    (state) => state.openWithContext
  );

  const defaultAskMaster = useCallback(() => {
    if (!target) return;
    const filePath = menuTargetFilePath(target);
    const artifactId = menuTargetArtifactId(target);
    const lines: string[] = [t('review.askMasterLead')];
    const context = target.location;
    if (context?.kind === 'text_range') {
      lines.push(
        t('review.askMasterTextLocation', {
          filePath: context.filePath,
          startLine: context.startLine,
          endLine: context.endLine,
        })
      );
    } else if (context?.kind === 'image_region' && context.region) {
      lines.push(
        t('review.askMasterImageLocation', {
          filePath: context.filePath,
          fragment: context.region.fragment,
        })
      );
    } else if (filePath) {
      const annotation = target.annotation;
      const anchor =
        annotation?.anchor_kind === 'text_range'
          ? (annotation.anchor as {
              start_line?: number;
              end_line?: number;
            })
          : annotation?.anchor_kind === 'image_region'
            ? (annotation.anchor as { fragment?: string })
            : null;
      if (
        anchor &&
        'start_line' in anchor &&
        typeof anchor.start_line === 'number'
      ) {
        lines.push(
          t('review.askMasterTextLocation', {
            filePath,
            startLine: anchor.start_line,
            endLine:
              typeof anchor.end_line === 'number'
                ? anchor.end_line
                : anchor.start_line,
          })
        );
      } else if (anchor && 'fragment' in anchor && anchor.fragment) {
        lines.push(
          t('review.askMasterImageLocation', {
            filePath,
            fragment: anchor.fragment,
          })
        );
      } else {
        lines.push(t('review.askMasterFileLocation', { filePath }));
      }
    }
    lines.push(
      t('review.askMasterWorkItem', { workItemId: target.workItemId })
    );
    const excerpt = truncateExcerpt(
      (context?.kind === 'text_range' ? context.hunkText : '') ||
        (context?.kind === 'text_range' ? context.quote : '') ||
        (target.annotation?.anchor_kind === 'text_range'
          ? ((target.annotation.anchor as { quote?: string }).quote ?? '')
          : '')
    );
    if (excerpt) {
      lines.push('', excerpt);
    }
    if (artifactId) {
      const projectArg = target.projectId
        ? `, project_id="${target.projectId}"`
        : '';
      lines.push(
        '',
        t('review.askMasterProvenanceHint', { artifactId, projectArg })
      );
    }
    openMasterWithContext({
      kind: 'work_item',
      projectId: target.projectId,
      workItemId: target.workItemId,
      artifactId: artifactId ?? undefined,
      artifactPath: filePath ?? undefined,
      title: filePath ?? target.workItemId,
      promptPrefill: lines.join('\n'),
    });
  }, [openMasterWithContext, t, target]);

  const defaultCopyLocation = useCallback(() => {
    if (!target) return;
    const text = menuTargetLocationText(target);
    if (text) {
      void writeTextToClipboard(text);
    }
  }, [target]);

  if (!position || !target) return null;

  const askMaster = onAskMaster ?? defaultAskMaster;
  const copyLocation = onCopyLocation ?? defaultCopyLocation;
  const annotation = target.annotation ?? null;
  const isSent = annotation?.state === 'sent';

  const items: ProductContextMenuItem[] = [];
  if (surface === 'diff_or_image') {
    if (
      onEditRegion &&
      target.location?.kind === 'image_region' &&
      target.location.region
    ) {
      items.push({
        id: 'edit-region',
        label: t('review.editImageRegion', {
          label: target.location.region.marker_index,
        }),
        icon: Pencil,
        onSelect: onEditRegion,
      });
    }
    if (onAddAnnotation) {
      items.push({
        id: 'add-annotation',
        label: t('review.addAnnotation'),
        icon: MessageSquarePlus,
        onSelect: onAddAnnotation,
      });
    }
    items.push({
      id: 'ask-master',
      label: t('review.askMaster'),
      icon: Sparkles,
      onSelect: askMaster,
    });
    items.push({
      id: 'copy-location',
      label: t('review.copyLocation'),
      icon: Copy,
      onSelect: copyLocation,
    });
  } else if (surface === 'annotation_item' && annotation) {
    if (!isSent && onEditAnnotation) {
      items.push({
        id: 'edit-annotation',
        label: t('review.editAnnotation'),
        icon: Pencil,
        onSelect: () => onEditAnnotation(annotation.id),
      });
    }
    if (!isSent && onToggleResolve && annotation.state !== 'sent') {
      const next = annotation.state === 'open' ? 'resolved' : 'open';
      items.push({
        id: 'toggle-resolve',
        label:
          next === 'resolved'
            ? t('review.resolveAnnotation')
            : t('review.reopenAnnotation'),
        icon: next === 'resolved' ? Check : RotateCcw,
        onSelect: () => onToggleResolve(annotation.id, next),
      });
    }
    if (!isSent && onDeleteAnnotation) {
      items.push({ type: 'separator', id: 'sep-danger' });
      items.push({
        id: 'delete-annotation',
        label: t('review.deleteAnnotation'),
        icon: Trash2,
        danger: true,
        onSelect: () => onDeleteAnnotation(annotation.id),
      });
      items.push({ type: 'separator', id: 'sep-master' });
    }
    items.push({
      id: 'ask-master',
      label: t('review.askMaster'),
      icon: Sparkles,
      onSelect: askMaster,
    });
  } else if (surface === 'queue_row') {
    if (onOpenStudio) {
      items.push({
        id: 'open-studio',
        label: t('review.openStudio'),
        icon: ExternalLink,
        onSelect: onOpenStudio,
      });
    }
    if (onJumpToOffice) {
      items.push({
        id: 'jump-office',
        label: t('review.viewInOffice'),
        icon: ExternalLink,
        onSelect: onJumpToOffice,
      });
    }
  }

  if (items.length === 0) return null;

  return (
    <ProductContextMenu
      x={position.x}
      y={position.y}
      items={items}
      onClose={onClose}
      ariaLabel={t('review.annotationsTitle')}
    />
  );
}
