//! Pure renderer for the structured rework payload sent to a `Desk`, one `Bot`,
//! or a legacy conversation. This module is the backend's single authority for
//! `payload_markdown`; it performs no I/O and never reads unresolved annotations.

use std::collections::BTreeMap;

use api_types::{
    ReviewAnnotation, ReviewAnnotationAnchor, ReviewBaseLabel, ReviewShape, ReviewSide, ReworkMode,
};

use super::limits::{MAX_ANCHOR_QUOTE_CHARS, MAX_FREEHAND_POINTS, truncate_quote_chars};

/// Disk paths of the rendered PNG attachments. `crop_paths_by_annotation_id`
/// is keyed by the annotation whose image region the crop belongs to.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RenderedAttachmentPaths {
    pub overview_path: Option<String>,
    pub crop_paths_by_annotation_id: BTreeMap<String, String>,
}

/// Input bundle of [`render_rework_payload_markdown`].
#[derive(Debug, Clone)]
pub struct ReviewPayloadInput<'a> {
    pub review_round: u32,
    pub rework_mode: ReworkMode,
    pub instruction: &'a str,
    pub annotations: &'a [ReviewAnnotation],
    pub attachments: &'a RenderedAttachmentPaths,
}

fn mode_label(mode: ReworkMode) -> &'static str {
    match mode {
        ReworkMode::Refine => "完善",
        ReworkMode::Redo => "重做",
    }
}

fn shape_label(shape: ReviewShape) -> &'static str {
    match shape {
        ReviewShape::Rect => "矩形",
        ReviewShape::Ellipse => "椭圆",
        ReviewShape::Freehand => "手绘",
        ReviewShape::Arrow => "箭头",
    }
}

fn fmt_norm(value: f64) -> String {
    format!("{value:.2}")
}

fn short_head_sha(head_sha256: &str) -> &str {
    head_sha256.get(..8).unwrap_or(head_sha256)
}

fn push_indented_text(out: &mut String, text: &str) {
    for line in text.lines() {
        out.push_str("\n   ");
        out.push_str(line);
    }
    if text.ends_with('\n') {
        out.push_str("\n   ");
    }
}

fn push_annotation_body(out: &mut String, body: &str) {
    if !body.is_empty() {
        push_indented_text(out, body);
    }
}

fn push_image_attachment_lines(
    out: &mut String,
    annotation_id: &str,
    attachments: &RenderedAttachmentPaths,
    overview_already_rendered: &mut bool,
) {
    if !*overview_already_rendered && let Some(path) = attachments.overview_path.as_deref() {
        out.push_str("\n   全图标注：");
        out.push_str(path);
        *overview_already_rendered = true;
    }
    if let Some(path) = attachments.crop_paths_by_annotation_id.get(annotation_id) {
        out.push_str("\n   区域裁剪：");
        out.push_str(path);
    }
}

fn render_text_range(
    out: &mut String,
    ordinal: usize,
    text: &api_types::ReviewTextRangeAnchor,
    body: &str,
) {
    let side = match text.side {
        ReviewSide::Old => "old",
        ReviewSide::New => "new",
    };
    let mut meta = format!(
        "side={side}，对比基线={}",
        base_label_value(text.base_label)
    );
    if !text.head_sha256.is_empty() {
        meta.push_str("，head=");
        meta.push_str(short_head_sha(&text.head_sha256));
    }
    out.push_str(&format!(
        "\n{ordinal}. `{}` 第 {}–{} 行（{meta}）",
        text.file_path, text.start_line, text.end_line
    ));

    let (quote, truncated) = truncate_quote_chars(&text.quote, MAX_ANCHOR_QUOTE_CHARS);
    if !quote.is_empty() {
        let quote = if truncated {
            format!("{quote}…（已截断）")
        } else {
            quote
        };
        out.push_str("\n   > ");
        out.push_str(&quote.replace('\n', "\n   > "));
    }
    push_annotation_body(out, body);
}

fn base_label_value(label: ReviewBaseLabel) -> &'static str {
    label.as_str()
}

fn normalized_points_or_bbox(
    points: Option<&[[f64; 2]]>,
    bbox: api_types::ReviewNormRect,
) -> Vec<[f64; 2]> {
    if let Some(points) = points
        && !points.is_empty()
    {
        return points.to_vec();
    }
    vec![[bbox.x, bbox.y], [bbox.x + bbox.w, bbox.y + bbox.h]]
}

fn push_image_geometry_coords(
    out: &mut String,
    shape: ReviewShape,
    bbox_px: api_types::ReviewPixelRect,
    bbox_norm: api_types::ReviewNormRect,
    points_norm: Option<&[[f64; 2]]>,
    natural_width: u32,
    natural_height: u32,
) {
    match shape {
        ReviewShape::Rect | ReviewShape::Ellipse => {
            out.push_str(&format!(
                "\n   像素 x={},y={},w={},h={}；归一化 x={},y={},w={},h={}；原图 {}×{}（已按 EXIF 方向校正）",
                bbox_px.x,
                bbox_px.y,
                bbox_px.w,
                bbox_px.h,
                fmt_norm(bbox_norm.x),
                fmt_norm(bbox_norm.y),
                fmt_norm(bbox_norm.w),
                fmt_norm(bbox_norm.h),
                natural_width,
                natural_height
            ));
        }
        ReviewShape::Arrow => {
            let points = normalized_points_or_bbox(points_norm, bbox_norm);
            let start = points.first().copied().unwrap_or([0.0, 0.0]);
            let end = points.get(1).copied().unwrap_or(start);
            out.push_str(&format!(
                "\n   箭头起点 ({},{})，终点 ({},{})（归一化）",
                fmt_norm(start[0]),
                fmt_norm(start[1]),
                fmt_norm(end[0]),
                fmt_norm(end[1])
            ));
        }
        ReviewShape::Freehand => {
            let mut points = normalized_points_or_bbox(points_norm, bbox_norm);
            let truncated = points.len() > MAX_FREEHAND_POINTS;
            if truncated {
                points.truncate(MAX_FREEHAND_POINTS);
            }
            let rendered_points = points
                .iter()
                .map(|point| format!("({},{})", fmt_norm(point[0]), fmt_norm(point[1])))
                .collect::<Vec<_>>()
                .join(",");
            let ellipsis = if truncated { ",…" } else { "" };
            out.push_str(&format!(
                "\n   手绘归一化点列（抽稀后）[{rendered_points}{ellipsis}]"
            ));
        }
    }
}

fn render_image_region(
    out: &mut String,
    ordinal: usize,
    annotation_id: &str,
    image: &api_types::ReviewImageRegionAnchor,
    body: &str,
    attachments: &RenderedAttachmentPaths,
    overview_already_rendered: &mut bool,
) {
    let shape = shape_label(image.shape);
    match image.shape {
        ReviewShape::Rect | ReviewShape::Ellipse => {
            out.push_str(&format!(
                "\n{ordinal}. `{}` 区域 #{}（{shape}，对比基线={}）",
                image.file_path,
                image.marker_index,
                base_label_value(image.base_label)
            ));
            push_image_geometry_coords(
                out,
                image.shape,
                image.bbox_px,
                image.bbox_norm,
                image.points_norm.as_deref(),
                image.natural_width,
                image.natural_height,
            );
        }
        ReviewShape::Arrow => {
            let points = normalized_points_or_bbox(image.points_norm.as_deref(), image.bbox_norm);
            let start = points.first().copied().unwrap_or([0.0, 0.0]);
            let end = points.get(1).copied().unwrap_or(start);
            out.push_str(&format!(
                "\n{ordinal}. `{}` 区域 #{}（{shape}）起点 ({},{})，终点 ({},{})（归一化）",
                image.file_path,
                image.marker_index,
                fmt_norm(start[0]),
                fmt_norm(start[1]),
                fmt_norm(end[0]),
                fmt_norm(end[1])
            ));
        }
        ReviewShape::Freehand => {
            let mut points =
                normalized_points_or_bbox(image.points_norm.as_deref(), image.bbox_norm);
            let truncated = points.len() > MAX_FREEHAND_POINTS;
            if truncated {
                points.truncate(MAX_FREEHAND_POINTS);
            }
            let rendered_points = points
                .iter()
                .map(|point| format!("({},{})", fmt_norm(point[0]), fmt_norm(point[1])))
                .collect::<Vec<_>>()
                .join(",");
            let ellipsis = if truncated { ",…" } else { "" };
            out.push_str(&format!(
                "\n{ordinal}. `{}` 区域 #{}（{shape}）归一化点列（抽稀后）[{rendered_points}{ellipsis}]",
                image.file_path, image.marker_index
            ));
        }
    }
    for (sub_index, extra) in image.extra_regions.iter().enumerate() {
        let label = extra
            .marker_index
            .map(|index| index.to_string())
            .unwrap_or_else(|| format!("{}.{}", image.marker_index, sub_index + 2));
        out.push_str(&format!(
            "\n   关联区域 #{label}（{}）",
            shape_label(extra.shape)
        ));
        push_image_geometry_coords(
            out,
            extra.shape,
            extra.bbox_px,
            extra.bbox_norm,
            extra.points_norm.as_deref(),
            image.natural_width,
            image.natural_height,
        );
    }
    push_image_attachment_lines(out, annotation_id, attachments, overview_already_rendered);
    push_annotation_body(out, body);
}

/// Renders the exact structured-feedback Markdown contract of
/// `docs/refactors/06-review-studio.md` §11. Only annotations whose state is
/// `open` enter the payload; `resolved` and `sent` annotations are deliberately
/// absent even when the caller passes a wider list (plan §7.2 item 3).
pub fn render_rework_payload_markdown(input: &ReviewPayloadInput<'_>) -> String {
    let open_annotations: Vec<&ReviewAnnotation> = input
        .annotations
        .iter()
        .filter(|annotation| annotation.state == api_types::ReviewAnnotationState::Open)
        .collect();

    let mut out = format!(
        "## 老板审阅意见 · 第 {} 轮 · {}\n{}\n\n### 批注（共 {} 条）",
        input.review_round,
        mode_label(input.rework_mode),
        input.instruction.trim(),
        open_annotations.len()
    );

    let mut overview_already_rendered = false;
    for (index, annotation) in open_annotations.iter().enumerate() {
        let ordinal = index + 1;
        match &annotation.anchor {
            ReviewAnnotationAnchor::TextRange(text) => {
                render_text_range(&mut out, ordinal, text, &annotation.body);
            }
            ReviewAnnotationAnchor::ImageRegion(image) => {
                render_image_region(
                    &mut out,
                    ordinal,
                    &annotation.id,
                    image,
                    &annotation.body,
                    input.attachments,
                    &mut overview_already_rendered,
                );
            }
            ReviewAnnotationAnchor::Artifact(artifact) => {
                if let Some(file_path) = artifact.file_path.as_deref() {
                    out.push_str(&format!("\n{ordinal}. `{file_path}` 交付物级批注"));
                } else {
                    out.push_str(&format!("\n{ordinal}. 交付物级批注"));
                }
                push_annotation_body(&mut out, &annotation.body);
            }
        }
    }
    out.push('\n');
    out
}
