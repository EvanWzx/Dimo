import type {
  ReviewAnnotation,
  ReviewBaseLabel,
  ReviewImageRegionAnchor,
  ReviewSide,
  ReviewTextRangeAnchor,
} from 'shared/types';

/**
 * Location payload passed from review panes to the Studio-level context menu.
 * The menu implementation lives outside the media panes; these fields carry
 * the exact file position and provenance needed by its actions.
 */
export type ReviewMenuTargetContext =
  | {
      kind: 'text_range';
      filePath: string;
      artifactId?: string | null;
      side: ReviewSide;
      startLine: number;
      endLine: number;
      quote: string;
      hunkHeader?: string | null;
      hunkText?: string;
      headSha256?: string | null;
      baseLabel: ReviewBaseLabel;
      annotation?: ReviewAnnotation;
    }
  | {
      kind: 'image_region';
      filePath: string;
      artifactId?: string | null;
      annotationId?: string | null;
      annotation?: ReviewAnnotation | null;
      region?: ReviewImageRegionAnchor | null;
      regionId?: string;
      headSha256?: string | null;
      baseLabel: ReviewBaseLabel;
    }
  | {
      kind: 'file';
      filePath: string;
      artifactId?: string | null;
      headSha256?: string | null;
      baseLabel: ReviewBaseLabel;
    };

/**
 * Target payload handed to `ReviewContextMenu`. One shape covers all three
 * surfaces: `diff_or_image` rows carry the pane `location` context,
 * `annotation_item` rows carry the `annotation` (the menu derives the
 * ask-Master location from its anchor when no pane context exists), and
 * `queue_row` rows only need the work item identity.
 */
export interface ReviewContextMenuTarget {
  workItemId: string;
  projectId?: string;
  filePath?: string | null;
  artifactId?: string | null;
  annotation?: ReviewAnnotation | null;
  location?: ReviewMenuTargetContext | null;
}

function textRangeAnchorFrom(
  annotation: ReviewAnnotation | null | undefined
): ReviewTextRangeAnchor | null {
  if (!annotation || annotation.anchor_kind !== 'text_range') return null;
  const anchor = annotation.anchor as ReviewTextRangeAnchor;
  return typeof anchor?.start_line === 'number' ? anchor : null;
}

function imageRegionAnchorFrom(
  annotation: ReviewAnnotation | null | undefined
): ReviewImageRegionAnchor | null {
  if (!annotation || annotation.anchor_kind !== 'image_region') return null;
  const anchor = annotation.anchor as ReviewImageRegionAnchor;
  return typeof anchor?.bbox_norm?.x === 'number' ? anchor : null;
}

/**
 * Resolve the file path for a menu target, preferring the pane location
 * context and falling back to the annotation anchor or the explicit field.
 */
export function menuTargetFilePath(
  target: ReviewContextMenuTarget
): string | null {
  if (target.location) {
    if (target.location.filePath) return target.location.filePath;
  }
  if (target.filePath) return target.filePath;
  const textAnchor = textRangeAnchorFrom(target.annotation);
  if (textAnchor) return textAnchor.file_path;
  const imageAnchor = imageRegionAnchorFrom(target.annotation);
  if (imageAnchor) return imageAnchor.file_path;
  const artifactAnchor = target.annotation?.anchor as
    | { file_path?: string | null }
    | undefined;
  return artifactAnchor?.file_path ?? null;
}

/**
 * Resolve the artifact id for ask-Master provenance. Legacy entries and
 * annotations on unregistered files yield `null`, in which case the Master
 * prompt must omit the artifact id and the provenance-tool hint.
 */
export function menuTargetArtifactId(
  target: ReviewContextMenuTarget
): string | null {
  if (target.location?.artifactId) return target.location.artifactId;
  if (target.artifactId) return target.artifactId;
  return target.annotation?.artifact_id ?? null;
}

/** Clipboard / prompt location line for one menu target (no decoration). */
export function menuTargetLocationText(
  target: ReviewContextMenuTarget
): string {
  const filePath = menuTargetFilePath(target) ?? '';
  const context = target.location;
  if (context?.kind === 'text_range') {
    const lines =
      context.endLine !== context.startLine
        ? `L${context.startLine}-${context.endLine}`
        : `L${context.startLine}`;
    return `${filePath} ${lines}`.trim();
  }
  if (context?.kind === 'image_region' && context.region) {
    return `${filePath} ${context.region.fragment}`.trim();
  }
  const textAnchor = textRangeAnchorFrom(target.annotation);
  if (textAnchor) {
    const lines =
      textAnchor.end_line !== textAnchor.start_line
        ? `L${textAnchor.start_line}-${textAnchor.end_line}`
        : `L${textAnchor.start_line}`;
    return `${textAnchor.file_path} ${lines}`.trim();
  }
  const imageAnchor = imageRegionAnchorFrom(target.annotation);
  if (imageAnchor) {
    return `${imageAnchor.file_path} ${imageAnchor.fragment}`.trim();
  }
  return filePath;
}
