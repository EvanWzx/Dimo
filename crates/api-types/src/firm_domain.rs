//! Canonical AI Firm OS domain enums (see `docs/refactors/02-domain-design.md`).
//!
//! Single source of truth for Rust, SQLite `snake_case` CHECK constraints,
//! and generated TypeScript bindings in `shared/types.ts`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// L2 asset package kind in the Flow & Asset Market.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    FlowBlueprint,
    DomainPack,
    Role,
    Skill,
    McpPack,
}

impl AssetKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FlowBlueprint => "flow_blueprint",
            Self::DomainPack => "domain_pack",
            Self::Role => "role",
            Self::Skill => "skill",
            Self::McpPack => "mcp_pack",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "flow_blueprint" => Some(Self::FlowBlueprint),
            "domain_pack" => Some(Self::DomainPack),
            "role" => Some(Self::Role),
            "skill" => Some(Self::Skill),
            "mcp_pack" => Some(Self::McpPack),
            _ => None,
        }
    }
}

/// Hard write-permission policy for a collaboration `Bot` (`collaboration_members.write_access`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum WriteAccess {
    /// Strict read-only: no isolated write worktree, no write lease, no yolo/auto-approve writes.
    ReadOnly,
    /// Default: every extra session gets its own worktree workspace.
    #[default]
    WriteIsolated,
    /// Sessions share the checkout and take turns (one writer at a time).
    WriteSerialized,
}

impl WriteAccess {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::WriteIsolated => "write_isolated",
            Self::WriteSerialized => "write_serialized",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "read_only" => Some(Self::ReadOnly),
            "write_isolated" | "isolated" => Some(Self::WriteIsolated),
            "write_serialized" | "serialized" => Some(Self::WriteSerialized),
            _ => None,
        }
    }

    pub const fn is_read_only(self) -> bool {
        matches!(self, Self::ReadOnly)
    }
}

/// Functional department grouping for project-scoped `Bot` rosters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Department {
    Management,
    Product,
    Architecture,
    Engineering,
    ReviewQa,
    Research,
    Operations,
    #[default]
    Custom,
}

impl Department {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Management => "management",
            Self::Product => "product",
            Self::Architecture => "architecture",
            Self::Engineering => "engineering",
            Self::ReviewQa => "review_qa",
            Self::Research => "research",
            Self::Operations => "operations",
            Self::Custom => "custom",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "management" => Some(Self::Management),
            "product" => Some(Self::Product),
            "architecture" => Some(Self::Architecture),
            "engineering" => Some(Self::Engineering),
            "review_qa" => Some(Self::ReviewQa),
            "research" => Some(Self::Research),
            "operations" => Some(Self::Operations),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }
}

/// Decision-maker work item lifecycle state in `OperationsDesk`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum WorkItemStatus {
    #[default]
    Queued,
    Active,
    PendingApproval,
    ChangesRequested,
    Completed,
    Archived,
}

impl WorkItemStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Active => "active",
            Self::PendingApproval => "pending_approval",
            Self::ChangesRequested => "changes_requested",
            Self::Completed => "completed",
            Self::Archived => "archived",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "queued" => Some(Self::Queued),
            "active" => Some(Self::Active),
            "pending_approval" => Some(Self::PendingApproval),
            "changes_requested" => Some(Self::ChangesRequested),
            "completed" => Some(Self::Completed),
            "archived" => Some(Self::Archived),
            _ => None,
        }
    }

    /// Maps legacy `SessionStatus` (`todo`/`inprogress`/`inreview`/`done`/`archived`)
    /// to the canonical `OperationsDesk` `WorkItemStatus`.
    pub fn from_legacy_session_status(raw: &str) -> Option<Self> {
        match raw.trim() {
            "todo" => Some(Self::Queued),
            "inprogress" => Some(Self::Active),
            "inreview" => Some(Self::PendingApproval),
            "done" => Some(Self::Completed),
            "archived" => Some(Self::Archived),
            _ => None,
        }
    }
}

/// Macro stage lifecycle state inside a project's `DeskRun`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DeskStageStatus {
    #[default]
    Pending,
    Active,
    WaitingGate,
    Completed,
    Blocked,
}

impl DeskStageStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Active => "active",
            Self::WaitingGate => "waiting_gate",
            Self::Completed => "completed",
            Self::Blocked => "blocked",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "pending" => Some(Self::Pending),
            "active" => Some(Self::Active),
            "waiting_gate" => Some(Self::WaitingGate),
            "completed" => Some(Self::Completed),
            "blocked" => Some(Self::Blocked),
            _ => None,
        }
    }
}

/// Post-run reflection destination channel (private vs sanitized market promotion).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PromotionScope {
    ProjectPrivate,
    MarketCandidate,
}

impl PromotionScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ProjectPrivate => "project_private",
            Self::MarketCandidate => "market_candidate",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "project_private" => Some(Self::ProjectPrivate),
            "market_candidate" => Some(Self::MarketCandidate),
            _ => None,
        }
    }
}

/// Project-private context box stored in `project_contexts` (Layer 4).
/// Physically separated from reusable L2 `AssetPackage` layers (Layers 1-3)
/// and never exported into templates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectContextView {
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow_blueprint_ref: Option<String>,
    #[serde(default)]
    pub mounted_domain_packs: Vec<String>,
    #[serde(default)]
    pub constitution_paths: Vec<String>,
    #[serde(default)]
    pub private_rules_md: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolated_memory_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

fn default_memory_enabled() -> bool {
    true
}

/// Bot ownership, write-access lock, department, engine profile slot,
/// memory toggle, and mounted loadout stored on `collaboration_members`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MemberProfileView {
    pub member_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub department: Department,
    pub write_access: WriteAccess,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_profile_id: Option<String>,
    #[serde(default)]
    pub mounted_domain_packs: Vec<String>,
    #[serde(default)]
    pub mounted_skills: Vec<String>,
    #[serde(default)]
    pub mounted_mcps: Vec<String>,
    #[serde(default = "default_memory_enabled")]
    pub memory_enabled: bool,
}

/// One layer of the deterministic 5-layer context assembler preview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ContextLayerPreview {
    /// 1 = Role, 2 = DeskStage, 3 = Loadout, 4 = ProjectContext, 5 = Memory.
    pub layer: u8,
    pub key: String,
    pub title: String,
    pub content: String,
    /// Layers 1-3 may be exported into L2 templates (after sanitization);
    /// Layers 4-5 are strictly project-private and never exported.
    pub exportable: bool,
    /// Exact Unicode character length of `content`.
    #[serde(default)]
    pub char_count: u32,
    /// Conservative host-side token estimate (agent-agnostic).
    #[serde(default)]
    pub estimated_tokens: u32,
}

/// Complete deterministic 5-layer context preview returned for UI inspection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssembledContextPreview {
    pub member_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub department: Department,
    pub write_access: WriteAccess,
    pub layers: Vec<ContextLayerPreview>,
    pub assembled_prompt: String,
    /// Exact Unicode character length of `assembled_prompt`.
    #[serde(default)]
    pub total_char_count: u32,
    /// Conservative host-side token estimate of `assembled_prompt`.
    #[serde(default)]
    pub total_estimated_tokens: u32,
}

/// Local or market L2 `AssetPackage` record stored in `asset_packages`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssetPackageView {
    /// Canonical four-segment ID: `<namespace>/<asset_kind>/<slug>@<semver>`.
    pub id: String,
    pub kind: AssetKind,
    pub namespace: String,
    pub slug: String,
    pub version: String,
    pub title: String,
    /// L0 one-line progressive-disclosure summary.
    pub summary: String,
    /// L1 activation / trigger boundary hint (progressive disclosure).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_hint: Option<String>,
    /// Forward-reserved logical compute tier slot for I10 (`EngineProfile`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_tier: Option<String>,
    pub source_uri: String,
    pub enabled: bool,
    pub digest: String,
    pub manifest_json: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// Result summary returned when scanning and syncing local L2 asset directories.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssetPackageSyncSummary {
    pub scanned_roots: Vec<String>,
    pub synced_count: u32,
    pub skipped_count: u32,
    pub warnings: Vec<String>,
    pub packages: Vec<AssetPackageView>,
}

/// Severity level for an `ExportSanitizer` finding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ExportSanitizeSeverity {
    Error,
    Warning,
}

/// One redaction / leak violation raised by `ExportSanitizer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ExportSanitizeViolation {
    pub rule: String,
    pub field_path: String,
    pub severity: ExportSanitizeSeverity,
    pub message: String,
    /// Redacted excerpt around the finding (never echoes full raw secret values).
    pub matched_excerpt: String,
}

/// Deterministic dry-run export verification report from `ExportSanitizer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ExportSanitizeReport {
    pub passed: bool,
    pub blocked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<AssetKind>,
    /// Layers inspected during export (strictly `[1, 2, 3]`; Layers 4-5 are physically excluded).
    pub checked_layers: Vec<u8>,
    pub violations: Vec<ExportSanitizeViolation>,
    /// Clean manifest JSON emitted only when `passed == true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sanitized_manifest_json: Option<String>,
}

/// Summary row of one asset included in a sanitized ZIP bundle export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssetBundleExportItem {
    pub id: String,
    pub kind: AssetKind,
    pub title: String,
    pub version: String,
    pub summary: String,
    pub is_root: bool,
}

/// Result returned by `asset.package.export_zip` after running mandatory
/// `ExportSanitizer` verification across all selected L2 assets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssetBundleExportResult {
    pub passed: bool,
    pub blocked: bool,
    pub file_name: String,
    /// Layers inspected & packaged (strictly `[1, 2, 3]`).
    pub checked_layers: Vec<u8>,
    pub included_assets: Vec<AssetBundleExportItem>,
    pub violations: Vec<ExportSanitizeViolation>,
    /// Standard ZIP archive bytes encoded as Base64 (emitted ONLY when `passed == true`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zip_base64: Option<String>,
    pub byte_size: u32,
}

/// Result returned by `asset.package.import_zip` after validating and registering
/// all sanitized assets inside a user-supplied `.zip` archive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssetBundleImportResult {
    pub passed: bool,
    pub imported_count: u32,
    pub skipped_count: u32,
    pub packages: Vec<AssetPackageView>,
    pub violations: Vec<ExportSanitizeViolation>,
    pub warnings: Vec<String>,
}

/// Assignment claim progress for a `Bot` participating in a `WorkItem` (`work_item_assignments`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AssignmentClaimState {
    #[default]
    Claimed,
    Running,
    Completed,
    Released,
}

impl AssignmentClaimState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Claimed => "claimed",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Released => "released",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "claimed" => Some(Self::Claimed),
            "running" => Some(Self::Running),
            "completed" => Some(Self::Completed),
            "released" => Some(Self::Released),
            _ => None,
        }
    }
}

/// Origin kind for an aggregated deliverable attached to a `WorkItem` (`work_item_artifacts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum WorkItemArtifactSourceKind {
    #[default]
    Artifact,
    Collection,
    Diff,
    File,
}

impl WorkItemArtifactSourceKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Artifact => "artifact",
            Self::Collection => "collection",
            Self::Diff => "diff",
            Self::File => "file",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "artifact" => Some(Self::Artifact),
            "collection" => Some(Self::Collection),
            "diff" => Some(Self::Diff),
            "file" => Some(Self::File),
            _ => None,
        }
    }
}

/// Boss review status for a deliverable attached to a `WorkItem` (`work_item_artifacts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum WorkItemArtifactApprovalState {
    #[default]
    Pending,
    Approved,
    ChangesRequested,
}

impl WorkItemArtifactApprovalState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Approved => "approved",
            Self::ChangesRequested => "changes_requested",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "pending" => Some(Self::Pending),
            "approved" => Some(Self::Approved),
            "changes_requested" => Some(Self::ChangesRequested),
            _ => None,
        }
    }
}

/// Multi-`Bot` claim/assignment record projected into `OperationsDesk`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkItemAssignmentView {
    pub id: String,
    pub work_item_id: String,
    pub member_id: String,
    pub member_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_avatar: Option<String>,
    pub department: Department,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub override_skills: Vec<String>,
    #[serde(default)]
    pub override_mcps: Vec<String>,
    pub write_access: WriteAccess,
    pub claim_state: AssignmentClaimState,
    pub created_at: String,
    pub updated_at: String,
}

/// Aggregated deliverable record linked to a `WorkItem`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkItemArtifactView {
    pub id: String,
    pub work_item_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_id: Option<String>,
    pub source_kind: WorkItemArtifactSourceKind,
    pub title: String,
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_member_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_member_name: Option<String>,
    pub approval_state: WorkItemArtifactApprovalState,
    pub created_at: String,
    pub updated_at: String,
}

/// Roll-up deliverable counters displayed on a `WorkItemCard`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkItemArtifactSummary {
    pub total_count: u32,
    pub artifact_count: u32,
    pub collection_count: u32,
    pub diff_count: u32,
    pub file_count: u32,
    pub pending_count: u32,
    pub approved_count: u32,
}

/// Selectable `Bot` summary for `OperationsDesk` task assignment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OperationsDeskBotSummary {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_id: Option<String>,
    pub department: Department,
    pub write_access: WriteAccess,
}

/// Decision-maker `WorkItem` view uniting persisted work items and legacy `SessionStatus` projections.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkItemView {
    pub id: String,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_id: Option<String>,
    pub title: String,
    pub summary: String,
    pub status: WorkItemStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_session_id: Option<String>,
    pub is_legacy_projected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_note: Option<String>,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub assignments: Vec<WorkItemAssignmentView>,
    pub artifact_summary: WorkItemArtifactSummary,
    #[serde(default)]
    pub artifacts: Vec<WorkItemArtifactView>,
}

/// Project-scoped `OperationsDesk` snapshot consumed by the Kanban skeleton.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OperationsDeskSnapshot {
    pub project_id: String,
    pub pending_approval_count: u32,
    pub total_count: u32,
    pub legacy_session_count: u32,
    pub items: Vec<WorkItemView>,
    pub available_bots: Vec<OperationsDeskBotSummary>,
}

/// Cross-project action item returned by `ops_desk.inbox.list` (Iteration I7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OperationsDeskInboxItem {
    pub work_item: WorkItemView,
    pub project_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_name: Option<String>,
    #[serde(default)]
    pub open_annotation_count: u32,
    /// Registered-deliverable file count; `None` for legacy virtual entries that
    /// never run a git diff rather than a fabricated `0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_count: Option<u32>,
    #[serde(default)]
    pub current_review_round: u32,
}

/// Cross-project human Approval & Archive Inbox snapshot (`ops_desk.inbox.list`, Iteration I7).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OperationsDeskInboxResponse {
    pub pending_approval_count: u32,
    pub completed_count: u32,
    pub pending_artifact_count: u32,
    pub total_count: u32,
    #[serde(default)]
    pub changes_requested_count: u32,
    #[serde(default)]
    pub items: Vec<OperationsDeskInboxItem>,
    #[serde(default)]
    pub bots_by_project: BTreeMap<String, Vec<OperationsDeskBotSummary>>,
}

/// Directed edge kind between two `DeskStage`s: forward pipeline handoff (`flow`)
/// or downstream-to-upstream feedback iteration (`loop`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum DeskStageEdgeKind {
    #[default]
    Flow,
    Loop,
}

impl DeskStageEdgeKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Flow => "flow",
            Self::Loop => "loop",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "flow" => Some(Self::Flow),
            "loop" => Some(Self::Loop),
            _ => None,
        }
    }
}

/// Canvas coordinates of a `DeskStage` node inside the `Offices` infinite canvas.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeskStagePosition {
    pub x: f64,
    pub y: f64,
}

/// One outgoing edge entry as persisted in `desk_stages.edges_json` and declared
/// inside a `FlowBlueprint` stage. This is exactly the shape the I9 canvas editor writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeskStageEdgeSpec {
    pub target_stage_key: String,
    pub edge_kind: DeskStageEdgeKind,
    #[serde(default)]
    pub deliverable_label: String,
    #[serde(default)]
    pub requires_approval: bool,
}

/// Flattened directed edge projected into `OfficeTopologySnapshot`
/// (`source_stage_key` is the owning stage of the originating `edges_json` entry).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeskStageEdge {
    pub id: String,
    pub source_stage_key: String,
    pub target_stage_key: String,
    pub edge_kind: DeskStageEdgeKind,
    #[serde(default)]
    pub deliverable_label: String,
    #[serde(default)]
    pub requires_approval: bool,
}

/// Read-model summary of one `DeskStage` node on the `Offices` canvas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeskStageSummary {
    pub id: String,
    pub stage_key: String,
    pub name: String,
    pub status: DeskStageStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_space_id: Option<String>,
    #[serde(default)]
    pub member_ids: Vec<String>,
    pub position: DeskStagePosition,
    /// Free-form exit contract copied verbatim from the `FlowBlueprint` stage declaration.
    pub exit_contract: serde_json::Value,
    #[serde(default)]
    pub pending_artifact_count: u32,
}

/// `Bot` claim on a Gantt bar (`work_item_assignments` row), carrying the queue-compatible claim state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GanttBarClaimedMember {
    pub member_id: String,
    pub claim_state: AssignmentClaimState,
}

/// One Gantt bar = one `WorkItem` belonging to a `Work`, grouped under its `desk_stage_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GanttBar {
    pub work_item_id: String,
    pub desk_stage_id: String,
    pub title: String,
    pub status: WorkItemStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planned_start_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planned_end_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub claimed_member_ids: Vec<GanttBarClaimedMember>,
    #[serde(default)]
    pub pending_artifact_count: u32,
}

/// One business `Work` instance (one Gantt row, e.g. "公司 A 量化分析").
///
/// `status` is derived from the work's `WorkItem` statuses with no new enum:
/// any `pending_approval` yields `pending_approval`; else any `changes_requested`
/// yields `changes_requested`; else any `active` yields `active`; else at least
/// one item and all `completed`/`archived` yields `completed`; else `queued`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkGanttRow {
    pub id: String,
    pub title: String,
    pub status: WorkItemStatus,
    pub created_at: String,
    #[serde(default)]
    pub bars: Vec<GanttBar>,
}

/// Full `Offices` topology snapshot: canvas stages + edges above, multi-work Gantt below.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OfficeTopologySnapshot {
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow_blueprint_ref: Option<String>,
    #[serde(default)]
    pub stages: Vec<DeskStageSummary>,
    #[serde(default)]
    pub edges: Vec<DeskStageEdge>,
    #[serde(default)]
    pub works: Vec<WorkGanttRow>,
}

/// Result of `ops_desk.work.create`: the new `Work` id plus the refreshed topology snapshot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkCreateResult {
    pub work_id: String,
    pub topology: OfficeTopologySnapshot,
}

/// Sanitized Desk `GroupSpace` message excerpt returned by deliverable provenance inspection (I6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtifactProvenanceMessage {
    pub id: String,
    #[ts(type = "number")]
    pub seq: i64,
    pub sender_name: String,
    pub content: String,
    pub created_at: String,
}

/// Bot execution assignment trace returned by deliverable provenance inspection (I6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtifactProvenanceAssignment {
    pub assignment_id: String,
    pub member_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_task_id: Option<String>,
    pub write_access: WriteAccess,
    pub claim_state: AssignmentClaimState,
}

/// Read-only deliverable provenance snapshot used by both `ReviewStudioContent`
/// in the Offices floating window and `Master`'s read-only
/// `ops_inspect_artifact_provenance` MCP tool (Iteration I6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtifactProvenanceView {
    pub artifact: WorkItemArtifactView,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_title: Option<String>,
    pub work_item_id: String,
    pub work_item_title: String,
    pub work_item_status: WorkItemStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_item_approval_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desk_stage_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_space_id: Option<String>,
    #[serde(default)]
    pub group_space_messages: Vec<ArtifactProvenanceMessage>,
    #[serde(default)]
    pub assignments: Vec<ArtifactProvenanceAssignment>,
    #[serde(default)]
    pub linked_talk_ids: Vec<String>,
}

/// Result of `ops_desk.artifact.review`: updated artifact plus refreshed parent `WorkItem`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReviewArtifactResult {
    pub artifact: WorkItemArtifactView,
    pub work_item: WorkItemView,
}

/// Result of `ops_desk.stage.ensure_group_space`: Desk stage linked to a real `GroupSpace`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EnsureStageGroupSpaceResult {
    pub stage_id: String,
    pub stage_key: String,
    pub group_space_id: String,
    pub space_name: String,
}

/// One isolated Boss <-> Master conversation session (`master_talks`, Iteration I6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MasterTalkSummary {
    pub id: String,
    pub workspace_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub title: String,
    pub space_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<String>,
    #[ts(type = "number")]
    pub message_count: i64,
    #[ts(type = "number")]
    pub last_agent_seq: i64,
    #[ts(type = "number")]
    pub unread_count: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message_preview: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_kind_round_trips_exact_snake_case() {
        let cases = [
            (AssetKind::FlowBlueprint, "flow_blueprint"),
            (AssetKind::DomainPack, "domain_pack"),
            (AssetKind::Role, "role"),
            (AssetKind::Skill, "skill"),
            (AssetKind::McpPack, "mcp_pack"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(AssetKind::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
            let decoded: AssetKind = serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(decoded, variant);
        }
        assert_eq!(AssetKind::parse("unknown"), None);
    }

    #[test]
    fn write_access_round_trips_and_supports_read_only() {
        let cases = [
            (WriteAccess::ReadOnly, "read_only"),
            (WriteAccess::WriteIsolated, "write_isolated"),
            (WriteAccess::WriteSerialized, "write_serialized"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(WriteAccess::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
            let decoded: WriteAccess = serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(decoded, variant);
        }
        assert!(WriteAccess::ReadOnly.is_read_only());
        assert!(!WriteAccess::WriteIsolated.is_read_only());
        assert!(!WriteAccess::WriteSerialized.is_read_only());
        assert_eq!(WriteAccess::parse("readonly"), None);
        assert_eq!(
            WriteAccess::parse("isolated"),
            Some(WriteAccess::WriteIsolated)
        );
        assert_eq!(
            WriteAccess::parse("serialized"),
            Some(WriteAccess::WriteSerialized)
        );
        assert_eq!(WriteAccess::parse("invalid"), None);
    }

    #[test]
    fn department_round_trips_exact_snake_case() {
        let cases = [
            (Department::Management, "management"),
            (Department::Product, "product"),
            (Department::Architecture, "architecture"),
            (Department::Engineering, "engineering"),
            (Department::ReviewQa, "review_qa"),
            (Department::Research, "research"),
            (Department::Operations, "operations"),
            (Department::Custom, "custom"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(Department::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
            let decoded: Department = serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(decoded, variant);
        }
    }

    #[test]
    fn work_item_status_round_trips_and_maps_legacy_session_status() {
        let cases = [
            (WorkItemStatus::Queued, "queued"),
            (WorkItemStatus::Active, "active"),
            (WorkItemStatus::PendingApproval, "pending_approval"),
            (WorkItemStatus::ChangesRequested, "changes_requested"),
            (WorkItemStatus::Completed, "completed"),
            (WorkItemStatus::Archived, "archived"),
        ];
        for (variant, expected) in cases {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(WorkItemStatus::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
            let decoded: WorkItemStatus = serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(decoded, variant);
        }
        assert_eq!(
            WorkItemStatus::from_legacy_session_status("todo"),
            Some(WorkItemStatus::Queued)
        );
        assert_eq!(
            WorkItemStatus::from_legacy_session_status("inprogress"),
            Some(WorkItemStatus::Active)
        );
        assert_eq!(
            WorkItemStatus::from_legacy_session_status("inreview"),
            Some(WorkItemStatus::PendingApproval)
        );
        assert_eq!(
            WorkItemStatus::from_legacy_session_status("done"),
            Some(WorkItemStatus::Completed)
        );
        assert_eq!(
            WorkItemStatus::from_legacy_session_status("archived"),
            Some(WorkItemStatus::Archived)
        );
        assert_eq!(WorkItemStatus::from_legacy_session_status("bogus"), None);
    }

    #[test]
    fn desk_stage_and_promotion_scope_round_trip() {
        for (variant, expected) in [
            (DeskStageStatus::Pending, "pending"),
            (DeskStageStatus::Active, "active"),
            (DeskStageStatus::WaitingGate, "waiting_gate"),
            (DeskStageStatus::Completed, "completed"),
            (DeskStageStatus::Blocked, "blocked"),
        ] {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(DeskStageStatus::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
        }
        for (variant, expected) in [
            (PromotionScope::ProjectPrivate, "project_private"),
            (PromotionScope::MarketCandidate, "market_candidate"),
        ] {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(PromotionScope::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
        }
    }

    #[test]
    fn desk_stage_edge_kind_round_trips_exact_snake_case() {
        for (variant, expected) in [
            (DeskStageEdgeKind::Flow, "flow"),
            (DeskStageEdgeKind::Loop, "loop"),
        ] {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(DeskStageEdgeKind::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
            let decoded: DeskStageEdgeKind =
                serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(decoded, variant);
        }
        assert_eq!(DeskStageEdgeKind::parse("bogus"), None);
    }

    #[test]
    fn operations_desk_enums_round_trip() {
        for (variant, expected) in [
            (AssignmentClaimState::Claimed, "claimed"),
            (AssignmentClaimState::Running, "running"),
            (AssignmentClaimState::Completed, "completed"),
            (AssignmentClaimState::Released, "released"),
        ] {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(AssignmentClaimState::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
        }
        for (variant, expected) in [
            (WorkItemArtifactSourceKind::Artifact, "artifact"),
            (WorkItemArtifactSourceKind::Collection, "collection"),
            (WorkItemArtifactSourceKind::Diff, "diff"),
            (WorkItemArtifactSourceKind::File, "file"),
        ] {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(WorkItemArtifactSourceKind::parse(expected), Some(variant));
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
        }
        for (variant, expected) in [
            (WorkItemArtifactApprovalState::Pending, "pending"),
            (WorkItemArtifactApprovalState::Approved, "approved"),
            (
                WorkItemArtifactApprovalState::ChangesRequested,
                "changes_requested",
            ),
        ] {
            assert_eq!(variant.as_str(), expected);
            assert_eq!(
                WorkItemArtifactApprovalState::parse(expected),
                Some(variant)
            );
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{expected}\"")
            );
        }
    }
}
