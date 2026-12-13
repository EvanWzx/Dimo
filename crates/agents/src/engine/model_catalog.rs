/// Anthropic-compatible protocol suffixes. Longest match first so `/api/anthropic`
/// is stripped as a whole instead of leaving a dangling `/api`.
const COMPAT_PROTOCOL_SUFFIXES: &[&str] = &[
    "/v1/chat/completions",
    "/chat/completions",
    "/v1/messages",
    "/messages",
    "/v1/responses",
    "/responses",
    "/apps/anthropic/v1",
    "/api/claudecode/v1",
    "/api/anthropic/v1",
    "/api/openai/v1",
    "/api/coding/v1",
    "/claudecode/v1",
    "/anthropic/v1",
    "/step_plan/v1",
    "/openai/v1",
    "/coding/v1",
    "/claude/v1",
    "/api/claudecode",
    "/api/anthropic",
    "/apps/anthropic",
    "/api/coding",
    "/api/openai",
    "/claudecode",
    "/anthropic",
    "/step_plan",
    "/openai",
    "/coding",
    "/claude",
];
const LEAF_COMPLETION_SUFFIXES: &[&str] = &[
    "/v1/chat/completions",
    "/chat/completions",
    "/v1/messages",
    "/messages",
    "/v1/responses",
    "/responses",
];
/// Candidate GET URLs for a provider's model catalog.
///
/// Order matches cc-switch: versioned bases keep `{base}/models`; Anthropic
/// protocol suffixes such as `/api/anthropic` try `{base}/v1/models` first,
/// then the origin `/v1/models` fallback.
pub fn model_catalog_urls(base: &url::Url) -> Vec<url::Url> {
    let path = base.path().trim_end_matches('/');
    let mut paths = Vec::new();
    if path.ends_with("/models") {
        paths.push(path.to_string());
    } else if last_segment_is_api_version(path) {
        paths.push(format!("{path}/models"));
        let last = path.rsplit('/').next().unwrap_or("");
        // `/v4/models` is the primary listing path; keep `/v4/v1/models` as a
        // fallback. `/v1beta` is already a versioned Google path and must not
        // grow another `/v1`.
        if last != "v1"
            && last.strip_prefix('v').is_some_and(|digits| {
                !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
            })
        {
            paths.push(format!("{path}/v1/models"));
        }
    } else if !LEAF_COMPLETION_SUFFIXES
        .iter()
        .any(|suffix| path.ends_with(*suffix))
    {
        paths.push(format!("{path}/v1/models"));
        if strip_compat_suffix(path).is_none() {
            paths.push(format!("{path}/models"));
        }
    }
    if let Some(stripped) = strip_compat_suffix(path) {
        let stripped = stripped.trim_end_matches('/');
        paths.push(format!("{stripped}/v1/models"));
        paths.push(format!("{stripped}/models"));
    }

    let mut urls = Vec::new();
    for candidate in paths {
        let normalized = if candidate.is_empty() {
            "/".to_string()
        } else if candidate.starts_with('/') {
            candidate
        } else {
            format!("/{candidate}")
        };
        let mut url = base.clone();
        url.set_path(&normalized);
        url.set_query(None);
        url.set_fragment(None);
        if !urls
            .iter()
            .any(|existing: &url::Url| existing.as_str() == url.as_str())
        {
            urls.push(url);
        }
    }
    urls
}

fn strip_compat_suffix(path: &str) -> Option<&str> {
    COMPAT_PROTOCOL_SUFFIXES
        .iter()
        .find(|suffix| path.ends_with(*suffix))
        .map(|suffix| &path[..path.len() - suffix.len()])
}

fn last_segment_is_api_version(path: &str) -> bool {
    is_api_version_segment(path.rsplit('/').next().unwrap_or(""))
}

pub(super) fn is_api_version_segment(segment: &str) -> bool {
    let Some(rest) = segment.strip_prefix('v') else {
        return false;
    };
    let digit_len = rest.bytes().take_while(u8::is_ascii_digit).count();
    digit_len > 0
        && rest[digit_len..]
            .bytes()
            .all(|byte| byte.is_ascii_alphabetic())
}
