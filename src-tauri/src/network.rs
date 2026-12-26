use crate::engine::{Result, Tool};
use serde::Serialize;
use std::{
    env,
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProbe {
    pub id: &'static str,
    pub label: &'static str,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkDiagnose {
    pub ok: bool,
    pub route: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env_proxy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_proxy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    pub total_ms: u64,
    pub probes: Vec<NetworkProbe>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct SystemProxyInfo {
    url: Option<String>,
    bypass: Option<String>,
    unsupported: Option<String>,
}

const SYS_PROXY_TTL: Duration = Duration::from_secs(5);
const USER_AGENT: &str = concat!("Orbit/", env!("CARGO_PKG_VERSION"));

fn cached_system_proxy_inner(force_refresh: bool) -> SystemProxyInfo {
    static CACHE: OnceLock<Mutex<Option<(Instant, SystemProxyInfo)>>> = OnceLock::new();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    // Hold the mutex across probe_system_proxy so concurrent cold-start checks coalesce into a single reg/scutil probe.
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if !force_refresh {
        if let Some((at, info)) = guard.as_ref() {
            if at.elapsed() < SYS_PROXY_TTL {
                return info.clone();
            }
        }
    }
    let fresh = probe_system_proxy();
    *guard = Some((Instant::now(), fresh.clone()));
    fresh
}

fn cached_system_proxy() -> SystemProxyInfo {
    cached_system_proxy_inner(false)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ClientCacheKey {
    mode: String,
    bypass: Option<String>,
    env_sig: Option<String>,
}

fn cached_client(mode: &str, bypass: Option<&str>) -> Result<reqwest::blocking::Client> {
    static CLIENT_CACHE: OnceLock<Mutex<Option<(ClientCacheKey, reqwest::blocking::Client)>>> =
        OnceLock::new();
    let env_sig = if mode.is_empty() {
        process_env_proxy()
    } else {
        None
    };
    let key = ClientCacheKey {
        mode: mode.to_owned(),
        bypass: bypass.map(str::to_owned),
        env_sig,
    };
    let lock = CLIENT_CACHE.get_or_init(|| Mutex::new(None));
    // Serialize client construction on cache miss so concurrent callers share one pooled client.
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((k, client)) = guard.as_ref() {
        if *k == key {
            return Ok(client.clone());
        }
    }
    let mut b = reqwest::blocking::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none());
    if mode == "direct" {
        b = b.no_proxy();
    } else if !mode.is_empty() {
        b = b.proxy(
            reqwest::Proxy::all(mode)
                .map_err(|_| "无法使用代理")?
                .no_proxy(bypass.and_then(reqwest::NoProxy::from_string)),
        );
    }
    let built = b.build().map_err(|_| "网络初始化失败")?;
    *guard = Some((key, built.clone()));
    Ok(built)
}

fn merge_bypass(env_bypass: Option<String>, sys_bypass: Option<String>) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    for src in [env_bypass, sys_bypass].into_iter().flatten() {
        for raw in src.split([',', ';']) {
            let item = raw.trim();
            if item.is_empty() {
                continue;
            }
            if item.eq_ignore_ascii_case("<local>") {
                for local in ["localhost", "127.0.0.1", "::1"] {
                    if !parts.iter().any(|p| p.eq_ignore_ascii_case(local)) {
                        parts.push(local.to_owned());
                    }
                }
                continue;
            }
            if item == "*" {
                if !parts.iter().any(|p| p == "*") {
                    parts.push("*".to_owned());
                }
                continue;
            }
            let normalized = item.trim_start_matches('*');
            if !normalized.is_empty()
                && !parts.iter().any(|p| p.eq_ignore_ascii_case(normalized))
            {
                parts.push(normalized.to_owned());
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(","))
    }
}

pub struct Network {
    mode: String,
    bypass: Option<String>,
    pub label: &'static str,
}

impl Network {
    pub fn new(input: &str) -> Result<Self> {
        let mut sys_bypass = None;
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
                } else {
                    let sys = cached_system_proxy();
                    if let Some(url) = sys.url {
                        sys_bypass = sys.bypass;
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
            }
            "direct" => (input.into(), "直连"),
            _ => {
                let mut u =
                    reqwest::Url::parse(input).map_err(|_| "代理格式应为 http://127.0.0.1:端口")?;
                if u.host_str() == Some("localhost") {
                    let _ = u.set_host(Some("127.0.0.1"));
                }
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
            let env_bp = env::var("NO_PROXY").or_else(|_| env::var("no_proxy")).ok();
            merge_bypass(env_bp, sys_bypass)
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
                .or_else(|_| env::var("HTTP_PROXY"))
                .or_else(|_| env::var("http_proxy"))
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

    /// Real reachability check for queued updates after a network failure:
    /// 1) Fast-fails if the configured loopback proxy port is down;
    /// 2) Otherwise runs a short 3s HEAD probe against the tool's version host,
    ///    coalesced per (route, host) over a 2s window so batch failures never spam probes.
    pub fn probe_source_down(&self, tool: Tool) -> bool {
        if self.disconnected(tool) {
            return true;
        }
        let host = tool.version_host();
        let probe_url = match host {
            "registry.npmjs.org" => "https://registry.npmjs.org/-/ping",
            "github.com" => "https://github.com",
            "downloads.claude.ai" => "https://downloads.claude.ai/claude-code-releases/latest",
            _ => "https://github.com",
        };
        let cache_key = (
            self.mode.clone(),
            self.bypass.clone(),
            host.to_owned(),
        );
        static PROBE_CACHE: OnceLock<
            Mutex<std::collections::HashMap<(String, Option<String>, String), (Instant, bool)>>,
        > = OnceLock::new();
        let lock = PROBE_CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
        if let Ok(map) = lock.lock() {
            if let Some((at, down)) = map.get(&cache_key) {
                if at.elapsed() < Duration::from_secs(2) {
                    return *down;
                }
            }
        }
        let mut b = reqwest::blocking::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(3))
            .connect_timeout(Duration::from_secs(2))
            .redirect(reqwest::redirect::Policy::none());
        if self.mode == "direct" {
            b = b.no_proxy();
        } else if !self.mode.is_empty() {
            let Ok(p) = reqwest::Proxy::all(&self.mode) else {
                return false;
            };
            b = b.proxy(p.no_proxy(self.bypass.as_deref().and_then(reqwest::NoProxy::from_string)));
        }
        let Ok(client) = b.build() else {
            return false;
        };
        let down = client.head(probe_url).send().is_err();
        if let Ok(mut map) = lock.lock() {
            map.insert(cache_key, (Instant::now(), down));
        }
        down
    }

    // The probe is only for the HTTPS source used by the queued tool.
    fn bypasses(&self, tool: Tool) -> bool {
        let host = tool.version_host();
        self.bypass.as_deref().is_some_and(|list| {
            list.split(',').any(|entry| {
                let suffix = entry.trim().trim_start_matches('.').to_ascii_lowercase();
                suffix == "*" || host == suffix || host.ends_with(&format!(".{suffix}"))
            })
        })
    }

    pub fn client(&self) -> Result<reqwest::blocking::Client> {
        cached_client(&self.mode, self.bypass.as_deref())
    }

    pub fn download_client(&self, timeout_secs: u64) -> Result<reqwest::blocking::Client> {
        let policy = reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error("下载跳转次数过多");
            }
            let url = attempt.url();
            let loopback_http = url.scheme() == "http" && url.host_str() == Some("127.0.0.1");
            if url.scheme() != "https" && !loopback_http {
                return attempt.error("已拦截非 HTTPS 下载跳转");
            }
            attempt.follow()
        });
        let mut b = reqwest::blocking::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(timeout_secs))
            .connect_timeout(Duration::from_secs(10))
            .redirect(policy);
        if self.mode == "direct" {
            b = b.no_proxy();
        } else if !self.mode.is_empty() {
            b = b.proxy(
                reqwest::Proxy::all(&self.mode)
                    .map_err(|_| "无法使用代理")?
                    .no_proxy(self.bypass.as_deref().and_then(reqwest::NoProxy::from_string)),
            );
        }
        b.build().map_err(|_| "下载客户端初始化失败".into())
    }

    pub fn meter_upstream(&self) -> Option<(Option<(String, u16)>, Option<String>)> {
        // Skip loopback metering if bypass list contains CIDR ranges or host:port rules that
        // the lightweight domain-suffix matcher cannot faithfully preserve.
        if let Some(ref bp) = self.bypass {
            let has_complex = bp.split(',').any(|raw| {
                let item = raw.trim();
                if item.is_empty() {
                    return false;
                }
                if item.contains('/') {
                    return true;
                }
                // Bare host:port (excluding bare IPv6 literals which have >= 2 colons)
                item.matches(':').count() == 1 && !item.starts_with('[')
            });
            if has_complex {
                return None;
            }
        }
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

pub(crate) fn redact_proxy_endpoint(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed)
        .or_else(|_| reqwest::Url::parse(&format!("http://{trimmed}")))
        .ok()?;
    let host = parsed.host_str()?;
    let scheme = parsed.scheme();
    if !matches!(scheme, "http" | "https" | "socks5" | "socks5h" | "socks4") {
        return None;
    }
    match parsed.port_or_known_default() {
        Some(port) => Some(format!("{scheme}://{host}:{port}")),
        None => Some(format!("{scheme}://{host}")),
    }
}

fn process_env_proxy() -> Option<String> {
    [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ]
    .iter()
    .find_map(|k| env::var(k).ok().filter(|v| !v.trim().is_empty()))
    .and_then(|v| redact_proxy_endpoint(&v))
}

fn is_loopback_proxy_unreachable(endpoint: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(endpoint) else {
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
        Duration::from_millis(700),
    )
    .is_err()
}

#[cfg(test)]
pub(crate) fn diagnose_proxy_hint(
    input_mode: &str,
    env_proxy: Option<&str>,
    sys_proxy: Option<&str>,
    loopback_down: bool,
    core_ok: bool,
    extra_ok: bool,
) -> Option<String> {
    diagnose_proxy_hint_ext(
        input_mode,
        env_proxy,
        sys_proxy,
        None,
        loopback_down,
        core_ok,
        extra_ok,
    )
}

fn diagnose_proxy_hint_ext(
    input_mode: &str,
    env_proxy: Option<&str>,
    sys_proxy: Option<&str>,
    unsupported_sys_proxy: Option<&str>,
    loopback_down: bool,
    core_ok: bool,
    extra_ok: bool,
) -> Option<String> {
    if loopback_down {
        return Some("本机代理端口未在监听，请确认代理客户端已启动".into());
    }
    if input_mode == "direct" && !core_ok && sys_proxy.is_some() {
        return Some("当前已设为直连，但系统代理处于开启状态；可尝试切回「自动检测」".into());
    }
    if input_mode == "auto" {
        if let (Some(ep), Some(sp)) = (env_proxy, sys_proxy) {
            if ep != sp {
                return Some(
                    "进程环境变量正在覆盖系统代理；如非预期，请检查 HTTPS_PROXY 或改用「本地代理」"
                        .into(),
                );
            }
        }
        if env_proxy.is_none() && sys_proxy.is_none() {
            if let Some(reason) = unsupported_sys_proxy {
                if !core_ok {
                    return Some(reason.to_owned());
                }
            }
            if !core_ok {
                return Some(
                    "未检测到系统或进程代理；若使用代理，请开启系统代理、TUN 或手动填端口".into(),
                );
            }
        }
    }
    if core_ok && !extra_ok {
        return Some("核心源可达，部分扩展源受限；对应工具检查或中文摘要将自动回退原文".into());
    }
    if input_mode == "auto" && env_proxy.is_none() && sys_proxy.is_some() {
        return Some("Orbit 已自动接管系统代理；终端未设环境变量时可能与此结果不同".into());
    }
    None
}

pub fn diagnose(input: &str) -> Result<NetworkDiagnose> {
    // Force a fresh system proxy probe on explicit diagnostics so recent proxy toggles show up immediately.
    let fresh_sys = cached_system_proxy_inner(true);
    let net = Network::new(input)?;
    let client = net.client()?;
    let env_proxy = process_env_proxy();
    let system_proxy = fresh_sys
        .url
        .as_deref()
        .and_then(redact_proxy_endpoint);
    let route_endpoint = if input == "direct" {
        None
    } else if !net.mode.is_empty() {
        redact_proxy_endpoint(&net.mode)
    } else {
        env_proxy.clone()
    };
    let loopback_down = route_endpoint
        .as_deref()
        .is_some_and(is_loopback_proxy_unreachable);

    let started = Instant::now();
    let run_probe = |id: &'static str,
                     label: &'static str,
                     url: &'static str,
                     head: bool,
                     allow_redirect: bool,
                     allow_not_found: bool|
     -> NetworkProbe {
        let t0 = Instant::now();
        let req = if head {
            client.head(url)
        } else {
            client.get(url)
        };
        match req.send() {
            Ok(r) => {
                let code = r.status().as_u16();
                let ok = r.status().is_success()
                    || (allow_redirect && r.status().is_redirection())
                    || (allow_not_found && code == 404);
                NetworkProbe {
                    id,
                    label,
                    ok,
                    ms: Some(t0.elapsed().as_millis() as u64),
                    detail: if !ok {
                        Some(format!("HTTP {code}"))
                    } else if allow_not_found && code == 404 {
                        Some("域名可达".into())
                    } else {
                        None
                    },
                }
            }
            Err(e) => NetworkProbe {
                id,
                label,
                ok: false,
                ms: None,
                detail: Some(if e.is_timeout() {
                    "连接超时".into()
                } else {
                    "连接失败".into()
                }),
            },
        }
    };

    let probes = std::thread::scope(|s| {
        let npm = s.spawn(|| {
            run_probe(
                "npm",
                "npm 源",
                "https://registry.npmjs.org/-/ping",
                false,
                false,
                false,
            )
        });
        let gh = s.spawn(|| run_probe("github", "GitHub", "https://github.com", true, true, false));
        let claude = s.spawn(|| {
            run_probe(
                "claude",
                "Claude 源",
                "https://downloads.claude.ai/claude-code-releases/latest",
                true,
                false,
                false,
            )
        });
        let summaries = s.spawn(|| {
            run_probe(
                "summaries",
                "中文摘要源",
                "https://orbit-data.captainxq.me/",
                true,
                true,
                true,
            )
        });
        let fallback = |id: &'static str, label: &'static str| NetworkProbe {
            id,
            label,
            ok: false,
            ms: None,
            detail: Some("检查异常".into()),
        };
        vec![
            npm.join().unwrap_or_else(|_| fallback("npm", "npm 源")),
            gh.join().unwrap_or_else(|_| fallback("github", "GitHub")),
            claude
                .join()
                .unwrap_or_else(|_| fallback("claude", "Claude 源")),
            summaries
                .join()
                .unwrap_or_else(|_| fallback("summaries", "中文摘要源")),
        ]
    });

    let total_ms = started.elapsed().as_millis() as u64;
    let core_ok = probes
        .iter()
        .filter(|p| matches!(p.id, "npm" | "github"))
        .all(|p| p.ok);
    let extra_ok = probes
        .iter()
        .filter(|p| !matches!(p.id, "npm" | "github"))
        .all(|p| p.ok);
    let hint = diagnose_proxy_hint_ext(
        input,
        env_proxy.as_deref(),
        system_proxy.as_deref(),
        fresh_sys.unsupported.as_deref(),
        loopback_down,
        core_ok,
        extra_ok,
    );

    Ok(NetworkDiagnose {
        ok: core_ok,
        route: net.label,
        route_endpoint,
        env_proxy,
        system_proxy,
        hint,
        total_ms,
        probes,
    })
}

#[cfg(any(windows, test))]
fn parse_reg_value(output: &str, field: &str) -> Option<String> {
    let line = output
        .lines()
        .find(|l| l.trim_start().starts_with(field))?;
    let after_field = line.trim_start().strip_prefix(field)?.trim_start();
    // Skip REG_SZ / REG_DWORD token and keep the entire rest of the line (preserving spaces).
    let (_, value) = after_field.split_once(char::is_whitespace)?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

#[cfg(windows)]
fn probe_system_proxy() -> SystemProxyInfo {
    let empty = SystemProxyInfo {
        url: None,
        bypass: None,
        unsupported: None,
    };
    let Some(sys_root) = env::var_os("SystemRoot") else {
        return empty;
    };
    let reg = std::path::PathBuf::from(sys_root).join("System32/reg.exe");
    // Single reg query fetches ProxyEnable, ProxyServer, ProxyOverride, and AutoConfigURL together.
    let Ok(out) = crate::engine::probe(
        crate::engine::quiet(&reg).args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ]),
        3,
    ) else {
        return empty;
    };
    if !out.status.success() {
        return empty;
    }
    let enabled = parse_reg_value(&out.out, "ProxyEnable").as_deref() == Some("0x1");
    let raw_server = parse_reg_value(&out.out, "ProxyServer");
    let url = if enabled {
        raw_server.as_deref().and_then(parse_proxy_server)
    } else {
        None
    };
    let bypass = if url.is_some() {
        parse_reg_value(&out.out, "ProxyOverride")
    } else {
        None
    };
    let unsupported = if url.is_none() {
        if enabled
            && raw_server
                .as_deref()
                .is_some_and(|s| s.to_ascii_lowercase().contains("socks"))
        {
            Some("仅检测到纯 SOCKS 系统代理；建议在代理客户端开启混合 HTTP 端口、TUN 模式或手动填写 HTTP 端口".into())
        } else if parse_reg_value(&out.out, "AutoConfigURL").is_some() {
            Some("检测到系统 PAC 自动配置脚本；若连通受限，建议开启系统 HTTP 代理或手动填写本地端口".into())
        } else {
            None
        }
    } else {
        None
    };
    SystemProxyInfo {
        url,
        bypass,
        unsupported,
    }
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
    // Accept optional http:// prefix written by some Windows proxy tools, then validate strict host:port.
    let stripped = host
        .strip_prefix("http://")
        .or_else(|| host.strip_prefix("HTTP://"))
        .unwrap_or(host)
        .trim_end_matches('/');
    if stripped.is_empty() || stripped.contains([';', '=', '@', '/', '?', '#']) {
        return None;
    }
    let u = reqwest::Url::parse(&format!("http://{stripped}")).ok()?;
    if u.host_str().is_none() || u.port() == Some(0) {
        return None;
    }
    Some(u.to_string())
}

#[cfg(target_os = "macos")]
fn probe_system_proxy() -> SystemProxyInfo {
    let empty = SystemProxyInfo {
        url: None,
        bypass: None,
        unsupported: None,
    };
    let Ok(out) = crate::engine::probe(
        crate::engine::quiet(std::path::Path::new("/usr/sbin/scutil")).arg("--proxy"),
        3,
    ) else {
        return empty;
    };
    if !out.status.success() {
        return empty;
    }
    parse_macos_scutil_proxy(&out.out)
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_scutil_proxy(raw: &str) -> SystemProxyInfo {
    let mut http_en = false;
    let mut http_host = None;
    let mut http_port = None;
    let mut https_en = false;
    let mut https_host = None;
    let mut https_port = None;
    let mut socks_en = false;
    let mut pac_en = false;
    let mut in_exceptions = false;
    let mut exceptions: Vec<String> = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if in_exceptions {
            if trimmed == "}" {
                in_exceptions = false;
                continue;
            }
            if let Some((_, val)) = trimmed.split_once(':') {
                let v = val.trim();
                if !v.is_empty() {
                    exceptions.push(v.to_owned());
                }
            }
            continue;
        }
        let Some((k, v)) = trimmed.split_once(':') else {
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
            "SOCKSEnable" => socks_en = val == "1",
            "ProxyAutoConfigEnable" => pac_en = val == "1",
            "ExceptionsList" if val.contains('<') || val.contains('{') => in_exceptions = true,
            _ => {}
        }
    }
    let url = if https_en {
        https_host
            .zip(https_port)
            .and_then(|(h, p)| parse_proxy_server(&format!("{h}:{p}")))
            .or_else(|| {
                http_en
                    .then(|| http_host.zip(http_port))
                    .flatten()
                    .and_then(|(h, p)| parse_proxy_server(&format!("{h}:{p}")))
            })
    } else if http_en {
        http_host
            .zip(http_port)
            .and_then(|(h, p)| parse_proxy_server(&format!("{h}:{p}")))
    } else {
        None
    };
    let bypass = if url.is_some() && !exceptions.is_empty() {
        Some(exceptions.join(","))
    } else {
        None
    };
    let unsupported = if url.is_none() {
        if socks_en {
            Some("仅检测到纯 SOCKS 系统代理；建议在代理客户端开启混合 HTTP 端口、TUN 模式或手动填写 HTTP 端口".into())
        } else if pac_en {
            Some("检测到系统 PAC 自动配置脚本；若连通受限，建议开启系统 HTTP 代理或手动填写本地端口".into())
        } else {
            None
        }
    } else {
        None
    };
    SystemProxyInfo {
        url,
        bypass,
        unsupported,
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn probe_system_proxy() -> SystemProxyInfo {
    SystemProxyInfo {
        url: None,
        bypass: None,
        unsupported: None,
    }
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
    fn parses_windows_proxy_server_formats_and_reg_values() {
        assert_eq!(
            parse_proxy_server("127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        assert_eq!(
            parse_proxy_server("http://127.0.0.1:7897").as_deref(),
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

        let reg_out = "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http=127.0.0.1:7890; https=127.0.0.1:7897\r\n    ProxyOverride    REG_SZ    localhost;*.corp.local;<local>\r\n";
        assert_eq!(parse_reg_value(reg_out, "ProxyEnable").as_deref(), Some("0x1"));
        assert_eq!(
            parse_reg_value(reg_out, "ProxyServer").and_then(|v| parse_proxy_server(&v)).as_deref(),
            Some("http://127.0.0.1:7897/")
        );
        let merged = merge_bypass(None, parse_reg_value(reg_out, "ProxyOverride")).unwrap();
        assert!(merged.contains(".corp.local"));
        assert!(merged.contains("127.0.0.1"));
        assert_eq!(merge_bypass(Some("*".into()), None).as_deref(), Some("*"));
        assert_eq!(
            merge_bypass(Some("*, example.com".into()), None).as_deref(),
            Some("*,example.com")
        );
    }
    #[test]
    fn parses_macos_scutil_proxy_output_and_exceptions() {
        let both = "<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n    1 : 169.254/16\n  }\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7897\n  HTTPSProxy : 127.0.0.1\n}\n";
        let info = parse_macos_scutil_proxy(both);
        assert_eq!(info.url.as_deref(), Some("http://127.0.0.1:7897/"));
        assert_eq!(info.bypass.as_deref(), Some("*.local,169.254/16"));

        let http_only = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 0\n}\n";
        assert_eq!(
            parse_macos_scutil_proxy(http_only).url.as_deref(),
            Some("http://127.0.0.1:7890/")
        );
        let disabled = "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 7890\n}\n";
        assert!(parse_macos_scutil_proxy(disabled).url.is_none());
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
                        stream
                            .write_all(
                                b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                            )
                            .unwrap();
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

    #[test]
    fn redacts_proxy_credentials_and_paths() {
        assert_eq!(
            redact_proxy_endpoint("http://user:secret@127.0.0.1:7897/path?token=1#frag").as_deref(),
            Some("http://127.0.0.1:7897")
        );
        assert_eq!(
            redact_proxy_endpoint("socks5://alice:pw@127.0.0.1:10808").as_deref(),
            Some("socks5://127.0.0.1:10808")
        );
        assert_eq!(
            redact_proxy_endpoint("127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(redact_proxy_endpoint("file:///etc/passwd"), None);
        assert_eq!(redact_proxy_endpoint("   "), None);
    }

    #[test]
    fn produces_actionable_proxy_diagnostic_hints() {
        // Loopback proxy port down takes top priority
        let down = diagnose_proxy_hint(
            "http://127.0.0.1:7897",
            None,
            None,
            true,
            false,
            false,
        )
        .unwrap();
        assert!(down.contains("未在监听"));

        // Direct mode failing while system proxy is active
        let direct_warn = diagnose_proxy_hint(
            "direct",
            None,
            Some("http://127.0.0.1:7897"),
            false,
            false,
            false,
        )
        .unwrap();
        assert!(direct_warn.contains("自动检测"));

        // Env proxy overriding differing system proxy
        let override_warn = diagnose_proxy_hint(
            "auto",
            Some("http://127.0.0.1:10809"),
            Some("http://127.0.0.1:7897"),
            false,
            true,
            true,
        )
        .unwrap();
        assert!(override_warn.contains("环境变量正在覆盖系统代理"));

        // System proxy active without terminal env proxy
        let sys_takeover = diagnose_proxy_hint(
            "auto",
            None,
            Some("http://127.0.0.1:7897"),
            false,
            true,
            true,
        )
        .unwrap();
        assert!(sys_takeover.contains("接管系统代理"));

        // Core ok, extra limited (even under system proxy, must not be shadowed)
        let partial = diagnose_proxy_hint(
            "auto",
            None,
            Some("http://127.0.0.1:7897"),
            false,
            true,
            false,
        )
        .unwrap();
        assert!(partial.contains("回退原文"));

        // Localhost manual proxy normalizes cleanly to 127.0.0.1
        assert!(Network::new("http://localhost:7897").is_ok());

        // Complex bypass rules (CIDR / port) skip loopback meter to avoid misrouting
        let mut complex = Network::new("http://127.0.0.1:7897").unwrap();
        complex.bypass = Some("10.0.0.0/8,corp.local".into());
        assert!(complex.meter_upstream().is_none());

        // macOS SOCKS-only and PAC system proxies surface clear unsupported hints
        let socks_info = parse_macos_scutil_proxy("<dictionary> {\n  HTTPEnable : 0\n  SOCKSEnable : 1\n}\n");
        assert!(socks_info.url.is_none());
        assert!(socks_info.unsupported.as_deref().unwrap().contains("SOCKS"));
        let pac_info = parse_macos_scutil_proxy("<dictionary> {\n  HTTPEnable : 0\n  ProxyAutoConfigEnable : 1\n}\n");
        assert!(pac_info.unsupported.as_deref().unwrap().contains("PAC"));

        // Clean direct success needs no hint
        assert_eq!(
            diagnose_proxy_hint("direct", None, None, false, true, true),
            None
        );
    }
}
