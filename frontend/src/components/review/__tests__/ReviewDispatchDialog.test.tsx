import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationsDeskBotSummary } from 'shared/types';

import { ReviewDispatchDialog } from '../ReviewDispatchDialog';

function bot(id: string, name: string): OperationsDeskBotSummary {
  return {
    id,
    name,
    department: 'engineering',
    write_access: 'write_isolated',
  } as OperationsDeskBotSummary;
}

function renderDialog(
  props: Partial<Parameters<typeof ReviewDispatchDialog>[0]> = {}
) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onOpenChange = vi.fn();
  render(
    <ReviewDispatchDialog
      open
      onOpenChange={onOpenChange}
      reviewRound={2}
      allowedTargetKinds={['desk', 'bot']}
      availableBots={[bot('bot-1', '小明'), bot('bot-2', '小红')]}
      defaultTargetMemberId="bot-2"
      legacySessionLabel={null}
      openAnnotationCount={3}
      imageAttachmentPreviewCount={1}
      isSubmitting={false}
      onConfirm={onConfirm}
      {...props}
    />
  );
  return { onConfirm, onOpenChange };
}

describe('ReviewDispatchDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers desk broadcast and one bot for normal items, defaulting to the default member', async () => {
    const { onConfirm, onOpenChange } = renderDialog();

    expect(screen.getByTestId('target-option-desk')).toBeInTheDocument();
    expect(screen.getByTestId('target-option-bot')).toBeInTheDocument();
    expect(
      screen.queryByTestId('dispatch-fixed-conversation')
    ).not.toBeInTheDocument();

    // Pick the bot target: the select defaults to the default member id.
    fireEvent.click(
      screen.getByTestId('target-option-bot').querySelector('input')!
    );
    const select = screen.getByTestId('dispatch-bot-select');
    expect(select).toHaveValue('bot-2');

    fireEvent.change(screen.getByTestId('dispatch-instruction'), {
      target: { value: '请修正空指针' },
    });
    fireEvent.click(screen.getByTestId('mode-option-redo').querySelector('input')!);
    fireEvent.click(screen.getByTestId('dispatch-confirm'));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      reworkMode: 'redo',
      targetKind: 'bot',
      targetMemberId: 'bot-2',
      instruction: '请修正空指针',
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('defaults to the desk broadcast target and sends no member id', async () => {
    const { onConfirm } = renderDialog();

    fireEvent.click(screen.getByTestId('dispatch-confirm'));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      reworkMode: 'refine',
      targetKind: 'desk',
      targetMemberId: null,
      instruction: '',
    });
  });

  it('shows the fixed original conversation for legacy conversation-only items and hides desk', async () => {
    const { onConfirm } = renderDialog({
      allowedTargetKinds: ['conversation'],
      legacySessionLabel: ' legacy-session-42 ',
    });

    const fixed = screen.getByTestId('dispatch-fixed-conversation');
    expect(fixed).toHaveTextContent('legacy-session-42');
    expect(screen.queryByTestId('target-option-desk')).not.toBeInTheDocument();
    expect(screen.queryByTestId('target-option-bot')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('dispatch-confirm'));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      reworkMode: 'refine',
      targetKind: 'conversation',
      targetMemberId: null,
      instruction: '',
    });
  });

  it('disables confirm entirely when no target kind is allowed', () => {
    renderDialog({ allowedTargetKinds: [] });

    expect(screen.getByTestId('dispatch-no-target')).toBeInTheDocument();
    expect(screen.getByTestId('dispatch-confirm')).toBeDisabled();
  });

  it('shows an honest preview of open annotations and image attachments', () => {
    renderDialog({ openAnnotationCount: 3, imageAttachmentPreviewCount: 2 });

    const preview = screen.getByTestId('dispatch-preview');
    expect(preview).toHaveTextContent('第 2 轮');
    expect(preview).toHaveTextContent('3');
    expect(preview).toHaveTextContent('2');
  });

  it('keeps the dialog open and shows the error when confirm fails', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('round conflict'));
    const onOpenChange = vi.fn();
    renderDialog({ onConfirm, onOpenChange });

    fireEvent.click(screen.getByTestId('dispatch-confirm'));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('round conflict')
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId('review-dispatch-dialog')).toBeInTheDocument();
  });
});
