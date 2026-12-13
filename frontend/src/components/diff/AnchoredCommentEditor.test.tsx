import { fireEvent, render, screen } from '@testing-library/react';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AnchoredCommentEditor } from './AnchoredCommentEditor';

/**
 * Lightweight stand-in for the Astryx composer: same props contract
 * (value/onChange/onSubmit with Cmd/Ctrl+Enter submit) in a plain textarea.
 * The real composer uses a contentEditable surface, which react-hotkeys-hook
 * ignores; the mock stops propagation on its own submit path so the document
 * hotkey does not double-fire, mirroring production behavior.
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

function renderEditor(
  props: Partial<Parameters<typeof AnchoredCommentEditor>[0]> = {}
) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  const view = render(
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <AnchoredCommentEditor
        onSave={onSave}
        onCancel={onCancel}
        {...props}
      />
    </HotkeysProvider>
  );
  return { onSave, onCancel, ...view };
}

describe('AnchoredCommentEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('seeds the composer with initialText', () => {
    renderEditor({ initialText: 'existing draft' });
    expect(screen.getByTestId('composer-mock')).toHaveValue('existing draft');
  });

  it('keeps the save button disabled while the text is empty or blank', () => {
    renderEditor();
    const saveButton = screen.getByRole('button', {
      name: '添加评审评论',
    });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByTestId('composer-mock'), {
      target: { value: '   ' },
    });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByTestId('composer-mock'), {
      target: { value: 'real feedback' },
    });
    expect(saveButton).toBeEnabled();
  });

  it('saves the trimmed text via the button', async () => {
    const { onSave } = renderEditor({ initialText: '  padded note  ' });
    fireEvent.click(
      screen.getByRole('button', { name: '添加评审评论' })
    );
    expect(onSave).toHaveBeenCalledWith('padded note');
  });

  it('cancels via the cancel button', () => {
    const { onCancel, onSave } = renderEditor({ initialText: 'draft' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('submits on Cmd/Ctrl+Enter inside the composer', () => {
    const { onSave } = renderEditor({ initialText: 'keyboard save' });
    fireEvent.keyDown(screen.getByTestId('composer-mock'), {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
    });
    expect(onSave).toHaveBeenCalledWith('keyboard save');
  });

  it('cancels on Escape through the edit-comment scope', () => {
    const { onCancel } = renderEditor({ initialText: 'draft' });
    // Dispatch outside the form-tagged input: react-hotkeys-hook ignores
    // hotkeys originating inside form fields unless explicitly enabled,
    // matching the production composer surface.
    fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('honors the disabled prop across composer and save button', () => {
    renderEditor({ initialText: 'draft', disabled: true });
    expect(screen.getByTestId('composer-mock')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '添加评审评论' })
    ).toBeDisabled();
  });

  it('disables controls while submitting', () => {
    renderEditor({ initialText: 'draft', isSubmitting: true });
    expect(screen.getByTestId('composer-mock')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '添加评审评论' })
    ).toBeDisabled();
  });

  it('uses caller-provided labels and placeholder', () => {
    renderEditor({
      submitLabel: 'Save annotation',
      cancelLabel: 'Dismiss',
      placeholder: 'Write feedback',
    });
    expect(
      screen.getByRole('button', { name: 'Save annotation' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Dismiss' })
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Write feedback')).toBeInTheDocument();
  });

  it('autofocuses the composer when requested', () => {
    renderEditor({ autoFocus: true });
    expect(screen.getByTestId('composer-mock')).toHaveFocus();
  });
});
