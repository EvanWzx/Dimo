import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewAnnotation, ReviewTextRangeAnchor } from 'shared/types';

import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';
import { ReviewContextMenu } from '../ReviewContextMenu';
import type { ReviewContextMenuTarget } from '../reviewMenuTarget';

const writeTextToClipboard = vi.fn().mockResolvedValue(true);
vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: (text: string) => writeTextToClipboard(text),
}));

function textAnchor(
  overrides: Partial<ReviewTextRangeAnchor> = {}
): ReviewTextRangeAnchor {
  return {
    v: 1,
    file_path: 'src/example.ts',
    side: 'new',
    start_line: 3,
    end_line: 5,
    quote: 'changed line',
    hunk_header: '@@ -1,5 +1,5 @@',
    head_sha256: 'sha-head',
    base_label: 'branch_base',
    ...overrides,
  };
}

function annotation(
  id: string,
  overrides: Partial<ReviewAnnotation> = {}
): ReviewAnnotation {
  return {
    id,
    work_item_id: 'wi-1',
    review_round: 1,
    anchor_kind: 'text_range',
    anchor: textAnchor(),
    artifact_id: null,
    body: `body ${id}`,
    state: 'open',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function renderMenu(
  target: ReviewContextMenuTarget,
  surface: 'diff_or_image' | 'annotation_item' | 'queue_row',
  handlers: Record<string, ReturnType<typeof vi.fn>> = {}
) {
  const onClose = handlers.onClose ?? vi.fn();
  render(
    <ReviewContextMenu
      surface={surface}
      position={{ x: 10, y: 10 }}
      target={target}
      onClose={onClose}
      onAddAnnotation={handlers.onAddAnnotation}
      onEditAnnotation={handlers.onEditAnnotation}
      onToggleResolve={handlers.onToggleResolve}
      onDeleteAnnotation={handlers.onDeleteAnnotation}
      onOpenStudio={handlers.onOpenStudio}
      onJumpToOffice={handlers.onJumpToOffice}
    />
  );
  return { onClose };
}

function masterContextCalls() {
  const spy = useFloatingMasterStore.getState().openWithContext;
  return (spy as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
    (call) => call[0] as Record<string, unknown>
  );
}

describe('ReviewContextMenu', () => {
  const originalOpenWithContext =
    useFloatingMasterStore.getState().openWithContext;

  beforeEach(() => {
    vi.clearAllMocks();
    useFloatingMasterStore.setState({
      openWithContext: vi.fn(),
    });
  });

  afterEach(() => {
    useFloatingMasterStore.setState({
      openWithContext: originalOpenWithContext,
    });
  });

  it('diff_or_image surface lists add-annotation, ask-master and copy-location with short labels', () => {
    const onAddAnnotation = vi.fn();
    renderMenu(
      {
        workItemId: 'wi-1',
        projectId: 'proj-1',
        location: {
          kind: 'text_range',
          filePath: 'src/example.ts',
          side: 'new',
          startLine: 3,
          endLine: 5,
          quote: 'changed line',
          baseLabel: 'branch_base',
        },
      },
      'diff_or_image',
      { onAddAnnotation }
    );

    expect(
      screen.getByRole('menuitem', { name: '添加批注' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '问 Master' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '复制位置' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: '添加批注' }));
    expect(onAddAnnotation).toHaveBeenCalledTimes(1);
  });

  it('ask-Master carries file path, line range and work item id plus provenance hint when an artifact id exists', () => {
    renderMenu(
      {
        workItemId: 'wi-1',
        projectId: 'proj-1',
        artifactId: 'artifact-9',
        location: {
          kind: 'text_range',
          filePath: 'src/example.ts',
          artifactId: 'artifact-9',
          side: 'new',
          startLine: 3,
          endLine: 5,
          quote: 'changed line',
          hunkText: '+changed line',
          baseLabel: 'branch_base',
        },
      },
      'diff_or_image'
    );

    fireEvent.click(screen.getByRole('menuitem', { name: '问 Master' }));

    const calls = masterContextCalls();
    expect(calls).toHaveLength(1);
    const ctx = calls[0];
    expect(ctx.kind).toBe('work_item');
    expect(ctx.workItemId).toBe('wi-1');
    expect(ctx.projectId).toBe('proj-1');
    expect(ctx.artifactId).toBe('artifact-9');
    expect(ctx.artifactPath).toBe('src/example.ts');
    const prefill = ctx.promptPrefill as string;
    expect(prefill).toContain('src/example.ts');
    expect(prefill).toContain('3');
    expect(prefill).toContain('5');
    expect(prefill).toContain('work_item_id=wi-1');
    expect(prefill).toContain('ops_inspect_artifact_provenance');
    expect(prefill).toContain('artifact-9');
    expect(prefill).toContain('+changed line');
  });

  it('ask-Master omits the artifact id and provenance hint when no artifact id exists', () => {
    renderMenu(
      {
        workItemId: 'wi-legacy',
        projectId: 'proj-1',
        artifactId: null,
        location: {
          kind: 'text_range',
          filePath: 'src/example.ts',
          side: 'new',
          startLine: 3,
          endLine: 5,
          quote: 'changed line',
          baseLabel: 'branch_base',
        },
      },
      'diff_or_image'
    );

    fireEvent.click(screen.getByRole('menuitem', { name: '问 Master' }));

    const calls = masterContextCalls();
    expect(calls).toHaveLength(1);
    const ctx = calls[0];
    expect(ctx.artifactId).toBeUndefined();
    const prefill = ctx.promptPrefill as string;
    expect(prefill).toContain('work_item_id=wi-legacy');
    expect(prefill).not.toContain('ops_inspect_artifact_provenance');
  });

  it('copy-location writes the plain file/line text to the clipboard', () => {
    renderMenu(
      {
        workItemId: 'wi-1',
        location: {
          kind: 'text_range',
          filePath: 'src/example.ts',
          side: 'new',
          startLine: 3,
          endLine: 5,
          quote: 'changed line',
          baseLabel: 'branch_base',
        },
      },
      'diff_or_image'
    );

    fireEvent.click(screen.getByRole('menuitem', { name: '复制位置' }));
    expect(writeTextToClipboard).toHaveBeenCalledWith('src/example.ts L3-5');
  });

  it('annotation_item surface exposes edit/resolve/delete for open annotations', () => {
    const onEditAnnotation = vi.fn();
    const onToggleResolve = vi.fn();
    const onDeleteAnnotation = vi.fn();
    renderMenu(
      {
        workItemId: 'wi-1',
        annotation: annotation('ann-1'),
      },
      'annotation_item',
      { onEditAnnotation, onToggleResolve, onDeleteAnnotation }
    );

    fireEvent.click(screen.getByRole('menuitem', { name: '编辑批注' }));
    expect(onEditAnnotation).toHaveBeenCalledWith('ann-1');

    fireEvent.click(screen.getByRole('menuitem', { name: '标记已解决' }));
    expect(onToggleResolve).toHaveBeenCalledWith('ann-1', 'resolved');

    fireEvent.click(screen.getByRole('menuitem', { name: '删除批注' }));
    expect(onDeleteAnnotation).toHaveBeenCalledWith('ann-1');

    expect(
      screen.getByRole('menuitem', { name: '问 Master' })
    ).toBeInTheDocument();
  });

  it('annotation_item surface hides edit/resolve/delete for sent annotations but keeps ask-master', () => {
    renderMenu(
      {
        workItemId: 'wi-1',
        annotation: annotation('ann-sent', { state: 'sent' }),
      },
      'annotation_item',
      {
        onEditAnnotation: vi.fn(),
        onToggleResolve: vi.fn(),
        onDeleteAnnotation: vi.fn(),
      }
    );

    expect(screen.queryByRole('menuitem', { name: '编辑批注' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '标记已解决' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '删除批注' })).toBeNull();
    expect(
      screen.getByRole('menuitem', { name: '问 Master' })
    ).toBeInTheDocument();
  });

  it('annotation_item offers 重新打开 for resolved annotations', () => {
    const onToggleResolve = vi.fn();
    renderMenu(
      {
        workItemId: 'wi-1',
        annotation: annotation('ann-res', { state: 'resolved' }),
      },
      'annotation_item',
      { onToggleResolve }
    );

    fireEvent.click(screen.getByRole('menuitem', { name: '重新打开' }));
    expect(onToggleResolve).toHaveBeenCalledWith('ann-res', 'open');
  });

  it('queue_row surface exposes open-studio and jump-to-office only', () => {
    const onOpenStudio = vi.fn();
    const onJumpToOffice = vi.fn();
    renderMenu(
      { workItemId: 'wi-1', projectId: 'proj-1' },
      'queue_row',
      { onOpenStudio, onJumpToOffice }
    );

    fireEvent.click(screen.getByRole('menuitem', { name: '打开审阅台' }));
    expect(onOpenStudio).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('menuitem', { name: '在办公室查看' }));
    expect(onJumpToOffice).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menuitem', { name: '问 Master' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '添加批注' })).toBeNull();
  });
});
