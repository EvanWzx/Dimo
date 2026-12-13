import type { MouseEvent as ReactMouseEvent } from 'react';
import type { ReviewAnnotation, ReviewFileEntry } from 'shared/types';

import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import type { ReviewMenuTargetContext } from './reviewMenuTarget';
import { textRangeAnchorOf } from './reviewTextDiffUtils';

export interface ReviewTextExtendData {
  annotations: readonly ReviewAnnotation[];
  currentRound: number;
}

function annotationStateLabel(state: ReviewAnnotation['state']): string {
  if (state === 'sent') return i18n.t('panels:review.annotationStateSent');
  if (state === 'resolved') {
    return i18n.t('panels:review.annotationStateResolved');
  }
  return i18n.t('panels:review.annotationStateOpen');
}

/** Inline rows rendered by `@git-diff-view` extend rows beneath anchored lines. */
export function ReviewTextAnnotationList({
  data,
  file,
  activeAnnotationId,
  onSelectAnnotation,
  onContextMenuTarget,
}: {
  data: ReviewTextExtendData;
  file: ReviewFileEntry;
  activeAnnotationId: string | null;
  onSelectAnnotation: (id: string) => void;
  onContextMenuTarget: (
    ctx: ReviewMenuTargetContext,
    pos: { x: number; y: number }
  ) => void;
}) {
  return (
    <div className="flex flex-col gap-2 py-2 pr-3">
      {data.annotations.map((annotation) => {
        const anchor = textRangeAnchorOf(annotation);
        if (!anchor) return null;
        const isSent = annotation.state === 'sent';
        const isOlder = annotation.review_round < data.currentRound;
        const isActive = annotation.id === activeAnnotationId;
        const lineLabel = `L${anchor.start_line}${
          anchor.end_line !== anchor.start_line ? `–${anchor.end_line}` : ''
        }`;
        const emitContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
          event.preventDefault();
          event.stopPropagation();
          onContextMenuTarget(
            {
              kind: 'text_range',
              filePath: file.file_path,
              artifactId: file.artifact_id,
              side: anchor.side,
              startLine: anchor.start_line,
              endLine: anchor.end_line,
              quote: anchor.quote,
              hunkHeader: anchor.hunk_header,
              headSha256: file.head_sha256,
              baseLabel: file.base_label,
              annotation,
            },
            { x: event.clientX, y: event.clientY }
          );
        };
        return (
          <article
            key={annotation.id}
            data-testid={`text-annotation-${annotation.id}`}
            data-review-annotation-id={annotation.id}
            data-readonly={isSent || undefined}
            data-older={isOlder || undefined}
            data-active={isActive || undefined}
            tabIndex={0}
            className={cn(
              'max-w-xl cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-left text-sm text-card-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              isActive && 'border-primary'
            )}
            onClick={() => onSelectAnnotation(annotation.id)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onSelectAnnotation(annotation.id);
              }
            }}
            onContextMenu={emitContextMenu}
          >
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono tabular-nums">{lineLabel}</span>
              <span>{annotationStateLabel(annotation.state)}</span>
              {isOlder ? <span>{i18n.t('panels:review.olderRound')}</span> : null}
            </div>
            {anchor.quote ? (
              <blockquote className="mt-1 border-l-2 border-border pl-2 font-mono text-xs text-muted-foreground">
                {anchor.quote}
              </blockquote>
            ) : null}
            <p className="mt-1 whitespace-pre-wrap text-sm">{annotation.body}</p>
          </article>
        );
      })}
    </div>
  );
}
