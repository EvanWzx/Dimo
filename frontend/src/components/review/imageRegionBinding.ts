import type {
  ReviewAnnotation,
  ReviewFileEntry,
  ReviewImageRegionAnchor,
  ReviewImageSubRegion,
} from 'shared/types';

/** All regions bound to one image annotation: the primary one first, then extras. */
export function regionsOfAnchor(
  anchor: ReviewImageRegionAnchor
): ReviewImageSubRegion[] {
  return [
    {
      shape: anchor.shape,
      bbox_px: anchor.bbox_px,
      bbox_norm: anchor.bbox_norm,
      points_norm: anchor.points_norm ?? null,
      fragment: anchor.fragment,
    },
    ...(anchor.extra_regions ?? []),
  ];
}

/** Rebuilds an anchor from an ordered region list (first region becomes primary). */
export function anchorWithRegions(
  anchor: ReviewImageRegionAnchor,
  regions: readonly ReviewImageSubRegion[]
): ReviewImageRegionAnchor {
  if (regions.length === 0) {
    throw new Error('An image annotation needs at least one region');
  }
  const [primary, ...extra] = regions;
  return {
    ...anchor,
    shape: primary.shape,
    bbox_px: primary.bbox_px,
    bbox_norm: primary.bbox_norm,
    points_norm: primary.points_norm ?? null,
    fragment: primary.fragment,
    extra_regions: extra,
  };
}

export function canLinkImageNote(
  annotation: ReviewAnnotation,
  file: ReviewFileEntry,
  round: number
): boolean {
  if (
    annotation.state !== 'open' ||
    annotation.review_round !== round ||
    annotation.anchor.file_path !== file.file_path
  ) {
    return false;
  }
  if (annotation.anchor_kind === 'artifact') return true;
  if (annotation.anchor_kind !== 'image_region') return false;
  const anchor = annotation.anchor as ReviewImageRegionAnchor;
  return !file.head_sha256 || anchor.head_sha256 === file.head_sha256;
}
