import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewAnnotation,
  ReviewFileEntry,
  ReviewTextRangeAnchor,
} from 'shared/types';

import { ReviewTextDiffPane } from '../ReviewTextDiffPane';

vi.mock('@/components/ui/inline-markdown-composer', () => ({
  InlineMarkdownComposer: ({
    value,
    onChange,
    onSubmit,
    placeholder,
    disabled,
    autoFocus,
  }: {
    value: string;
    onChange: (value: string) => void;
    onSubmit?: () => void;
    placeholder?: string;
    disabled?: boolean;
    autoFocus?: boolean;
  }) => (
    <textarea
      data-testid="composer-mock"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      autoFocus={autoFocus}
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

vi.mock('@/components/NormalizedConversation/AstryxMarkdown', () => ({
  AstryxMarkdown: ({
    value,
    className,
  }: {
    value: string;
    className?: string;
  }) => (
    <div data-testid="astryx-markdown" className={className}>
      {value}
    </div>
  ),
}));

function twoHunkContents() {
  const baseLines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
  const headLines = [...baseLines];
  headLines[2] = 'changed line 3';
  headLines[24] = 'changed line 25';
  return { baseText: `${baseLines.join('\n')}\n`, headText: `${headLines.join('\n')}\n` };
}

function textFile(overrides: Partial<ReviewFileEntry> = {}): ReviewFileEntry {
  const { baseText, headText } = twoHunkContents();
  return {
    file_path: 'src/example.ts',
    artifact_id: null,
    kind: 'text',
    media_type: 'text/plain',
    base_label: 'branch_base',
    byte_size: headText.length,
    base_byte_size: baseText.length,
    head_sha256: 'sha-head',
    too_large: false,
    content_omitted_by_budget: false,
    snapshot_error: null,
    base_text: baseText,
    head_text: headText,
    ...overrides,
  };
}

function textAnnotation(
  id: string,
  overrides: Partial<ReviewAnnotation> = {},
  anchorOverrides: Partial<ReviewTextRangeAnchor> = {}
): ReviewAnnotation {
  return {
    id,
    work_item_id: 'wi-1',
    review_round: 1,
    anchor_kind: 'text_range',
    anchor: {
      v: 1,
      file_path: 'src/example.ts',
      side: 'new',
      start_line: 3,
      end_line: 3,
      quote: 'changed line 3',
      hunk_header: '@@ -1,5 +1,5 @@',
      head_sha256: 'sha-head',
      base_label: 'branch_base',
      ...anchorOverrides,
    },
    body: `body ${id}`,
    state: 'open',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function paneElement(
  file: ReviewFileEntry,
  props: Partial<Parameters<typeof ReviewTextDiffPane>[0]> = {},
  callbacks: Record<string, ReturnType<typeof vi.fn>> = {}
) {
  const onHunkCountChange = callbacks.onHunkCountChange ?? vi.fn();
  const onCreateAnnotation = callbacks.onCreateAnnotation ?? vi.fn().mockResolvedValue(undefined);
  const onSelectAnnotation = callbacks.onSelectAnnotation ?? vi.fn();
  const onContextMenuTarget = callbacks.onContextMenuTarget ?? vi.fn();
  return (
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <ReviewTextDiffPane
        file={file}
        annotations={[]}
        activeAnnotationId={null}
        activeHunkIndex={0}
        viewMode="split"
        markdownPreview={false}
        projectId="project-1"
        onHunkCountChange={onHunkCountChange}
        onCreateAnnotation={onCreateAnnotation}
        onSelectAnnotation={onSelectAnnotation}
        onContextMenuTarget={onContextMenuTarget}
        {...props}
      />
    </HotkeysProvider>
  );
}

function renderTextPane(
  file: ReviewFileEntry,
  props: Partial<Parameters<typeof ReviewTextDiffPane>[0]> = {}
) {
  const callbacks = {
    onHunkCountChange: vi.fn(),
    onCreateAnnotation: vi.fn().mockResolvedValue(undefined),
    onSelectAnnotation: vi.fn(),
    onContextMenuTarget: vi.fn(),
  };
  const view = render(paneElement(file, props, callbacks));
  return { ...view, callbacks };
}

describe('ReviewTextDiffPane', () => {
  beforeAll(() => {
    // jsdom has no canvas implementation; `@git-diff-view` only needs text
    // measurement for line-number gutters in these DOM integration tests.
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      writable: true,
      value: (type: string) => {
        if (type !== '2d') return null;
        return {
          font: '',
          measureText: (text: string) => ({ width: text.length * 7 }),
        };
      },
    });
    // `@git-diff-view` suppresses extend-row content when its measured host
    // width is zero. jsdom never performs layout, so give it a stable width.
    Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
      configurable: true,
      writable: true,
      value: () => ({
        left: 0,
        top: 0,
        right: 500,
        bottom: 250,
        width: 500,
        height: 250,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports hunk count and moves the active-hunk marker with activeHunkIndex', async () => {
    const file = textFile();
    const { container, rerender, callbacks } = renderTextPane(file);

    await waitFor(() =>
      expect(callbacks.onHunkCountChange).toHaveBeenCalledWith(2)
    );
    await waitFor(() =>
      expect(container.querySelectorAll('[data-review-active-hunk]').length).toBeGreaterThan(0)
    );
    const firstRows = Array.from(
      container.querySelectorAll('[data-review-active-hunk]')
    ).map((row) => row.getAttribute('data-line'));

    rerender(paneElement(file, { activeHunkIndex: 1 }, callbacks));
    await waitFor(() => {
      const secondRows = Array.from(
        container.querySelectorAll('[data-review-active-hunk]')
      ).map((row) => row.getAttribute('data-line'));
      expect(secondRows.length).toBeGreaterThan(0);
      expect(secondRows).not.toEqual(firstRows);
    });
    expect(screen.getByLabelText('当前差异块位置')).toHaveTextContent('2/2');
    expect(screen.getByLabelText('当前差异块位置')).toHaveClass('tabular-nums');
  });

  it('renders SVG source as a text diff without creating an image element', async () => {
    const svgFile = textFile({
      file_path: 'assets/icon.svg',
      media_type: 'image/svg+xml',
      base_text: '<svg><path d="M0 0"/></svg>\n',
      head_text: '<svg><path d="M1 1"/></svg>\n',
    });
    const { container } = renderTextPane(svgFile);

    await waitFor(() =>
      expect(container.querySelector('tr[data-state="diff"]')).not.toBeNull()
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('M1 1');
  });

  it('exposes a read-only Markdown preview toggle', async () => {
    const markdownFile = textFile({
      file_path: 'docs/note.md',
      media_type: 'text/markdown',
      head_text: '# Heading\n\n- [ ] task\n',
    });
    renderTextPane(markdownFile);

    const toggle = screen.getByTestId('markdown-preview-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const preview = await screen.findByTestId('markdown-preview');
    expect(preview).toHaveAttribute('aria-readonly', 'true');
    expect(screen.getByTestId('astryx-markdown')).toHaveTextContent('Heading');
    expect(preview.querySelector('textarea, [contenteditable="true"]')).toBeNull();
  });

  it('creates a text-range annotation from the diff add-widget', async () => {
    const file = textFile();
    const { container, callbacks } = renderTextPane(file);
    await waitFor(() =>
      expect(container.querySelector('tr[data-state="diff"]')).not.toBeNull()
    );

    const lineNumberSpan = Array.from(
      container.querySelectorAll('span[data-line-num="3"]')
    ).find(
      (span) =>
        span.closest('tr')?.getAttribute('data-side') === 'new'
    );
    const row = lineNumberSpan?.closest('tr');
    const addButton = row?.querySelector('button.diff-add-widget');
    if (!(addButton instanceof HTMLButtonElement)) {
      throw new Error('new-side add-widget button missing');
    }
    fireEvent.click(addButton);

    fireEvent.change(await screen.findByTestId('composer-mock'), {
      target: { value: 'line feedback' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加批注' }));

    await waitFor(() =>
      expect(callbacks.onCreateAnnotation).toHaveBeenCalledTimes(1)
    );
    const [anchor, body] = callbacks.onCreateAnnotation.mock.calls[0] as [
      ReviewTextRangeAnchor,
      string,
    ];
    expect(body).toBe('line feedback');
    expect(anchor).toMatchObject({
      v: 1,
      file_path: 'src/example.ts',
      side: 'new',
      start_line: 3,
      end_line: 3,
      quote: 'changed line 3',
      head_sha256: 'sha-head',
      base_label: 'branch_base',
    });
    expect(anchor.hunk_header).toContain('@@');
    await waitFor(() =>
      expect(screen.queryByTestId('text-annotation-composer')).toBeNull()
    );
  });

  it('marks sent annotations read-only and earlier rounds as older', async () => {
    const annotations = [
      textAnnotation('sent-note', { state: 'sent', review_round: 1 }),
      textAnnotation('current-note', { review_round: 2 }, { end_line: 3 }),
    ];
    renderTextPane(textFile(), { annotations });

    const sent = await screen.findByTestId('text-annotation-sent-note');
    const current = await screen.findByTestId('text-annotation-current-note');
    expect(sent).toHaveAttribute('data-readonly', 'true');
    expect(sent).toHaveAttribute('data-older', 'true');
    expect(sent).toHaveTextContent('已发送');
    expect(sent).toHaveTextContent('较早轮次');
    expect(current).not.toHaveAttribute('data-readonly');
    expect(current).not.toHaveAttribute('data-older');
  });

  it('shows snapshot errors explicitly instead of a degraded diff', () => {
    const file = textFile({ snapshot_error: 'snapshot corrupt: bad hash' });
    renderTextPane(file);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('无法读取已保存的审阅快照');
    expect(alert).toHaveTextContent('snapshot corrupt: bad hash');
    expect(screen.queryByTestId('review-diff-view')).toBeNull();
  });

  it('shows budget omission explicitly instead of an empty diff', () => {
    const file = textFile({
      content_omitted_by_budget: true,
      base_text: null,
      head_text: null,
    });
    renderTextPane(file);

    expect(screen.getByRole('alert')).toHaveTextContent(
      '文件内容因审阅体积预算被省略'
    );
    expect(screen.queryByTestId('review-diff-view')).toBeNull();
  });
});
