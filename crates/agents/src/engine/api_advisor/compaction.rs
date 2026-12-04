//! Host-owned white-box conversation memory and two-stage smart compaction
//! for HTTP API Ask advisors.
//!
//! Because pure HTTP APIs are stateless and do not recognize CLI `/compact`,
//! the Dimo host manages a durable white-box IR:
//! 1. Pre-ask budget guard: synchronously compacts old turns if approaching context limit.
//! 2. Post-answer async rollup: compacts older turns in the background once
//!    the watermark is crossed, without adding latency to the caller.
//! 3. Manual `/compact`: exposes explicit `PromptMode::Compact`.

use std::path::PathBuf;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::protocol::{ApiAdvisorConfig, WireMessage, complete_once};

pub const KEEP_RECENT_TURNS: usize = 4;
pub const PRE_ASK_BUDGET_RATIO_PCT: u64 = 75;
pub const POST_ANSWER_ROLLUP_RATIO_PCT: u64 = 70;
const MIN_COMPACT_TURNS_FOR_ROLLUP: usize = KEEP_RECENT_TURNS + 2;

const READONLY_ASK_SYSTEM_GUARD: &str = "\
You are a read-only analytical advisor operating strictly in Ask mode inside Dimo. \
You have NO tool execution, file editing, or shell capabilities. \
Give concise, evidence-grounded architectural, product, and code analysis. \
If asked to verify live files or execute commands, explain what to inspect rather than inventing results.";

const COMPACTION_SYSTEM_PROMPT: &str = "\
You are performing lossless architectural conversation compaction for a read-only advisor session. \
Produce a crisp structured checkpoint covering:
1. Constraints & Non-Goals
2. Agreed Decisions & Conclusions
3. Rejected Alternatives & Why Rejected
4. Open Questions & Unresolved Disagreements
5. Critical File Paths / Identifiers / Numeric Facts
Keep facts verbatim; drop conversational filler.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdvisorTurn {
    pub role: String,
    pub content: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompactionAnchor {
    pub summary_text: String,
    pub compacted_turn_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdvisorSessionMemory {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<CompactionAnchor>,
    #[serde(default)]
    pub turns: Vec<AdvisorTurn>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model: Option<String>,
}

pub fn session_memory_path(session_key: &str) -> PathBuf {
    let sanitized: String = session_key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    workspace_utils::assets::host_data_dir()
        .join("api-advisor-sessions")
        .join(format!("{sanitized}.json"))
}

pub fn load_session_memory(session_key: &str) -> AdvisorSessionMemory {
    let path = session_memory_path(session_key);
    let Ok(bytes) = std::fs::read(&path) else {
        return AdvisorSessionMemory::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub fn save_session_memory(session_key: &str, memory: &AdvisorSessionMemory) -> Result<(), String> {
    let path = session_memory_path(session_key);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|err| format!("Failed creating advisor memory dir: {err}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(memory).map_err(|err| err.to_string())?;
    std::fs::write(&tmp, body).map_err(|err| format!("Failed writing advisor memory: {err}"))?;
    std::fs::rename(&tmp, &path).map_err(|err| format!("Failed committing advisor memory: {err}"))
}

pub fn estimate_text_tokens(text: &str) -> u64 {
    let mut ascii_bytes = 0usize;
    let mut non_ascii = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_bytes += 1;
        } else {
            non_ascii += 1;
        }
    }
    let ascii_tokens = (ascii_bytes as u64).div_ceil(4);
    let cjk_tokens = ((non_ascii as u64) * 3).div_ceil(2);
    ascii_tokens + cjk_tokens
}

pub fn estimate_request_tokens(
    system: &str,
    memory: &AdvisorSessionMemory,
    incoming_prompt: Option<&str>,
) -> u64 {
    let mut total = estimate_text_tokens(system) + 32;
    if let Some(anchor) = &memory.anchor {
        total += estimate_text_tokens(&anchor.summary_text) + 24;
    }
    for turn in &memory.turns {
        total += estimate_text_tokens(&turn.content) + 12;
    }
    if let Some(prompt) = incoming_prompt {
        total += estimate_text_tokens(prompt) + 12;
    }
    total
}

pub fn needs_pre_ask_compaction(
    estimated_tokens: u64,
    max_context_tokens: u32,
    turn_count: usize,
) -> bool {
    let limit = (u64::from(max_context_tokens) * PRE_ASK_BUDGET_RATIO_PCT) / 100;
    estimated_tokens >= limit && turn_count > 1
}

pub fn needs_post_answer_rollup(
    estimated_tokens: u64,
    max_context_tokens: u32,
    turn_count: usize,
) -> bool {
    let limit = (u64::from(max_context_tokens) * POST_ANSWER_ROLLUP_RATIO_PCT) / 100;
    estimated_tokens >= limit && turn_count >= MIN_COMPACT_TURNS_FOR_ROLLUP
}

pub fn compose_system_prompt(custom_system_prompt: Option<&str>) -> String {
    match custom_system_prompt
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => format!("{READONLY_ASK_SYSTEM_GUARD}\n\n[Advisor Persona]\n{custom}"),
        None => READONLY_ASK_SYSTEM_GUARD.to_string(),
    }
}

/// Builds a prefix-cache-friendly white-box `messages[]` array:
/// anchored memory summary (if present) stays first so downstream turns keep a
/// stable prefix between compactions.
pub fn build_wire_messages(
    memory: &AdvisorSessionMemory,
    incoming_user_prompt: &str,
) -> Vec<WireMessage> {
    let mut wire = Vec::new();
    if let Some(anchor) = &memory.anchor {
        wire.push(WireMessage {
            role: "user".to_string(),
            content: format!(
                "<dimo-advisor-memory-anchor compacted_turns=\"{}\">\n{}\n</dimo-advisor-memory-anchor>",
                anchor.compacted_turn_count, anchor.summary_text
            ),
        });
        wire.push(WireMessage {
            role: "assistant".to_string(),
            content: "Understood. I will preserve those constraints, decisions, and rejected approaches as shared context.".to_string(),
        });
    }
    for turn in &memory.turns {
        wire.push(WireMessage {
            role: turn.role.clone(),
            content: turn.content.clone(),
        });
    }
    wire.push(WireMessage {
        role: "user".to_string(),
        content: incoming_user_prompt.to_string(),
    });
    wire
}

pub async fn compact_memory(
    config: &ApiAdvisorConfig,
    model_override: Option<&str>,
    memory: &mut AdvisorSessionMemory,
    keep_recent: usize,
) -> Result<Option<String>, String> {
    let split_idx = memory.turns.len().saturating_sub(keep_recent);
    if split_idx == 0 {
        return Ok(memory.anchor.as_ref().map(|a| a.summary_text.clone()));
    }
    let slice_to_compact = &memory.turns[..split_idx];
    let mut transcript = String::new();
    if let Some(existing) = &memory.anchor {
        transcript.push_str("=== Prior Compaction Anchor ===\n");
        transcript.push_str(&existing.summary_text);
        transcript.push_str("\n\n");
    }
    transcript.push_str("=== Turns to Merge Into Checkpoint ===\n");
    for turn in slice_to_compact {
        transcript.push_str(&format!("[{}]: {}\n\n", turn.role, turn.content));
    }

    let prompt = format!(
        "Compact the following advisor conversation into an authoritative handoff/continuation checkpoint:\n\n{transcript}"
    );
    let outcome = complete_once(
        config,
        model_override,
        COMPACTION_SYSTEM_PROMPT,
        &[WireMessage {
            role: "user".to_string(),
            content: prompt,
        }],
    )
    .await?;

    let compacted_summary = outcome.text.trim().to_string();
    if compacted_summary.is_empty() {
        return Err("Compaction model returned an empty summary".to_string());
    }
    let prior_count = memory
        .anchor
        .as_ref()
        .map(|a| a.compacted_turn_count)
        .unwrap_or(0);
    memory.anchor = Some(CompactionAnchor {
        summary_text: compacted_summary.clone(),
        compacted_turn_count: prior_count + split_idx,
        updated_at: Utc::now().to_rfc3339(),
    });
    memory.turns.drain(..split_idx);
    Ok(Some(compacted_summary))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_prefix_stable_wire_messages_with_anchor_first() {
        let memory = AdvisorSessionMemory {
            anchor: Some(CompactionAnchor {
                summary_text: "Decision: use Host compaction".to_string(),
                compacted_turn_count: 6,
                updated_at: "2026-12-01T00:00:00Z".to_string(),
            }),
            turns: vec![AdvisorTurn {
                role: "user".to_string(),
                content: "Recent question".to_string(),
                timestamp: "2026-12-01T00:01:00Z".to_string(),
            }],
            active_model: None,
        };
        let msgs = build_wire_messages(&memory, "Next turn");
        assert_eq!(msgs.len(), 4);
        assert!(msgs[0].content.contains("Decision: use Host compaction"));
        assert_eq!(msgs[2].content, "Recent question");
        assert_eq!(msgs[3].content, "Next turn");
    }

    #[test]
    fn compaction_thresholds_guard_empty_history() {
        assert!(!needs_pre_ask_compaction(120_000, 128_000, 1));
        assert!(needs_pre_ask_compaction(100_000, 128_000, 3));
        assert!(!needs_post_answer_rollup(100_000, 128_000, 3));
        assert!(needs_post_answer_rollup(95_000, 128_000, 6));
    }
}
