import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

interface CreateDeskRunDialogProps {
  open: boolean;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: { runLabel: string }) => Promise<boolean> | boolean;
}

export function CreateDeskRunDialog({
  open,
  isSubmitting,
  errorMessage,
  onClose,
  onSubmit,
}: CreateDeskRunDialogProps) {
  const { t } = useTranslation('panels');
  const [runLabel, setRunLabel] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      onClose();
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = runLabel.trim();
    if (!trimmed) {
      setValidationError(t('offices.createDialog.labelRequired'));
      return;
    }
    if (isSubmitting) return;
    setValidationError(null);
    const ok = await onSubmit({ runLabel: trimmed });
    if (ok !== false) {
      setRunLabel('');
    }
  };

  const errorText = validationError ?? errorMessage;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="create-desk-run-dialog">
        <DialogHeader>
          <DialogTitle>{t('offices.createDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('offices.createDialog.subtitle')}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="desk-run-label-input"
              className="text-sm font-medium text-foreground"
            >
              {t('offices.createDialog.labelLabel')}
            </label>
            <Input
              id="desk-run-label-input"
              data-testid="create-desk-run-label"
              placeholder={t('offices.createDialog.labelPlaceholder')}
              value={runLabel}
              onChange={(event) => {
                setRunLabel(event.target.value);
                if (validationError) setValidationError(null);
              }}
              autoFocus
            />
          </div>

          {errorText ? (
            <div
              data-testid="create-desk-run-error"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {errorText}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isSubmitting}
            >
              {t('offices.createDialog.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isSubmitting}
              data-testid="create-desk-run-submit"
              className="gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              {isSubmitting
                ? t('offices.createDialog.submitting')
                : t('offices.createDialog.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
