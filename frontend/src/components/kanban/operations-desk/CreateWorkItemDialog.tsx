import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, Plus, X } from 'lucide-react';
import type { OperationsDeskBotSummary } from 'shared/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { departmentLabelKey } from './workItemMeta';

interface CreateWorkItemDialogProps {
  open: boolean;
  availableBots: OperationsDeskBotSummary[];
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    title: string;
    summary: string;
    initialMemberIds: string[];
    autoActivate: boolean;
  }) => Promise<boolean> | boolean;
}

export function CreateWorkItemDialog({
  open,
  availableBots,
  isSubmitting,
  errorMessage,
  onClose,
  onSubmit,
}: CreateWorkItemDialogProps) {
  const { t } = useTranslation('panels');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [selectedBots, setSelectedBots] = useState<string[]>([]);
  const [autoActivate, setAutoActivate] = useState(false);

  if (!open) return null;

  const toggleBot = (botId: string) => {
    setSelectedBots((prev) =>
      prev.includes(botId)
        ? prev.filter((id) => id !== botId)
        : [...prev, botId]
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle || isSubmitting) return;
    const ok = await onSubmit({
      title: trimmedTitle,
      summary: summary.trim(),
      initialMemberIds: selectedBots,
      autoActivate,
    });
    if (ok !== false) {
      setTitle('');
      setSummary('');
      setSelectedBots([]);
      setAutoActivate(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-work-item-dialog-title"
      data-testid="create-work-item-dialog"
    >
      <div className="w-full max-w-lg rounded-xl border border-border bg-background p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="create-work-item-dialog-title"
              className="text-base font-semibold text-foreground"
            >
              {t('operationsDesk.dialog.title')}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('operationsDesk.dialog.subtitle')}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('operationsDesk.dialog.closeAria')}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="work-item-title-input"
              className="text-xs font-medium text-foreground"
            >
              {t('operationsDesk.dialog.nameLabel')}
            </label>
            <Input
              id="work-item-title-input"
              data-testid="create-work-item-title"
              placeholder={t('operationsDesk.dialog.namePlaceholder')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
              required
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="work-item-summary-input"
              className="text-xs font-medium text-foreground"
            >
              {t('operationsDesk.dialog.summaryLabel')}
            </label>
            <Textarea
              id="work-item-summary-input"
              data-testid="create-work-item-summary"
              placeholder={t('operationsDesk.dialog.summaryPlaceholder')}
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">
                {t('operationsDesk.dialog.assignLabel')}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {t('operationsDesk.dialog.selectedCount', {
                  count: selectedBots.length,
                })}
              </span>
            </div>
            {availableBots.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
                {t('operationsDesk.dialog.noBotsAvailable')}
              </div>
            ) : (
              <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
                {availableBots.map((bot) => {
                  const checked = selectedBots.includes(bot.id);
                  const checkboxId = `create-wi-bot-${bot.id}`;
                  return (
                    <label
                      key={bot.id}
                      htmlFor={checkboxId}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent/40"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Checkbox
                          id={checkboxId}
                          checked={checked}
                          onCheckedChange={() => toggleBot(bot.id)}
                        />
                        <span className="truncate font-medium">{bot.name}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {t(departmentLabelKey(bot.department))}
                        </Badge>
                      </span>
                      {bot.write_access === 'read_only' ? (
                        <Badge
                          variant="secondary"
                          className="shrink-0 gap-1 text-[10px]"
                        >
                          <Lock className="h-2.5 w-2.5" />
                          {t('operationsDesk.card.readOnly')}
                        </Badge>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <label
            htmlFor="create-work-item-activate"
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs text-foreground"
          >
            <Checkbox
              id="create-work-item-activate"
              checked={autoActivate}
              onCheckedChange={(v) => setAutoActivate(Boolean(v))}
            />
            <span>{t('operationsDesk.dialog.activateImmediately')}</span>
          </label>

          {errorMessage ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {errorMessage}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isSubmitting}
            >
              {t('operationsDesk.actions.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!title.trim() || isSubmitting}
              data-testid="create-work-item-submit"
              className="gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              {isSubmitting
                ? t('operationsDesk.dialog.creating')
                : t('operationsDesk.dialog.submit')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
