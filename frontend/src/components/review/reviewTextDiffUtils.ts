import {
  DiffLineType,
  SplitSide,
  type DiffFile,
  type DiffHunk,
} from '@git-diff-view/react';
import type {
  ReviewAnnotation,
  ReviewSide,
  ReviewTextRangeAnchor,
} from 'shared/types';

import { stripLineEnding } from '@/utils/string';

export interface HunkTarget {
  side: ReviewSide;
  lineNumber: number;
  hunk: DiffHunk;
}

export function textRangeAnchorOf(
  annotation: ReviewAnnotation
): ReviewTextRangeAnchor | null {
  if (annotation.anchor_kind !== 'text_range') return null;
  const anchor = annotation.anchor as ReviewTextRangeAnchor;
  if (
    typeof anchor?.start_line !== 'number' ||
    typeof anchor?.end_line !== 'number'
  ) {
    return null;
  }
  return anchor;
}

export function hunkHeaderText(hunk: DiffHunk): string {
  return (
    hunk.lines.find((line) => line.type === DiffLineType.Hunk)?.text ??
    hunk.header.toDiffLineRepresentation()
  );
}

export function hunkText(hunk: DiffHunk): string {
  return hunk.lines
    .map((line) => {
      if (line.type === DiffLineType.Hunk) return `${line.text}\n`;
      const prefix =
        line.type === DiffLineType.Add
          ? '+'
          : line.type === DiffLineType.Delete
            ? '-'
            : ' ';
      return `${prefix}${line.text.endsWith('\n') ? line.text : `${line.text}\n`}`;
    })
    .join('');
}

export function findHunkForLine(
  hunks: readonly DiffHunk[],
  lineNumber: number,
  side: ReviewSide
): DiffHunk | null {
  return (
    hunks.find((hunk) => {
      const start =
        side === 'old' ? hunk.header.oldStartLine : hunk.header.newStartLine;
      const count =
        side === 'old' ? hunk.header.oldLineCount : hunk.header.newLineCount;
      return count > 0 && lineNumber >= start && lineNumber < start + count;
    }) ?? null
  );
}

/** First changed line in a hunk; context is the fallback for pure moves. */
export function targetForHunk(hunk: DiffHunk): HunkTarget | null {
  const addition = hunk.lines.find(
    (line) => line.type === DiffLineType.Add && line.newLineNumber != null
  );
  if (addition?.newLineNumber != null) {
    return { side: 'new', lineNumber: addition.newLineNumber, hunk };
  }
  const deletion = hunk.lines.find(
    (line) => line.type === DiffLineType.Delete && line.oldLineNumber != null
  );
  if (deletion?.oldLineNumber != null) {
    return { side: 'old', lineNumber: deletion.oldLineNumber, hunk };
  }
  const context = hunk.lines.find(
    (line) => line.type === DiffLineType.Context && line.newLineNumber != null
  );
  if (context?.newLineNumber != null) {
    return { side: 'new', lineNumber: context.newLineNumber, hunk };
  }
  return null;
}

export function readPlainLine(
  diffFile: DiffFile,
  lineNumber: number,
  side: ReviewSide
): string {
  try {
    const rawLine =
      side === 'old'
        ? diffFile.getOldPlainLine(lineNumber)
        : diffFile.getNewPlainLine(lineNumber);
    return rawLine?.value === undefined ? '' : stripLineEnding(rawLine.value);
  } catch {
    return '';
  }
}

export function splitSideToReviewSide(side: SplitSide): ReviewSide {
  return side === SplitSide.old ? 'old' : 'new';
}

/** Resolves the semantic file line represented by one rendered diff row. */
export function lineFromContextRow(
  row: HTMLTableRowElement,
  viewMode: 'split' | 'unified'
): { side: ReviewSide; lineNumber: number } | null {
  if (viewMode === 'split') {
    const side =
      row.dataset.side === 'old'
        ? 'old'
        : row.dataset.side === 'new'
          ? 'new'
          : null;
    const raw = row
      .querySelector('[data-line-num]')
      ?.getAttribute('data-line-num');
    const lineNumber = raw ? Number(raw) : NaN;
    return side && Number.isFinite(lineNumber) && lineNumber > 0
      ? { side, lineNumber }
      : null;
  }
  const newRaw = row
    .querySelector('[data-line-new-num]')
    ?.getAttribute('data-line-new-num');
  const oldRaw = row
    .querySelector('[data-line-old-num]')
    ?.getAttribute('data-line-old-num');
  const newLine = newRaw ? Number(newRaw) : NaN;
  const oldLine = oldRaw ? Number(oldRaw) : NaN;
  if (Number.isFinite(newLine) && newLine > 0) {
    return { side: 'new', lineNumber: newLine };
  }
  if (Number.isFinite(oldLine) && oldLine > 0) {
    return { side: 'old', lineNumber: oldLine };
  }
  return null;
}
