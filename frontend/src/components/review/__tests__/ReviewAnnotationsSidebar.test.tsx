import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewAnnotation, ReviewTextRangeAnchor } from 'shared/types';

import {
  ReviewAnnotationsSidebar,
  ReviewAnnotationsSidebarContext,
} from '../ReviewAnnotationsSidebar';

vi.mock('@/components/ui/inline-markdown-composer', () => ({
  InlineMarkdownComposer: ({
    value,
    onChange,
    placeholder,
    disabled,
  }: {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
  }) => (
    <textarea
      data-testid="composer-mock"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      disabled={disabled}
    />
  ),
}));

function textAnchor(
  overrides: Partial<ReviewTextRangeAnchor> = {}
): ReviewTextRangeAnchor {
  return {
    v: 1,
    file_path: 'src/example.ts',
    side: 'new',
    start_line: 3,
    end_line: 3,
    quote: 'changed line 3',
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

function renderSidebar(
  annotations: ReviewAnnotation[],
  props: Partial<Parameters<typeof ReviewAnnotationsSidebar>[0]> = {},
  controller: { currentRound: number | null } | null = null
) {
  const callbacks = {
    onSelect: vi.fn(),
    onUpdate: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onContextMenuAnnotation: vi.fn(),
    ...props,
  };
  const controllerValue = controller
    ? {
        currentRound: controller.currentRound,
        editingId: null,
        requestEdit: vi.fn(),
        clearEditing: vi.fn(),
      }
    : null;
  const sidebar = (
    <ReviewAnnotationsSidebar
      annotations={annotations}
      currentFilesHeadSha={new Map([['src/example.ts', 'sha-head']])}
      activeAnnotationId={null}
      projectId="proj-1"
      onSelect={callbacks.onSelect}
      onUpdate={callbacks.onUpdate}
      onDelete={callbacks.onDelete}
      onContextMenuAnnotation={callbacks.onContextMenuAnnotation}
    />
  );
  render(
    controllerValue ? (
      <ReviewAnnotationsSidebarContext.Provider value={controllerValue}>
        {sidebar}
      </ReviewAnnotationsSidebarContext.Provider>
    ) : (
      sidebar
    )
  );
  return callbacks;
}

describe('ReviewAnnotationsSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('marks sent annotations read-only and hides their edit/resolve/delete actions', async () => {
    renderSidebar([
      annotation('sent-note', { state: 'sent' }),
      annotation('open-note', { created_at: '2026-01-01T00:01:00Z' }),
    ]);

    // Sent annotations are closed-state items: they live behind the
    // resolved filter, not the default open filter.
    expect(screen.queryByTestId('sidebar-annotation-sent-note')).toBeNull();
    fireEvent.click(screen.getByTestId('filter-resolved'));

    const sent = await screen.findByTestId('sidebar-annotation-sent-note');
    expect(sent).toHaveAttribute('data-readonly', 'true');
    expect(sent).toHaveTextContent('已发送');
    expect(screen.queryByTestId('edit-sent-note')).toBeNull();
    expect(screen.queryByTestId('delete-sent-note')).toBeNull();
    expect(screen.queryByTestId('resolve-sent-note')).toBeNull();

    fireEvent.click(screen.getByTestId('filter-open'));
    const open = await screen.findByTestId('sidebar-annotation-open-note');
    expect(open).not.toHaveAttribute('data-readonly');
    expect(screen.getByTestId('edit-open-note')).toBeInTheDocument();
    expect(screen.getByTestId('resolve-open-note')).toBeInTheDocument();
    expect(screen.getByTestId('delete-open-note')).toBeInTheDocument();
  });

  it('marks annotations from earlier rounds as older and read-only using the controller round', async () => {
    renderSidebar(
      [
        annotation('old-note', { review_round: 1 }),
        annotation('new-note', {
          review_round: 2,
          created_at: '2026-01-01T00:01:00Z',
        }),
      ],
      {},
      { currentRound: 2 }
    );

    const older = await screen.findByTestId('sidebar-annotation-old-note');
    const current = await screen.findByTestId('sidebar-annotation-new-note');
    expect(older).toHaveAttribute('data-older', 'true');
    expect(older).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByTestId('older-badge-old-note')).toHaveTextContent(
      '较早轮次'
    );
    expect(current).not.toHaveAttribute('data-older');
    expect(current).not.toHaveAttribute('data-readonly');
    // Read-only items get no inline actions at all.
    expect(screen.queryByTestId('edit-old-note')).toBeNull();
  });

  it('resolves, reopens and deletes through the callbacks', async () => {
    const callbacks = renderSidebar([
      annotation('open-note'),
      annotation('resolved-note', {
        state: 'resolved',
        created_at: '2026-01-01T00:01:00Z',
      }),
    ]);

    fireEvent.click(await screen.findByTestId('resolve-open-note'));
    await waitFor(() =>
      expect(callbacks.onUpdate).toHaveBeenCalledWith('open-note', {
        state: 'resolved',
      })
    );

    // Resolved annotations live behind the resolved filter.
    fireEvent.click(screen.getByTestId('filter-resolved'));
    fireEvent.click(await screen.findByTestId('reopen-resolved-note'));
    await waitFor(() =>
      expect(callbacks.onUpdate).toHaveBeenCalledWith('resolved-note', {
        state: 'open',
      })
    );

    fireEvent.click(screen.getByTestId('filter-open'));
    fireEvent.click(await screen.findByTestId('delete-open-note'));
    await waitFor(() =>
      expect(callbacks.onDelete).toHaveBeenCalledWith('open-note')
    );
  });

  it('surfaces mutation errors visibly instead of swallowing them', async () => {
    const onDelete = vi.fn().mockRejectedValue(new Error('server said no'));
    renderSidebar([annotation('open-note')], { onDelete });

    fireEvent.click(await screen.findByTestId('delete-open-note'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('server said no')
    );
  });

  it('forwards right-clicks on items to the shell context-menu wiring', async () => {
    const onContextMenuAnnotation = vi.fn();
    renderSidebar([annotation('open-note')], { onContextMenuAnnotation });

    fireEvent.contextMenu(
      await screen.findByTestId('sidebar-annotation-open-note'),
      { clientX: 30, clientY: 40 }
    );
    expect(onContextMenuAnnotation).toHaveBeenCalledTimes(1);
    const [target, pos] = onContextMenuAnnotation.mock.calls[0] as [
      ReviewAnnotation,
      { x: number; y: number },
    ];
    expect(target.id).toBe('open-note');
    expect(pos).toEqual({ x: 30, y: 40 });
  });

  it('numbers annotations in creation order across filters', async () => {
    renderSidebar([
      annotation('first', { created_at: '2026-01-01T00:02:00Z' }),
      annotation('second', { created_at: '2026-01-01T00:01:00Z' }),
    ]);

    const second = await screen.findByTestId('sidebar-annotation-second');
    const first = await screen.findByTestId('sidebar-annotation-first');
    expect(second).toHaveTextContent('#1');
    expect(first).toHaveTextContent('#2');
  });

  it('filters the list between open and resolved with counts', async () => {
    renderSidebar([
      annotation('open-note'),
      annotation('resolved-note', {
        state: 'resolved',
        created_at: '2026-01-01T00:01:00Z',
      }),
    ]);

    expect(await screen.findByTestId('sidebar-annotation-open-note')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-annotation-resolved-note')).toBeNull();
    expect(screen.getByTestId('filter-open')).toHaveTextContent('1');
    expect(screen.getByTestId('filter-resolved')).toHaveTextContent('1');

    fireEvent.click(screen.getByTestId('filter-resolved'));
    expect(screen.queryByTestId('sidebar-annotation-open-note')).toBeNull();
    expect(
      await screen.findByTestId('sidebar-annotation-resolved-note')
    ).toBeInTheDocument();
  });
});
