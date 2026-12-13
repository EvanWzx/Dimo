import { fireEvent, render, screen } from '@testing-library/react';
import { HotkeysProvider, useHotkeysContext } from 'react-hotkeys-hook';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ReviewProvider,
  useReview,
  type ReviewComment,
  type ReviewDraft,
} from '@/contexts/ReviewProvider';
import { DiffSide } from '@/types/diff';
import { CommentWidgetLine } from './CommentWidgetLine';

/**
 * Lightweight stand-in for the Astryx composer mirroring the production
 * contract (value/onChange/onSubmit, Cmd/Ctrl+Enter submits). The real
 * composer is a contentEditable surface that react-hotkeys-hook ignores, so
 * the mock stops propagation on its own submit path to keep the document
 * hotkey from double-firing in tests exactly as in production.
 */
vi.mock('@/components/ui/inline-markdown-composer', () => ({
  InlineMarkdownComposer: ({
    value,
    onChange,
    onSubmit,
    placeholder,
    disabled,
    autoFocus,
    className,
  }: {
    value: string;
    onChange: (value: string) => void;
    onSubmit?: () => void;
    placeholder?: string;
    disabled?: boolean;
    autoFocus?: boolean;
    className?: string;
  }) => (
    <textarea
      data-testid="composer-mock"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      autoFocus={autoFocus}
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          onSubmit?.();
        }
      }}
    />
  ),
}));

function ReviewProbe() {
  const { comments, drafts } = useReview();
  return (
    <div
      data-testid="review-probe"
      data-comments={JSON.stringify(comments)}
      data-draft-keys={JSON.stringify(Object.keys(drafts))}
    />
  );
}

function readProbe(): { comments: ReviewComment[]; draftKeys: string[] } {
  const probe = screen.getByTestId('review-probe');
  return {
    comments: JSON.parse(probe.getAttribute('data-comments') ?? '[]'),
    draftKeys: JSON.parse(probe.getAttribute('data-draft-keys') ?? '[]'),
  };
}

const WIDGET_KEY = 'src/a.ts-new-42';

function makeDraft(overrides: Partial<ReviewDraft> = {}): ReviewDraft {
  return {
    filePath: 'src/a.ts',
    side: DiffSide.New,
    lineNumber: 42,
    text: '',
    codeLine: 'const answer = 42;',
    ...overrides,
  };
}

function renderWidget(
  props: Partial<Parameters<typeof CommentWidgetLine>[0]> = {}
) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  const view = render(
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <ReviewProvider>
        <CommentWidgetLine
          draft={makeDraft()}
          widgetKey={WIDGET_KEY}
          onSave={onSave}
          onCancel={onCancel}
          {...props}
        />
        <ReviewProbe />
      </ReviewProvider>
    </HotkeysProvider>
  );
  return { onSave, onCancel, ...view };
}

describe('CommentWidgetLine regression (legacy attempt review flow)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the draft text and legacy button labels', () => {
    renderWidget({ draft: makeDraft({ text: 'seeded draft' }) });
    expect(screen.getByTestId('composer-mock')).toHaveValue('seeded draft');
    expect(
      screen.getByRole('button', { name: '添加评审评论' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('keeps the save button disabled for empty or blank text', () => {
    renderWidget();
    const saveButton = screen.getByRole('button', { name: '添加评审评论' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByTestId('composer-mock'), {
      target: { value: '   ' },
    });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByTestId('composer-mock'), {
      target: { value: 'worth saying' },
    });
    expect(saveButton).toBeEnabled();
  });

  it('writes the trimmed comment into the review context on save', () => {
    const { onSave } = renderWidget({
      draft: makeDraft({ text: '  looks wrong  ' }),
    });

    fireEvent.click(screen.getByRole('button', { name: '添加评审评论' }));

    const { comments, draftKeys } = readProbe();
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      filePath: 'src/a.ts',
      side: DiffSide.New,
      lineNumber: 42,
      text: 'looks wrong',
      codeLine: 'const answer = 42;',
    });
    // The widget draft is cleared and the host widget closed.
    expect(draftKeys).not.toContain(WIDGET_KEY);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('closes without writing when saving blank text', () => {
    const { onSave } = renderWidget({ draft: makeDraft({ text: '   ' }) });

    // The button stays disabled for blank text, but the composer submit
    // path (Cmd/Ctrl+Enter) still closes the widget without a comment —
    // the exact legacy behavior.
    fireEvent.keyDown(screen.getByTestId('composer-mock'), {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
    });

    const { comments, draftKeys } = readProbe();
    expect(comments).toHaveLength(0);
    expect(draftKeys).not.toContain(WIDGET_KEY);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('submits non-empty text on Cmd/Ctrl+Enter inside the composer', () => {
    const { onSave } = renderWidget({
      draft: makeDraft({ text: 'keyboard comment' }),
    });

    fireEvent.keyDown(screen.getByTestId('composer-mock'), {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
    });

    const { comments } = readProbe();
    expect(comments).toHaveLength(1);
    expect(comments[0].text).toBe('keyboard comment');
    expect(onSave).toHaveBeenCalled();
  });

  it('clears the draft and closes on cancel without writing', () => {
    const { onCancel, onSave } = renderWidget({
      draft: makeDraft({ text: 'discard me' }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const { comments, draftKeys } = readProbe();
    expect(comments).toHaveLength(0);
    expect(draftKeys).not.toContain(WIDGET_KEY);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('cancels through the Escape hotkey of the edit-comment scope', () => {
    const { onCancel } = renderWidget({ draft: makeDraft({ text: 'draft' }) });

    fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });

    expect(onCancel).toHaveBeenCalledTimes(1);
    const { draftKeys } = readProbe();
    expect(draftKeys).not.toContain(WIDGET_KEY);
  });

  it('activates the edit-comment scope while mounted and releases it on unmount', () => {
    function ScopeProbe() {
      const { activeScopes } = useHotkeysContext();
      return (
        <div
          data-testid="scope-probe"
          data-scopes={JSON.stringify(activeScopes)}
        />
      );
    }
    function readScopes(): string[] {
      return JSON.parse(
        screen.getByTestId('scope-probe').getAttribute('data-scopes') ?? '[]'
      );
    }
    const view = render(
      <HotkeysProvider initiallyActiveScopes={['global']}>
        <ReviewProvider>
          <CommentWidgetLine
            draft={makeDraft()}
            widgetKey={WIDGET_KEY}
            onSave={() => {}}
            onCancel={() => {}}
          />
          <ScopeProbe />
        </ReviewProvider>
      </HotkeysProvider>
    );

    expect(readScopes()).toContain('edit-comment');

    view.rerender(
      <HotkeysProvider initiallyActiveScopes={['global']}>
        <ReviewProvider>
          <ScopeProbe />
        </ReviewProvider>
      </HotkeysProvider>
    );

    expect(readScopes()).not.toContain('edit-comment');
    view.unmount();
  });
});
