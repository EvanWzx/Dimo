import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewFileEntry } from 'shared/types';

import { ReviewBinaryMetaPane } from '../ReviewBinaryMetaPane';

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

function binaryFile(overrides: Partial<ReviewFileEntry> = {}): ReviewFileEntry {
  return {
    file_path: 'dist/app.zip',
    artifact_id: 'artifact-1',
    kind: 'binary',
    media_type: 'application/zip',
    base_label: 'branch_base',
    byte_size: 1024,
    base_byte_size: 512,
    head_sha256: 'abc123',
    too_large: false,
    content_omitted_by_budget: false,
    snapshot_error: null,
    base_text: null,
    head_text: null,
    ...overrides,
  };
}

function renderBinaryPane(file: ReviewFileEntry) {
  const onCreateArtifactAnnotation = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <ReviewBinaryMetaPane
        file={file}
        onCreateArtifactAnnotation={onCreateArtifactAnnotation}
      />
    </HotkeysProvider>
  );
  return { ...view, onCreateArtifactAnnotation };
}

describe('ReviewBinaryMetaPane', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows binary metadata without any line or region annotation controls', () => {
    const { container } = renderBinaryPane(binaryFile());

    expect(screen.getByTestId('review-binary-meta-pane')).toBeInTheDocument();
    expect(screen.getByText('dist/app.zip')).toBeInTheDocument();
    expect(screen.getByText('application/zip')).toBeInTheDocument();
    expect(screen.getByText('1.0 KB')).toBeInTheDocument();
    expect(screen.getByText('512 B')).toBeInTheDocument();
    expect(screen.getByText('abc123')).toBeInTheDocument();
    expect(screen.getByTestId('artifact-annotation-editor')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-testid="review-diff-view"]')).toBeNull();
    expect(container.querySelector('[data-testid^="image-tool-"]')).toBeNull();
  });

  it('submits only artifact-level annotation bodies', async () => {
    const { onCreateArtifactAnnotation } = renderBinaryPane(binaryFile());

    fireEvent.change(screen.getByTestId('composer-mock'), {
      target: { value: '  whole artifact note  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '批注交付物' }));

    await waitFor(() =>
      expect(onCreateArtifactAnnotation).toHaveBeenCalledWith(
        'whole artifact note'
      )
    );
    expect(onCreateArtifactAnnotation).toHaveBeenCalledTimes(1);
  });

  it('surfaces snapshot, budget, size, and workspace-missing states explicitly', () => {
    renderBinaryPane(
      binaryFile({
        snapshot_error: 'snapshot corrupt',
        content_omitted_by_budget: true,
        too_large: true,
        byte_size: 0,
        head_sha256: null,
      })
    );

    const notice = screen.getByTestId('binary-file-notice');
    expect(notice).toHaveTextContent('无法读取已保存的审阅快照');
    expect(notice).toHaveTextContent('snapshot corrupt');
    expect(notice).toHaveTextContent('文件内容因审阅体积预算被省略');
    expect(notice).toHaveTextContent('二进制文件超过审阅预览大小限制');
    expect(notice).toHaveTextContent('工作区快照中缺少此文件');
  });

  it('keeps artifact annotation submission errors inline', async () => {
    const onCreateArtifactAnnotation = vi
      .fn()
      .mockRejectedValue(new Error('backend rejected'));
    render(
      <HotkeysProvider initiallyActiveScopes={['global']}>
        <ReviewBinaryMetaPane
          file={binaryFile()}
          onCreateArtifactAnnotation={onCreateArtifactAnnotation}
        />
      </HotkeysProvider>
    );

    fireEvent.change(screen.getByTestId('composer-mock'), {
      target: { value: 'note' },
    });
    fireEvent.click(screen.getByRole('button', { name: '批注交付物' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'backend rejected'
    );
  });
});
