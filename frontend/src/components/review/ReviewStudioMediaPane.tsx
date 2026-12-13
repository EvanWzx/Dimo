import type {
  ReviewAnnotation,
  ReviewAnnotationAnchor,
  ReviewAnnotationAnchorKind,
  ReviewFileEntry,
  ReviewSubmitAttachmentInput,
} from 'shared/types';

import { ReviewBinaryMetaPane } from './ReviewBinaryMetaPane';
import { ReviewImagePane, type ReviewImagePaneProps } from './ReviewImagePane';
import { ReviewTextDiffPane } from './ReviewTextDiffPane';
import type { ReviewMenuTargetContext } from './reviewMenuTarget';

export interface ReviewStudioMediaPaneProps {
  workItemId: string;
  file: ReviewFileEntry;
  annotations: readonly ReviewAnnotation[];
  currentRound: number;
  activeAnnotationId: string | null;
  activeHunkIndex: number;
  viewMode: 'split' | 'unified';
  projectId: string;
  onHunkCountChange: (count: number) => void;
  onCreateAnnotation: (
    anchorKind: ReviewAnnotationAnchorKind,
    anchor: ReviewAnnotationAnchor,
    artifactId: string | null | undefined,
    body: string
  ) => Promise<void>;
  imageEditing: Pick<
    ReviewImagePaneProps,
    'imageRegions' | 'selectedRegionId' | 'editingNoteId' | 'regionBindingBusy' | 'onNewImageNote' | 'onEditRegion' | 'onSetRegionLink' | 'onMutateRegion'
  >;
  onSelectAnnotation: (id: string) => void;
  onRegisterExporter: (
    exporter: (() => Promise<ReviewSubmitAttachmentInput[]>) | null
  ) => void;
  onContextMenuTarget: (
    ctx: ReviewMenuTargetContext,
    pos: { x: number; y: number }
  ) => void;
}

/**
 * Media-type branch of the studio body: text diff, image comparison, or
 * binary metadata. The response-level `workspace_missing` flag cannot reach
 * `ReviewBinaryMetaPane` — its props (fixed in S6a) only accept the file
 * entry — so the shell surfaces that condition as a banner instead.
 */
export function ReviewStudioMediaPane({
  workItemId,
  file,
  annotations,
  currentRound,
  activeAnnotationId,
  activeHunkIndex,
  viewMode,
  projectId,
  onHunkCountChange,
  onCreateAnnotation,
  imageEditing,
  onSelectAnnotation,
  onRegisterExporter,
  onContextMenuTarget,
}: ReviewStudioMediaPaneProps) {
  if (file.kind === 'text') {
    return (
      <ReviewTextDiffPane
        file={file}
        annotations={annotations}
        activeAnnotationId={activeAnnotationId}
        activeHunkIndex={activeHunkIndex}
        viewMode={viewMode}
        markdownPreview={false}
        projectId={projectId}
        onHunkCountChange={onHunkCountChange}
        onCreateAnnotation={(anchor, body) =>
          onCreateAnnotation('text_range', anchor, file.artifact_id, body)
        }
        onSelectAnnotation={onSelectAnnotation}
        onContextMenuTarget={onContextMenuTarget}
      />
    );
  }
  if (file.kind === 'image') {
    return (
      <ReviewImagePane
        workItemId={workItemId}
        file={file}
        annotations={annotations}
        activeAnnotationId={activeAnnotationId}
        currentRound={currentRound}
        {...imageEditing}
        onSelectAnnotation={onSelectAnnotation}
        onRegisterExporter={onRegisterExporter}
        onContextMenuTarget={onContextMenuTarget}
      />
    );
  }
  return (
    <ReviewBinaryMetaPane
      file={file}
      onCreateArtifactAnnotation={(body) =>
        onCreateAnnotation(
          'artifact',
          { v: 1, file_path: file.file_path },
          file.artifact_id,
          body
        )
      }
    />
  );
}
