import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  DiffModeEnum,
  DiffView,
  SplitSide,
  type DiffFile,
  type DiffHunk,
} from '@git-diff-view/react';
import { generateDiffFile } from '@git-diff-view/file';
import type {
  ReviewAnnotation,
  ReviewFileEntry,
  ReviewTextRangeAnchor,
} from 'shared/types';

import { AnchoredCommentEditor } from '@/components/diff/AnchoredCommentEditor';
import { AstryxMarkdown } from '@/components/NormalizedConversation/AstryxMarkdown';
import { useOptionalUserSystem } from '@/components/ConfigProvider';
import { Button } from '@/components/ui/button';
import { getHighLightLanguageFromPath } from '@/utils/extToLanguage';
import { getActualTheme } from '@/utils/theme';
import type { ReviewMenuTargetContext } from './reviewMenuTarget';
import {
  ReviewTextAnnotationList,
  type ReviewTextExtendData,
} from './ReviewTextAnnotationList';
import {
  findHunkForLine,
  hunkHeaderText,
  hunkText,
  lineFromContextRow,
  readPlainLine,
  splitSideToReviewSide,
  targetForHunk,
  textRangeAnchorOf,
} from './reviewTextDiffUtils';
import '@/styles/diff-style-overrides.css';
import '@/components/previews/markdownFileProse.css';

export interface ReviewTextDiffPaneProps {
  file: ReviewFileEntry;
  annotations: readonly ReviewAnnotation[];
  activeAnnotationId: string | null;
  activeHunkIndex: number;
  viewMode: 'split' | 'unified';
  markdownPreview: boolean;
  projectId: string;
  onHunkCountChange: (count: number) => void;
  onCreateAnnotation: (
    anchor: ReviewTextRangeAnchor,
    body: string
  ) => Promise<void>;
  onSelectAnnotation: (id: string) => void;
  onContextMenuTarget: (
    ctx: ReviewMenuTargetContext,
    pos: { x: number; y: number }
  ) => void;
}

function isMarkdownFile(file: ReviewFileEntry): boolean {
  const path = file.file_path.toLowerCase();
  return (
    file.media_type === 'text/markdown' ||
    path.endsWith('.md') ||
    path.endsWith('.markdown')
  );
}

/** Text review surface backed directly by `@git-diff-view` (not DiffCard). */
export function ReviewTextDiffPane({
  file,
  annotations,
  activeAnnotationId,
  activeHunkIndex,
  viewMode,
  markdownPreview,
  projectId,
  onHunkCountChange,
  onCreateAnnotation,
  onSelectAnnotation,
  onContextMenuTarget,
}: ReviewTextDiffPaneProps) {
  const { t } = useTranslation('panels');
  const userSystem = useOptionalUserSystem();
  const theme = getActualTheme(userSystem?.config?.theme);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isCreatingAnnotation, setIsCreatingAnnotation] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [previewEnabled, setPreviewEnabled] = useState(markdownPreview);

  useEffect(() => {
    setPreviewEnabled(markdownPreview);
  }, [markdownPreview, file.file_path]);

  const blockingNotice = file.snapshot_error
    ? 'snapshot'
    : file.content_omitted_by_budget
      ? 'budget'
      : file.too_large
        ? 'tooLarge'
        : null;

  const diffFile = useMemo(() => {
    if (blockingNotice) return null;
    const baseText = file.base_text ?? '';
    const headText = file.head_text ?? '';
    if (!file.base_text && !file.head_text && file.byte_size > 0) return null;
    try {
      const language =
        getHighLightLanguageFromPath(file.file_path) || 'plaintext';
      const generated = generateDiffFile(
        file.file_path,
        baseText,
        file.file_path,
        headText,
        language,
        language
      );
      generated.initTheme(theme);
      generated.initRaw();
      generated.buildSplitDiffLines();
      generated.buildUnifiedDiffLines();
      return generated;
    } catch {
      return null;
    }
  }, [blockingNotice, file, theme]);

  useEffect(() => {
    return () => {
      diffFile?._destroy?.();
    };
  }, [diffFile]);

  const hunks = useMemo(() => {
    if (!diffFile) return [] as readonly DiffHunk[];
    const rawDiffs = diffFile._getFullBundle().diffListResults ?? [];
    return rawDiffs.flatMap((rawDiff) => rawDiff.hunks);
  }, [diffFile]);

  const hunkTargets = useMemo(
    () =>
      hunks.flatMap((hunk) => {
        const target = targetForHunk(hunk);
        return target ? [target] : [];
      }),
    [hunks]
  );

  useEffect(() => {
    onHunkCountChange(hunkTargets.length);
  }, [hunkTargets.length, onHunkCountChange]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !diffFile) return;
    container
      .querySelectorAll('[data-review-active-hunk]')
      .forEach((element) => element.removeAttribute('data-review-active-hunk'));
    const target = hunkTargets[activeHunkIndex];
    if (!target) return;
    const side = target.side === 'old' ? SplitSide.old : SplitSide.new;
    const rowIndex =
      viewMode === 'split'
        ? diffFile.getSplitLineIndexByLineNumber(target.lineNumber, side)
        : diffFile.getUnifiedLineIndexByLineNumber(target.lineNumber, side);
    if (rowIndex == null || rowIndex < 0) return;
    const renderedLine = rowIndex + 1;
    const rows = Array.from(
      container.querySelectorAll<HTMLTableRowElement>(
        `tr[data-line="${renderedLine}"][data-state="diff"], tr[data-line="${renderedLine}"][data-state="plain"]`
      )
    );
    rows.forEach((row) => row.setAttribute('data-review-active-hunk', 'true'));
    const firstRow = rows[0];
    if (firstRow && typeof firstRow.scrollIntoView === 'function') {
      firstRow.scrollIntoView({ block: 'center' });
    }
  }, [activeHunkIndex, diffFile, hunkTargets, viewMode]);

  useEffect(() => {
    if (!activeAnnotationId || !containerRef.current) return;
    const element = Array.from(
      containerRef.current.querySelectorAll<HTMLElement>(
        '[data-review-annotation-id]'
      )
    ).find(
      (candidate) =>
        candidate.getAttribute('data-review-annotation-id') === activeAnnotationId
    );
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'center' });
    }
  }, [activeAnnotationId, annotations]);

  const currentRound = useMemo(
    () =>
      annotations.reduce(
        (round, annotation) => Math.max(round, annotation.review_round),
        1
      ),
    [annotations]
  );

  const fileTextAnnotations = useMemo(() => {
    return annotations.flatMap((annotation) => {
      const anchor = textRangeAnchorOf(annotation);
      return anchor?.file_path === file.file_path
        ? [{ annotation, anchor }]
        : [];
    });
  }, [annotations, file.file_path]);

  const extendData = useMemo(() => {
    const oldFile: Record<string, { data: ReviewTextExtendData }> = {};
    const newFile: Record<string, { data: ReviewTextExtendData }> = {};
    for (const { annotation, anchor } of fileTextAnnotations) {
      const key = String(anchor.end_line);
      const target = anchor.side === 'old' ? oldFile : newFile;
      const existing = target[key]?.data.annotations ?? [];
      target[key] = {
        data: {
          annotations: [...existing, annotation],
          currentRound,
        },
      };
    }
    return { oldFile, newFile };
  }, [currentRound, fileTextAnnotations]);

  const handleAddWidgetClick = useCallback(() => {
    setCreateError(null);
  }, []);

  const renderWidgetLine = useCallback(
    ({
      diffFile: instance,
      side,
      lineNumber,
      onClose,
    }: {
      diffFile: DiffFile;
      side: SplitSide;
      lineNumber: number;
      onClose: () => void;
    }) => {
      const reviewSide = splitSideToReviewSide(side);
      const quote = readPlainLine(instance, lineNumber, reviewSide);
      const hunk = findHunkForLine(hunks, lineNumber, reviewSide);
      const buildAnchor = (): ReviewTextRangeAnchor => ({
        v: 1,
        file_path: file.file_path,
        side: reviewSide,
        start_line: lineNumber,
        end_line: lineNumber,
        quote,
        hunk_header: hunk ? hunkHeaderText(hunk) : null,
        head_sha256: file.head_sha256 ?? '',
        base_label: file.base_label,
      });
      return (
        <div
          className="max-w-2xl py-2 pr-3"
          data-testid="text-annotation-composer"
        >
          <AnchoredCommentEditor
            projectId={projectId}
            autoFocus
            isSubmitting={isCreatingAnnotation}
            submitLabel={t('review.addAnnotation')}
            cancelLabel={t('review.cancel')}
            onCancel={onClose}
            onSave={async (body) => {
              setIsCreatingAnnotation(true);
              setCreateError(null);
              try {
                await onCreateAnnotation(buildAnchor(), body);
                onClose();
              } catch (error) {
                setCreateError(
                  error instanceof Error ? error.message : String(error)
                );
              } finally {
                setIsCreatingAnnotation(false);
              }
            }}
          />
          {createError ? (
            <p className="mt-1 text-xs text-destructive" role="alert">
              {createError}
            </p>
          ) : null}
        </div>
      );
    },
    [
      createError,
      file,
      hunks,
      isCreatingAnnotation,
      onCreateAnnotation,
      projectId,
      t,
    ]
  );

  const renderExtendLine = useCallback(
    ({ data }: { data: ReviewTextExtendData }) => (
      <ReviewTextAnnotationList
        data={data}
        file={file}
        activeAnnotationId={activeAnnotationId}
        onSelectAnnotation={onSelectAnnotation}
        onContextMenuTarget={onContextMenuTarget}
      />
    ),
    [activeAnnotationId, file, onContextMenuTarget, onSelectAnnotation]
  );

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!diffFile || !(event.target instanceof HTMLElement)) return;
      const row = event.target.closest<HTMLTableRowElement>('tr[data-line]');
      const position = { x: event.clientX, y: event.clientY };
      const location = row ? lineFromContextRow(row, viewMode) : null;
      event.preventDefault();
      if (!location) {
        onContextMenuTarget(
          {
            kind: 'file',
            filePath: file.file_path,
            artifactId: file.artifact_id,
            headSha256: file.head_sha256,
            baseLabel: file.base_label,
          },
          position
        );
        return;
      }
      const hunk = findHunkForLine(hunks, location.lineNumber, location.side);
      onContextMenuTarget(
        {
          kind: 'text_range',
          filePath: file.file_path,
          artifactId: file.artifact_id,
          side: location.side,
          startLine: location.lineNumber,
          endLine: location.lineNumber,
          quote: readPlainLine(diffFile, location.lineNumber, location.side),
          hunkHeader: hunk ? hunkHeaderText(hunk) : null,
          hunkText: hunk ? hunkText(hunk) : undefined,
          headSha256: file.head_sha256,
          baseLabel: file.base_label,
        },
        position
      );
    },
    [diffFile, file, hunks, onContextMenuTarget, viewMode]
  );

  const isMarkdown = isMarkdownFile(file);
  const showPreview = isMarkdown && previewEnabled && !blockingNotice;
  const hunkCount = hunkTargets.length;
  const activeHunkLabel = `${
    hunkCount > 0 ? Math.min(Math.max(activeHunkIndex + 1, 1), hunkCount) : 0
  }/${hunkCount}`;

  return (
    <section
      ref={containerRef}
      className="review-text-diff-pane flex h-full min-h-0 flex-col bg-background text-foreground"
      data-testid="review-text-diff-pane"
      data-hunk-count={hunkCount}
      onContextMenu={handleContextMenu}
    >
      <style>{`.review-text-diff-pane tr[data-review-active-hunk] td{box-shadow:inset 0 0 0 1px hsl(var(--primary));}`}</style>
      <div className="flex min-h-8 items-center justify-end gap-2 border-b border-border px-3 py-1">
        {isMarkdown && !blockingNotice ? (
          <Button
            type="button"
            size="xs"
            variant={previewEnabled ? 'secondary' : 'ghost'}
            aria-pressed={previewEnabled}
            data-testid="markdown-preview-toggle"
            onClick={() => setPreviewEnabled((current) => !current)}
          >
            {t('review.markdownPreview')}
          </Button>
        ) : null}
        <span
          className="text-xs text-muted-foreground tabular-nums"
          aria-label={t('review.hunkPosition')}
        >
          {activeHunkLabel}
        </span>
      </div>
      {blockingNotice ? (
        <div className="m-3 rounded-md border border-border bg-card px-3 py-2 text-sm" role="alert">
          <p className="font-medium text-foreground">
            {blockingNotice === 'snapshot'
              ? t('review.snapshotError')
              : blockingNotice === 'budget'
                ? t('review.contentOmittedByBudget')
                : t('review.fileTooLarge')}
          </p>
          {file.snapshot_error ? (
            <p className="mt-1 break-words text-xs text-muted-foreground">
              {file.snapshot_error}
            </p>
          ) : null}
        </div>
      ) : showPreview ? (
        <div
          className="min-h-0 flex-1 overflow-auto px-6 py-4"
          data-testid="markdown-preview"
          aria-readonly="true"
        >
          <AstryxMarkdown
            className="markdown-file-prose"
            value={file.head_text ?? ''}
            stripFrontmatter
          />
        </div>
      ) : diffFile ? (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="review-diff-view">
          <DiffView<ReviewTextExtendData>
            diffFile={diffFile}
            diffViewTheme={theme}
            diffViewHighlight
            diffViewMode={
              viewMode === 'split' ? DiffModeEnum.Split : DiffModeEnum.Unified
            }
            diffViewFontSize={12}
            diffViewAddWidget
            onAddWidgetClick={handleAddWidgetClick}
            renderWidgetLine={renderWidgetLine}
            extendData={extendData}
            renderExtendLine={renderExtendLine}
          />
        </div>
      ) : (
        <div className="m-3 rounded-md border border-border bg-card px-3 py-2 text-sm text-muted-foreground" role="alert">
          {t('review.diffUnavailable')}
        </div>
      )}
    </section>
  );
}
