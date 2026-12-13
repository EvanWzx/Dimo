import { useCallback } from 'react';
import { AnchoredCommentEditor } from '@/components/diff/AnchoredCommentEditor';
import { useReview, type ReviewDraft } from '@/contexts/ReviewProvider';

interface CommentWidgetLineProps {
  draft: ReviewDraft;
  widgetKey: string;
  onSave: () => void;
  onCancel: () => void;
  projectId?: string;
}

export function CommentWidgetLine({
  draft,
  widgetKey,
  onSave,
  onCancel,
  projectId,
}: CommentWidgetLineProps) {
  const { setDraft, addComment } = useReview();

  const handleCancel = useCallback(() => {
    setDraft(widgetKey, null);
    onCancel();
  }, [setDraft, widgetKey, onCancel]);

  const handleSave = useCallback(
    (trimmedText: string) => {
      if (trimmedText) {
        addComment({
          filePath: draft.filePath,
          side: draft.side,
          lineNumber: draft.lineNumber,
          text: trimmedText,
          codeLine: draft.codeLine,
        });
      }
      setDraft(widgetKey, null);
      onSave();
    },
    [draft, setDraft, widgetKey, onSave, addComment]
  );

  return (
    <div className="p-4 border-y bg-background">
      <AnchoredCommentEditor
        initialText={draft.text}
        projectId={projectId}
        autoFocus
        onSave={handleSave}
        onCancel={handleCancel}
      />
    </div>
  );
}
