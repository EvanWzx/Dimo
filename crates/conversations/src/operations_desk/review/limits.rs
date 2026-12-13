//! Hard size and shape limits for the Review Studio (`I8`).
//!
//! Every limit is counted in raw bytes or Unicode characters and lives here as a
//! named constant — `docs/refactors/06-review-studio.md` §8/§10 only points at
//! this file instead of copying numbers. Anchor-shape validation and the PNG
//! attachment decoder are pure functions: neither performs file or database I/O.

use api_types::{
    ReviewAnnotationAnchor, ReviewAnnotationAnchorKind, ReviewAttachmentKind, ReviewNormRect,
    ReviewPixelRect, ReviewShape, ReviewSubmitAttachmentInput,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};

use super::super::{OperationsDeskError, normalize_relative_path};

/// Raw-byte ceiling for one image (or binary) file served by the review surface.
/// Oversize images degrade to metadata + artifact-level annotations.
pub const MAX_IMAGE_FILE_BYTES: u64 = 15 * 1024 * 1024;

/// Raw-byte ceiling for one text file inlined into the `ops_desk.review.files` response.
pub const MAX_TEXT_FILE_BYTES: u64 = 1024 * 1024;

/// Aggregate budget for all `base_text` + `head_text` bytes in one
/// `ops_desk.review.files` response; files beyond the budget are marked
/// `content_omitted_by_budget` instead of being inlined.
pub const MAX_REVIEW_FILES_RESPONSE_TEXT_BYTES: usize = 4 * 1024 * 1024;

/// Maximum number of diff files included in one review set.
pub const MAX_REVIEW_FILES_COUNT: usize = 200;

/// Decoded-byte ceiling for one PNG attachment shipped with a submit.
pub const MAX_ATTACHMENT_BYTES: usize = 8 * 1024 * 1024;

/// Decoded-byte ceiling for all PNG attachments of one submit combined.
pub const MAX_ATTACHMENTS_TOTAL_BYTES: usize = 32 * 1024 * 1024;

/// Maximum number of PNG attachments (one overview plus region crops) per submit.
pub const MAX_ATTACHMENTS_COUNT: usize = 64;

/// Maximum length of one annotation body in Unicode characters.
pub const MAX_ANNOTATION_BODY_CHARS: usize = 4000;

/// Maximum length of a text-range anchor quote in Unicode characters.
pub const MAX_ANCHOR_QUOTE_CHARS: usize = 2000;

/// Maximum number of normalized points kept for one freehand/arrow shape.
pub const MAX_FREEHAND_POINTS: usize = 256;

/// Maximum number of extra circled regions bound to a single image-region annotation.
pub const MAX_IMAGE_EXTRA_REGIONS: usize = 32;

/// Maximum length of the submit instruction in Unicode characters.
pub const MAX_INSTRUCTION_CHARS: usize = 8000;

/// Directory name below [`crate::collaboration`] `dimo_team_spaces_root_dir()`
/// holding the content-addressed review snapshots (`review_snapshots/<sha256>`).
pub const REVIEW_SNAPSHOTS_DIR_NAME: &str = "review_snapshots";

/// Directory name below `dimo_team_spaces_root_dir()` for review attachments of
/// legacy conversation-targeted submissions (`<work_item_id>/round-<n>/`).
pub const LEGACY_REVIEW_ATTACHMENTS_DIR_NAME: &str = "review_attachments";

/// Subdirectory name inside a `Desk` `GroupSpace` collection holding review attachments.
pub const SPACE_REVIEW_COLLECTION_SUBDIR: &str = "review";

/// Magic bytes every PNG attachment must start with.
pub const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

/// One decoded PNG attachment that passed the submit hard limits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedPngAttachment {
    pub annotation_id: Option<String>,
    pub kind: ReviewAttachmentKind,
    pub bytes: Vec<u8>,
}

/// Decodes base64 PNG attachments and enforces the count, per-file, aggregate
/// byte, and PNG magic-byte hard limits before any disk I/O happens.
pub fn decode_and_validate_png_attachments(
    inputs: &[ReviewSubmitAttachmentInput],
) -> Result<Vec<ValidatedPngAttachment>, OperationsDeskError> {
    if inputs.len() > MAX_ATTACHMENTS_COUNT {
        return Err(OperationsDeskError::invalid_argument(format!(
            "review submit attachments exceed {MAX_ATTACHMENTS_COUNT} files"
        )));
    }

    let mut total_bytes = 0usize;
    let mut decoded = Vec::with_capacity(inputs.len());
    for (index, input) in inputs.iter().enumerate() {
        let ordinal = index + 1;
        let bytes = BASE64.decode(input.png_b64.as_bytes()).map_err(|err| {
            OperationsDeskError::invalid_argument(format!(
                "review attachment #{ordinal} is not valid base64: {err}"
            ))
        })?;
        if bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(OperationsDeskError::invalid_argument(format!(
                "review attachment #{ordinal} exceeds {MAX_ATTACHMENT_BYTES} bytes"
            )));
        }
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_ATTACHMENTS_TOTAL_BYTES {
            return Err(OperationsDeskError::invalid_argument(format!(
                "review attachments exceed {MAX_ATTACHMENTS_TOTAL_BYTES} bytes in total"
            )));
        }
        if !bytes.starts_with(PNG_MAGIC) {
            return Err(OperationsDeskError::invalid_argument(format!(
                "review attachment #{ordinal} is not a PNG file"
            )));
        }
        let annotation_id = input
            .annotation_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        decoded.push(ValidatedPngAttachment {
            annotation_id,
            kind: input.kind,
            bytes,
        });
    }
    Ok(decoded)
}

/// Normalized-coordinate epsilon tolerated around the `0..=1` image region bounds.
const NORM_EPSILON: f64 = 1e-6;

fn invalid_anchor(message: impl Into<String>) -> OperationsDeskError {
    OperationsDeskError::invalid_argument(message)
}

fn validate_anchor_file_path(file_path: &str, field: &str) -> Result<(), OperationsDeskError> {
    normalize_relative_path(file_path)
        .map_err(|_| invalid_anchor(format!("anchor {field} must be a workspace-relative path")))?;
    Ok(())
}

fn validate_anchor_head_sha256(head_sha256: &str) -> Result<(), OperationsDeskError> {
    if head_sha256.is_empty() {
        return Ok(());
    }
    let valid = head_sha256.len() == 64
        && head_sha256
            .chars()
            .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase());
    if !valid {
        return Err(invalid_anchor(
            "anchor head_sha256 must be a lowercase sha256 hex digest",
        ));
    }
    Ok(())
}

fn validate_finite(value: f64, field: &str) -> Result<(), OperationsDeskError> {
    if !value.is_finite() {
        return Err(invalid_anchor(format!("anchor {field} must be finite")));
    }
    Ok(())
}

fn validate_image_region_geometry(
    natural_width: u32,
    natural_height: u32,
    shape: ReviewShape,
    bbox_px: ReviewPixelRect,
    bbox_norm: ReviewNormRect,
    points_norm: Option<&[[f64; 2]]>,
    fragment: &str,
) -> Result<(), OperationsDeskError> {
    let pixel_right = u64::from(bbox_px.x) + u64::from(bbox_px.w);
    let pixel_bottom = u64::from(bbox_px.y) + u64::from(bbox_px.h);
    if pixel_right > u64::from(natural_width) || pixel_bottom > u64::from(natural_height) {
        return Err(invalid_anchor(
            "image_region bbox_px escapes the natural image dimensions",
        ));
    }
    for (value, field) in [
        (bbox_norm.x, "bbox_norm.x"),
        (bbox_norm.y, "bbox_norm.y"),
        (bbox_norm.w, "bbox_norm.w"),
        (bbox_norm.h, "bbox_norm.h"),
    ] {
        validate_finite(value, field)?;
        if value < -NORM_EPSILON {
            return Err(invalid_anchor(format!(
                "image_region {field} must not be negative"
            )));
        }
    }
    if bbox_norm.x + bbox_norm.w > 1.0 + NORM_EPSILON
        || bbox_norm.y + bbox_norm.h > 1.0 + NORM_EPSILON
    {
        return Err(invalid_anchor(
            "image_region bbox_norm escapes the normalized image bounds",
        ));
    }
    match shape {
        ReviewShape::Freehand | ReviewShape::Arrow => {
            let points = points_norm.ok_or_else(|| {
                invalid_anchor("image_region freehand/arrow shapes require points_norm")
            })?;
            if points.len() < 2 {
                return Err(invalid_anchor(format!(
                    "image_region {} shape requires at least 2 points",
                    shape.as_str()
                )));
            }
            if shape == ReviewShape::Arrow && points.len() != 2 {
                return Err(invalid_anchor(
                    "image_region arrow shape requires exactly 2 points",
                ));
            }
            if points.len() > MAX_FREEHAND_POINTS {
                return Err(invalid_anchor(format!(
                    "image_region points_norm exceeds {MAX_FREEHAND_POINTS} points"
                )));
            }
            for point in points {
                validate_finite(point[0], "points_norm.x")?;
                validate_finite(point[1], "points_norm.y")?;
            }
        }
        ReviewShape::Rect | ReviewShape::Ellipse => {}
    }
    if !fragment.starts_with("xywh=pixel:") {
        return Err(invalid_anchor(
            "image_region fragment must use `xywh=pixel:` selector semantics",
        ));
    }
    Ok(())
}

/// Validates that the untagged `anchor` variant matches the declared `anchor_kind`
/// and that the anchor payload satisfies the structural and size limits.
pub fn validate_annotation_anchor(
    kind: ReviewAnnotationAnchorKind,
    anchor: &ReviewAnnotationAnchor,
) -> Result<(), OperationsDeskError> {
    match (kind, anchor) {
        (ReviewAnnotationAnchorKind::Artifact, ReviewAnnotationAnchor::Artifact(artifact)) => {
            if artifact.v != 1 {
                return Err(invalid_anchor("artifact anchor version must be 1"));
            }
            if let Some(file_path) = artifact.file_path.as_deref() {
                validate_anchor_file_path(file_path, "file_path")?;
            }
            Ok(())
        }
        (ReviewAnnotationAnchorKind::TextRange, ReviewAnnotationAnchor::TextRange(text)) => {
            if text.v != 1 {
                return Err(invalid_anchor("text_range anchor version must be 1"));
            }
            validate_anchor_file_path(&text.file_path, "file_path")?;
            if text.start_line == 0 {
                return Err(invalid_anchor("text_range start_line must be at least 1"));
            }
            if text.end_line < text.start_line {
                return Err(invalid_anchor(
                    "text_range end_line must not precede start_line",
                ));
            }
            if text.quote.chars().count() > MAX_ANCHOR_QUOTE_CHARS {
                return Err(invalid_anchor(format!(
                    "text_range quote exceeds {MAX_ANCHOR_QUOTE_CHARS} characters"
                )));
            }
            validate_anchor_head_sha256(&text.head_sha256)?;
            Ok(())
        }
        (ReviewAnnotationAnchorKind::ImageRegion, ReviewAnnotationAnchor::ImageRegion(image)) => {
            if image.v != 1 {
                return Err(invalid_anchor("image_region anchor version must be 1"));
            }
            validate_anchor_file_path(&image.file_path, "file_path")?;
            if image.natural_width == 0 || image.natural_height == 0 {
                return Err(invalid_anchor(
                    "image_region natural dimensions must be positive",
                ));
            }
            if image.extra_regions.len() > MAX_IMAGE_EXTRA_REGIONS {
                return Err(invalid_anchor(format!(
                    "image_region extra_regions exceeds {MAX_IMAGE_EXTRA_REGIONS} regions"
                )));
            }
            validate_image_region_geometry(
                image.natural_width,
                image.natural_height,
                image.shape,
                image.bbox_px,
                image.bbox_norm,
                image.points_norm.as_deref(),
                &image.fragment,
            )?;
            for region in &image.extra_regions {
                validate_image_region_geometry(
                    image.natural_width,
                    image.natural_height,
                    region.shape,
                    region.bbox_px,
                    region.bbox_norm,
                    region.points_norm.as_deref(),
                    &region.fragment,
                )?;
            }
            validate_anchor_head_sha256(&image.head_sha256)?;
            Ok(())
        }
        (kind, anchor) => {
            let variant = match anchor {
                ReviewAnnotationAnchor::Artifact(_) => "artifact",
                ReviewAnnotationAnchor::TextRange(_) => "text_range",
                ReviewAnnotationAnchor::ImageRegion(_) => "image_region",
            };
            Err(invalid_anchor(format!(
                "anchor variant '{variant}' does not match anchor_kind '{}'",
                kind.as_str()
            )))
        }
    }
}

/// Validates the annotation body length in Unicode characters.
pub fn validate_annotation_body(body: &str) -> Result<(), OperationsDeskError> {
    if body.chars().count() > MAX_ANNOTATION_BODY_CHARS {
        return Err(OperationsDeskError::invalid_argument(format!(
            "annotation body exceeds {MAX_ANNOTATION_BODY_CHARS} characters"
        )));
    }
    Ok(())
}

/// Truncates `raw` to at most `max_chars` Unicode characters, returning the
/// (possibly shortened) string and whether truncation happened. The payload
/// renderer uses the flag to annotate the cutoff.
pub fn truncate_quote_chars(raw: &str, max_chars: usize) -> (String, bool) {
    if raw.chars().count() <= max_chars {
        return (raw.to_string(), false);
    }
    let end = raw
        .char_indices()
        .nth(max_chars)
        .map(|(index, _)| index)
        .unwrap_or(raw.len());
    (raw[..end].to_string(), true)
}
