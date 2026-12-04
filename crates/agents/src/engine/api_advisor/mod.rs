//! Pure HTTP Ask-mode advisor driver (`ApiAdvisorDriver`) implementing
//! [`NativeEngineDriver`], plugged into [`crate::engine::EngineRegistry`].

pub mod compaction;
pub mod protocol;

use std::{
    collections::HashMap,
    sync::{Arc, RwLock},
};

use async_trait::async_trait;
use chrono::Utc;
use futures::stream;
use tokio::sync::{Mutex as AsyncMutex, mpsc};
use uuid::Uuid;

use self::{
    compaction::{
        AdvisorSessionMemory, AdvisorTurn, KEEP_RECENT_TURNS, build_wire_messages,
        compact_memory, compose_system_prompt, estimate_request_tokens, load_session_memory,
        needs_post_answer_rollup, needs_pre_ask_compaction, save_session_memory,
    },
    protocol::{ApiAdvisorConfig, probe_models, stream_completion},
};
use super::{
    EngineCacheStatus, EngineCapabilities, EngineCheckpoint, EngineCommandSpec, EngineError,
    EngineEvent, EngineEventStream, EngineHandle, EngineModeSpec, EngineModelInfo,
    EnginePromptRequest, EngineRateLimits, EngineSelectChoice, EngineStartSpec, EngineSteerReceipt,
    EngineSteerRequest, NativeEngineDriver, PromptMode,
};
use crate::{
    conversation::ContentBlock,
    user_agent_extensions::{API_ADVISOR_ENGINE_ID, ENV_API_ADVISOR_MODELS},
};
use api_types::ApiAdvisorModelProbeRequest;

#[derive(Debug, Clone)]
struct AdvisorHandleState {
    config: ApiAdvisorConfig,
    session_key: String,
    active_abort: Arc<AsyncMutex<Option<tokio::task::AbortHandle>>>,
}

#[derive(Default)]
pub struct ApiAdvisorDriver {
    handles: Arc<RwLock<HashMap<Uuid, AdvisorHandleState>>>,
    session_locks: Arc<AsyncMutex<HashMap<String, Arc<AsyncMutex<()>>>>>,
}

impl ApiAdvisorDriver {
    pub fn new() -> Self {
        Self::default()
    }

    async fn lock_for_session(&self, session_key: &str) -> Arc<AsyncMutex<()>> {
        let mut locks = self.session_locks.lock().await;
        Arc::clone(
            locks
                .entry(session_key.to_string())
                .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
        )
    }
}

fn flatten_prompt_blocks(blocks: &[ContentBlock]) -> String {
    let mut parts = Vec::new();
    for block in blocks {
        match block {
            ContentBlock::Text { text } => {
                if !text.trim().is_empty() {
                    parts.push(text.clone());
                }
            }
            ContentBlock::Resource { uri, title } => {
                let label = title.as_deref().unwrap_or(uri.as_str());
                parts.push(format!("[Referenced resource: {label} ({uri})]"));
            }
            ContentBlock::Image { uri, .. } => {
                let label = uri.as_deref().unwrap_or("inline image");
                parts.push(format!("[Image attachment: {label}]"));
            }
            ContentBlock::Protocol { content } => {
                parts.push(content.to_string());
            }
            ContentBlock::Thinking { .. }
            | ContentBlock::ImageGeneration { .. }
            | ContentBlock::ToolUse { .. }
            | ContentBlock::ToolResult { .. }
            | ContentBlock::Plan { .. } => {}
        }
    }
    parts.join("\n\n")
}

#[async_trait]
impl NativeEngineDriver for ApiAdvisorDriver {
    fn engine_id(&self) -> &str {
        API_ADVISOR_ENGINE_ID
    }

    fn supports_agent(&self, agent_kind_or_id: &str) -> bool {
        agent_kind_or_id.trim().eq_ignore_ascii_case(API_ADVISOR_ENGINE_ID)
    }

    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities {
            engine_id: API_ADVISOR_ENGINE_ID.to_string(),
            supports_native_steer: false,
            supports_native_revert: false,
            supports_native_fork: false,
            supports_rate_limit_push: false,
            supports_prompt_cache_ttl: false,
            records_idle_compaction_activity: false,
            modes: EngineModeSpec {
                modes: vec![EngineSelectChoice {
                    id: "ask".to_string(),
                    label: "Ask (只读顾问)".to_string(),
                    description: Some("纯问答分析顾问，不执行本地命令或写入文件".to_string()),
                }],
                default_mode_id: "ask".to_string(),
                yolo_mode_id: "ask".to_string(),
            },
            effort: None,
            default_commands: vec![EngineCommandSpec {
                name: "compact".to_string(),
                description: "压缩顾问对话历史为结构化上下文锚点".to_string(),
            }],
        }
    }

    fn resolve_default_model(&self, env: &HashMap<String, String>) -> Option<String> {
        ApiAdvisorConfig::from_env(env)
            .ok()
            .map(|cfg| cfg.default_model)
    }

    fn resolve_default_mode(&self, _env: &HashMap<String, String>) -> Option<String> {
        Some("ask".to_string())
    }

    fn apply_env_to_models(&self, models: &mut Vec<EngineModelInfo>, env: &HashMap<String, String>) {
        if let Ok(cfg) = ApiAdvisorConfig::from_env(env) {
            for id in cfg.configured_models {
                if !models.iter().any(|existing| existing.id == id) {
                    models.push(EngineModelInfo {
                        label: id.clone(),
                        is_default: id == cfg.default_model,
                        id,
                        description: None,
                    });
                }
            }
        }
        if let Some(raw) = env.get(ENV_API_ADVISOR_MODELS) {
            for item in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                if !models.iter().any(|existing| existing.id == item) {
                    models.push(EngineModelInfo {
                        id: item.to_string(),
                        label: item.to_string(),
                        description: None,
                        is_default: false,
                    });
                }
            }
        }
    }

    async fn probe_models_for_provider(
        &self,
        spec: &EngineStartSpec,
    ) -> Result<Option<Vec<EngineModelInfo>>, EngineError> {
        let Ok(cfg) = ApiAdvisorConfig::from_env(&spec.env) else {
            return Ok(None);
        };
        let mut model_ids = cfg.configured_models.clone();
        if let Ok(probed) = probe_models(ApiAdvisorModelProbeRequest {
            protocol: cfg.protocol,
            base_url: cfg.base_url.clone(),
            api_key: cfg.api_key.clone(),
            default_model: Some(cfg.default_model.clone()),
        })
        .await
            && probed.reachable
        {
            for id in probed.models {
                if !model_ids.iter().any(|existing| existing == &id) {
                    model_ids.push(id);
                }
            }
        }
        let default_model = spec
            .model
            .as_deref()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or(&cfg.default_model);
        let infos = model_ids
            .into_iter()
            .map(|id| EngineModelInfo {
                label: id.clone(),
                is_default: id == default_model,
                id,
                description: None,
            })
            .collect();
        Ok(Some(infos))
    }

    async fn list_models(&self, handle: &EngineHandle) -> Result<Vec<EngineModelInfo>, EngineError> {
        let state = {
            let guard = self
                .handles
                .read()
                .map_err(|_| EngineError::Transport("handles lock poisoned".to_string()))?;
            guard
                .get(&handle.connection_id)
                .cloned()
                .ok_or(EngineError::UnknownHandle(handle.connection_id))?
        };
        let mut btree = std::collections::BTreeMap::new();
        crate::user_agent_extensions::inject_api_advisor_env(
            &crate::user_agent_extensions::ApiAdvisorDistribution {
                protocol: state.config.protocol,
                base_url: state.config.base_url.clone(),
                api_key: state.config.api_key.clone(),
                default_model: state.config.default_model.clone(),
                models: state.config.configured_models.clone(),
                system_prompt: state.config.system_prompt.clone(),
                max_context_tokens: Some(state.config.max_context_tokens),
            },
            &mut btree,
        );
        let probe_spec = EngineStartSpec {
            model: Some(state.config.default_model.clone()),
            env: btree.into_iter().collect(),
            ..Default::default()
        };
        Ok(self
            .probe_models_for_provider(&probe_spec)
            .await?
            .unwrap_or_default())
    }

    async fn start(&self, spec: EngineStartSpec) -> Result<EngineHandle, EngineError> {
        let config = ApiAdvisorConfig::from_env(&spec.env).map_err(EngineError::InvalidRequest)?;
        let connection_id = Uuid::new_v4();
        let initial_session_id = format!("api-advisor-{connection_id}");
        let state = AdvisorHandleState {
            config,
            session_key: initial_session_id.clone(),
            active_abort: Arc::new(AsyncMutex::new(None)),
        };
        self.handles
            .write()
            .map_err(|_| EngineError::Transport("handles lock poisoned".to_string()))?
            .insert(connection_id, state);
        Ok(EngineHandle::for_engine(
            connection_id,
            API_ADVISOR_ENGINE_ID,
            spec.workspace_id,
            spec.working_dir,
            false,
            Some(initial_session_id),
        ))
    }

    async fn send_prompt(
        &self,
        handle: &EngineHandle,
        request: EnginePromptRequest,
    ) -> Result<EngineEventStream, EngineError> {
        let state = {
            let guard = self
                .handles
                .read()
                .map_err(|_| EngineError::Transport("handles lock poisoned".to_string()))?;
            guard
                .get(&handle.connection_id)
                .cloned()
                .ok_or(EngineError::UnknownHandle(handle.connection_id))?
        };
        let session_id = request
            .session_id
            .clone()
            .filter(|id| !id.trim().is_empty())
            .or_else(|| handle.external_session_id())
            .unwrap_or_else(|| state.session_key.clone());
        let session_lock = self.lock_for_session(&session_id).await;

        let (tx, rx) = mpsc::unbounded_channel();
        let prompt_id_str = Some(request.prompt_id.to_string());
        let turn_id_str = Some(Uuid::new_v4().to_string());
        let abort_slot = Arc::clone(&state.active_abort);
        let config = state.config.clone();

        let task = tokio::spawn(async move {
            let _session_guard = session_lock.lock().await;
            let mut memory: AdvisorSessionMemory = load_session_memory(&session_id);
            let model_to_use = request
                .model
                .as_deref()
                .map(str::trim)
                .filter(|m| !m.is_empty())
                .map(ToString::to_string)
                .or_else(|| memory.active_model.clone())
                .unwrap_or_else(|| config.default_model.clone());
            memory.active_model = Some(model_to_use.clone());

            let _ = tx.send(EngineEvent::SessionInitialized {
                session_id: Some(session_id.clone()),
                model: Some(model_to_use.clone()),
                slash_commands: vec!["compact".to_string()],
            });
            let _ = tx.send(EngineEvent::TurnStarted {
                prompt_id: prompt_id_str.clone(),
                turn_id: turn_id_str.clone(),
                session_id: Some(session_id.clone()),
            });

            let system = compose_system_prompt(config.system_prompt.as_deref());
            if request.mode == PromptMode::Compact {
                let _ = tx.send(EngineEvent::AutoCompactionChanged {
                    session_id: Some(session_id.clone()),
                    in_progress: true,
                });
                let keep_recent = KEEP_RECENT_TURNS.min(memory.turns.len().saturating_sub(1));
                let result = compact_memory(
                    &config,
                    Some(&model_to_use),
                    &mut memory,
                    keep_recent,
                )
                .await;
                let _ = tx.send(EngineEvent::AutoCompactionChanged {
                    session_id: Some(session_id.clone()),
                    in_progress: false,
                });
                match result {
                    Ok(Some(summary)) => {
                        let _ = save_session_memory(&session_id, &memory);
                        let msg = format!(
                            "**对话上下文已完成宿主智能压缩（保留最近 {} 条对话）**\n\n{}",
                            memory.turns.len(),
                            summary
                        );
                        let _ = tx.send(EngineEvent::AssistantMessage {
                            prompt_id: prompt_id_str.clone(),
                            session_id: Some(session_id.clone()),
                            message_id: Some(Uuid::new_v4().to_string()),
                            text: msg,
                        });
                        let _ = tx.send(EngineEvent::TurnCompleted {
                            prompt_id: prompt_id_str,
                            turn_id: turn_id_str,
                            session_id: Some(session_id),
                            stop_reason: Some("end_turn".to_string()),
                            served_model: Some(model_to_use),
                        });
                    }
                    Ok(None) => {
                        let _ = tx.send(EngineEvent::AssistantMessage {
                            prompt_id: prompt_id_str.clone(),
                            session_id: Some(session_id.clone()),
                            message_id: Some(Uuid::new_v4().to_string()),
                            text: "当前对话较短，无需压缩。".to_string(),
                        });
                        let _ = tx.send(EngineEvent::TurnCompleted {
                            prompt_id: prompt_id_str,
                            turn_id: turn_id_str,
                            session_id: Some(session_id),
                            stop_reason: Some("end_turn".to_string()),
                            served_model: Some(model_to_use),
                        });
                    }
                    Err(err) => {
                        let _ = tx.send(EngineEvent::TurnError {
                            prompt_id: prompt_id_str,
                            session_id: Some(session_id),
                            message: format!("压缩失败: {err}"),
                        });
                    }
                }
                return;
            }

            let user_prompt = flatten_prompt_blocks(&request.blocks);
            if user_prompt.trim().is_empty() {
                let _ = tx.send(EngineEvent::TurnError {
                    prompt_id: prompt_id_str,
                    session_id: Some(session_id),
                    message: "Prompt text is empty".to_string(),
                });
                return;
            }

            // Stage 1: Pre-ask budget guard (问前预算兜底)
            let pre_tokens = estimate_request_tokens(&system, &memory, Some(&user_prompt));
            if needs_pre_ask_compaction(pre_tokens, config.max_context_tokens, memory.turns.len())
            {
                let _ = tx.send(EngineEvent::AutoCompactionChanged {
                    session_id: Some(session_id.clone()),
                    in_progress: true,
                });
                if let Ok(Some(_)) =
                    compact_memory(&config, Some(&model_to_use), &mut memory, KEEP_RECENT_TURNS)
                        .await
                {
                    let _ = save_session_memory(&session_id, &memory);
                }
                let _ = tx.send(EngineEvent::AutoCompactionChanged {
                    session_id: Some(session_id.clone()),
                    in_progress: false,
                });
            }

            let wire_messages = build_wire_messages(&memory, &user_prompt);
            let message_id = Some(Uuid::new_v4().to_string());
            let mut on_delta = |delta: &str| {
                let _ = tx.send(EngineEvent::AssistantTextDelta {
                    prompt_id: prompt_id_str.clone(),
                    session_id: Some(session_id.clone()),
                    message_id: message_id.clone(),
                    text: delta.to_string(),
                });
            };
            let mut on_thinking = |thinking: &str| {
                let _ = tx.send(EngineEvent::ThinkingDelta {
                    prompt_id: prompt_id_str.clone(),
                    session_id: Some(session_id.clone()),
                    message_id: message_id.clone(),
                    thinking: thinking.to_string(),
                });
            };

            match stream_completion(
                &config,
                Some(&model_to_use),
                &system,
                &wire_messages,
                true,
                &mut on_delta,
                &mut on_thinking,
            )
            .await
            {
                Ok(outcome) => {
                    let assistant_text = outcome.text;
                    let served_model = outcome
                        .served_model
                        .clone()
                        .unwrap_or_else(|| model_to_use.clone());

                    let now = Utc::now().to_rfc3339();
                    memory.turns.push(AdvisorTurn {
                        role: "user".to_string(),
                        content: user_prompt,
                        timestamp: now.clone(),
                    });
                    memory.turns.push(AdvisorTurn {
                        role: "assistant".to_string(),
                        content: assistant_text.clone(),
                        timestamp: now,
                    });
                    let _ = save_session_memory(&session_id, &memory);

                    let post_tokens = estimate_request_tokens(&system, &memory, None);
                    let reported_used = outcome.input_tokens.map(|i| {
                        i.saturating_add(outcome.output_tokens.unwrap_or(0))
                    });
                    let _ = tx.send(EngineEvent::AssistantMessage {
                        prompt_id: prompt_id_str.clone(),
                        session_id: Some(session_id.clone()),
                        message_id,
                        text: assistant_text,
                    });
                    let _ = tx.send(EngineEvent::UsageUpdated {
                        prompt_id: prompt_id_str.clone(),
                        session_id: Some(session_id.clone()),
                        input_tokens: outcome.input_tokens,
                        output_tokens: outcome.output_tokens,
                        cache_read_tokens: None,
                        cache_write_tokens: None,
                        cost_usd: None,
                        context_used: reported_used.or(Some(post_tokens)),
                        context_window: Some(u64::from(config.max_context_tokens)),
                        is_turn_summary: true,
                        model: Some(served_model.clone()),
                    });
                    let _ = tx.send(EngineEvent::TurnCompleted {
                        prompt_id: prompt_id_str,
                        turn_id: turn_id_str,
                        session_id: Some(session_id.clone()),
                        stop_reason: Some("end_turn".to_string()),
                        served_model: Some(served_model),
                    });

                    // Stage 2: Post-answer async rollup (问后异步滚动压缩，零阻塞)
                    let observed_tokens = reported_used.unwrap_or(post_tokens);
                    if needs_post_answer_rollup(
                        observed_tokens,
                        config.max_context_tokens,
                        memory.turns.len(),
                    ) {
                        let bg_session_id = session_id.clone();
                        let bg_lock = Arc::clone(&session_lock);
                        let bg_config = config.clone();
                        let bg_model = model_to_use.clone();
                        tokio::spawn(async move {
                            let _guard = bg_lock.lock().await;
                            let mut bg_memory = load_session_memory(&bg_session_id);
                            if let Ok(Some(_)) = compact_memory(
                                &bg_config,
                                Some(&bg_model),
                                &mut bg_memory,
                                KEEP_RECENT_TURNS,
                            )
                            .await
                            {
                                let _ = save_session_memory(&bg_session_id, &bg_memory);
                            }
                        });
                    }
                }
                Err(err) => {
                    let _ = tx.send(EngineEvent::TurnError {
                        prompt_id: prompt_id_str,
                        session_id: Some(session_id),
                        message: err,
                    });
                }
            }
        });

        *abort_slot.lock().await = Some(task.abort_handle());
        Ok(Box::pin(stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|event| (event, rx))
        })))
    }

    async fn steer(
        &self,
        _handle: &EngineHandle,
        _request: EngineSteerRequest,
    ) -> Result<EngineSteerReceipt, EngineError> {
        Ok(EngineSteerReceipt::Rejected {
            code: "unsupported".to_string(),
            message: "Read-only API advisor does not support mid-turn steering".to_string(),
        })
    }

    async fn interrupt(&self, handle: &EngineHandle) -> Result<(), EngineError> {
        let abort_slot = {
            let guard = self
                .handles
                .read()
                .map_err(|_| EngineError::Transport("handles lock poisoned".to_string()))?;
            guard
                .get(&handle.connection_id)
                .map(|state| Arc::clone(&state.active_abort))
        };
        if let Some(slot) = abort_slot
            && let Some(abort) = slot.lock().await.take()
        {
            abort.abort();
        }
        Ok(())
    }

    async fn revert_to(
        &self,
        _handle: &EngineHandle,
        _checkpoint: EngineCheckpoint,
    ) -> Result<(), EngineError> {
        Err(EngineError::Unsupported(
            "Read-only API advisor does not support file checkpoint revert".to_string(),
        ))
    }

    fn rate_limits(&self, _handle: &EngineHandle) -> Option<EngineRateLimits> {
        None
    }

    fn cache_status(&self, _handle: &EngineHandle) -> Option<EngineCacheStatus> {
        None
    }

    async fn shutdown(&self, handle: EngineHandle) -> Result<(), EngineError> {
        let _ = self.interrupt(&handle).await;
        if let Ok(mut guard) = self.handles.write() {
            guard.remove(&handle.connection_id);
        }
        Ok(())
    }
}
