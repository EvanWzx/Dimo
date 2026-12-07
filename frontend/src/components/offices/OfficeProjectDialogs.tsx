import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Trash2 } from 'lucide-react';
import type { Project } from 'shared/types';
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

interface DuplicateProjectDialogProps {
  project: Project | null;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (name: string) => Promise<boolean> | boolean;
}

export function DuplicateProjectDialog({
  project,
  isSubmitting,
  errorMessage,
  onClose,
  onSubmit,
}: DuplicateProjectDialogProps) {
  const { t } = useTranslation('panels');
  const [name, setName] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const targetId = project?.id ?? null;
  const targetName = project?.name ?? '';

  useEffect(() => {
    if (!targetId) return;
    setName(
      t('offices.duplicateDialog.defaultName', {
        name: targetName,
      })
    );
    setValidationError(null);
  }, [targetId, targetName, t]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setValidationError(t('offices.duplicateDialog.nameRequired'));
      return;
    }
    if (isSubmitting) return;
    setValidationError(null);
    await onSubmit(trimmed);
  };

  const errorText = validationError ?? errorMessage;

  return (
    <Dialog open={Boolean(project)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="duplicate-project-dialog">
        <DialogHeader>
          <DialogTitle>{t('offices.duplicateDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('offices.duplicateDialog.subtitle', {
              name: project?.name ?? '',
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="duplicate-project-name"
              className="text-sm font-medium text-foreground"
            >
              {t('offices.duplicateDialog.nameLabel')}
            </label>
            <Input
              id="duplicate-project-name"
              data-testid="duplicate-project-name-input"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (validationError) setValidationError(null);
              }}
              autoFocus
            />
          </div>

          {errorText ? (
            <div
              data-testid="duplicate-project-error"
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
              {t('offices.duplicateDialog.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isSubmitting}
              data-testid="duplicate-project-submit"
              className="gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" />
              {isSubmitting
                ? t('offices.duplicateDialog.submitting')
                : t('offices.duplicateDialog.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface DeleteProjectDialogProps {
  project: Project | null;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onConfirm: () => Promise<boolean> | boolean;
}

export function DeleteProjectDialog({
  project,
  isSubmitting,
  errorMessage,
  onClose,
  onConfirm,
}: DeleteProjectDialogProps) {
  const { t } = useTranslation('panels');

  return (
    <Dialog open={Boolean(project)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="delete-project-dialog">
        <DialogHeader>
          <DialogTitle>{t('offices.deleteDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('offices.deleteDialog.description', {
              name: project?.name ?? '',
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t('offices.deleteDialog.diskSafeNotice')}
        </div>

        {errorMessage ? (
          <div
            data-testid="delete-project-error"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {errorMessage}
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
            {t('offices.deleteDialog.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={isSubmitting}
            data-testid="delete-project-confirm"
            className="gap-1.5"
            onClick={() => void onConfirm()}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {isSubmitting
              ? t('offices.deleteDialog.submitting')
              : t('offices.deleteDialog.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
