use crate::engine::{Result, Tool};
use std::{env, process::Command, time::Duration};

pub struct Network {
    mode: String,
    bypass: Option<String>,
    pub label: &'static str,
}

impl Network {
    pub fn new(input: &str) -> Result<Self> {
        let (mode, label) = match input {
            "auto" => {
                if [
                    "HTTPS_PROXY",
                    "HTTP_PROXY",
                    "ALL_PROXY",
                    "https_proxy",
                    "http_proxy",
                    "all_proxy",
                ]
                .iter()
                .any(|k| env::var_os(k).is_some_and(|x| !x.is_empty()))
                {
                    (String::new(), "继承进程代理")
                } else if let Some(url) = system_http() {
                    #[cfg(windows)]
                    let sys_label = "Windows 系统代理";
                    #[cfg(target_os = "macos")]
                    let sys_label = "macOS 系统代理";
                    #[cfg(not(any(windows, target_os = "macos")))]
                    let sys_label = "系统代理";
                    (url, sys_label)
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
        let bypass = if input == "auto" {
            env::var("NO_PROXY").or_else(|_| env::var("no_proxy")).ok()
        } else {
            None
        };
        Ok(Self {
            mode,
            label,
            bypass,
        })
    }
    pub fn disconnected(&self, tool: Tool) -> bool {
        if self.mode == "direct" || self.bypasses(tool) {
            return false;
        }
        let address = if self.mode.is_empty() {
            env::var("HTTPS_PROXY")
                .or_else(|_| env::var("https_proxy"))
                .or_else(|_| env::var("ALL_PROXY"))
                .or_else(|_| env::var("all_proxy"))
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
    // The probe is only for the HTTPS source used by the queued tool.
    fn bypasses(&self, tool: Tool) -> bool {
        let host = match tool {
            Tool::Codex => "github.com",
            Tool::Claude => "downloads.claude.ai",
            Tool::Agy => "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
            Tool::Opencode | Tool::Kimi => "registry.npmjs.org",
        };
        self.bypass.as_deref().is_some_and(|list| {
            list.split(',').any(|entry| {
                let suffix = entry.trim().trim_start_matches('.').to_ascii_lowercase();
                suffix == "*" || host == suffix || host.ends_with(&format!(".{suffix}"))
            })
        })
    }

    pub fn client(&self) -> Result<reqwest::blocking::Client> {
        let mut b = reqwest::blocking::Client::builder()
            .user_agent("Orbit/0.1")
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::none());
        if self.mode == "direct" {
            b = b.no_proxy()
        } else if !self.mode.is_empty() {
            b = b.proxy(
                reqwest::Proxy::all(&self.mode)
                    .map_err(|_| "无法使用代理")?
                    .no_proxy(
                        self.bypass
                            .as_deref()
                            .and_then(reqwest::NoProxy::from_string),
                    ),
            )
        }
        b.build().map_err(|_| "网络初始化失败".into())
    }
    pub fn meter_upstream(&self) -> Option<(Option<(String, u16)>, Option<String>)> {
        if self.mode == "direct" {
            return Some((None, None));
        }
        let raw = if !self.mode.is_empty() {
            self.mode.clone()
        } else {
            env::var("HTTPS_PROXY")
                .or_else(|_| env::var("https_proxy"))
                .or_else(|_| env::var("HTTP_PROXY"))
                .or_else(|_| env::var("http_proxy"))
                .or_else(|_| env::var("ALL_PROXY"))
                .or_else(|_| env::var("all_proxy"))
                .unwrap_or_default()
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Some((None, self.bypass.clone()));
        }
        let u = reqwest::Url::parse(trimmed).ok()?;
        if u.scheme() != "http" || !u.username().is_empty() || u.password().is_some() {
            // Skip loopback meter for socks5 or authenticated proxies so we never break them.
            return None;
        }
        let host = u.host_str()?.to_owned();
        let port = u.port_or_known_default()?;
        Some((Some((host, port)), self.bypass.clone()))
    }
    pub fn apply_with_meter(&self, c: &mut Command, meter_url: &str) {
        for key in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "npm_config_noproxy",
            "npm_config_proxy",
            "npm_config_https_proxy",
        ] {
            c.env_remove(key).env_remove(key.to_lowercase());
        }
        for key in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "http_proxy",
            "https_proxy",
            "npm_config_proxy",
            "npm_config_https_proxy",
        ] {
            c.env(key, meter_url);
        }
        c.env("NO_PROXY", "127.0.0.1,localhost")
            .env("no_proxy", "127.0.0.1,localhost")
            .env("npm_config_noproxy", "127.0.0.1,localhost");
    }
    pub fn apply(&self, c: &mut Command) {
        if self.mode.is_empty() {
            return;
        }
        for key in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "npm_config_noproxy",
            "npm_config_proxy",
            "npm_config_https_proxy",
        ] {
            c.env_remove(key).env_remove(key.to_lowercase());
        }
        if let Some(list) = &self.bypass {
            c.env("NO_PROXY", list)
                .env("no_proxy", list)
                .env("npm_config_noproxy", list);
        }
        if self.mode != "direct" {
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "http_proxy",
                "https_proxy",
                "npm_config_proxy",
                "npm_config_https_proxy",
            ] {
                c.env(key, &self.mode);
            }
        } else {
            c.env("NO_PROXY", "*")
                .env("no_proxy", "*")
                .env("npm_config_noproxy", "*");
        }
    }
}
#[cfg(windows)]
fn system_http() -> Option<String> {
    let reg = std::path::PathBuf::from(env::var_os("SystemRoot")?).join("System32/reg.exe");
    let query = |field: &str| -> Option<String> {
        let out = crate::engine::probe(
            crate::engine::quiet(&reg).args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
                "/v",
                field,
            ]),
            3,
        )
        .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = out.out;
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
#[cfg(target_os = "macos")]
fn system_http() -> Option<String> {
    let out = crate::engine::probe(
        crate::engine::quiet(std::path::Path::new("/usr/sbin/scutil")).arg("--proxy"),
        3,
    )
    .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_macos_scutil_proxy(&out.out)
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_scutil_proxy(raw: &str) -> Option<String> {
    let mut http_en = false;
    let mut http_host = None;
    let mut http_port = None;
    let mut https_en = false;
    let mut https_host = None;
    let mut https_port = None;
    for line in raw.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "HTTPEnable" => http_en = val == "1",
            "HTTPProxy" if !val.is_empty() => http_host = Some(val),
            "HTTPPort" if !val.is_empty() => http_port = Some(val),
            "HTTPSEnable" => https_en = val == "1",
            "HTTPSProxy" if !val.is_empty() => https_host = Some(val),
            "HTTPSPort" if !val.is_empty() => https_port = Some(val),
            _ => {}
        }
    }
    if https_en {
        if let (Some(h), Some(p)) = (https_host, https_port) {
            if let Some(u) = parse_proxy_server(&format!("{h}:{p}")) {
                return Some(u);
            }
        }
    }
    if http_en {
        if let (Some(h), Some(p)) = (http_host, http_port) {
            return parse_proxy_server(&format!("{h}:{p}"));
        }
    }
    None
}

#[cfg(not(any(windows, target_os = "macos")))]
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
    #[test]
    fn parses_macos_scutil_proxy_output() {
        let both = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7897\n  HTTPSProxy : 127.0.0.1\n}\n";
        assert_eq!(
            parse_macos_scutil_proxy(both).as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        let http_only = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 0\n}\n";
        assert_eq!(
            parse_macos_scutil_proxy(http_only).as_deref(),
            Some("http://127.0.0.1:7890/")
        );
        let disabled = "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 7890\n}\n";
        assert!(parse_macos_scutil_proxy(disabled).is_none());
    }
    #[test]
    fn apply_sets_both_case_proxy_variants() {
        let manual = Network::new("http://127.0.0.1:7897").unwrap();
        let mut cmd = Command::new("cmd");
        manual.apply(&mut cmd);
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|x| x.to_string_lossy().into_owned()),
                )
            })
            .collect();
        let has_env = |list: &[(String, Option<String>)], key: &str, want: &str| {
            list.iter().any(|(k, v)| {
                let matched = if cfg!(windows) {
                    k.eq_ignore_ascii_case(key)
                } else {
                    k == key
                };
                matched && v.as_deref() == Some(want)
            })
        };
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
            assert!(
                has_env(&envs, key, "http://127.0.0.1:7897/"),
                "missing {key}"
            );
        }

        let direct = Network::new("direct").unwrap();
        let mut dcmd = Command::new("cmd");
        direct.apply(&mut dcmd);
        let denvs: Vec<(String, Option<String>)> = dcmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|x| x.to_string_lossy().into_owned()),
                )
            })
            .collect();
        for key in ["NO_PROXY", "no_proxy"] {
            assert!(has_env(&denvs, key, "*"), "missing {key}");
        }
    }

    #[test]
    fn bypass_is_scoped_to_automatic_routes_and_the_target_host() {
        let mut net = Network::new("http://127.0.0.1:7897").unwrap();
        assert!(!net.bypasses(Tool::Kimi));
        let mut manual = Command::new("cmd");
        net.apply(&mut manual);
        assert!(manual
            .get_envs()
            .any(|(k, v)| k.eq_ignore_ascii_case("NO_PROXY") && v.is_none()));
        net.bypass = Some(" .NPMJS.org, example.com, hub.com ".into());
        assert!(net.bypasses(Tool::Opencode));
        assert!(!net.bypasses(Tool::Codex));
        assert!(!net.bypasses(Tool::Claude));
        let mut system = Command::new("cmd");
        net.apply(&mut system);
        assert!(system
            .get_envs()
            .any(|(k, v)| k.eq_ignore_ascii_case("NO_PROXY")
                && v.and_then(|x| x.to_str()) == net.bypass.as_deref()));
        net.bypass = Some("*".into());
        assert!(!net.disconnected(Tool::Agy));
        assert!(!Network::new("direct").unwrap().disconnected(Tool::Claude));
    }

    #[test]
    fn manual_proxy_overrides_environment_bypass_on_the_wire() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        // Run the request with a process-local wildcard; never mutate the test runner's env.
        if env::var_os("ORBIT_TEST_PROXY_WILDCARD").is_none() {
            let status = Command::new(env::current_exe().unwrap())
                .args([
                    "--exact",
                    "network::tests::manual_proxy_overrides_environment_bypass_on_the_wire",
                ])
                .env("ORBIT_TEST_PROXY_WILDCARD", "1")
                .env("NO_PROXY", "*")
                .env("no_proxy", "*")
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", proxy.local_addr().unwrap());
        let url = format!("http://{}/test", target.local_addr().unwrap());
        let respond = |listener: TcpListener| {
            std::thread::spawn(move || {
                listener.set_nonblocking(true).unwrap();
                let start = std::time::Instant::now();
                loop {
                    if let Ok((mut stream, _)) = listener.accept() {
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(2)))
                            .unwrap();
                        let mut buf = [0; 2048];
                        let n = stream.read(&mut buf).unwrap();
                        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                        return String::from_utf8_lossy(&buf[..n]).into_owned();
                    }
                    assert!(start.elapsed() < Duration::from_secs(5));
                    std::thread::sleep(Duration::from_millis(5));
                }
            })
        };
        let manual = respond(proxy);
        let direct = respond(target);
        for mode in [&addr[..], "direct"] {
            let net = Network::new(mode).unwrap();
            assert!(net
                .client()
                .unwrap()
                .get(&url)
                .send()
                .unwrap()
                .status()
                .is_success());
        }
        assert!(manual.join().unwrap().starts_with(&format!("GET {url} ")));
        assert!(direct.join().unwrap().starts_with("GET /test "));
    }
}
