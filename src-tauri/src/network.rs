use crate::engine::Result;
use std::{env, process::Command, time::Duration};

pub struct Network {
    mode: String,
    pub label: &'static str,
}

impl Network {
    pub fn new(input: &str) -> Result<Self> {
        let (mode, label) = match input {
            "auto" => {
                if ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]
                    .iter()
                    .any(|k| env::var_os(k).is_some_and(|x| !x.is_empty()))
                {
                    (String::new(), "继承进程代理")
                } else if let Some(url) = system_http() {
                    (url, "Windows 系统代理")
                } else {
                    (String::new(), "系统默认 · 未确认代理")
                }
            }
            "direct" => (input.into(), "直连"),
            _ => {
                let u =
                    reqwest::Url::parse(input).map_err(|_| "代理格式应为 http://127.0.0.1:端口")?;
                if u.scheme() != "http"
                    || u.host_str() != Some("127.0.0.1")
                    || u.port_or_known_default() == Some(0)
                    || !u.username().is_empty()
                    || u.password().is_some()
                    || u.query().is_some()
                    || u.fragment().is_some()
                    || u.path() != "/"
                {
                    return Err("仅支持本机 HTTP 或混合端口".into());
                }
                (u.to_string(), "手动代理")
            }
        };
        Ok(Self { mode, label })
    }
    pub fn disconnected(&self) -> bool {
        if self.mode == "direct" {
            return false;
        }
        let address = if self.mode.is_empty() {
            if env::var("NO_PROXY").is_ok_and(|s| s.trim() == "*") {
                return false;
            }
            env::var("HTTPS_PROXY")
                .or_else(|_| env::var("ALL_PROXY"))
                .unwrap_or_default()
        } else {
            self.mode.clone()
        };
        let Ok(u) = reqwest::Url::parse(&address) else {
            return false;
        };
        if !matches!(u.host_str(), Some("127.0.0.1" | "localhost")) {
            return false;
        }
        let Some(port) = u.port_or_known_default() else {
            return false;
        };
        std::net::TcpStream::connect_timeout(
            &([127, 0, 0, 1], port).into(),
            Duration::from_millis(800),
        )
        .is_err()
    }
    pub fn client(&self) -> Result<reqwest::blocking::Client> {
        let mut b = reqwest::blocking::Client::builder()
            .user_agent("CLI-Library/0.2")
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::none());
        if self.mode == "direct" {
            b = b.no_proxy()
        } else if !self.mode.is_empty() {
            b = b.proxy(
                reqwest::Proxy::all(&self.mode)
                    .map_err(|_| "无法使用代理")?
                    .no_proxy(reqwest::NoProxy::from_env()),
            )
        }
        b.build().map_err(|_| "网络初始化失败".into())
    }
    pub fn apply(&self, c: &mut Command) {
        if self.mode.is_empty() {
            return;
        }
        for key in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "npm_config_proxy",
            "npm_config_https_proxy",
        ] {
            c.env_remove(key).env_remove(key.to_lowercase());
        }
        if self.mode != "direct" {
            for key in ["HTTP_PROXY", "HTTPS_PROXY"] {
                c.env(key, &self.mode);
            }
        } else {
            c.env("NO_PROXY", "*");
        }
    }
}
#[cfg(windows)]
fn system_http() -> Option<String> {
    let reg = std::path::PathBuf::from(env::var_os("SystemRoot")?).join("System32/reg.exe");
    let query = |field: &str| -> Option<String> {
        let out = crate::engine::quiet(&reg)
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
                "/v",
                field,
            ])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        text.lines()
            .find(|l| l.trim_start().starts_with(field))?
            .split_whitespace()
            .nth(2)
            .map(str::to_owned)
    };
    if query("ProxyEnable")? != "0x1" {
        return None;
    }
    parse_proxy_server(&query("ProxyServer")?)
}
fn parse_proxy_server(raw: &str) -> Option<String> {
    let host = if raw.contains(';') || raw.contains('=') {
        let mut https = None;
        let mut http = None;
        for part in raw.split(';') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let (scheme, value) = trimmed.split_once('=')?;
            let value = value.trim();
            match scheme.trim().to_ascii_lowercase().as_str() {
                "https" => https = Some(value),
                "http" => http = Some(value),
                _ => {}
            }
        }
        https.or(http)?
    } else {
        raw.trim()
    };
    if host.is_empty() || host.contains([';', '=', '@', '/', '?', '#']) {
        return None;
    }
    let u = reqwest::Url::parse(&format!("http://{host}")).ok()?;
    if u.host_str().is_none() || u.port() == Some(0) {
        return None;
    }
    Some(u.to_string())
}
#[cfg(not(windows))]
fn system_http() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proxy_bounds() {
        assert!(Network::new("http://127.0.0.1:7890").is_ok());
        for s in [
            "http://example.com:7890",
            "http://user:pass@127.0.0.1",
            "file:///tmp",
            "http://127.0.0.1:0",
        ] {
            assert!(Network::new(s).is_err())
        }
    }
    #[test]
    fn parses_windows_proxy_server_formats() {
        assert_eq!(
            parse_proxy_server("127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        assert_eq!(
            parse_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        assert_eq!(
            parse_proxy_server("http=127.0.0.1:7890;socks=127.0.0.1:7891").as_deref(),
            Some("http://127.0.0.1:7890/")
        );
        for bad in [
            "socks=127.0.0.1:7891",
            "http=user:pass@127.0.0.1:7890",
            "127.0.0.1:0",
            "127.0.0.1:7897/path",
            "",
        ] {
            assert!(parse_proxy_server(bad).is_none(), "should reject {bad}");
        }
    }
}
