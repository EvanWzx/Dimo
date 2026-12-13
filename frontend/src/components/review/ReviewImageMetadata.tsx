import { useTranslation } from 'react-i18next';
import type { ReviewFileEntry } from 'shared/types';

import { formatFileSize } from '@/lib/utils';

export interface ReviewImageDimensions {
  naturalWidth: number;
  naturalHeight: number;
}

/** Compact metadata grid shown below or instead of a reviewed image. */
export function ReviewImageMetadata({
  file,
  dimensions,
}: {
  file: ReviewFileEntry;
  dimensions: ReviewImageDimensions | null;
}) {
  const { t } = useTranslation('panels');
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <dt>{t('review.mediaType')}</dt>
      <dd className="font-mono">{file.media_type}</dd>
      <dt>{t('review.fileSize')}</dt>
      <dd className="tabular-nums">{formatFileSize(file.byte_size) || '0 B'}</dd>
      {file.base_byte_size != null ? (
        <>
          <dt>{t('review.baseFileSize')}</dt>
          <dd className="tabular-nums">
            {formatFileSize(file.base_byte_size) || '0 B'}
          </dd>
        </>
      ) : null}
      {dimensions ? (
        <>
          <dt>{t('review.dimensions')}</dt>
          <dd className="tabular-nums">
            {dimensions.naturalWidth} × {dimensions.naturalHeight}
          </dd>
        </>
      ) : null}
    </dl>
  );
}
