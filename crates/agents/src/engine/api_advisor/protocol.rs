//! Stateless HTTP protocol adapters for OpenAI-compatible Chat Completions
//! and Anthropic Messages APIs in strictly read-only Ask advisor mode.

use std::{collections::HashMap, time::Duration};

use api_types::{ApiAdvisorModelProbeRequest, ApiAdvisorModelProbeView, ApiAdvisorProtocol};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::user_agent_extensions::{
    API_ADVISOR_DEFAULT_CONTEXT_TOKENS, ENV_API_ADVISOR_API_KEY, ENV_API_ADVISOR_BASE_URL,
    ENV_API_ADVISOR_MAX_CONTEXT_TOKENS, ENV_API_ADVISOR_MODEL, ENV_API_ADVISOR_MODELS,
    ENV_API_ADVISOR_PROTOCOL, ENV_API_ADVISOR_SYSTEM_PROMPT,
};

const REQUEST_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TOTAL_TIMEOUT: Duration = Duration::from_secs(180);
const MODEL_PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const ANTHROPIC_VERSION: &str = "2023-06-01";
const DEFAULT_MAX_OUTPUT_TOKENS: u32 = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiAdvisorConfig {
    pub protocol: ApiAdvisorProtocol,
    pub base_url: String,
    pub api_key: String,
    pub default_model: String,
    pub configured_models: Vec<String>,
    pub system_prompt: Option<String>,
    pub max_context_tokens: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Default)]
pub struct CompletionOutcome {
    pub text: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub served_model: Option<String>,
}

impl ApiAdvisorConfig {
    pub fn from_env(env: &HashMap<String, String>) -> Result<Self, String> {
        let protocol = match env
            .get(ENV_API_ADVISOR_PROTOCOL)
            .map(String::as_str)
            .map(str::trim)
        {
            Some("anthropic_messages") => ApiAdvisorProtocol::AnthropicMessages,
            _ => ApiAdvisorProtocol::OpenAiChat,
        };
        let base_url = env
            .get(ENV_API_ADVISOR_BASE_URL)
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .ok_or_else(|| "Missing DIMO_API_ADVISOR_BASE_URL".to_string())?;
        let api_key = env
            .get(ENV_API_ADVISOR_API_KEY)
            .map(|v| v.trim().to_string())
            .unwrap_or_default();
        let default_model = env
            .get(ENV_API_ADVISOR_MODEL)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .ok_or_else(|| "Missing DIMO_API_ADVISOR_MODEL".to_string())?;
        let mut configured_models = vec![default_model.clone()];
        if let Some(raw_models) = env.get(ENV_API_ADVISOR_MODELS) {
            for item in raw_models.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                if !configured_models.iter().any(|existing| existing == item) {
                    configured_models.push(item.to_string());
                }
            }
        }
        let system_prompt = env
            .get(ENV_API_ADVISOR_SYSTEM_PROMPT)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let max_context_tokens = env
            .get(ENV_API_ADVISOR_MAX_CONTEXT_TOKENS)
            .and_then(|s| s.trim().parse::<u32>().ok())
            .filter(|v| *v >= 4096)
            .unwrap_or(API_ADVISOR_DEFAULT_CONTEXT_TOKENS);
        Ok(Self {
            protocol,
            base_url,
            api_key,
            default_model,
            configured_models,
            system_prompt,
            max_context_tokens,
        })
    }
}

pub fn build_http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(REQUEST_CONNECT_TIMEOUT)
        .timeout(timeout)
        .build()
        .map_err(|err| format!("Failed to construct HTTP client: {err}"))
}

pub fn openai_endpoint(base_url: &str, suffix: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    let suffix = suffix.trim_start_matches('/');
    if base.ends_with("/v1") {
        format!("{base}/{suffix}")
    } else {
        format!("{base}/v1/{suffix}")
    }
}

pub fn anthropic_endpoint(base_url: &str, suffix: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    let suffix = suffix.trim_start_matches('/');
    if base.ends_with("/v1") {
        format!("{base}/{suffix}")
    } else {
        format!("{base}/v1/{suffix}")
    }
}

pub async fn probe_models(
    request: ApiAdvisorModelProbeRequest,
) -> Result<ApiAdvisorModelProbeView, String> {
    let base_url = request.base_url.trim().trim_end_matches('/').to_string();
    if !base_url.starts_with("http://") && !base_url.starts_with("https://") {
        return Err("API base URL must start with http:// or https://".to_string());
    }
    let client = build_http_client(MODEL_PROBE_TIMEOUT)?;
    let url = match request.protocol {
        ApiAdvisorProtocol::OpenAiChat => openai_endpoint(&base_url, "models"),
        ApiAdvisorProtocol::AnthropicMessages => anthropic_endpoint(&base_url, "models"),
    };
    let mut req = client.get(&url);
    let key = request.api_key.trim();
    match request.protocol {
        ApiAdvisorProtocol::OpenAiChat => {
            if !key.is_empty() {
                req = req.bearer_auth(key);
            }
        }
        ApiAdvisorProtocol::AnthropicMessages => {
            req = req.header("anthropic-version", ANTHROPIC_VERSION);
            if !key.is_empty() {
                req = req.header("x-api-key", key);
            }
        }
    }

    let response = match req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return Ok(ApiAdvisorModelProbeView {
                reachable: false,
                models: request
                    .default_model
                    .into_iter()
                    .filter(|m| !m.trim().is_empty())
                    .collect(),
                diagnostic: Some(format!("Request to `{url}` failed: {err}")),
            });
        }
    };

    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Ok(ApiAdvisorModelProbeView {
            reachable: false,
            models: request
                .default_model
                .into_iter()
                .filter(|m| !m.trim().is_empty())
                .collect(),
            diagnostic: Some(format!(
                "HTTP {} from `{url}`: {}",
                status.as_u16(),
                truncate_diagnostic(&body)
            )),
        });
    }

    let mut models = parse_models_list_json(&body);
    if let Some(default_model) = request
        .default_model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        && !models.iter().any(|existing| existing == default_model)
    {
        models.insert(0, default_model.to_string());
    }
    Ok(ApiAdvisorModelProbeView {
        reachable: true,
        models,
        diagnostic: None,
    })
}

pub fn parse_models_list_json(raw: &str) -> Vec<String> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(arr) = val
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| val.get("models").and_then(Value::as_array))
    {
        for item in arr {
            if let Some(id) = item
                .get("id")
                .or_else(|| item.get("name"))
                .and_then(Value::as_str)
            {
                let trimmed = id.trim();
                if !trimmed.is_empty() && !out.iter().any(|existing| existing == trimmed) {
                    out.push(trimmed.to_string());
                }
            }
        }
    }
    out
}

pub async fn complete_once(
    config: &ApiAdvisorConfig,
    model_override: Option<&str>,
    system: &str,
    messages: &[WireMessage],
) -> Result<CompletionOutcome, String> {
    stream_completion(
        config,
        model_override,
        system,
        messages,
        false,
        &mut |_| {},
        &mut |_| {},
    )
    .await
}

pub async fn stream_completion(
    config: &ApiAdvisorConfig,
    model_override: Option<&str>,
    system: &str,
    messages: &[WireMessage],
    stream_output: bool,
    on_text_delta: &mut (dyn FnMut(&str) + Send),
    on_thinking_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<CompletionOutcome, String> {
    let model = model_override
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or(&config.default_model)
        .to_string();
    let client = build_http_client(REQUEST_TOTAL_TIMEOUT)?;

    match config.protocol {
        ApiAdvisorProtocol::OpenAiChat => {
            call_openai_chat(
                &client,
                config,
                &model,
                system,
                messages,
                stream_output,
                on_text_delta,
                on_thinking_delta,
            )
            .await
        }
        ApiAdvisorProtocol::AnthropicMessages => {
            call_anthropic_messages(
                &client,
                config,
                &model,
                system,
                messages,
                stream_output,
                on_text_delta,
                on_thinking_delta,
            )
            .await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn call_openai_chat(
    client: &reqwest::Client,
    config: &ApiAdvisorConfig,
    model: &str,
    system: &str,
    messages: &[WireMessage],
    stream_output: bool,
    on_text_delta: &mut (dyn FnMut(&str) + Send),
    on_thinking_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<CompletionOutcome, String> {
    let url = openai_endpoint(&config.base_url, "chat/completions");
    let mut wire_messages = Vec::with_capacity(messages.len() + 1);
    if !system.trim().is_empty() {
        wire_messages.push(json!({ "role": "system", "content": system }));
    }
    for msg in messages {
        wire_messages.push(json!({ "role": msg.role, "content": msg.content }));
    }
    let payload = json!({
        "model": model,
        "messages": wire_messages,
        "stream": stream_output,
    });
    let mut req = client.post(&url).json(&payload);
    if !config.api_key.is_empty() {
        req = req.bearer_auth(&config.api_key);
    }
    let response = req
        .send()
        .await
        .map_err(|err| format!("OpenAI Chat request failed: {err}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "HTTP {} from `{url}`: {}",
            status.as_u16(),
            truncate_diagnostic(&body)
        ));
    }

    let is_sse = stream_output
        && response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.contains("text/event-stream"));
    if !is_sse {
        let body = response
            .text()
            .await
            .map_err(|err| format!("Failed reading OpenAI Chat response: {err}"))?;
        let val: Value = serde_json::from_str(&body)
            .map_err(|err| format!("Invalid OpenAI Chat JSON response: {err}"))?;
        let text = extract_openai_message_content(&val);
        if !text.is_empty() {
            on_text_delta(&text);
        }
        let (input_tokens, output_tokens) = extract_openai_usage(&val);
        let served_model = val
            .get("model")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| Some(model.to_string()));
        return Ok(CompletionOutcome {
            text,
            input_tokens,
            output_tokens,
            served_model,
        });
    }

    let mut outcome = CompletionOutcome {
        served_model: Some(model.to_string()),
        ..Default::default()
    };
    let mut buffer = String::new();
    let mut bytes_stream = response.bytes_stream();
    while let Some(chunk) = bytes_stream.next().await {
        let chunk = chunk.map_err(|err| format!("SSE stream read error: {err}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(newline_pos) = buffer.find('\n') {
            let line = buffer[..newline_pos].trim_end_matches('\r').to_string();
            buffer.drain(..=newline_pos);
            let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if data == "[DONE]" || data.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if let Some(m) = val.get("model").and_then(Value::as_str) {
                outcome.served_model = Some(m.to_string());
            }
            if let Some(choice) = val.get("choices").and_then(Value::as_array).and_then(|c| c.first())
                && let Some(delta) = choice.get("delta")
            {
                if let Some(reasoning) = delta
                    .get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(Value::as_str)
                    && !reasoning.is_empty()
                {
                    on_thinking_delta(reasoning);
                }
                if let Some(content) = delta.get("content").and_then(Value::as_str)
                    && !content.is_empty()
                {
                    outcome.text.push_str(content);
                    on_text_delta(content);
                }
            }
            let (in_tok, out_tok) = extract_openai_usage(&val);
            if in_tok.is_some() {
                outcome.input_tokens = in_tok;
            }
            if out_tok.is_some() {
                outcome.output_tokens = out_tok;
            }
        }
    }
    Ok(outcome)
}

#[allow(clippy::too_many_arguments)]
async fn call_anthropic_messages(
    client: &reqwest::Client,
    config: &ApiAdvisorConfig,
    model: &str,
    system: &str,
    messages: &[WireMessage],
    stream_output: bool,
    on_text_delta: &mut (dyn FnMut(&str) + Send),
    on_thinking_delta: &mut (dyn FnMut(&str) + Send),
) -> Result<CompletionOutcome, String> {
    let url = anthropic_endpoint(&config.base_url, "messages");
    let wire_messages: Vec<Value> = messages
        .iter()
        .map(|msg| {
            let role = if msg.role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            json!({ "role": role, "content": msg.content })
        })
        .collect();
    let mut payload = json!({
        "model": model,
        "max_tokens": DEFAULT_MAX_OUTPUT_TOKENS,
        "messages": wire_messages,
        "stream": stream_output,
    });
    if !system.trim().is_empty() {
        payload["system"] = Value::String(system.to_string());
    }
    let mut req = client
        .post(&url)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .json(&payload);
    if !config.api_key.is_empty() {
        req = req.header("x-api-key", &config.api_key);
    }
    let response = req
        .send()
        .await
        .map_err(|err| format!("Anthropic Messages request failed: {err}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "HTTP {} from `{url}`: {}",
            status.as_u16(),
            truncate_diagnostic(&body)
        ));
    }

    let is_sse = stream_output
        && response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.contains("text/event-stream"));
    if !is_sse {
        let body = response
            .text()
            .await
            .map_err(|err| format!("Failed reading Anthropic response: {err}"))?;
        let val: Value = serde_json::from_str(&body)
            .map_err(|err| format!("Invalid Anthropic JSON response: {err}"))?;
        let mut text = String::new();
        if let Some(blocks) = val.get("content").and_then(Value::as_array) {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) == Some("text")
                    && let Some(t) = block.get("text").and_then(Value::as_str)
                {
                    text.push_str(t);
                }
            }
        }
        if !text.is_empty() {
            on_text_delta(&text);
        }
        let input_tokens = val
            .get("usage")
            .and_then(|u| u.get("input_tokens"))
            .and_then(Value::as_u64);
        let output_tokens = val
            .get("usage")
            .and_then(|u| u.get("output_tokens"))
            .and_then(Value::as_u64);
        let served_model = val
            .get("model")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| Some(model.to_string()));
        return Ok(CompletionOutcome {
            text,
            input_tokens,
            output_tokens,
            served_model,
        });
    }

    let mut outcome = CompletionOutcome {
        served_model: Some(model.to_string()),
        ..Default::default()
    };
    let mut buffer = String::new();
    let mut bytes_stream = response.bytes_stream();
    while let Some(chunk) = bytes_stream.next().await {
        let chunk = chunk.map_err(|err| format!("Anthropic SSE read error: {err}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(newline_pos) = buffer.find('\n') {
            let line = buffer[..newline_pos].trim_end_matches('\r').to_string();
            buffer.drain(..=newline_pos);
            let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if data.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            match val.get("type").and_then(Value::as_str) {
                Some("message_start") => {
                    if let Some(msg) = val.get("message") {
                        if let Some(m) = msg.get("model").and_then(Value::as_str) {
                            outcome.served_model = Some(m.to_string());
                        }
                        if let Some(in_tok) = msg
                            .get("usage")
                            .and_then(|u| u.get("input_tokens"))
                            .and_then(Value::as_u64)
                        {
                            outcome.input_tokens = Some(in_tok);
                        }
                    }
                }
                Some("content_block_delta") => {
                    if let Some(delta) = val.get("delta") {
                        match delta.get("type").and_then(Value::as_str) {
                            Some("text_delta") => {
                                if let Some(text) = delta.get("text").and_then(Value::as_str)
                                    && !text.is_empty()
                                {
                                    outcome.text.push_str(text);
                                    on_text_delta(text);
                                }
                            }
                            Some("thinking_delta") => {
                                if let Some(thinking) =
                                    delta.get("thinking").and_then(Value::as_str)
                                    && !thinking.is_empty()
                                {
                                    on_thinking_delta(thinking);
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Some("message_delta") => {
                    if let Some(out_tok) = val
                        .get("usage")
                        .and_then(|u| u.get("output_tokens"))
                        .and_then(Value::as_u64)
                    {
                        outcome.output_tokens = Some(out_tok);
                    }
                }
                Some("error") => {
                    let message = val
                        .get("error")
                        .and_then(|e| e.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("Anthropic upstream error");
                    return Err(message.to_string());
                }
                _ => {}
            }
        }
    }
    Ok(outcome)
}

fn extract_openai_message_content(val: &Value) -> String {
    val.get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
        .and_then(|choice| choice.get("message"))
        .and_then(|msg| msg.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn extract_openai_usage(val: &Value) -> (Option<u64>, Option<u64>) {
    let usage = val.get("usage");
    let input = usage
        .and_then(|u| u.get("prompt_tokens").or_else(|| u.get("input_tokens")))
        .and_then(Value::as_u64);
    let output = usage
        .and_then(|u| {
            u.get("completion_tokens")
                .or_else(|| u.get("output_tokens"))
        })
        .and_then(Value::as_u64);
    (input, output)
}

fn truncate_diagnostic(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= 300 {
        trimmed.to_string()
    } else {
        let mut prefix: String = trimmed.chars().take(300).collect();
        prefix.push_str("...");
        prefix
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_openai_and_anthropic_endpoints() {
        assert_eq!(
            openai_endpoint("https://api.openai.com", "chat/completions"),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            openai_endpoint("https://openrouter.ai/api/v1/", "/models"),
            "https://openrouter.ai/api/v1/models"
        );
        assert_eq!(
            anthropic_endpoint("https://api.anthropic.com/", "messages"),
            "https://api.anthropic.com/v1/messages"
        );
    }

    #[test]
    fn parses_model_ids_without_duplicates() {
        let raw = r#"{"data":[{"id":"gpt-4o"},{"id":"claude-sonnet-4-5"},{"id":"gpt-4o"}]}"#;
        assert_eq!(
            parse_models_list_json(raw),
            vec!["gpt-4o", "claude-sonnet-4-5"]
        );
    }
}
