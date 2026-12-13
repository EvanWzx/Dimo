import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ReviewFileEntry } from 'shared/types';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ReviewStudioHeaderProps {
  title: string | null;
  projectName?: string;
  currentRound: number;
  statusLabel: string | null;
  includesNonBotChanges: boolean;
  files: readonly ReviewFileEntry[];
  activeFilePath: string | null;
  onSelectFile: (filePath: string) => void;
  showHunkNav: boolean;
  hunkCurrent: number;
  hunkCount: number;
  onPrevHunk: () => void;
  onNextHunk: () => void;
  viewMode: 'split' | 'unified';
  onViewModeChange: (mode: 'split' | 'unified') => void;
  onJumpToOffice?: () => void;
}

/** Studio header: work-item meta, file tabs, hunk navigator, office jump. */
export function ReviewStudioHeader({
  title,
  projectName,
  currentRound,
  statusLabel,
  includesNonBotChanges,
  files,
  activeFilePath,
  onSelectFile,
  showHunkNav,
  hunkCurrent,
  hunkCount,
  onPrevHunk,
  onNextHunk,
  viewMode,
  onViewModeChange,
  onJumpToOffice,
}: ReviewStudioHeaderProps) {
  const { t } = useTranslation('panels');
  return (
    <header className="border-b border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-sm font-semibold">{title ?? '…'}</h1>
        {projectName ? (
          <span className="text-xs text-muted-foreground">{projectName}</span>
        ) : null}
        <span className="text-xs text-muted-foreground tabular-nums">
          {t('review.roundLabel', { round: currentRound })}
        </span>
        {statusLabel ? (
          <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
            {statusLabel}
          </span>
        ) : null}
        {includesNonBotChanges ? (
          <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
            {t('review.includesNonBotChanges')}
          </span>
        ) : null}
        <span className="ml-auto" />
        {onJumpToOffice ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="jump-to-office"
            onClick={onJumpToOffice}
          >
            {t('review.viewInOffice')}
          </Button>
        ) : null}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {files.map((file) => (
            <button
              key={file.file_path}
              type="button"
              data-testid={`file-tab-${file.file_path}`}
              aria-pressed={activeFilePath === file.file_path}
              className={cn(
                'max-w-56 shrink-0 truncate rounded-md border px-2 py-1 font-mono text-xs transition-colors',
                activeFilePath === file.file_path
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground'
              )}
              title={file.file_path}
              onClick={() => onSelectFile(file.file_path)}
            >
              {file.file_path}
            </button>
          ))}
        </div>
        {showHunkNav ? (
          <div className="flex items-center gap-1" data-testid="hunk-navigator">
            <span className="text-xs text-muted-foreground tabular-nums">
              {t('review.hunkCounter', {
                current: hunkCurrent,
                total: hunkCount,
              })}
            </span>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              aria-label={t('review.previousHunk')}
              data-testid="hunk-prev"
              disabled={hunkCount === 0}
              onClick={onPrevHunk}
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              aria-label={t('review.nextHunk')}
              data-testid="hunk-next"
              disabled={hunkCount === 0}
              onClick={onNextHunk}
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : null}
        {showHunkNav ? (
          <div className="flex items-center gap-1">
            {(['split', 'unified'] as const).map((mode) => (
              <Button
                key={mode}
                type="button"
                size="xs"
                variant={viewMode === mode ? 'secondary' : 'ghost'}
                aria-pressed={viewMode === mode}
                data-testid={`view-mode-${mode}`}
                onClick={() => onViewModeChange(mode)}
              >
                {mode === 'split'
                  ? t('review.viewSplit')
                  : t('review.viewUnified')}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </header>
  );
}
