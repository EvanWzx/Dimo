import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReviewFileEntry } from 'shared/types';

import { AnchoredCommentEditor } from '@/components/diff/AnchoredCommentEditor';
import { formatFileSize } from '@/lib/utils';

export interface ReviewBinaryMetaPaneProps {
  file: ReviewFileEntry;
  onCreateArtifactAnnotation: (body: string) => Promise<void>;
}

function baseLabelKey(label: ReviewFileEntry['base_label']): string {
  if (label === 'last_review') return 'review.baseLabelLastReview';
  if (label === 'branch_base') return 'review.baseLabelBranchBase';
  return 'review.baseLabelEmpty';
}

/** Metadata-only review surface for opaque binary deliverables. */
export function ReviewBinaryMetaPane({
  file,
  onCreateArtifactAnnotation,
}: ReviewBinaryMetaPaneProps) {
  const { t } = useTranslation('panels');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [editorGeneration, setEditorGeneration] = useState(0);
  const workspaceMissing = file.byte_size === 0 && !file.head_sha256;

  const handleSave = useCallback(
    async (body: string) => {
      setIsSubmitting(true);
      setSubmitError(null);
      try {
        await onCreateArtifactAnnotation(body);
        setEditorGeneration((generation) => generation + 1);
      } catch (error) {
        setSubmitError(error instanceof Error ? error.message : String(error));
      } finally {
        setIsSubmitting(false);
      }
    },
    [onCreateArtifactAnnotation]
  );

  return (
    <section
      className="flex h-full min-h-0 flex-col overflow-auto bg-background p-4 text-foreground"
      data-testid="review-binary-meta-pane"
    >
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <header className="rounded-lg border border-border bg-card px-4 py-3">
          <h2 className="break-all font-mono text-sm font-medium text-foreground">
            {file.file_path}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('review.binaryNoPreview')}
          </p>
        </header>

        {file.snapshot_error || file.content_omitted_by_budget || file.too_large || workspaceMissing ? (
          <div
            className="rounded-md border border-border bg-card px-4 py-3"
            role="alert"
            data-testid="binary-file-notice"
          >
            {file.snapshot_error ? (
              <>
                <p className="text-sm font-medium">{t('review.snapshotError')}</p>
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  {file.snapshot_error}
                </p>
              </>
            ) : null}
            {file.content_omitted_by_budget ? (
              <p className="text-sm font-medium">
                {t('review.contentOmittedByBudget')}
              </p>
            ) : null}
            {file.too_large ? (
              <p className="text-sm font-medium">{t('review.binaryTooLarge')}</p>
            ) : null}
            {workspaceMissing ? (
              <p className="text-sm font-medium">{t('review.workspaceMissing')}</p>
            ) : null}
          </div>
        ) : null}

        <section className="rounded-lg border border-border bg-card px-4 py-3">
          <h3 className="text-sm font-medium">{t('review.fileMetadata')}</h3>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
            <dt className="text-muted-foreground">{t('review.mediaType')}</dt>
            <dd className="break-all font-mono">{file.media_type}</dd>
            <dt className="text-muted-foreground">{t('review.fileSize')}</dt>
            <dd className="tabular-nums">
              {formatFileSize(file.byte_size) || '0 B'}
            </dd>
            {file.base_byte_size != null ? (
              <>
                <dt className="text-muted-foreground">{t('review.baseFileSize')}</dt>
                <dd className="tabular-nums">
                  {formatFileSize(file.base_byte_size) || '0 B'}
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t('review.baseLabel')}</dt>
            <dd>{t(baseLabelKey(file.base_label))}</dd>
            {file.head_sha256 ? (
              <>
                <dt className="text-muted-foreground">{t('review.sha256')}</dt>
                <dd className="break-all font-mono">{file.head_sha256}</dd>
              </>
            ) : null}
            {file.artifact_id ? (
              <>
                <dt className="text-muted-foreground">{t('review.artifactId')}</dt>
                <dd className="break-all font-mono">{file.artifact_id}</dd>
              </>
            ) : null}
          </dl>
        </section>

        <section
          className="rounded-lg border border-border bg-card px-4 py-3"
          data-testid="artifact-annotation-editor"
        >
          <h3 className="text-sm font-medium">{t('review.artifactAnnotation')}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('review.artifactAnnotationHint')}
          </p>
          <div className="mt-3">
            <AnchoredCommentEditor
              key={editorGeneration}
              isSubmitting={isSubmitting}
              submitLabel={t('review.addArtifactAnnotation')}
              cancelLabel={t('review.cancel')}
              onCancel={() => setEditorGeneration((generation) => generation + 1)}
              onSave={handleSave}
            />
          </div>
          {submitError ? (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {submitError}
            </p>
          ) : null}
        </section>
      </div>
    </section>
  );
}
