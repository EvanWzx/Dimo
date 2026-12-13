import { useTranslation } from 'react-i18next';
import type { ReviewSubmission } from 'shared/types';

import { Button } from '@/components/ui/button';

export interface ReviewDecisionBarProps {
  latestSubmission: ReviewSubmission | null;
  isRetryingDelivery: boolean;
  onRetryDelivery: (submissionId: string) => void;
  submitError: string | null;
  isSubmitting: boolean;
  archiveEnabled: boolean;
  requestChangesEnabled: boolean;
  onApprove: () => void;
  onArchive: () => void;
  onRequestChanges: () => void;
}

/**
 * Bottom decision bar: approve / archive (completed items only) / request
 * changes, plus the inline delivery-failure retry strip and the visible
 * submit error — a failed submit is never silent.
 */
export function ReviewDecisionBar({
  latestSubmission,
  isRetryingDelivery,
  onRetryDelivery,
  submitError,
  isSubmitting,
  archiveEnabled,
  requestChangesEnabled,
  onApprove,
  onArchive,
  onRequestChanges,
}: ReviewDecisionBarProps) {
  const { t } = useTranslation('panels');
  const undelivered =
    latestSubmission?.decision === 'request_changes' &&
    !latestSubmission.delivered_at
      ? latestSubmission
      : null;
  return (
    <footer className="border-t border-border px-3 py-2">
      {undelivered ? (
        <div
          className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5"
          role="alert"
          data-testid="delivery-retry-bar"
        >
          <span className="text-xs text-destructive">
            {t(
              undelivered.delivery_error ? 'review.deliveryFailed' : 'review.deliveryPending'
            )}
          </span>
          {undelivered.delivery_error ? (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {undelivered.delivery_error}
            </span>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-testid="retry-delivery"
            disabled={isRetryingDelivery}
            onClick={() => onRetryDelivery(undelivered.id)}
          >
            {t('review.retryDelivery')}
          </Button>
        </div>
      ) : null}
      {submitError ? (
        <p
          className="mb-2 text-xs text-destructive"
          role="alert"
          data-testid="submit-error"
        >
          {t('review.submitFailed')}: {submitError}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          data-testid="decision-approve"
          disabled={isSubmitting}
          onClick={onApprove}
        >
          {t('review.approve')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="decision-archive"
          disabled={isSubmitting || !archiveEnabled}
          onClick={onArchive}
        >
          {t('review.archive')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="decision-request-changes"
          disabled={isSubmitting || !requestChangesEnabled}
          onClick={onRequestChanges}
        >
          {t('review.requestChanges')}
        </Button>
      </div>
    </footer>
  );
}
