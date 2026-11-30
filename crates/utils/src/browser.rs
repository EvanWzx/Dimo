use std::path::Path;

use crate::is_wsl2;

const WSL_BROWSER_PROGRAM: &str = "powershell.exe";
const WSL_BROWSER_URL_ENV: &str = "DIMO_BROWSER_URL";
const WSL_BROWSER_SCRIPT: &str = "Start-Process -FilePath $env:DIMO_BROWSER_URL";

#[derive(Debug, PartialEq, Eq)]
enum BrowserStrategy {
    SystemDefault,
    LinuxGuiThenWslHost,
    WslHost,
}

#[derive(Debug, PartialEq, Eq)]
struct BrowserCommandParts<'a> {
    program: &'static str,
    args: [&'static str; 3],
    env_var: (&'static str, &'a str),
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|val| val.trim().to_string())
        .filter(|val| !val.is_empty())
}

fn has_linux_gui_env() -> bool {
    non_empty_env("DISPLAY").is_some() || non_empty_env("WAYLAND_DISPLAY").is_some()
}

fn has_active_wsl_interop() -> bool {
    non_empty_env("WSL_INTEROP").is_some_and(|socket| Path::new(&socket).exists())
}

fn select_browser_strategy(
    wsl2: bool,
    has_linux_gui: bool,
    has_wsl_interop: bool,
) -> BrowserStrategy {
    if !wsl2 {
        return BrowserStrategy::SystemDefault;
    }
    match (has_linux_gui, has_wsl_interop) {
        (true, true) => BrowserStrategy::LinuxGuiThenWslHost,
        (true, false) => BrowserStrategy::SystemDefault,
        (false, true) => BrowserStrategy::WslHost,
        // Without either GUI or WSL_INTEROP, try system default (`open::that`) rather than hanging on /tools/init.
        (false, false) => BrowserStrategy::SystemDefault,
    }
}

/// Validate that a URL is safe to hand to the external browser launcher.
fn validate_browser_url(url: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // Keep the historical URL whitelist until call-site behavior is fully
    // mapped. The PowerShell script reads the URL from an env var rather than
    // interpolating it into script text.
    let is_safe = url.chars().all(|c| {
        c.is_ascii_alphanumeric()
            || matches!(
                c,
                ':' | '/'
                    | '?'
                    | '#'
                    | '['
                    | ']'
                    | '@'
                    | '!'
                    | '$'
                    | '&'
                    | '('
                    | ')'
                    | '*'
                    | '+'
                    | ','
                    | ';'
                    | '='
                    | '-'
                    | '.'
                    | '_'
                    | '~'
                    | '%'
            )
    });

    if !is_safe {
        return Err(format!("URL contains invalid characters: {url}").into());
    }

    // Must start with a known protocol to prevent command injection via protocol handlers
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(format!("URL must use http or https protocol: {url}").into());
    }

    Ok(())
}

fn wsl_browser_command_parts(
    url: &str,
) -> Result<BrowserCommandParts<'_>, Box<dyn std::error::Error + Send + Sync>> {
    validate_browser_url(url)?;

    Ok(BrowserCommandParts {
        program: WSL_BROWSER_PROGRAM,
        args: ["-NoProfile", "-Command", WSL_BROWSER_SCRIPT],
        env_var: (WSL_BROWSER_URL_ENV, url),
    })
}

async fn open_system_default_browser(
    url: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let owned_url = url.to_string();
    tokio::task::spawn_blocking(move || open::that(&owned_url))
        .await
        .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })?
        .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })
}

async fn open_wsl_host_browser(url: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let command = wsl_browser_command_parts(url)?;
    let mut cmd = tokio::process::Command::new(command.program);
    cmd.args(command.args)
        .env(command.env_var.0, command.env_var.1)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::process::configure_tokio_command_no_window(&mut cmd);
    let status = cmd.status().await?;
    if !status.success() {
        return Err(format!(
            "{} exited with status {}",
            command.program,
            status
                .code()
                .map_or_else(|| "signal".to_string(), |c| c.to_string())
        )
        .into());
    }
    Ok(())
}

/// Open URL in the environment's default external browser with WSL2 GUI/headless awareness.
pub async fn open_browser(url: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    validate_browser_url(url)?;

    match select_browser_strategy(is_wsl2(), has_linux_gui_env(), has_active_wsl_interop()) {
        BrowserStrategy::SystemDefault => open_system_default_browser(url).await,
        BrowserStrategy::LinuxGuiThenWslHost => {
            if let Err(linux_err) = open_system_default_browser(url).await {
                tracing::debug!(
                    %linux_err,
                    "Linux desktop browser open failed in WSL2, falling back to Windows host browser"
                );
                open_wsl_host_browser(url).await
            } else {
                Ok(())
            }
        }
        BrowserStrategy::WslHost => open_wsl_host_browser(url).await,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BrowserStrategy, WSL_BROWSER_URL_ENV, select_browser_strategy, wsl_browser_command_parts,
    };

    #[test]
    fn wsl_browser_command_passes_url_via_env_out_of_powershell_script() {
        let url = "https://example.com/path?query=1&next=%2Fok";

        let command = wsl_browser_command_parts(url).expect("valid URL");

        assert_eq!(command.program, "powershell.exe");
        assert_eq!(
            command.args,
            [
                "-NoProfile",
                "-Command",
                "Start-Process -FilePath $env:DIMO_BROWSER_URL",
            ]
        );
        assert_eq!(command.env_var, (WSL_BROWSER_URL_ENV, url));
    }

    #[test]
    fn browser_strategy_respects_wsl2_gui_and_interop() {
        assert_eq!(
            select_browser_strategy(false, false, false),
            BrowserStrategy::SystemDefault
        );
        assert_eq!(
            select_browser_strategy(true, true, false),
            BrowserStrategy::SystemDefault
        );
        assert_eq!(
            select_browser_strategy(true, true, true),
            BrowserStrategy::LinuxGuiThenWslHost
        );
        assert_eq!(
            select_browser_strategy(true, false, true),
            BrowserStrategy::WslHost
        );
        assert_eq!(
            select_browser_strategy(true, false, false),
            BrowserStrategy::SystemDefault
        );
    }

    #[test]
    fn wsl_browser_command_rejects_non_http_protocols() {
        let err = wsl_browser_command_parts("file:///C:/Windows/System32/calc.exe")
            .expect_err("file protocol should be rejected");

        assert!(err.to_string().contains("http or https"));
    }

    #[test]
    fn wsl_browser_command_accepts_known_pr_url_forms() {
        for url in [
            "https://github.com/owner/repo/pull/123?check_suite_focus=true#discussion_r1",
            "https://dev.azure.com/org/project/_git/repo/pullrequest/123?_a=files&path=%2Fsrc%2Fmain.rs",
            "http://localhost:3000/review?next=%2Fpull%2F123#files",
        ] {
            let command = wsl_browser_command_parts(url).expect("known browser URL");

            assert_eq!(command.env_var.1, url);
        }
    }

    #[test]
    fn wsl_browser_command_rejects_shell_sensitive_url_characters() {
        for url in [
            "https://example.com/path with spaces",
            "https://example.com/path'quoted'",
            "https://example.com/path\"quoted\"",
            "https://example.com/path`whoami`",
            "javascript:alert(1)",
        ] {
            assert!(
                wsl_browser_command_parts(url).is_err(),
                "expected URL to be rejected: {url}"
            );
        }
    }
}
