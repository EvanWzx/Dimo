import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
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

interface CreateWorkDialogProps {
  open: boolean;
  projects: Project[];
  defaultProjectId: string | null;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    projectId: string;
    title: string;
  }) => Promise<boolean> | boolean;
}

export function CreateWorkDialog({
  open,
  projects,
  defaultProjectId,
  isSubmitting,
  errorMessage,
  onClose,
  onSubmit,
}: CreateWorkDialogProps) {
  const { t } = useTranslation('panels');
  const [projectId, setProjectId] = useState(
    defaultProjectId ?? projects[0]?.id ?? ''
  );
  const [title, setTitle] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const nextProjectId =
      (defaultProjectId &&
      projects.some((project) => project.id === defaultProjectId)
        ? defaultProjectId
        : projects[0]?.id) ?? '';
    setProjectId(nextProjectId);
    setValidationError(null);
  }, [open, defaultProjectId, projects]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      onClose();
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const targetProjectId = projectId.trim();
    if (!targetProjectId) {
      setValidationError(t('offices.createDialog.projectRequired'));
      return;
    }
    const trimmed = title.trim();
    if (!trimmed) {
      setValidationError(t('offices.createDialog.titleRequired'));
      return;
    }
    if (isSubmitting) return;
    setValidationError(null);
    const ok = await onSubmit({
      projectId: targetProjectId,
      title: trimmed,
    });
    if (ok !== false) {
      setTitle('');
    }
  };

  const errorText = validationError ?? errorMessage;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="create-work-dialog">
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
              htmlFor="work-project-select"
              className="text-sm font-medium text-foreground"
            >
              {t('offices.createDialog.projectLabel')}
            </label>
            <select
              id="work-project-select"
              data-testid="create-work-project"
              value={projectId}
              disabled={isSubmitting || projects.length === 0}
              onChange={(event) => {
                setProjectId(event.target.value);
                if (validationError) setValidationError(null);
              }}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="work-title-input"
              className="text-sm font-medium text-foreground"
            >
              {t('offices.createDialog.titleLabel')}
            </label>
            <Input
              id="work-title-input"
              data-testid="create-work-title"
              placeholder={t('offices.createDialog.titlePlaceholder')}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (validationError) setValidationError(null);
              }}
              autoFocus
            />
          </div>

          {errorText ? (
            <div
              data-testid="create-work-error"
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
              data-testid="create-work-submit"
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
