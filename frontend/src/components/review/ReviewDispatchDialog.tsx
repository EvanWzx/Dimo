import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  OperationsDeskBotSummary,
  ReviewTargetKind,
  ReworkMode,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export interface ReviewDispatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reviewRound: number;
  allowedTargetKinds: readonly ReviewTargetKind[];
  availableBots: readonly OperationsDeskBotSummary[];
  defaultTargetMemberId: string | null;
  legacySessionLabel: string | null;
  openAnnotationCount: number;
  imageAttachmentPreviewCount: number;
  isSubmitting: boolean;
  onConfirm: (payload: {
    reworkMode: ReworkMode;
    targetKind: ReviewTargetKind;
    targetMemberId: string | null;
    instruction: string;
  }) => Promise<void>;
}

function isLegacyConversationOnly(
  kinds: readonly ReviewTargetKind[]
): boolean {
  return kinds.length === 1 && kinds[0] === 'conversation';
}

/**
 * Controlled dispatch dialog for `request_changes`: target (Desk broadcast,
 * one bot, or the fixed original conversation for legacy items), rework mode,
 * instruction, and an honest preview of what will be sent.
 */
export function ReviewDispatchDialog({
  open,
  onOpenChange,
  reviewRound,
  allowedTargetKinds,
  availableBots,
  defaultTargetMemberId,
  legacySessionLabel,
  openAnnotationCount,
  imageAttachmentPreviewCount,
  isSubmitting,
  onConfirm,
}: ReviewDispatchDialogProps) {
  const { t } = useTranslation('panels');
  const legacyOnly = isLegacyConversationOnly(allowedTargetKinds);
  const noTarget = allowedTargetKinds.length === 0;
  const deskAllowed = !legacyOnly && allowedTargetKinds.includes('desk');
  const botAllowed = !legacyOnly && allowedTargetKinds.includes('bot');

  const [targetKind, setTargetKind] = useState<ReviewTargetKind>('desk');
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [reworkMode, setReworkMode] = useState<ReworkMode>('refine');
  const [instruction, setInstruction] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setInstruction('');
    setReworkMode('refine');
    setSelectedBotId(
      defaultTargetMemberId ?? availableBots[0]?.id ?? null
    );
    if (legacyOnly) {
      setTargetKind('conversation');
    } else if (allowedTargetKinds.includes('desk')) {
      setTargetKind('desk');
    } else if (allowedTargetKinds.includes('bot')) {
      setTargetKind('bot');
    } else {
      setTargetKind('conversation');
    }
  }, [open, allowedTargetKinds, availableBots, defaultTargetMemberId, legacyOnly]);

  const effectiveTargetKind: ReviewTargetKind = legacyOnly
    ? 'conversation'
    : targetKind;
  const botSelectionRequired =
    botAllowed && effectiveTargetKind === 'bot' && !legacyOnly;
  const botMissing = botSelectionRequired && !selectedBotId;
  const confirmDisabled =
    isSubmitting || noTarget || botMissing || (botAllowed && effectiveTargetKind === 'bot' && availableBots.length === 0);

  const handleConfirm = async () => {
    if (confirmDisabled) return;
    setSubmitError(null);
    try {
      await onConfirm({
        reworkMode,
        targetKind: effectiveTargetKind,
        targetMemberId:
          effectiveTargetKind === 'bot' ? selectedBotId : null,
        instruction: instruction.trim(),
      });
      onOpenChange(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    }
  };

  const radioRow = (
    id: string,
    checked: boolean,
    onSelect: () => void,
    label: string,
    disabled = false
  ) => (
    <label
      key={id}
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-[var(--surface-control-hover)]',
        disabled && 'cursor-not-allowed opacity-50 hover:bg-transparent'
      )}
      data-testid={`target-option-${id}`}
    >
      <input
        type="radio"
        name="review-dispatch-target"
        className="accent-[hsl(var(--primary))]"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span>{label}</span>
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="review-dispatch-dialog" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('review.dispatchTitle')}</DialogTitle>
        </DialogHeader>

        <section aria-label={t('review.dispatchTarget')}>
          <h3 className="text-xs font-medium text-muted-foreground">
            {t('review.dispatchTarget')}
          </h3>
          <div className="mt-1 flex flex-col" role="radiogroup">
            {noTarget ? (
              <p
                className="px-2 py-1.5 text-sm text-muted-foreground"
                data-testid="dispatch-no-target"
              >
                {t('review.noReworkTarget')}
              </p>
            ) : legacyOnly ? (
              <p
                className="px-2 py-1.5 text-sm text-foreground"
                data-testid="dispatch-fixed-conversation"
              >
                {t('review.targetConversation', {
                  label: legacySessionLabel ?? '',
                })}
              </p>
            ) : (
              <>
                {deskAllowed
                  ? radioRow(
                      'desk',
                      effectiveTargetKind === 'desk',
                      () => setTargetKind('desk'),
                      t('review.targetDesk')
                    )
                  : null}
                {botAllowed
                  ? radioRow(
                      'bot',
                      effectiveTargetKind === 'bot',
                      () => setTargetKind('bot'),
                      t('review.targetBot'),
                      availableBots.length === 0
                    )
                  : null}
                {botAllowed && effectiveTargetKind === 'bot' ? (
                  <select
                    aria-label={t('review.targetBot')}
                    data-testid="dispatch-bot-select"
                    className="raised-control ml-8 mt-1 h-7 px-2 text-xs text-foreground"
                    value={selectedBotId ?? ''}
                    disabled={isSubmitting || availableBots.length === 0}
                    onChange={(event) =>
                      setSelectedBotId(event.target.value || null)
                    }
                  >
                    {availableBots.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        {bot.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </>
            )}
          </div>
        </section>

        <section aria-label={t('review.reworkMode')}>
          <h3 className="text-xs font-medium text-muted-foreground">
            {t('review.reworkMode')}
          </h3>
          <div className="mt-1 flex items-center gap-1" role="radiogroup">
            {(['refine', 'redo'] as const).map((mode) => (
              <label
                key={mode}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-[var(--surface-control-hover)]"
                data-testid={`mode-option-${mode}`}
              >
                <input
                  type="radio"
                  name="review-dispatch-mode"
                  className="accent-[hsl(var(--primary))]"
                  checked={reworkMode === mode}
                  onChange={() => setReworkMode(mode)}
                />
                <span>
                  {mode === 'refine'
                    ? t('review.reworkRefine')
                    : t('review.reworkRedo')}
                </span>
              </label>
            ))}
          </div>
        </section>

        <section aria-label={t('review.instructionLabel')}>
          <h3 className="text-xs font-medium text-muted-foreground">
            {t('review.instructionLabel')}
          </h3>
          <Textarea
            data-testid="dispatch-instruction"
            className="mt-1 min-h-[72px] text-sm"
            placeholder={t('review.instructionPlaceholder')}
            value={instruction}
            disabled={isSubmitting}
            onChange={(event) => setInstruction(event.target.value)}
          />
        </section>

        <p
          className="text-xs text-muted-foreground tabular-nums"
          data-testid="dispatch-preview"
        >
          {t('review.roundLabel', { round: reviewRound })}
          {' · '}
          {t('review.dispatchPreview', {
            annotations: openAnnotationCount,
            attachments: imageAttachmentPreviewCount,
          })}
        </p>

        {submitError ? (
          <p className="text-xs text-destructive" role="alert">
            {submitError}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            {t('review.cancel')}
          </Button>
          <Button
            type="button"
            data-testid="dispatch-confirm"
            data-dialog-primary="true"
            disabled={confirmDisabled}
            isLoading={isSubmitting}
            onClick={() => void handleConfirm()}
          >
            {t('review.confirmDispatch')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
