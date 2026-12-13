import { useState, useEffect, useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { InlineMarkdownComposer } from '@/components/ui/inline-markdown-composer';
import { Scope, useKeyExit, useKeySubmitComment } from '@/keyboard';
import { useHotkeysContext } from 'react-hotkeys-hook';
import i18n from '@/i18n';

export interface AnchoredCommentEditorProps {
  initialText?: string;
  placeholder?: string;
  submitLabel?: string;
  cancelLabel?: string;
  projectId?: string;
  isSubmitting?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  onSave: (trimmedText: string) => void | Promise<void>;
  onCancel: () => void;
}

/**
 * Presentational markdown comment editor extracted from `CommentWidgetLine`
 * so the Review Studio can anchor comments without mounting `ReviewProvider`.
 * Owns the `Scope.EDIT_COMMENT` hotkey lifecycle, the composer submit wiring,
 * and the save/cancel controls; persistence stays with the caller through
 * `onSave` / `onCancel`.
 */
export function AnchoredCommentEditor({
  initialText = '',
  placeholder,
  submitLabel,
  cancelLabel,
  projectId,
  isSubmitting = false,
  disabled = false,
  autoFocus = false,
  onSave,
  onCancel,
}: AnchoredCommentEditorProps) {
  const [value, setValue] = useState(initialText);
  const { enableScope, disableScope } = useHotkeysContext();

  useEffect(() => {
    enableScope(Scope.EDIT_COMMENT);
    return () => {
      disableScope(Scope.EDIT_COMMENT);
    };
  }, [enableScope, disableScope]);

  const handleCancel = useCallback(() => {
    onCancel();
  }, [onCancel]);

  const handleSave = useCallback(() => {
    void onSave(value.trim());
  }, [value, onSave]);

  const handleSubmitShortcut = useCallback(
    (e?: KeyboardEvent) => {
      e?.preventDefault();
      handleSave();
    },
    [handleSave]
  );

  const exitOptions = useMemo(
    () => ({
      scope: Scope.EDIT_COMMENT,
    }),
    []
  );

  useKeyExit(handleCancel, exitOptions);

  useKeySubmitComment(handleSubmitShortcut, {
    scope: Scope.EDIT_COMMENT,
    enableOnFormTags: ['textarea', 'TEXTAREA'],
    when: value.trim() !== '' && !isSubmitting && !disabled,
    preventDefault: true,
  });

  const controlsDisabled = disabled || isSubmitting;

  return (
    <>
      <InlineMarkdownComposer
        value={value}
        onChange={setValue}
        placeholder={
          placeholder ?? i18n.t('panels:ui.review.addACommentTypeTo')
        }
        className="w-full bg-background text-foreground text-sm font-mono min-h-[60px]"
        projectId={projectId}
        onSubmit={handleSave}
        autoFocus={autoFocus}
        disabled={controlsDisabled}
      />
      <div className="mt-2 flex gap-2">
        <Button
          size="xs"
          onClick={handleSave}
          disabled={!value.trim() || controlsDisabled}
        >
          {submitLabel ?? i18n.t('panels:ui.review.addReviewComment')}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={handleCancel}
          className="text-secondary-foreground"
        >
          {cancelLabel ?? 'Cancel'}
        </Button>
      </div>
    </>
  );
}
