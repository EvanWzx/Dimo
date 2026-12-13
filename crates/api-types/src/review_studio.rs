//! Review Studio (`I8`) domain enums and DTOs.
//!
//! Enum values are locked by `docs/refactors/02-domain-design.md` §4.7; the data
//! model lives in `docs/refactors/06-review-studio.md` §9. Single source of truth
//! for Rust, SQLite `snake_case` CHECK constraints, and generated TypeScript
//! bindings in `shared/types.ts`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::firm_domain::WorkItemView;

/// Boss decision recorded by one immutable `ReviewSubmission` ledger row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewDecision {
    Approve,
    RequestChanges,
    Archive,
}

impl ReviewDecision {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Approve => "approve",
            Self::RequestChanges => "request_changes",
            Self::Archive => "archive",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "approve" => Some(Self::Approve),
            "request_changes" => Some(Self::RequestChanges),
            "archive" => Some(Self::Archive),
            _ => None,
        }
    }
}

/// Rework mode for a `request_changes` decision: refine the existing output or redo it from scratch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReworkMode {
    Refine,
    Redo,
}

impl ReworkMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Refine => "refine",
            Self::Redo => "redo",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "refine" => Some(Self::Refine),
            "redo" => Some(Self::Redo),
            _ => None,
        }
    }
}

/// Discriminator of a `ReviewAnnotation` anchor payload (`review_annotations.anchor_kind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewAnnotationAnchorKind {
    Artifact,
    TextRange,
    ImageRegion,
}

impl ReviewAnnotationAnchorKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Artifact => "artifact",
            Self::TextRange => "text_range",
            Self::ImageRegion => "image_region",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "artifact" => Some(Self::Artifact),
            "text_range" => Some(Self::TextRange),
            "image_region" => Some(Self::ImageRegion),
            _ => None,
        }
    }
}

/// Lifecycle state of a `ReviewAnnotation`; `sent` annotations are permanently read-only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewAnnotationState {
    Open,
    Resolved,
    Sent,
}

impl ReviewAnnotationState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Resolved => "resolved",
            Self::Sent => "sent",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "open" => Some(Self::Open),
            "resolved" => Some(Self::Resolved),
            "sent" => Some(Self::Sent),
            _ => None,
        }
    }
}

/// Delivery target of a `request_changes` rework dispatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewTargetKind {
    /// The `Desk` stage `GroupSpace`, broadcast to all seated `Bot`s.
    Desk,
    /// One specific `Bot` member of the `Desk`.
    Bot,
    /// Legacy projection: straight back into the original conversation.
    Conversation,
}

impl ReviewTargetKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Desk => "desk",
            Self::Bot => "bot",
            Self::Conversation => "conversation",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "desk" => Some(Self::Desk),
            "bot" => Some(Self::Bot),
            "conversation" => Some(Self::Conversation),
            _ => None,
        }
    }
}

/// Three-tier diff baseline resolution outcome for a reviewed file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewBaseLabel {
    /// Previous review round snapshot (`review_file_snapshots`).
    LastReview,
    /// Same base commit as the Diffs panel.
    BranchBase,
    /// Newly added file with no baseline content.
    Empty,
}

impl ReviewBaseLabel {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LastReview => "last_review",
            Self::BranchBase => "branch_base",
            Self::Empty => "empty",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "last_review" => Some(Self::LastReview),
            "branch_base" => Some(Self::BranchBase),
            "empty" => Some(Self::Empty),
            _ => None,
        }
    }
}

/// Review pane kind chosen for one file (SVG is always classified as `Text`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewFileKind {
    Text,
    Image,
    Binary,
}

impl ReviewFileKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Image => "image",
            Self::Binary => "binary",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "text" => Some(Self::Text),
            "image" => Some(Self::Image),
            "binary" => Some(Self::Binary),
            _ => None,
        }
    }
}

/// Image annotation shape kind drawn on the `ImageAnnotationLayer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewShape {
    Rect,
    Ellipse,
    Freehand,
    Arrow,
}

impl ReviewShape {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Rect => "rect",
            Self::Ellipse => "ellipse",
            Self::Freehand => "freehand",
            Self::Arrow => "arrow",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "rect" => Some(Self::Rect),
            "ellipse" => Some(Self::Ellipse),
            "freehand" => Some(Self::Freehand),
            "arrow" => Some(Self::Arrow),
            _ => None,
        }
    }
}

/// Diff side a text-range anchor or blob request refers to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewSide {
    Old,
    New,
}

impl ReviewSide {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Old => "old",
            Self::New => "new",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "old" => Some(Self::Old),
            "new" => Some(Self::New),
            _ => None,
        }
    }
}

/// Kind of PNG attachment exported from the image annotation layer at submit time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewAttachmentKind {
    /// Full annotated image.
    Overview,
    /// Cropped region around one annotation shape.
    Crop,
}

impl ReviewAttachmentKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Overview => "overview",
            Self::Crop => "crop",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "overview" => Some(Self::Overview),
            "crop" => Some(Self::Crop),
            _ => None,
        }
    }
}

/// Axis-aligned rectangle in natural image pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewPixelRect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// Axis-aligned rectangle in normalized `0..1` image coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewNormRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Anchor payload for `anchor_kind = 'text_range'` (`v` is the schema version, currently `1`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewTextRangeAnchor {
    pub v: u8,
    pub file_path: String,
    pub side: ReviewSide,
    pub start_line: u32,
    pub end_line: u32,
    pub quote: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hunk_header: Option<String>,
    pub head_sha256: String,
    pub base_label: ReviewBaseLabel,
}

/// Additional shape geometry bound to the same `ReviewImageRegionAnchor` note
/// when multiple circled regions share one review comment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewImageSubRegion {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub marker_index: Option<u32>,
    pub shape: ReviewShape,
    pub bbox_px: ReviewPixelRect,
    pub bbox_norm: ReviewNormRect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points_norm: Option<Vec<[f64; 2]>>,
    pub fragment: String,
}

/// Anchor payload for `anchor_kind = 'image_region'`, following W3C `FragmentSelector`
/// `xywh=pixel:` semantics (`v` is the schema version, currently `1`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewImageRegionAnchor {
    pub v: u8,
    pub file_path: String,
    pub natural_width: u32,
    pub natural_height: u32,
    pub shape: ReviewShape,
    pub bbox_px: ReviewPixelRect,
    pub bbox_norm: ReviewNormRect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points_norm: Option<Vec<[f64; 2]>>,
    pub fragment: String,
    pub marker_index: u32,
    pub head_sha256: String,
    pub base_label: ReviewBaseLabel,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_regions: Vec<ReviewImageSubRegion>,
}

/// Anchor payload for `anchor_kind = 'artifact'` — a whole-deliverable comment (`v` is the schema version, currently `1`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewArtifactAnchor {
    pub v: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
}

/// Untagged anchor union persisted in `review_annotations.anchor_json`; the exact
/// variant is always validated against the row's `anchor_kind` column on read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum ReviewAnnotationAnchor {
    TextRange(ReviewTextRangeAnchor),
    ImageRegion(ReviewImageRegionAnchor),
    Artifact(ReviewArtifactAnchor),
}

/// One reviewed file entry in the `ops_desk.review.files` response.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewFileEntry {
    pub file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    pub kind: ReviewFileKind,
    pub media_type: String,
    pub base_label: ReviewBaseLabel,
    #[ts(type = "number")]
    pub byte_size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number | null")]
    pub base_byte_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha256: Option<String>,
    pub too_large: bool,
    pub content_omitted_by_budget: bool,
    /// Explicit snapshot read failure; the UI surfaces it instead of silently degrading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_text: Option<String>,
}

/// Response of `ops_desk.review.files`: the full review surface for one `WorkItem`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewFilesResponse {
    pub work_item_id: String,
    pub project_id: String,
    pub is_legacy_projected: bool,
    pub current_round: u32,
    pub workspace_missing: bool,
    pub includes_non_bot_changes: bool,
    #[serde(default)]
    pub allowed_target_kinds: Vec<ReviewTargetKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_target_member_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_session_label: Option<String>,
    #[serde(default)]
    pub files: Vec<ReviewFileEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_submission: Option<ReviewSubmission>,
}

/// Lazy-loaded raw blob of one side of one file (`ops_desk.review.file_blob`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewFileBlobResponse {
    pub work_item_id: String,
    pub file_path: String,
    pub side: ReviewSide,
    pub media_type: String,
    #[ts(type = "number")]
    pub byte_size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_sha256: Option<String>,
    pub content_base64: String,
}

/// One persisted boss annotation (`review_annotations` row).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewAnnotation {
    pub id: String,
    pub work_item_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    pub review_round: u32,
    pub anchor_kind: ReviewAnnotationAnchorKind,
    pub anchor: ReviewAnnotationAnchor,
    pub body: String,
    pub state: ReviewAnnotationState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub submission_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Independently editable geometry and its note links.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewImageRegion {
    pub id: String,
    pub review_round: u32,
    pub revision: u32,
    pub anchor: ReviewImageRegionAnchor,
    pub annotation_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewImageRegionMutation {
    Create {
        review_round: u32,
        anchor: ReviewImageRegionAnchor,
    },
    SetLink {
        region_id: String,
        annotation_id: String,
        linked: bool,
    },
    Update {
        region_id: String,
        expected_revision: u32,
        geometry: ReviewImageSubRegion,
    },
    Delete {
        region_id: String,
        expected_revision: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewImageRegionMutationResult {
    pub work_item_id: String,
    pub project_id: String,
    pub region: Option<ReviewImageRegion>,
}

/// Response of `ops_desk.review_annotation.list`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewAnnotationListResponse {
    pub work_item_id: String,
    pub current_round: u32,
    #[serde(default)]
    pub annotations: Vec<ReviewAnnotation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image_regions: Option<Vec<ReviewImageRegion>>,
}

/// Result of `ops_desk.review_annotation.create` / `ops_desk.review_annotation.update`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewAnnotationMutationResult {
    pub work_item_id: String,
    pub project_id: String,
    pub annotation: ReviewAnnotation,
}

/// Result of `ops_desk.review_annotation.delete`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeleteReviewAnnotationResult {
    pub id: String,
    pub work_item_id: String,
    pub project_id: String,
    pub deleted: bool,
}

/// One PNG attachment exported by the image annotation layer and shipped with a submit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewSubmitAttachmentInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotation_id: Option<String>,
    pub kind: ReviewAttachmentKind,
    pub png_b64: String,
}

/// Content-addressed snapshot of one file captured at submit time (`review_file_snapshots` row).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewFileSnapshot {
    pub id: String,
    pub work_item_id: String,
    pub review_round: u32,
    pub file_path: String,
    pub content_sha256: String,
    #[ts(type = "number")]
    pub byte_size: i64,
    pub media_type: String,
    pub captured_at: String,
}

/// Immutable ledger row of one boss review decision (`review_submissions` row);
/// `id` doubles as the delivery idempotency `operation_id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewSubmission {
    pub id: String,
    pub work_item_id: String,
    pub review_round: u32,
    pub decision: ReviewDecision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rework_mode: Option<ReworkMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_kind: Option<ReviewTargetKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_member_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_conversation_id: Option<String>,
    pub instruction: String,
    pub payload_markdown: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_error: Option<String>,
    pub created_at: String,
}

/// Result of `ops_desk.review.submit` / `ops_desk.review.retry_delivery`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewSubmissionResult {
    pub work_item_id: String,
    pub project_id: String,
    pub submission: ReviewSubmission,
    pub work_item: WorkItemView,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_enum_round_trip<T>(cases: &[(T, &str)], parse: fn(&str) -> Option<T>)
    where
        T: Copy + PartialEq + std::fmt::Debug + Serialize + for<'de> Deserialize<'de>,
    {
        for (variant, expected) in cases {
            assert_eq!(
                serde_json::to_string(variant).unwrap(),
                format!("\"{expected}\"")
            );
            let decoded: T = serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(decoded, *variant);
            assert_eq!(parse(expected), Some(*variant));
        }
    }

    #[test]
    fn review_decision_round_trips_exact_snake_case() {
        let cases = [
            (ReviewDecision::Approve, "approve"),
            (ReviewDecision::RequestChanges, "request_changes"),
            (ReviewDecision::Archive, "archive"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewDecision::parse);
        assert_eq!(ReviewDecision::parse("bogus"), None);
    }

    #[test]
    fn rework_mode_round_trips_exact_snake_case() {
        let cases = [(ReworkMode::Refine, "refine"), (ReworkMode::Redo, "redo")];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReworkMode::parse);
        assert_eq!(ReworkMode::parse("bogus"), None);
    }

    #[test]
    fn review_annotation_anchor_kind_round_trips_exact_snake_case() {
        let cases = [
            (ReviewAnnotationAnchorKind::Artifact, "artifact"),
            (ReviewAnnotationAnchorKind::TextRange, "text_range"),
            (ReviewAnnotationAnchorKind::ImageRegion, "image_region"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewAnnotationAnchorKind::parse);
        assert_eq!(ReviewAnnotationAnchorKind::parse("bogus"), None);
    }

    #[test]
    fn review_annotation_state_round_trips_exact_snake_case() {
        let cases = [
            (ReviewAnnotationState::Open, "open"),
            (ReviewAnnotationState::Resolved, "resolved"),
            (ReviewAnnotationState::Sent, "sent"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewAnnotationState::parse);
        assert_eq!(ReviewAnnotationState::parse("bogus"), None);
    }

    #[test]
    fn review_target_kind_round_trips_exact_snake_case() {
        let cases = [
            (ReviewTargetKind::Desk, "desk"),
            (ReviewTargetKind::Bot, "bot"),
            (ReviewTargetKind::Conversation, "conversation"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewTargetKind::parse);
        assert_eq!(ReviewTargetKind::parse("bogus"), None);
    }

    #[test]
    fn review_base_label_round_trips_exact_snake_case() {
        let cases = [
            (ReviewBaseLabel::LastReview, "last_review"),
            (ReviewBaseLabel::BranchBase, "branch_base"),
            (ReviewBaseLabel::Empty, "empty"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewBaseLabel::parse);
        assert_eq!(ReviewBaseLabel::parse("bogus"), None);
    }

    #[test]
    fn review_file_kind_round_trips_exact_snake_case() {
        let cases = [
            (ReviewFileKind::Text, "text"),
            (ReviewFileKind::Image, "image"),
            (ReviewFileKind::Binary, "binary"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewFileKind::parse);
        assert_eq!(ReviewFileKind::parse("bogus"), None);
    }

    #[test]
    fn review_shape_round_trips_exact_snake_case() {
        let cases = [
            (ReviewShape::Rect, "rect"),
            (ReviewShape::Ellipse, "ellipse"),
            (ReviewShape::Freehand, "freehand"),
            (ReviewShape::Arrow, "arrow"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewShape::parse);
        assert_eq!(ReviewShape::parse("bogus"), None);
    }

    #[test]
    fn review_side_round_trips_exact_snake_case() {
        let cases = [(ReviewSide::Old, "old"), (ReviewSide::New, "new")];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewSide::parse);
        assert_eq!(ReviewSide::parse("bogus"), None);
    }

    #[test]
    fn review_attachment_kind_round_trips_exact_snake_case() {
        let cases = [
            (ReviewAttachmentKind::Overview, "overview"),
            (ReviewAttachmentKind::Crop, "crop"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
        }
        assert_enum_round_trip(&cases, ReviewAttachmentKind::parse);
        assert_eq!(ReviewAttachmentKind::parse("bogus"), None);
    }

    fn sample_text_range_anchor() -> ReviewTextRangeAnchor {
        ReviewTextRangeAnchor {
            v: 1,
            file_path: "src/main.rs".to_string(),
            side: ReviewSide::New,
            start_line: 10,
            end_line: 14,
            quote: "fn main() {}".to_string(),
            hunk_header: Some("@@ -8,4 +8,7 @@".to_string()),
            head_sha256: "a".repeat(64),
            base_label: ReviewBaseLabel::BranchBase,
        }
    }

    fn sample_image_region_anchor() -> ReviewImageRegionAnchor {
        ReviewImageRegionAnchor {
            v: 1,
            file_path: "assets/mock.png".to_string(),
            natural_width: 1440,
            natural_height: 900,
            shape: ReviewShape::Rect,
            bbox_px: ReviewPixelRect {
                x: 100,
                y: 80,
                w: 240,
                h: 160,
            },
            bbox_norm: ReviewNormRect {
                x: 0.0694,
                y: 0.0889,
                w: 0.1667,
                h: 0.1778,
            },
            points_norm: None,
            fragment: "xywh=pixel:100,80,240,160".to_string(),
            marker_index: 1,
            head_sha256: "b".repeat(64),
            base_label: ReviewBaseLabel::LastReview,
            extra_regions: Vec::new(),
        }
    }

    #[test]
    fn text_range_anchor_serializes_without_any_embedded_tag() {
        let anchor = ReviewAnnotationAnchor::TextRange(sample_text_range_anchor());
        let json = serde_json::to_value(&anchor).unwrap();
        let object = json.as_object().expect("anchor object");
        assert_eq!(object.get("v"), Some(&serde_json::json!(1)));
        assert_eq!(
            object.get("file_path"),
            Some(&serde_json::json!("src/main.rs"))
        );
        assert_eq!(object.get("side"), Some(&serde_json::json!("new")));
        assert_eq!(
            object.get("base_label"),
            Some(&serde_json::json!("branch_base"))
        );
        for tag_key in ["type", "kind", "anchor_kind", "tag"] {
            assert!(
                !object.contains_key(tag_key),
                "untagged anchor must not embed a `{tag_key}` discriminator"
            );
        }
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, anchor);
    }

    #[test]
    fn image_region_anchor_round_trips_with_optional_points_norm() {
        let mut region = sample_image_region_anchor();
        region.points_norm = Some(vec![[0.1, 0.2], [0.3, 0.4], [0.5, 0.6]]);
        let anchor = ReviewAnnotationAnchor::ImageRegion(region);
        let json = serde_json::to_value(&anchor).unwrap();
        assert_eq!(
            json.get("shape"),
            Some(&serde_json::json!("rect")),
            "shape serializes snake_case"
        );
        assert_eq!(
            json.get("fragment"),
            Some(&serde_json::json!("xywh=pixel:100,80,240,160"))
        );
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, anchor);

        let without_points = ReviewAnnotationAnchor::ImageRegion(sample_image_region_anchor());
        let json = serde_json::to_value(&without_points).unwrap();
        assert!(
            json.get("points_norm").is_none(),
            "absent points_norm must be omitted rather than serialized as null"
        );
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, without_points);
    }

    #[test]
    fn artifact_anchor_round_trips_and_omits_absent_file_path() {
        let anchor = ReviewAnnotationAnchor::Artifact(ReviewArtifactAnchor {
            v: 1,
            file_path: None,
        });
        let json = serde_json::to_value(&anchor).unwrap();
        assert_eq!(json, serde_json::json!({ "v": 1 }));
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, anchor);

        let with_path = ReviewAnnotationAnchor::Artifact(ReviewArtifactAnchor {
            v: 1,
            file_path: Some("dist/report.pdf".to_string()),
        });
        let json = serde_json::to_value(&with_path).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "v": 1, "file_path": "dist/report.pdf" })
        );
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, with_path);
    }

    #[test]
    fn untagged_deserialization_prefers_the_precise_variant_over_artifact() {
        // `ReviewArtifactAnchor` is structurally a subset of the other anchors;
        // a fully populated text range must never degrade into an artifact anchor.
        let json =
            serde_json::to_value(ReviewAnnotationAnchor::TextRange(sample_text_range_anchor()))
                .unwrap();
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert!(
            matches!(decoded, ReviewAnnotationAnchor::TextRange(_)),
            "text range JSON must decode as TextRange, got {decoded:?}"
        );

        let json = serde_json::to_value(ReviewAnnotationAnchor::ImageRegion(
            sample_image_region_anchor(),
        ))
        .unwrap();
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert!(
            matches!(decoded, ReviewAnnotationAnchor::ImageRegion(_)),
            "image region JSON must decode as ImageRegion, got {decoded:?}"
        );

        // Optional anchor fields may be absent entirely on the wire.
        let mut json =
            serde_json::to_value(ReviewAnnotationAnchor::TextRange(sample_text_range_anchor()))
                .unwrap();
        json.as_object_mut().unwrap().remove("hunk_header");
        let decoded: ReviewAnnotationAnchor = serde_json::from_value(json).unwrap();
        assert!(matches!(decoded, ReviewAnnotationAnchor::TextRange(_)));
    }

    #[test]
    fn optional_numeric_fields_serialize_as_numbers_when_present() {
        let entry = ReviewFileEntry {
            file_path: "src/lib.rs".to_string(),
            artifact_id: None,
            kind: ReviewFileKind::Text,
            media_type: "text/plain".to_string(),
            base_label: ReviewBaseLabel::BranchBase,
            byte_size: 4_200_000_000,
            base_byte_size: Some(4_100_000_000),
            head_sha256: Some("c".repeat(64)),
            too_large: true,
            content_omitted_by_budget: true,
            snapshot_error: None,
            base_text: None,
            head_text: None,
        };
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(
            json.get("byte_size"),
            Some(&serde_json::json!(4_200_000_000_u64))
        );
        assert_eq!(
            json.get("base_byte_size"),
            Some(&serde_json::json!(4_100_000_000_u64))
        );
        let decoded: ReviewFileEntry = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, entry);

        let entry_without_base = ReviewFileEntry {
            base_byte_size: None,
            ..entry
        };
        let json = serde_json::to_value(&entry_without_base).unwrap();
        assert!(
            json.get("base_byte_size").is_none(),
            "absent base_byte_size must be omitted rather than serialized as null"
        );
    }
}
