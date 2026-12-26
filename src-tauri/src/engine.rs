pub use crate::catalog::Tool;
pub(crate) use crate::catalog::package_for;
pub use crate::process::{cancel_active, quiet, Task};
#[cfg(unix)]
pub(crate) use crate::process::probe_with_limit;
pub(crate) use crate::process::{
    emit_diag, probe, run_process, PROBE_OUTPUT_LIMIT, UPDATE_LIMIT,
};
#[cfg(test)]
use crate::process::{read_stream_tail, sanitize_diag};

use crate::network::Network;
use semver::Version;
use serde::{Deserialize, Serialize};
#[cfg(test)]
use std::{sync::mpsc, time::Instant};
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant as StdInstant},
};

pub type Result<T> = std::result::Result<T, String>;

use Tool::*;
#[derive(Deserialize)]
struct Package {
    name: String,
    version: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Release {
    pub version: String,
    pub checked: u64,
}
#[derive(Serialize, Debug)]
pub struct Local {
    pub version: String,
    pub path: String,
    pub channel: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EntryInfo {
    pub path: String,
    pub source: &'static str,
    pub source_label: &'static str,
    pub supported: bool,
    pub active: bool,
    pub path_first: bool,
    pub rank: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

pub(crate) fn stable(s: &str) -> Result<Version> {
    let v = Version::parse(s).map_err(|_| "无法识别版本号")?;
    if !v.pre.is_empty() || !v.build.is_empty() {
        return Err("非稳定版请沿原渠道管理".into());
    }
    Ok(v)
}
struct HttpError {
    retryable: bool,
    message: String,
}

fn read_bounded_bytes(mut r: impl Read, max_bytes: u64) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    r.by_ref()
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|_| "官方内容读取失败")?;
    if buf.len() as u64 > max_bytes {
        return Err("官方响应体积超出安全上限".into());
    }
    Ok(buf)
}

fn response(net: &Network, url: &str) -> Result<reqwest::blocking::Response> {
    match request(net, url) {
        Err(err) if err.retryable => {
            std::thread::sleep(Duration::from_millis(400));
            request(net, url).map_err(|e| e.message)
        }
        Err(err) => Err(err.message),
        Ok(res) => Ok(res),
    }
}

fn request(net: &Network, url: &str) -> std::result::Result<reqwest::blocking::Response, HttpError> {
    let client = net.client().map_err(|message| HttpError {
        retryable: false,
        message,
    })?;
    let r = client.get(url).send().map_err(|e| HttpError {
        retryable: true,
        message: if e.is_timeout() {
            "连接超时，请检查网络或代理".into()
        } else {
            "无法连接官方来源，请检查网络或代理".into()
        },
    })?;
    if !r.status().is_success() {
        let code = r.status().as_u16();
        if r.status().is_redirection() {
            return Err(HttpError {
                retryable: false,
                message: format!("官方来源发生地址跳转（HTTP {code}），已停止自动跟随"),
            });
        }
        if url.starts_with("https://api.github.com/")
            && matches!(code, 403 | 429)
            && r.headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|v| v == "0")
        {
            return Err(HttpError {
                retryable: false,
                message: "GitHub 请求次数已达上限，请稍后重试".into(),
            });
        }
        return Err(HttpError {
            retryable: code >= 500 || code == 429,
            message: format!("官方来源返回 HTTP {code}"),
        });
    }
    Ok(r)
}

pub(crate) fn get<T: serde::de::DeserializeOwned>(net: &Network, url: &str) -> Result<T> {
    let bytes = read_bounded_bytes(response(net, url)?, 2_000_000)?;
    serde_json::from_slice(&bytes).map_err(|_| "官方响应格式异常".into())
}
#[cfg(target_os = "macos")]
fn claude_channel_for_real(real: &Path) -> Option<&'static str> {
    let token = real.to_str()?.split("/Caskroom/").nth(1)?.split('/').next()?;
    match token {
        "claude-code@latest" => Some("latest"),
        "claude-code" => Some("stable"),
        _ => None,
    }
}
#[cfg(target_os = "macos")]
fn claude_homebrew_channel() -> Option<&'static str> {
    let (root, _) = scan_entries(Claude).ok()?;
    claude_channel_for_real(&root.join("claude").canonicalize().ok()?)
}
pub(crate) fn response_text(net: &Network, url: &str, max_bytes: u64) -> Result<String> {
    let buf = read_bounded_bytes(response(net, url)?, max_bytes)?;
    String::from_utf8(buf).map_err(|_| "官方内容编码异常".into())
}
fn claude_channel() -> Result<&'static str> {
    #[cfg(target_os = "macos")]
    if let Some(channel) = claude_homebrew_channel() {
        return Ok(channel);
    }
    let p = user_home()?.join(".claude/settings.json");
    if !p.exists() {
        return Ok("latest");
    }
    let data: serde_json::Value =
        serde_json::from_slice(&fs::read(p).map_err(|_| "无法读取 Claude 更新渠道")?)
            .map_err(|_| "Claude 设置格式异常")?;
    match data.get("autoUpdatesChannel").and_then(|v| v.as_str()) {
        Some("stable") => Ok("stable"),
        None | Some("latest") => Ok("latest"),
        _ => Err("未知 Claude 更新渠道".into()),
    }
}
fn parse_github_latest_location(loc: &str, repo: &str, prefix: &str) -> Result<String> {
    let trimmed = loc.trim();
    let abs = format!("https://github.com/{repo}/releases/tag/{prefix}");
    let rel = format!("/{repo}/releases/tag/{prefix}");
    let ver = trimmed
        .strip_prefix(&abs)
        .or_else(|| trimmed.strip_prefix(&rel))
        .ok_or("无法确认最新稳定版")?;
    Ok(stable(ver)?.to_string())
}
fn github_redirect_latest(tool: Tool, net: &Network) -> Result<String> {
    let (repo, prefix) = tool
        .spec()
        .github_release
        .ok_or("该工具未配置 GitHub 发布页")?;
    let url = format!("https://github.com/{repo}/releases/latest");
    let fetch = || -> std::result::Result<String, HttpError> {
        let client = net.client().map_err(|message| HttpError {
            retryable: false,
            message,
        })?;
        let r = client.head(&url).send().map_err(|e| HttpError {
            retryable: true,
            message: if e.is_timeout() {
                "连接超时，请检查网络或代理".into()
            } else {
                "无法连接官方来源，请检查网络或代理".into()
            },
        })?;
        if r.status().is_redirection() {
            let loc = r
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| HttpError {
                    retryable: false,
                    message: "官方发布页跳转缺少目标地址".into(),
                })?;
            return parse_github_latest_location(loc, repo, prefix).map_err(|message| HttpError {
                retryable: false,
                message,
            });
        }
        let code = r.status().as_u16();
        Err(HttpError {
            retryable: code >= 500 || code == 429,
            message: format!("官方来源返回 HTTP {code}"),
        })
    };
    match fetch() {
        Err(err) if err.retryable => {
            std::thread::sleep(Duration::from_millis(400));
            fetch().map_err(|e| e.message)
        }
        Err(err) => Err(err.message),
        Ok(ver) => Ok(ver),
    }
}
pub fn latest(tool: Tool, net: &Network) -> Result<Release> {
    let version = if let Some((name, _)) = tool.package() {
        let p: Package = get(
            net,
            &format!(
                "https://registry.npmjs.org/{}/latest",
                name.replace('/', "%2f")
            ),
        )?;
        if p.name != name {
            return Err("软件包名称不匹配".into());
        }
        p.version
    } else {
        match tool {
            Codex | Hermes => github_redirect_latest(tool, net)?,
            Claude => {
                let mut s = String::new();
                response(
                    net,
                    &format!(
                        "https://downloads.claude.ai/claude-code-releases/{}",
                        claude_channel()?
                    ),
                )?
                .read_to_string(&mut s)
                .map_err(|_| "渠道版本无法读取")?;
                s.trim().to_owned()
            }
            Agy => {
                #[derive(Deserialize)]
                struct Manifest {
                    version: String,
                }
                let url = agy_manifest_for(env::consts::OS, env::consts::ARCH)?;
                let m: Manifest = get(net, url)?;
                m.version
            }
            _ => return Err("暂未配置该工具的官方版本源".into()),
        }
    };
    if stable(&version)?.major != 2 && tool == Opencode {
        return Err("OpenCode 发布线变化，请查阅官方说明".into());
    }
    Ok(Release {
        version,
        checked: std::time::UNIX_EPOCH
            .elapsed()
            .map_err(|_| "系统时间异常")?
            .as_secs(),
    })
}
fn agy_manifest_for(os: &str, arch: &str) -> Result<&'static str> {
    match (os, arch) {
        ("windows", "x86_64") => Ok(
            "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json",
        ),
        ("macos", "aarch64") => Ok(
            "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json",
        ),
        ("macos", "x86_64") => Ok(
            "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_amd64.json",
        ),
        _ => Err("当前平台暂无 Antigravity 官方清单".into()),
    }
}

#[cfg(windows)]
pub(crate) fn home(key: &str) -> Result<PathBuf> {
    env::var_os(key)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("无法定位用户目录".into())
}

pub(crate) fn user_home() -> Result<PathBuf> {
    #[cfg(windows)]
    let primary = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"));
    #[cfg(not(windows))]
    let primary = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"));
    primary
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("无法定位用户目录".into())
}

pub(crate) fn user_home_str() -> Option<String> {
    user_home().ok().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(any(windows, test))]
fn is_blocked_windows_npm_dir(dir: &Path) -> bool {
    let cand = normalize_win_path(dir);
    let blocked_roots = [
        env::var_os("SystemRoot").map(PathBuf::from),
        env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("WindowsApps")),
        env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Microsoft/WindowsApps")),
    ];
    blocked_roots.into_iter().flatten().any(|root| {
        let base = normalize_win_path(&root);
        cand == base || cand.starts_with(&format!("{base}\\"))
    })
}

/// Detect whether `dir` is a legitimate Windows npm global prefix containing `tool`
/// (supports standard `%APPDATA%\npm`, `nvm-windows`, `fnm`, and custom `npm config set prefix`).
#[cfg(any(windows, test))]
pub(crate) fn windows_npm_prefix_for(dir: &Path, tool: Tool) -> Option<PathBuf> {
    let (pkg, bin) = tool.any_npm()?;
    if !dir.is_absolute() || !dir.is_dir() || is_blocked_windows_npm_dir(dir) {
        return None;
    }
    let dir_canon = dir.canonicalize().ok()?;
    let rel_pkg = Path::new("node_modules").join(pkg);
    let pkg_json = dir.join(&rel_pkg).join("package.json");
    let bin_file = dir.join(&rel_pkg).join(bin);
    if !pkg_json.is_file() || !bin_file.is_file() {
        return None;
    }
    let pkg_canon = pkg_json.canonicalize().ok()?;
    let bin_canon = bin_file.canonicalize().ok()?;
    if pkg_canon.starts_with(&dir_canon) && bin_canon.starts_with(&dir_canon) {
        Some(dir.to_path_buf())
    } else {
        None
    }
}

/// Choose the preferred user-writable Windows npm global prefix for one-click installs.
#[cfg(windows)]
pub(crate) fn windows_default_npm_prefix() -> Result<PathBuf> {
    let appdata_npm = home("APPDATA")?.join("npm");
    if let Some(raw) = env::var_os("npm_config_prefix").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_absolute() && !is_blocked_windows_npm_dir(&p) {
            return Ok(p);
        }
    }
    let pf_roots: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "SystemRoot"]
        .into_iter()
        .filter_map(|k| env::var_os(k))
        .map(|v| normalize_win_path(&PathBuf::from(v)))
        .collect();
    let is_system_owned = |p: &Path| {
        let target = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
        let norm = normalize_win_path(&target);
        pf_roots
            .iter()
            .any(|b| norm == *b || norm.starts_with(&format!("{b}\\")))
    };
    let appdata_norm = normalize_win_path(&appdata_npm);
    let path_dirs: Vec<PathBuf> = env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect();
    // If standard %APPDATA%\npm is already on PATH, prefer it to match npm's own default.
    if path_dirs.iter().any(|d| normalize_win_path(d) == appdata_norm) {
        return Ok(appdata_npm);
    }
    // Otherwise, if user uses nvm-windows / fnm / custom user-writable Node dir on PATH, target it
    // so newly installed CLIs are immediately callable in their terminal.
    for d in &path_dirs {
        if d.is_absolute()
            && d.join("node.exe").is_file()
            && d.join("node_modules/npm/bin/npm-cli.js").is_file()
            && !is_blocked_windows_npm_dir(d)
            && !is_system_owned(d)
        {
            return Ok(d.clone());
        }
    }
    Ok(appdata_npm)
}

fn clean_display_path(p: &Path) -> String {
    let raw = p.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{}", rest.replace('/', r"\"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return rest.replace('/', r"\");
        }
        return raw.replace('/', r"\");
    }
    #[cfg(not(windows))]
    {
        raw.into_owned()
    }
}

fn classify_unmanaged_source(candidate: &Path, real: Option<&Path>) -> (&'static str, &'static str) {
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
        s.strip_prefix("//?/").unwrap_or(&s).to_owned()
    };
    let cand_s = norm(candidate);
    let real_s = real.map(norm).unwrap_or_default();
    let has = |needle: &str| cand_s.contains(needle) || real_s.contains(needle);

    if has("/scoop/shims/") || has("/scoop/apps/") {
        ("scoop", "Scoop")
    } else if has("/.volta/") {
        ("volta", "Volta")
    } else if has("/pnpm/") || has("/.local/share/pnpm/") {
        ("pnpm", "pnpm")
    } else if has("/.bun/") {
        ("bun", "Bun")
    } else if has("/.cargo/bin/") {
        ("cargo", "Cargo")
    } else if has("/microsoft/winget/") {
        ("winget", "WinGet")
    } else if has("/homebrew/") || has("/cellar/") || has("/caskroom/") {
        ("homebrew", "Homebrew")
    } else if has("/pipx/") || has("/uv/tools/") || has("/.local/share/uv/") || has("/site-packages/") || has("/python") {
        ("python", "Python / uv")
    } else if has("/nvm/") || has("/fnm/") || has("/node_modules/") || has("/appdata/roaming/npm/") {
        ("npm", "其他 npm 目录")
    } else {
        ("other", "其他目录")
    }
}

fn read_npm_pkg_version(root: &Path, tool: Tool, unix_layout: bool) -> Option<String> {
    let (pkg, _) = tool.any_npm()?;
    let rel = if unix_layout {
        Path::new("lib/node_modules").join(pkg).join("package.json")
    } else {
        Path::new("node_modules").join(pkg).join("package.json")
    };
    let raw = fs::read(root.join(rel)).ok()?;
    let parsed: Package = serde_json::from_slice(&raw).ok()?;
    if parsed.name != pkg {
        return None;
    }
    stable(&parsed.version).ok().map(|v| v.to_string())
}

fn resolved_target_if_distinct(candidate: &Path) -> Option<String> {
    let real = candidate.canonicalize().ok()?;
    let cand_disp = clean_display_path(candidate);
    let real_disp = clean_display_path(&real);
    #[cfg(windows)]
    let same = cand_disp.eq_ignore_ascii_case(&real_disp);
    #[cfg(not(windows))]
    let same = cand_disp == real_disp;
    if same {
        None
    } else {
        Some(real_disp)
    }
}

#[cfg(any(windows, target_os = "macos"))]
struct DiscoveredEntries {
    chosen_root: Option<PathBuf>,
    entries: Vec<EntryInfo>,
    conflicts: Vec<PathBuf>,
}

pub(crate) fn verify_expected_identity(
    current: &Local,
    expected_path: Option<&str>,
    expected_channel: Option<&str>,
    expected_version: Option<&str>,
) -> Result<()> {
    if let Some(ver) = expected_version.filter(|s| !s.trim().is_empty()) {
        if current.version != ver {
            return Err("安装版本已变化，请重新检查后再操作".into());
        }
    }
    if let Some(ch) = expected_channel.filter(|s| !s.trim().is_empty()) {
        if current.channel != ch {
            return Err("安装渠道已变化，请重新检查后再操作".into());
        }
    }
    if let Some(exp) = expected_path.filter(|s| !s.trim().is_empty()) {
        let cur_path = Path::new(&current.path);
        let exp_path = Path::new(exp);
        #[cfg(windows)]
        let same = {
            let c_norm = normalize_win_path(cur_path);
            let e_norm = normalize_win_path(exp_path);
            c_norm == e_norm
                || cur_path
                    .canonicalize()
                    .ok()
                    .zip(exp_path.canonicalize().ok())
                    .is_some_and(|(a, b)| normalize_win_path(&a) == normalize_win_path(&b))
        };
        #[cfg(not(windows))]
        let same = {
            cur_path == exp_path
                || cur_path
                    .canonicalize()
                    .ok()
                    .zip(exp_path.canonicalize().ok())
                    .is_some_and(|(a, b)| a == b)
        };
        if !same {
            return Err("安装位置已变化，请重新检查后再操作".into());
        }
    }
    Ok(())
}

static SESSION_INSTALLED_ROOTS: OnceLock<Mutex<Vec<PathBuf>>> = OnceLock::new();

pub(crate) fn remember_installed_root(root: &Path) {
    if !root.is_absolute() {
        return;
    }
    let lock = SESSION_INSTALLED_ROOTS.get_or_init(|| Mutex::new(Vec::new()));
    if let Ok(mut list) = lock.lock() {
        if !list.iter().any(|p| p == root) {
            list.push(root.to_path_buf());
        }
    }
}

#[cfg(windows)]
fn windows_path_entries_cached() -> Vec<(PathBuf, Option<PathBuf>, String)> {
    struct PathCache {
        raw: std::ffi::OsString,
        at: StdInstant,
        entries: Vec<(PathBuf, Option<PathBuf>, String)>,
    }
    static CACHE: OnceLock<Mutex<Option<PathCache>>> = OnceLock::new();
    let raw = env::var_os("PATH").unwrap_or_default();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(cached) = guard.as_ref() {
        if cached.raw == raw && cached.at.elapsed() < Duration::from_secs(2) {
            return cached.entries.clone();
        }
    }
    let entries: Vec<(PathBuf, Option<PathBuf>, String)> = env::split_paths(&raw)
        .map(|d| {
            let canon = d.canonicalize().ok();
            let key = normalize_win_path(canon.as_deref().unwrap_or(&d));
            (d, canon, key)
        })
        .collect();
    *guard = Some(PathCache {
        raw,
        at: StdInstant::now(),
        entries: entries.clone(),
    });
    entries
}

#[cfg(windows)]
fn discover_entries(t: Tool) -> Result<DiscoveredEntries> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("当前仅验证 Windows x64".into());
    }
    let native_root = match t {
        Codex => Some(home("LOCALAPPDATA")?.join("Programs/OpenAI/Codex/bin")),
        Agy => Some(home("LOCALAPPDATA")?.join("agy/bin")),
        Hermes => Some(home("LOCALAPPDATA")?.join("hermes/bin")),
        Claude | Qwen | Minimax => Some(home("USERPROFILE")?.join(".local/bin")),
        Kimi => Some(home("USERPROFILE")?.join(".kimi-code/bin")),
        Qoder => Some(home("USERPROFILE")?.join(".qoder/bin")),
        _ => None,
    };
    let npm_root = if t.any_npm().is_some() {
        Some(home("APPDATA")?.join("npm"))
    } else {
        None
    };
    let local_app = home("LOCALAPPDATA")?;
    let local_canon = local_app.canonicalize().unwrap_or_else(|_| local_app.clone());
    let native_canon = native_root.as_ref().and_then(|p| p.canonicalize().ok());
    let npm_canon = npm_root.as_ref().and_then(|p| p.canonicalize().ok());
    let mut chosen_root: Option<PathBuf> = None;
    let mut chosen_canon: Option<PathBuf> = None;
    let mut conflicts: Vec<PathBuf> = Vec::new();
    let mut entries: Vec<EntryInfo> = Vec::new();
    let mut seen_entry_dirs: Vec<String> = Vec::new();
    let names = t.entry_names();
    let windows_apps = env::var_os("ProgramFiles")
        .map(|p| normalize_win_path(&PathBuf::from(p).join("WindowsApps")))
        .unwrap_or_else(|| r"c:\program files\windowsapps".to_owned());

    // Start with the current process PATH snapshot (shared across concurrent scans),
    // then append known official drop directories scoped strictly to the current process env
    // so first-time installs (npm / WinGet / native) are never lost on refresh before restart.
    let mut search_dirs = windows_path_entries_cached();
    let mut seen_search: Vec<String> = search_dirs.iter().map(|(_, _, k)| k.clone()).collect();
    let mut append_dir = |dir: PathBuf| {
        if !dir.is_absolute() || !dir.is_dir() {
            return;
        }
        let canon = dir.canonicalize().ok();
        let key = normalize_win_path(canon.as_deref().unwrap_or(&dir));
        if !seen_search.contains(&key) {
            seen_search.push(key.clone());
            search_dirs.push((dir, canon, key));
        }
    };
    if let Some(ref p) = npm_root {
        append_dir(p.clone());
    }
    if let Some(raw_prefix) = env::var_os("npm_config_prefix").filter(|v| !v.is_empty()) {
        append_dir(PathBuf::from(raw_prefix));
    }
    if let Some(ref p) = native_root {
        append_dir(p.clone());
    }
    if t.spec().winget_id.is_some() {
        append_dir(local_app.join("Microsoft/WinGet/Links"));
        if let Some(wg) = windows_find_winget_root(t) {
            append_dir(wg);
        }
    }
    if let Some(lock) = SESSION_INSTALLED_ROOTS.get() {
        if let Ok(list) = lock.lock() {
            for r in list.iter() {
                append_dir(r.clone());
            }
        }
    }

    for (d, d_canon, d_key) in search_dirs {
        if t == Codex
            && normalize_win_path(&d).starts_with(&windows_apps)
            && d.to_string_lossy().contains("OpenAI.Codex_")
        {
            continue;
        }
        for n in names {
            for ext in ["exe", "cmd", "ps1", "bat", "com"] {
                let candidate = d.join(format!("{n}.{ext}"));
                if !candidate.is_file() {
                    continue;
                }
                let mut matched_root: Option<PathBuf> = None;
                let mut matched_canon: Option<PathBuf> = None;
                let mut matched_kind: Option<(&'static str, &'static str)> = None;
                if t.any_npm().is_some() && matches!(ext, "cmd" | "ps1") {
                    if d_canon.is_some() && d_canon == npm_canon {
                        matched_root = npm_root.clone();
                        matched_kind = Some(("npm", "npm · 用户级"));
                    } else if let Some(custom_npm) = windows_npm_prefix_for(&d, t) {
                        matched_root = Some(custom_npm);
                        matched_kind = Some(("npm", "npm · 用户级"));
                    }
                }
                if matched_root.is_none()
                    && ext == "exe"
                    && t.spec().winget_id.is_some_and(|wid| {
                        d_canon
                            .as_deref()
                            .is_some_and(|dc| windows_winget_dir_allowed(&local_canon, dc, wid))
                    })
                    && matches!(windows_winget_entry(t, &d), Ok(Some(_)))
                {
                    matched_root = Some(d.clone());
                    matched_canon = candidate
                        .canonicalize()
                        .ok()
                        .and_then(|real| real.parent().map(Path::to_path_buf));
                    matched_kind = Some(("winget", "WinGet"));
                }
                if matched_root.is_none()
                    && native_root.is_some()
                    && ext == "exe"
                    && d_canon.is_some()
                    && d_canon == native_canon
                {
                    matched_root = native_root.clone();
                    matched_kind = Some(("native", "原生目录"));
                }
                if let Some(root) = matched_root {
                    let canon = matched_canon
                        .or_else(|| root.canonicalize().ok())
                        .unwrap_or_else(|| root.clone());
                    let canon_key = normalize_win_path(&canon);
                    let is_active = if chosen_root.is_none() {
                        chosen_root = Some(root.clone());
                        chosen_canon = Some(canon);
                        true
                    } else if chosen_canon.as_ref() != Some(&canon) {
                        if !conflicts.contains(&candidate) {
                            conflicts.push(candidate.clone());
                        }
                        false
                    } else {
                        continue;
                    };
                    if !seen_entry_dirs.contains(&canon_key) {
                        seen_entry_dirs.push(canon_key);
                        let (source, source_label) = matched_kind.unwrap_or(("other", "其他目录"));
                        let version = if source == "npm" {
                            read_npm_pkg_version(&root, t, false)
                        } else {
                            None
                        };
                        let rank = entries.len() + 1;
                        entries.push(EntryInfo {
                            path: clean_display_path(&candidate),
                            source,
                            source_label,
                            supported: true,
                            active: is_active,
                            path_first: rank == 1,
                            rank,
                            version,
                            target: resolved_target_if_distinct(&candidate),
                        });
                    }
                } else {
                    if !conflicts.contains(&candidate) {
                        conflicts.push(candidate.clone());
                    }
                    if !seen_entry_dirs.contains(&d_key) {
                        seen_entry_dirs.push(d_key.clone());
                        let real = candidate.canonicalize().ok();
                        let (source, source_label) =
                            classify_unmanaged_source(&candidate, real.as_deref());
                        let version = read_npm_pkg_version(&d, t, false);
                        let rank = entries.len() + 1;
                        entries.push(EntryInfo {
                            path: clean_display_path(&candidate),
                            source,
                            source_label,
                            supported: false,
                            active: false,
                            path_first: rank == 1,
                            rank,
                            version,
                            target: resolved_target_if_distinct(&candidate),
                        });
                    }
                }
            }
        }
    }
    Ok(DiscoveredEntries {
        chosen_root,
        entries,
        conflicts,
    })
}

#[cfg(windows)]
pub(crate) fn scan_entries(t: Tool) -> Result<(PathBuf, Vec<PathBuf>)> {
    let found = discover_entries(t)?;
    let Some(root) = found.chosen_root else {
        if let Some(first) = found.conflicts.first() {
            return Err(format!(
                "未在支持目录找到安装，另检测到其他入口：{}",
                first.display()
            ));
        }
        return Err("未检测到支持的安装".into());
    };
    Ok((root, found.conflicts))
}

#[cfg(target_os = "macos")]
fn macos_search_dirs() -> Vec<PathBuf> {
    struct MacSearchCache {
        path_env: std::ffi::OsString,
        home_env: std::ffi::OsString,
        at: StdInstant,
        dirs: Vec<PathBuf>,
    }
    static CACHE: OnceLock<Mutex<Option<MacSearchCache>>> = OnceLock::new();
    let path_env = env::var_os("PATH").unwrap_or_default();
    let home_env = env::var_os("HOME").unwrap_or_default();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(cached) = guard.as_ref() {
        if cached.path_env == path_env
            && cached.home_env == home_env
            && cached.at.elapsed() < Duration::from_secs(2)
        {
            return cached.dirs.clone();
        }
    }

    let mut dirs = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if p.is_absolute() && !dirs.iter().any(|existing: &PathBuf| existing == &p) {
            dirs.push(p);
        }
    };
    for d in env::split_paths(&path_env) {
        push_unique(d);
    }
    if let Ok(h) = user_home() {
        push_unique(h.join(".local/bin"));
        push_unique(h.join(".opencode/bin"));
        push_unique(h.join(".kimi-code/bin"));
        push_unique(h.join(".hermes/bin"));
        push_unique(h.join(".qoder/bin"));
        push_unique(h.join(".antigravity/antigravity/bin"));
        push_unique(h.join(".npm-global/bin"));
        push_unique(h.join(".volta/bin"));
        push_unique(h.join(".local/share/fnm/aliases/default/bin"));
        let nvm_versions = h.join(".nvm/versions/node");
        if let Ok(entries) = fs::read_dir(&nvm_versions) {
            let mut bins: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            bins.sort();
            bins.reverse();
            for b in bins {
                push_unique(b);
            }
        }
    }
    if let Some(lock) = SESSION_INSTALLED_ROOTS.get() {
        if let Ok(list) = lock.lock() {
            for r in list.iter() {
                push_unique(r.clone());
                push_unique(r.join("bin"));
            }
        }
    }
    push_unique(PathBuf::from("/opt/homebrew/bin"));
    push_unique(PathBuf::from("/usr/local/bin"));
    push_unique(PathBuf::from("/usr/bin"));
    push_unique(PathBuf::from("/bin"));

    *guard = Some(MacSearchCache {
        path_env,
        home_env,
        at: StdInstant::now(),
        dirs: dirs.clone(),
    });
    dirs
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_path_env() -> std::ffi::OsString {
    env::join_paths(macos_search_dirs()).unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

#[cfg(target_os = "macos")]
fn is_executable_file(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(p)
        .map(|m| m.is_file() && (m.permissions().mode() & 0o111 != 0))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn macos_npm_prefix_for(candidate: &Path, pkg: &str, bin: &str) -> Option<PathBuf> {
    let dir = candidate.parent()?;
    if dir.file_name().and_then(|n| n.to_str()) != Some("bin") {
        return None;
    }
    let prefix = dir.parent()?;
    let target = prefix.join("lib/node_modules").join(pkg).join(bin);
    if !target.is_file() {
        return None;
    }
    if candidate.canonicalize().ok()? == target.canonicalize().ok()? {
        Some(prefix.to_path_buf())
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn macos_supported_native_dirs(t: Tool) -> Result<Vec<PathBuf>> {
    let h = user_home()?;
    Ok(match t {
        Claude => vec![
            h.join(".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
        Agy => vec![
            h.join(".local/bin"),
            h.join(".antigravity/antigravity/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
        Codex | Copilot => vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            h.join(".local/bin"),
        ],
        Opencode => vec![
            h.join(".opencode/bin"),
            h.join(".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
        Kimi => vec![
            h.join(".kimi-code/bin"),
            h.join(".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
        Qoder => vec![
            h.join(".qoder/bin"),
            h.join(".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
        Hermes => vec![
            h.join(".local/bin"),
            h.join(".hermes/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
        Pi | Gemini | Qwen | Minimax | Openclaw => vec![
            h.join(".local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ],
    })
}

#[cfg(target_os = "macos")]
fn discover_entries(t: Tool) -> Result<DiscoveredEntries> {
    let names = t.entry_names();
    let supported_native = macos_supported_native_dirs(t)?
        .into_iter()
        .filter_map(|p| p.canonicalize().ok().or(Some(p)))
        .collect::<Vec<_>>();

    let mut chosen_root: Option<PathBuf> = None;
    let mut chosen_canon: Option<PathBuf> = None;
    let mut conflicts: Vec<PathBuf> = Vec::new();
    let mut entries: Vec<EntryInfo> = Vec::new();
    let mut seen_entry_dirs: Vec<PathBuf> = Vec::new();

    for d in macos_search_dirs() {
        for n in names {
            let candidate = d.join(n);
            if !is_executable_file(&candidate) {
                continue;
            }
            let npm_spec = t.any_npm();
            if let Some((pkg, bin)) = npm_spec {
                if let Some(prefix) = macos_npm_prefix_for(&candidate, pkg, bin) {
                    let prefix_canon = prefix.canonicalize().ok().unwrap_or_else(|| prefix.clone());
                    let is_active = if chosen_root.is_none() {
                        chosen_root = Some(prefix.clone());
                        chosen_canon = Some(prefix_canon.clone());
                        true
                    } else if chosen_canon.as_ref() != Some(&prefix_canon) {
                        if !conflicts.contains(&candidate) {
                            conflicts.push(candidate.clone());
                        }
                        false
                    } else {
                        continue;
                    };
                    if !seen_entry_dirs.contains(&prefix_canon) {
                        seen_entry_dirs.push(prefix_canon);
                        let rank = entries.len() + 1;
                        entries.push(EntryInfo {
                            path: clean_display_path(&candidate),
                            source: "npm",
                            source_label: "npm · 用户级",
                            supported: true,
                            active: is_active,
                            path_first: rank == 1,
                            rank,
                            version: read_npm_pkg_version(&prefix, t, true),
                            target: resolved_target_if_distinct(&candidate),
                        });
                    }
                    continue;
                }
            }
            // 不匹配 npm 前缀布局时按原生入口判断（脚本安装、Homebrew、独立二进制）。
            // 使用真实目标文件（canonicalize）判重，避免多个符号链接指向同一安装时被误判为冲突；
            // 同时先检查真实目标是否归属非标包管理器（uv / pipx / pnpm / bun / volta），避免误认成原生直装。
            let d_canon = d.canonicalize().ok().unwrap_or_else(|| d.clone());
            let real = candidate.canonicalize().ok();
            let target_key = real.clone().unwrap_or_else(|| candidate.clone());
            let (unmanaged_src, unmanaged_label) =
                classify_unmanaged_source(&candidate, real.as_deref());
            let real_is_unmanaged_pm = !matches!(unmanaged_src, "other" | "homebrew" | "winget");
            let is_supported =
                supported_native.iter().any(|s| s == &d_canon) && !real_is_unmanaged_pm;
            let (source, source_label) = if is_supported {
                match real.as_deref() {
                    Some(p) if macos_homebrew_managed(p) => ("homebrew", "Homebrew"),
                    _ => ("native", "原生目录"),
                }
            } else {
                (unmanaged_src, unmanaged_label)
            };
            let is_active = if is_supported && chosen_root.is_none() {
                chosen_root = Some(d.clone());
                chosen_canon = Some(target_key.clone());
                true
            } else if chosen_canon.as_ref() != Some(&target_key) {
                if !conflicts.contains(&candidate) {
                    conflicts.push(candidate.clone());
                }
                false
            } else {
                continue;
            };
            if !seen_entry_dirs.contains(&target_key) {
                seen_entry_dirs.push(target_key);
                let version = d
                    .parent()
                    .and_then(|parent| read_npm_pkg_version(parent, t, true));
                let rank = entries.len() + 1;
                entries.push(EntryInfo {
                    path: clean_display_path(&candidate),
                    source,
                    source_label,
                    supported: is_supported,
                    active: is_active,
                    path_first: rank == 1,
                    rank,
                    version,
                    target: resolved_target_if_distinct(&candidate),
                });
            }
        }
    }

    Ok(DiscoveredEntries {
        chosen_root,
        entries,
        conflicts,
    })
}

#[cfg(target_os = "macos")]
pub(crate) fn scan_entries(t: Tool) -> Result<(PathBuf, Vec<PathBuf>)> {
    let found = discover_entries(t)?;
    let Some(root) = found.chosen_root else {
        if let Some(first) = found.conflicts.first() {
            return Err(format!(
                "未在支持目录找到安装，另检测到其他入口：{}",
                first.display()
            ));
        }
        return Err("未检测到支持的安装".into());
    };
    Ok((root, found.conflicts))
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn scan_entries(_: Tool) -> Result<(PathBuf, Vec<PathBuf>)> {
    Err("当前仅支持 Windows x64 与 macOS".into())
}

pub fn inspect_entries(tool: Tool) -> Result<Vec<EntryInfo>> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        Ok(discover_entries(tool)?.entries)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = tool;
        Err("当前仅支持 Windows x64 与 macOS".into())
    }
}

pub fn allowed_reveal_paths(tool: Tool) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(located) = locate(tool) {
        paths.push(PathBuf::from(located.path));
    }
    #[cfg(any(windows, target_os = "macos"))]
    if let Ok(found) = discover_entries(tool) {
        for e in found.entries {
            paths.push(PathBuf::from(e.path));
        }
        for c in found.conflicts {
            paths.push(c);
        }
    }
    paths
}

pub fn is_allowed_reveal_target(requested: &str, allowed: &[PathBuf]) -> bool {
    let req_path = PathBuf::from(requested);
    #[cfg(windows)]
    {
        let req_norm = normalize_win_path(&req_path);
        let req_canon = req_path.canonicalize().ok().map(|p| normalize_win_path(&p));
        allowed.iter().any(|a| {
            let a_norm = normalize_win_path(a);
            if a_norm == req_norm {
                return true;
            }
            if let Some(ref rc) = req_canon {
                if a_norm == *rc {
                    return true;
                }
                if let Ok(ac) = a.canonicalize() {
                    if normalize_win_path(&ac) == *rc {
                        return true;
                    }
                }
            }
            false
        })
    }
    #[cfg(not(windows))]
    {
        let req_canon = req_path.canonicalize().ok();
        allowed.iter().any(|a| {
            a == &req_path
                || req_canon
                    .as_ref()
                    .zip(a.canonicalize().ok())
                    .is_some_and(|(rc, ac)| *rc == ac)
        })
    }
}
pub fn prefix(t: Tool) -> Result<PathBuf> {
    let (root, conflicts) = scan_entries(t)?;
    if !conflicts.is_empty() {
        return Err("发现其他安装入口，已暂停自动更新".into());
    }
    Ok(root)
}
pub fn locate(tool: Tool) -> Result<Local> {
    let (root, conflicts) = scan_entries(tool)?;
    let mut info = inspect(tool, &root)?;
    if !conflicts.is_empty() {
        info.conflict = Some(
            conflicts
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("\n"),
        );
    }
    Ok(info)
}
#[cfg(windows)]
fn check_path(root: &Path, rel: &str) -> Result<PathBuf> {
    let p = root.join(rel);
    if !root.is_absolute()
        || !p.is_file()
        || p.canonicalize().map_err(|_| "无法定位文件")?
            != root.canonicalize().map_err(|_| "目录不可用")?.join(rel)
    {
        return Err("安装文件缺失或路径已重定向，已停止操作".into());
    }
    Ok(p)
}

#[cfg(windows)]
fn strip_win_verbatim(p: PathBuf) -> PathBuf {
    let raw = p.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p
}

#[cfg(windows)]
fn windows_resolve_node_and_npm(root: &Path) -> Result<(PathBuf, PathBuf)> {
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    let mut push_dir = |p: PathBuf| {
        if p.is_absolute() && !candidate_dirs.contains(&p) {
            candidate_dirs.push(p);
        }
    };
    // 1. Prefer Node on user's PATH first so Orbit matches the user's terminal runtime.
    if let Some(raw_path) = env::var_os("PATH") {
        for d in env::split_paths(&raw_path) {
            if d.join("node.exe").is_file() {
                push_dir(d);
            }
        }
    }
    // 2. Sibling/parent of npm prefix (e.g. nvm/fnm/volta/custom prefix).
    if let Some(parent) = root.parent() {
        push_dir(parent.to_path_buf());
    }
    push_dir(root.to_path_buf());
    // 3. Standard %ProgramFiles%\nodejs fallback.
    if let Ok(pf) = home("ProgramFiles") {
        push_dir(pf.join("nodejs"));
    }

    for dir in candidate_dirs {
        let node = dir.join("node.exe");
        if !node.is_file() {
            continue;
        }
        let Ok(node_canon) = node.canonicalize() else {
            continue;
        };
        let node_clean = strip_win_verbatim(node_canon);
        let mut search_bases = vec![dir.clone()];
        if let Some(real_dir) = node_clean.parent() {
            if !search_bases.contains(&real_dir.to_path_buf()) {
                search_bases.push(real_dir.to_path_buf());
            }
        }
        for base in search_bases {
            let js = base.join("node_modules/npm/bin/npm-cli.js");
            if js.is_file() {
                if let Ok(js_canon) = js.canonicalize() {
                    return Ok((node_clean, strip_win_verbatim(js_canon)));
                }
            }
        }
    }
    Err("未找到可用的 Node.js 与 npm 运行环境".into())
}

#[cfg(windows)]
fn windows_node_exe(root: &Path) -> Result<PathBuf> {
    if let Ok((node, _)) = windows_resolve_node_and_npm(root) {
        return Ok(node);
    }
    // Fallback: any node.exe on PATH or ProgramFiles even if npm-cli.js is elsewhere
    if let Some(raw_path) = env::var_os("PATH") {
        for d in env::split_paths(&raw_path) {
            let node = d.join("node.exe");
            if node.is_file() {
                return Ok(strip_win_verbatim(node.canonicalize().unwrap_or(node)));
            }
        }
    }
    let dir = home("ProgramFiles")?.join("nodejs");
    check_path(&dir, "node.exe")
}

#[cfg(any(windows, test))]
fn normalize_win_path(p: &Path) -> String {
    let raw = p.to_string_lossy().replace('/', "\\");
    raw.strip_prefix(r"\\?\")
        .unwrap_or(&raw)
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

// WinGet 在管理员/开发者模式下通过 Links\<bin>.exe 软链到 Packages\<WinGetId>_*；
// 普通非提权 Win11 无法创建软链时，WinGet 会直接把 Packages\<WinGetId>_* 加入 PATH。
#[cfg(any(windows, test))]
fn windows_winget_dir_allowed(local_app_data: &Path, dir: &Path, winget_id: &str) -> bool {
    let base = normalize_win_path(local_app_data);
    let cand = normalize_win_path(dir);
    let links = format!("{base}\\microsoft\\winget\\links");
    let pkg_prefix = format!(
        "{base}\\microsoft\\winget\\packages\\{}_",
        winget_id.to_ascii_lowercase()
    );
    cand == links || cand.starts_with(&pkg_prefix)
}

#[cfg(windows)]
pub(crate) fn windows_winget_entry(tool: Tool, root: &Path) -> Result<Option<PathBuf>> {
    let Some(winget_id) = tool.spec().winget_id else {
        return Ok(None);
    };
    let exe = root.join(format!("{}.exe", tool.primary_bin()));
    if !exe.is_file() {
        return Ok(None);
    }
    let real = exe.canonicalize().map_err(|_| "无法定位文件")?;
    let local = home("LOCALAPPDATA")?;
    let local_c = local.canonicalize().unwrap_or(local);
    let prefix = format!(
        "{}\\microsoft\\winget\\packages\\{}_",
        normalize_win_path(&local_c),
        winget_id.to_ascii_lowercase()
    );
    Ok(if normalize_win_path(&real).starts_with(&prefix) {
        Some(exe)
    } else {
        None
    })
}

#[cfg(windows)]
pub(crate) fn windows_find_winget_root(tool: Tool) -> Option<PathBuf> {
    let winget_id = tool.spec().winget_id?;
    let local = home("LOCALAPPDATA").ok()?;
    let links = local.join("Microsoft/WinGet/Links");
    if matches!(windows_winget_entry(tool, &links), Ok(Some(_))) {
        return Some(links);
    }
    let packages = local.join("Microsoft/WinGet/Packages");
    let entries = fs::read_dir(&packages).ok()?;
    let id_prefix = format!("{}_", winget_id.to_ascii_lowercase());
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name.starts_with(&id_prefix) && matches!(windows_winget_entry(tool, &path), Ok(Some(_)))
        {
            return Some(path);
        }
    }
    None
}

#[cfg(windows)]
pub(crate) fn windows_winget_exe() -> Result<PathBuf> {
    if let Ok(local) = home("LOCALAPPDATA") {
        let alias = local.join("Microsoft/WindowsApps/winget.exe");
        if alias.is_file() {
            return Ok(alias);
        }
    }
    if let Some(raw) = env::var_os("PATH") {
        for d in env::split_paths(&raw) {
            let p = d.join("winget.exe");
            if p.is_file() {
                return Ok(p);
            }
        }
    }
    Err("未找到 WinGet，请按官方指引或使用终端更新".into())
}

#[cfg(windows)]
pub fn inspect(tool: Tool, root: &Path) -> Result<Local> {
    let package = package_for(tool, root);
    let winget = if package.is_none() && tool.spec().winget_id.is_some() {
        windows_winget_entry(tool, root)?
    } else {
        None
    };
    let is_winget = winget.is_some();
    let (exe, mut command, expected) = if let Some((pkg, bin)) = package {
        let base = format!("node_modules/{pkg}");
        let base_slash = format!("{base}/");
        let rel = format!("{base}/{bin}");
        let primary = tool.primary_bin();
        for &n in tool.entry_names() {
            for ext in ["cmd", "ps1"] {
                let file = format!("{n}.{ext}");
                if !root.join(&file).exists() && (ext == "ps1" || n != primary) {
                    continue;
                }
                let script = fs::read_to_string(check_path(root, &file)?)
                    .map_err(|_| "无法读取 npm 入口")?;
                let norm = script.replace('\\', "/");
                let ok = if n == primary {
                    norm.contains(&rel)
                } else {
                    norm.contains(&base_slash)
                };
                if !ok {
                    return Err("入口与官方包不匹配".into());
                }
            }
        }
        let p: Package = serde_json::from_slice(
            &fs::read(check_path(root, &format!("{base}/package.json"))?)
                .map_err(|_| "安装信息缺失")?,
        )
        .map_err(|_| "安装信息异常")?;
        if p.name != pkg || (stable(&p.version)?.major != 2 && tool == Opencode) {
            return Err("仅支持对应官方 npm 包，OpenCode 需为 2.x".into());
        }
        let exe = check_path(root, &rel)?;
        let command = if crate::catalog::is_js_entry(bin) {
            let mut c = quiet(&windows_node_exe(root)?);
            c.arg(&exe);
            c
        } else {
            quiet(&exe)
        };
        (exe, command, Some(p.version))
    } else if let Some(exe) = winget {
        (exe.clone(), quiet(&exe), None)
    } else {
        let exe = check_path(root, &format!("{}.exe", tool.primary_bin()))?;
        (exe.clone(), quiet(&exe), None)
    };
    let out = probe(command.arg("--version").current_dir(root), 8)
        .map_err(|e| format!("版本检查失败：{e}"))?;
    let msg = out.out;
    let version = msg
        .split_whitespace()
        .find_map(|v| {
            let v = v.trim_start_matches('v');
            stable(v).ok().map(|_| v.to_owned())
        })
        .ok_or("未识别稳定版，请沿原渠道管理")?;
    if !out.status.success() || expected.is_some_and(|s| s != version) {
        return Err("程序与安装记录版本不一致，请检查安装".into());
    }
    let channel = if package.is_some() {
        "npm"
    } else if is_winget {
        "winget"
    } else {
        "native"
    };
    Ok(Local {
        version,
        path: exe.to_string_lossy().into_owned(),
        channel,
        conflict: None,
    })
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_node_and_npm(root: &Path) -> Result<(PathBuf, PathBuf)> {
    let mut candidates = Vec::new();
    let root_node = root.join("bin/node");
    if is_executable_file(&root_node) {
        candidates.push(root_node);
    }
    for d in macos_search_dirs() {
        let n = d.join("node");
        if is_executable_file(&n) && !candidates.contains(&n) {
            candidates.push(n);
        }
    }
    for node in candidates {
        let mut prefixes = Vec::new();
        if let Some(p) = node.parent().and_then(Path::parent) {
            prefixes.push(p.to_path_buf());
        }
        if let Ok(real) = node.canonicalize() {
            if let Some(p) = real.parent().and_then(Path::parent) {
                if !prefixes.contains(&p.to_path_buf()) {
                    prefixes.push(p.to_path_buf());
                }
            }
        }
        for prefix in prefixes {
            let js = prefix.join("lib/node_modules/npm/bin/npm-cli.js");
            if js.is_file() {
                return Ok((node, js));
            }
        }
    }
    Err("未找到可用的 Node.js 与 npm 运行环境".into())
}

#[cfg(target_os = "macos")]
fn macos_trusted_native_target(real: &Path) -> bool {
    if let Ok(h) = user_home() {
        let hc = h.canonicalize().unwrap_or(h);
        if real.starts_with(&hc) {
            return true;
        }
    }
    real.starts_with("/opt/homebrew/")
        || real.starts_with("/usr/local/")
        || real.starts_with("/Applications/")
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_homebrew_managed(real: &Path) -> bool {
    real.starts_with("/opt/homebrew/Caskroom/")
        || real.starts_with("/opt/homebrew/Cellar/")
        || real.starts_with("/usr/local/Caskroom/")
        || real.starts_with("/usr/local/Cellar/")
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_brew(real: &Path) -> PathBuf {
    let prefix = if real.starts_with("/opt/homebrew/") {
        "/opt/homebrew"
    } else {
        "/usr/local"
    };
    PathBuf::from(prefix).join("bin/brew")
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_homebrew_cask(tool: Tool, real: &Path) -> Option<&'static str> {
    let token = real.to_str()?.split("/Caskroom/").nth(1)?.split('/').next()?;
    match (tool, token) {
        (Codex, "codex") => Some("codex"),
        (Agy, "antigravity-cli") => Some("antigravity-cli"),
        (Claude, "claude-code") => Some("claude-code"),
        (Claude, "claude-code@latest") => Some("claude-code@latest"),
        (Copilot, "copilot-cli") => Some("copilot-cli"),
        (Qoder, "qodercli") => Some("qoderai/qoder/qodercli"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_homebrew_formula(tool: Tool, real: &Path) -> Option<&'static str> {
    let token = real.to_str()?.split("/Cellar/").nth(1)?.split('/').next()?;
    match (tool, token) {
        (Opencode, "opencode-v2") => Some("anomalyco/tap/opencode-v2"),
        (Opencode, "opencode") => Some("opencode"),
        (Kimi, "kimi-code") => Some("kimi-code"),
        (Qwen, "qwen-code") => Some("qwen-code"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
pub fn inspect(tool: Tool, root: &Path) -> Result<Local> {
    if !root.is_absolute() || !root.is_dir() {
        return Err("安装目录不可用".into());
    }
    let (exe, mut command, expected) = if let Some((pkg, bin)) = package_for(tool, root) {
        let base = format!("lib/node_modules/{pkg}");
        let pkg_json = root.join(&base).join("package.json");
        if !pkg_json.is_file() {
            return Err("安装信息缺失".into());
        }
        let p: Package =
            serde_json::from_slice(&fs::read(&pkg_json).map_err(|_| "安装信息缺失")?)
                .map_err(|_| "安装信息异常")?;
        if p.name != pkg || (stable(&p.version)?.major != 2 && tool == Opencode) {
            return Err("仅支持对应官方 npm 包，OpenCode 需为 2.x".into());
        }
        let base_canon = root.join(&base).canonicalize().map_err(|_| "无法定位安装目录")?;
        let target = root.join(&base).join(bin);
        if !target.is_file() {
            return Err("安装文件缺失，已停止操作".into());
        }
        let target_canon = target.canonicalize().map_err(|_| "无法定位文件")?;
        let primary = tool.primary_bin();
        let mut matched_any = false;
        for &n in tool.entry_names() {
            let link = root.join("bin").join(n);
            if !link.exists() {
                continue;
            }
            let link_canon = link.canonicalize().map_err(|_| "无法定位入口")?;
            let ok = if n == primary {
                link_canon == target_canon
            } else {
                link_canon.starts_with(&base_canon)
            };
            if !ok {
                return Err("入口与官方包不匹配".into());
            }
            matched_any = true;
        }
        if !matched_any {
            return Err("安装入口缺失".into());
        }
        let command = if crate::catalog::is_js_entry(bin) {
            let (node, _) = macos_node_and_npm(root)?;
            let mut c = quiet(&node);
            c.arg(&target);
            c
        } else {
            quiet(&target)
        };
        (target, command, Some(p.version))
    } else {
        let exe = root.join(tool.primary_bin());
        if !is_executable_file(&exe) {
            return Err("安装文件缺失或不可执行，已停止操作".into());
        }
        let real = exe.canonicalize().map_err(|_| "无法定位文件")?;
        if !macos_trusted_native_target(&real) {
            return Err("安装路径已重定向至不受信任目录，已停止操作".into());
        }
        (exe.clone(), quiet(&exe), None)
    };
    command.env("PATH", macos_path_env());
    let out = probe(command.arg("--version").current_dir(root), 8)
        .map_err(|e| format!("版本检查失败：{e}"))?;
    let msg = out.out;
    let version = msg
        .split_whitespace()
        .find_map(|v| {
            let v = v.trim_start_matches('v');
            stable(v).ok().map(|_| v.to_owned())
        })
        .ok_or("未识别稳定版，请沿原渠道管理")?;
    if !out.status.success() || expected.is_some_and(|s| s != version) {
        return Err("程序与安装记录版本不一致，请检查安装".into());
    }
    let channel = if package_for(tool, root).is_some() {
        "npm"
    } else {
        let real = root.join(tool.primary_bin()).canonicalize().ok();
        match real.as_deref() {
            Some(p) if macos_homebrew_managed(p) => "homebrew",
            _ => "native",
        }
    };
    Ok(Local {
        version,
        path: exe.to_string_lossy().into_owned(),
        channel,
        conflict: None,
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn inspect(_: Tool, _: &Path) -> Result<Local> {
    Err("当前仅支持 Windows x64 与 macOS".into())
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RegistryPolicy {
    Official,
    PublicMirror,
    Blocked,
}

fn is_public_npm_mirror(raw: &str) -> bool {
    let trimmed = raw.trim().trim_end_matches('/');
    matches!(
        trimmed,
        "https://registry.npmmirror.com"
            | "https://registry.npm.taobao.org"
            | "https://mirrors.cloud.tencent.com/npm"
            | "https://repo.huaweicloud.com/repository/npm"
            | "https://mirrors.huaweicloud.com/repository/npm"
            | "https://mirrors.ustc.edu.cn/npm"
    )
}

fn classify_registry(config: &str, scope: Option<&str>) -> RegistryPolicy {
    let mut global = None;
    let mut scoped = None;
    for line in config.lines() {
        let trimmed = line.trim();
        if let Some(value) = trimmed.strip_prefix("registry=") {
            global = Some(value.trim());
        } else if scope.is_none() && (trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
            global = Some(trimmed);
        }
        if let Some(sc) = scope {
            if let Some(value) = trimmed.strip_prefix(&format!("{sc}=")) {
                scoped = Some(value.trim());
            }
        }
    }
    let scope_ok = match scope {
        None => true,
        Some(_) => matches!(
            scoped,
            Some("undefined" | "https://registry.npmjs.org/" | "https://registry.npmjs.org")
        ),
    };
    if !scope_ok {
        return RegistryPolicy::Blocked;
    }
    match global {
        Some("https://registry.npmjs.org/" | "https://registry.npmjs.org") => {
            RegistryPolicy::Official
        }
        Some(url) if is_public_npm_mirror(url) => RegistryPolicy::PublicMirror,
        _ => RegistryPolicy::Blocked,
    }
}

#[cfg(test)]
fn official(config: &str, scope: Option<&str>) -> bool {
    classify_registry(config, scope) == RegistryPolicy::Official
}
#[cfg(test)]
fn read_tail(mut r: impl Read, limit: usize) -> Vec<u8> {
    let mut tail = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        match r.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                tail.extend_from_slice(&buf[..n]);
                if tail.len() > limit {
                    let drop_n = tail.len() - limit;
                    tail.drain(..drop_n);
                }
            }
        }
    }
    tail
}
pub(crate) fn resolve_node_and_npm(root: &Path) -> Result<(PathBuf, PathBuf)> {
    #[cfg(windows)]
    {
        windows_resolve_node_and_npm(root)
    }
    #[cfg(target_os = "macos")]
    {
        macos_node_and_npm(root)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = root;
        Err("当前仅支持 Windows x64 与 macOS".into())
    }
}

fn cached_npm_registry_policy(
    task: &Task,
    node: &Path,
    js: &Path,
    root: &Path,
    scope: Option<&str>,
    stage: &impl Fn(&str),
) -> std::result::Result<RegistryPolicy, (String, String, bool)> {
    type RegCacheKey = (PathBuf, PathBuf, Option<String>);
    static REG_CACHE: OnceLock<Mutex<std::collections::HashMap<RegCacheKey, (StdInstant, RegistryPolicy)>>> =
        OnceLock::new();
    const REG_CACHE_TTL: Duration = Duration::from_secs(20);

    let key: RegCacheKey = (
        node.canonicalize().unwrap_or_else(|_| node.to_path_buf()),
        root.canonicalize().unwrap_or_else(|_| root.to_path_buf()),
        scope.map(str::to_owned),
    );
    if let Ok(map) = REG_CACHE
        .get_or_init(|| Mutex::new(std::collections::HashMap::new()))
        .lock()
    {
        if let Some((at, policy)) = map.get(&key) {
            if at.elapsed() < REG_CACHE_TTL {
                return Ok(*policy);
            }
        }
    }

    stage("info:正在核对 npm 软件源");
    let mut cfg_cmd = quiet(node);
    #[cfg(target_os = "macos")]
    cfg_cmd.env("PATH", macos_path_env());
    cfg_cmd.arg(js).current_dir(root).args(["config", "get", "registry"]);
    if let Some(sc) = scope {
        cfg_cmd.arg(sc);
    }
    cfg_cmd.arg("--global");
    let config = run_process(
        &mut cfg_cmd,
        Some(task),
        Duration::from_secs(12),
        false,
        stage,
        PROBE_OUTPUT_LIMIT,
        None,
    )
    .map_err(|e| (format!("npm 源检查失败：{e}"), String::new(), false))?;
    if config.cancelled || task.requested() {
        return Err(("已中止，未执行安装".into(), String::new(), true));
    }
    if !config.status.success() {
        return Err(("无法核对 npm 源".into(), String::new(), false));
    }
    let reg_policy = classify_registry(&config.out, scope);
    if reg_policy != RegistryPolicy::Blocked {
        if let Ok(mut map) = REG_CACHE
            .get_or_init(|| Mutex::new(std::collections::HashMap::new()))
            .lock()
        {
            map.insert(key, (StdInstant::now(), reg_policy));
        }
    }
    Ok(reg_policy)
}

pub(crate) fn npm_install_pkg(
    task: &Task,
    pkg: &str,
    root: &Path,
    target: &str,
    net: &Network,
    stage: &impl Fn(&str),
) -> std::result::Result<(String, bool), (String, String, bool)> {
    stable(target).map_err(|e| (e, String::new(), false))?;
    let scope = pkg
        .starts_with('@')
        .then(|| format!("{}:registry", pkg.split('/').next().unwrap()));
    let (node, js) = resolve_node_and_npm(root).map_err(|e| (e, String::new(), false))?;
    let reg_policy = cached_npm_registry_policy(task, &node, &js, root, scope.as_deref(), stage)?;
    if reg_policy == RegistryPolicy::Blocked {
        return Err((
            "当前 npm 源与官方查询来源不一致，未切换源，请沿原渠道操作".into(),
            String::new(),
            false,
        ));
    }
    if reg_policy == RegistryPolicy::PublicMirror {
        stage("info:检测到本机使用公共镜像源，本次操作临时使用官方 npm 源（未改动本机配置）");
    }
    let mut cmd = quiet(&node);
    #[cfg(target_os = "macos")]
    cmd.env("PATH", macos_path_env());
    let meter = net
        .meter_upstream()
        .and_then(|(up, bp)| crate::meter::TrafficMeter::start(up, bp).ok());
    if let Some(m) = meter.as_ref() {
        net.apply_with_meter(&mut cmd, &m.proxy_url());
    } else {
        net.apply(&mut cmd);
    }
    cmd.current_dir(root)
        .arg(js)
        .args(["install", "--global", "--prefix"])
        .arg(root)
        .args([
            "--no-audit",
            "--no-fund",
            "--prefer-online",
            "--loglevel=http",
            "--fetch-retries=2",
            "--fetch-timeout=120000",
            "--include=optional",
        ]);
    if reg_policy == RegistryPolicy::PublicMirror {
        cmd.arg("--registry=https://registry.npmjs.org/");
    }
    cmd.arg(format!("{pkg}@{target}"));
    stage(&format!(
        "info:正在通过 npm 安装 {pkg}@{target}（大型安装包下载可能较慢，可继续等待）"
    ));
    let res = run_process(
        &mut cmd,
        Some(task),
        UPDATE_LIMIT,
        true,
        stage,
        PROBE_OUTPUT_LIMIT,
        meter.as_ref(),
    )
    .map_err(|e| (format!("npm 操作失败：{e}"), String::new(), false))?;
    let raw = if res.err.trim().is_empty() {
        res.out
    } else {
        res.err
    };
    if res.cancelled {
        return Err(("已中止本次操作".into(), raw, true));
    }
    if res.status.success() {
        return Ok((raw, false));
    }
    let msg = if [
        "ETIMEDOUT",
        "ECONNRESET",
        "ENOTFOUND",
        "ECONNREFUSED",
        "EAI_AGAIN",
    ]
    .iter()
    .any(|code| raw.contains(code))
    {
        "下载连接失败，请检查网络与代理"
    } else if raw.contains("ENOSPC") {
        "磁盘空间不足，请清理磁盘后重试"
    } else if raw.contains("EACCES") || raw.contains("Permission denied") {
        "目录权限不足，请检查用户级 npm 目录权限"
    } else if raw.contains("EPERM") || raw.contains("EBUSY") {
        "文件可能正被占用或缺少权限"
    } else {
        "npm 未完成安装，请检查软件源和本机环境"
    };
    Err((msg.into(), raw, false))
}

fn npm(
    task: &Task,
    tool: Tool,
    root: &Path,
    target: &str,
    net: &Network,
    stage: &impl Fn(&str),
) -> std::result::Result<(String, bool), (String, String, bool)> {
    let (pkg, _) = package_for(tool, root)
        .ok_or_else(|| ("渠道不匹配".to_string(), String::new(), false))?;
    npm_install_pkg(task, pkg, root, target, net, stage)
}

fn classify_upgrade_error(raw: &str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if [
        "etimedout",
        "econnreset",
        "enotfound",
        "econnrefused",
        "eai_again",
        "could not resolve host",
        "failed to connect",
        "connection timed out",
        "connection reset",
        "tls",
        "network is unreachable",
    ]
    .iter()
    .any(|k| lower.contains(k))
    {
        "下载连接失败，请检查网络与代理"
    } else if lower.contains("enospc") || lower.contains("no space left") {
        "磁盘空间不足，请清理空间后重试"
    } else if lower.contains("already locked") || lower.contains("another active homebrew") {
        "检测到另一个 Homebrew 进程正在运行，请稍后重试"
    } else if lower.contains("ebusy")
        || lower.contains("eperm")
        || lower.contains("being used by another process")
    {
        "文件可能正被占用，请退出对应 CLI 后重试"
    } else if lower.contains("eacces")
        || lower.contains("permission denied")
        || lower.contains("access is denied")
    {
        "目录权限不足，请检查当前用户对安装目录的写权限"
    } else {
        "官方更新命令未完成，请检查网络、权限与运行中任务"
    }
}

fn is_repo_lag_output(channel: &str, raw: &str, exit_code: Option<i32>) -> bool {
    let lower = raw.to_ascii_lowercase();
    match channel {
        "winget" => {
            exit_code == Some(-1978335189)
                || lower.contains("no applicable update found")
                || lower.contains("no available upgrade found")
                || lower.contains("no newer package versions are available")
        }
        "homebrew" => {
            lower.contains("already installed") || lower.contains("already up-to-date")
        }
        _ => false,
    }
}

pub fn upgrade(
    task: &Task,
    tool: Tool,
    net: &Network,
    root: &Path,
    from: &str,
    target: &str,
    expected_path: Option<&str>,
    expected_channel: Option<&str>,
    stage: impl Fn(&str),
) -> Result<Local> {
    let check_cancel = || {
        if task.requested() {
            Err("已中止本次更新，本机安装未改动")
        } else {
            Ok(())
        }
    };
    check_cancel()?;
    if stable(target)? <= stable(from)? {
        return Err("安装状态或发布版本已变，请重新检查".into());
    }
    // Run remote latest check and local installation inspection in parallel before acquiring process check.
    let (remote_res, local_res) = std::thread::scope(|s| {
        let r = s.spawn(|| latest(tool, net));
        let l = s.spawn(|| inspect(tool, root));
        let remote = r.join().unwrap_or_else(|_| Err("远程版本复核异常".into()));
        let local = l.join().unwrap_or_else(|_| Err("本机版本复核异常".into()));
        (remote, local)
    });
    check_cancel()?;
    if remote_res?.version != target {
        return Err("安装状态或发布版本已变，请重新检查".into());
    }
    let current = local_res?;
    if current.version != from {
        return Err("安装状态或发布版本已变，请重新检查".into());
    }
    verify_expected_identity(&current, expected_path, expected_channel, Some(from))?;
    check_cancel()?;
    if crate::safety::in_use(tool, root)? {
        return Err("检测到此安装正在运行。请保存工作并退出对应 CLI 后重试。".into());
    }
    check_cancel()?;
    let mut exit_code: Option<i32> = None;
    let (result, raw_output, cancelled) = if package_for(tool, root).is_some() {
        match npm(task, tool, root, target, net, &stage) {
            Ok((raw, c)) => (Ok(()), raw, c),
            Err((msg, raw, c)) => (Err(msg), raw, c),
        }
    } else {
        let update_args = tool.native_update_args();
        #[cfg(windows)]
        let (mut command, extra_args, use_meter): (Command, &'static [&'static str], bool) = {
            if let Some(winget_id) = tool.spec().winget_id {
                if windows_winget_entry(tool, root)?.is_some() {
                    let winget = windows_winget_exe()?;
                    let mut c = quiet(&winget);
                    c.args([
                        "upgrade",
                        "--id",
                        winget_id,
                        "--exact",
                        "--silent",
                        "--accept-package-agreements",
                        "--accept-source-agreements",
                        "--disable-interactivity",
                    ]);
                    (c, &[], false)
                } else {
                    (
                        quiet(&check_path(root, &format!("{}.exe", tool.primary_bin()))?),
                        update_args,
                        true,
                    )
                }
            } else {
                (
                    quiet(&check_path(root, &format!("{}.exe", tool.primary_bin()))?),
                    update_args,
                    true,
                )
            }
        };
        #[cfg(target_os = "macos")]
        let (mut command, extra_args, use_meter): (Command, &'static [&'static str], bool) = {
            let exe = root.join(tool.primary_bin());
            if !is_executable_file(&exe) {
                return Err("安装文件缺失或不可执行，已停止操作".into());
            }
            let real = exe.canonicalize().map_err(|_| "无法定位文件")?;
            if !macos_trusted_native_target(&real) {
                return Err("安装路径已重定向至不受信任目录，已停止操作".into());
            }
            if macos_homebrew_managed(&real) {
                if let Some(cask) = macos_homebrew_cask(tool, &real) {
                    let brew = macos_brew(&real);
                    if !is_executable_file(&brew) {
                        return Err(format!(
                            "未找到 Homebrew，请在终端运行 brew upgrade --cask {cask} 更新"
                        ));
                    }
                    let mut c = quiet(&brew);
                    c.args(["upgrade", "--cask", cask]);
                    c.env("PATH", macos_path_env());
                    (c, &[], true)
                } else if let Some(formula) = macos_homebrew_formula(tool, &real) {
                    let brew = macos_brew(&real);
                    if !is_executable_file(&brew) {
                        return Err(format!(
                            "未找到 Homebrew，请在终端运行 brew upgrade {formula} 更新"
                        ));
                    }
                    let mut c = quiet(&brew);
                    c.args(["upgrade", formula]);
                    c.env("PATH", macos_path_env());
                    (c, &[], true)
                } else {
                    return Err(
                        "检测到该工具由 Homebrew 管理，请在终端运行 brew upgrade 更新".into(),
                    );
                }
            } else {
                let mut c = quiet(&exe);
                c.env("PATH", macos_path_env());
                (c, update_args, true)
            }
        };
        #[cfg(not(any(windows, target_os = "macos")))]
        let (mut command, extra_args, use_meter): (Command, &'static [&'static str], bool) =
            return Err("当前仅支持 Windows x64 与 macOS".into());
        let meter = if use_meter {
            net.meter_upstream()
                .and_then(|(up, bp)| crate::meter::TrafficMeter::start(up, bp).ok())
        } else {
            None
        };
        if let Some(m) = meter.as_ref() {
            net.apply_with_meter(&mut command, &m.proxy_url());
        } else {
            net.apply(&mut command);
        }
        command.args(extra_args);
        command.current_dir(root);
        match run_process(
            &mut command,
            Some(task),
            UPDATE_LIMIT,
            true,
            &stage,
            PROBE_OUTPUT_LIMIT,
            meter.as_ref(),
        ) {
            Ok(res) => {
                exit_code = res.status.code();
                let raw = if res.err.trim().is_empty() {
                    res.out
                } else if res.out.trim().is_empty() {
                    res.err
                } else {
                    format!("{}\n{}", res.out.trim_end(), res.err.trim_start())
                };
                if res.cancelled {
                    (Err("已中止本次更新".into()), raw, true)
                } else if res.status.success() {
                    (Ok(()), raw, false)
                } else {
                    (Err(classify_upgrade_error(&raw).into()), raw, false)
                }
            }
            Err(e) => (Err(e), String::new(), false),
        }
    };
    task.finish();
    if cancelled {
        stage("stopped");
    }
    stage("verifying");
    let now = inspect(tool, root).map_err(|_| {
        emit_diag(&raw_output, &stage);
        if cancelled {
            "已中止本次更新，且无法确认本机安装状态，请重新检查或按官方指引修复".to_string()
        } else {
            "执行后无法确认版本，请重新检查安装".to_string()
        }
    })?;
    if cancelled {
        emit_diag(&raw_output, &stage);
        return Err(format!("已中止本次更新。当前本机版本为 {}", now.version));
    }
    let checked = verify_with_context(result, now, from, target, &raw_output, exit_code);
    if checked.is_err() {
        emit_diag(&raw_output, &stage);
    }
    checked
}
fn verify_with_context(
    result: Result<()>,
    now: Local,
    from: &str,
    target: &str,
    raw_output: &str,
    exit_code: Option<i32>,
) -> Result<Local> {
    if matches!(now.channel, "winget" | "homebrew")
        && now.version == from
        && now.version != target
        && (result.is_ok() || is_repo_lag_output(now.channel, raw_output, exit_code))
    {
        let repo_label = if now.channel == "winget" {
            "WinGet"
        } else {
            "Homebrew"
        };
        return Err(format!(
            "官方已发布 v{target}，但当前 {repo_label} 仓库尚未收录此版本（仍为 v{}），请稍后重试",
            now.version
        ));
    }
    result.map_err(|m| format!("{m}。实际版本 {}", now.version))?;
    if now.version != target {
        return Err(format!("未升至目标版本，实际版本为 {}", now.version));
    }
    Ok(now)
}
#[cfg(test)]
fn verify(result: Result<()>, now: Local, from: &str, target: &str) -> Result<Local> {
    verify_with_context(result, now, from, target, "", None)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uncertain_registry_blocked() {
        let official = |s: &str| super::official(s, Some("@opencode:registry"));
        let base = "registry=https://registry.npmjs.org/\r\n@opencode:registry=";
        assert!(official(&format!("{base}undefined")));
        assert!(!official(&format!("{base}https://example.org")));
        assert!(!official(""));

        /* 非作用域顶层包（如 openclaw）仅核对全局 registry */
        assert!(super::official("https://registry.npmjs.org/\n", None));
        assert_eq!(
            classify_registry("https://registry.npmmirror.com/\n", None),
            RegistryPolicy::PublicMirror
        );
        assert_eq!(
            classify_registry("https://private.corp.local/\n", None),
            RegistryPolicy::Blocked
        );

        /* 常见公共镜像仅在未覆写私有作用域时允许当次临时切官方源 */
        assert_eq!(
            classify_registry(
                "registry=https://registry.npmmirror.com/\r\n@opencode:registry=undefined",
                Some("@opencode:registry")
            ),
            RegistryPolicy::PublicMirror
        );
        assert_eq!(
            classify_registry(
                "registry=https://registry.npmmirror.com/\r\n@opencode:registry=https://corp.internal/npm/",
                Some("@opencode:registry")
            ),
            RegistryPolicy::Blocked
        );
        assert_eq!(
            classify_registry(
                "registry=https://private.corp.local/\r\n@opencode:registry=undefined",
                Some("@opencode:registry")
            ),
            RegistryPolicy::Blocked
        );
    }
    #[test]
    fn stream_reader_sanitizes_and_emits_lines() {
        let (tx, rx) = mpsc::sync_channel(128);
        let data = "downloading \x1b[32mfile\x1b[0m\rprogress Bearer secret123\n";
        let tail = read_stream_tail(std::io::Cursor::new(data), 1024, tx, None);
        assert!(!String::from_utf8_lossy(&tail).contains("secret123"));
        let lines: Vec<String> = rx.try_iter().flatten().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("downloading file"));
        assert!(!lines[1].contains("secret123"));
        assert!(lines[1].contains("[已隐藏]"));
    }
    #[cfg(windows)]
    #[test]
    fn windows_node_and_npm_paths_have_no_verbatim_prefix_and_execute() {
        let (node, js) = windows_resolve_node_and_npm(Path::new(".")).unwrap();
        assert!(!node.to_string_lossy().starts_with(r"\\?\"));
        assert!(!js.to_string_lossy().starts_with(r"\\?\"));
        let res = probe(quiet(&node).arg(&js).arg("--version"), 8).unwrap();
        assert!(res.status.success(), "npm-cli.js failed: {}", res.out);
    }

    #[test]
    fn agy_manifest_selects_platform_url() {
        assert!(agy_manifest_for("windows", "x86_64")
            .unwrap()
            .ends_with("/windows_amd64.json"));
        assert!(agy_manifest_for("macos", "aarch64")
            .unwrap()
            .ends_with("/darwin_arm64.json"));
        assert!(agy_manifest_for("macos", "x86_64")
            .unwrap()
            .ends_with("/darwin_amd64.json"));
        assert!(agy_manifest_for("linux", "x86_64").is_err());
    }

    #[test]
    #[cfg(any(windows, unix))]
    fn job_fixture() {
        match env::var("ORBIT_JOB_FIXTURE").as_deref() {
            Ok("parent") => {
                quiet(&env::current_exe().unwrap())
                    .args(["--exact", "engine::tests::job_fixture", "--nocapture"])
                    .env("ORBIT_JOB_FIXTURE", "child")
                    .spawn()
                    .unwrap();
                std::process::exit(0);
            }
            Ok("child") => {
                println!("ready");
                std::thread::sleep(Duration::from_secs(30));
            }
            _ => {}
        }
    }

    #[test]
    #[cfg(any(windows, unix))]
    fn cancels_hung_child_process_tree() {
        let task = Task::begin("test-1".into()).unwrap();
        assert!(!cancel_active("stale").unwrap());
        let mut cmd = quiet(&env::current_exe().unwrap());
        cmd.args(["--exact", "engine::tests::job_fixture", "--nocapture"])
            .env("ORBIT_JOB_FIXTURE", "parent");
        let start = Instant::now();
        let signal = std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(800));
            assert!(cancel_active("test-1").unwrap());
        });
        let result = run_process(
            &mut cmd,
            Some(&task),
            Duration::from_secs(6),
            true,
            &|_| {},
            PROBE_OUTPUT_LIMIT,
            None,
        )
        .unwrap();
        signal.join().unwrap();
        assert!(
            result.cancelled && result.out.contains("ready"),
            "{} {:?} {:?}",
            result.cancelled,
            result.out,
            result.err
        );
        assert!(start.elapsed() < Duration::from_secs(5));
        task.finish();
        let next = Task::begin("test-2".into()).unwrap();
        assert!(!cancel_active("test-1").unwrap());
        assert!(!next.requested());
        drop(task);
        assert!(cancel_active("test-2").unwrap());
        assert!(next.requested());
    }

    #[test]
    #[cfg(any(windows, unix))]
    fn probe_timeout_and_cancel_are_bounded() {
        use std::sync::atomic::Ordering;
        let task = Task::from_flag(false);
        for cancel in [false, true] {
            #[cfg(windows)]
            let mut cmd = {
                let mut c = quiet(&windows_node_exe(Path::new(".")).unwrap());
                c.args(["-e", "setTimeout(()=>{},30000)"]);
                c
            };
            #[cfg(unix)]
            let mut cmd = {
                let mut c = quiet(Path::new("/bin/sleep"));
                c.arg("30");
                c
            };
            let flag = task.flag_clone();
            let signal = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                flag.store(cancel, Ordering::Release);
            });
            let start = Instant::now();
            let result = run_process(
                &mut cmd,
                Some(&task),
                Duration::from_secs(1),
                false,
                &|_| {},
                PROBE_OUTPUT_LIMIT,
                None,
            );
            signal.join().unwrap();
            if cancel {
                assert!(result.unwrap().cancelled);
            } else {
                assert!(result.is_err_and(|e| e.contains("超时")));
            }
            assert!(start.elapsed() < Duration::from_secs(5));
        }
    }
    #[test]
    fn failed_stop_is_retryable() {
        let task = Task::from_flag(true);
        let event = std::cell::Cell::new(false);
        assert!(
            !task.try_stop(|| Err(std::io::ErrorKind::PermissionDenied.into()), &|e| {
                event.set(e == "cancel_failed")
            })
        );
        assert!(event.get() && !task.requested());
        task.set_requested(true);
        assert!(task.try_stop(|| Ok(()), &|_| panic!()));
    }

    #[test]
    #[cfg(any(windows, unix))]
    fn closing_owner_handle_stops_the_command() {
        #[cfg(windows)]
        let mut cmd = {
            let mut c = quiet(&windows_node_exe(Path::new(".")).unwrap());
            c.args(["-e", "setTimeout(()=>{},30000)"]);
            c
        };
        #[cfg(unix)]
        let mut cmd = {
            let mut c = quiet(Path::new("/bin/sleep"));
            c.arg("30");
            c
        };
        let (job, mut child) = crate::job::Job::spawn(&mut cmd).unwrap();
        assert_eq!(job.active().unwrap(), 1);
        drop(job);
        let start = Instant::now();
        while child.try_wait().unwrap().is_none() {
            assert!(start.elapsed() < Duration::from_secs(4));
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn macos_homebrew_channel_helpers() {
        assert!(macos_homebrew_managed(Path::new(
            "/opt/homebrew/Caskroom/codex/0.179.0/bin/codex"
        )));
        assert!(macos_homebrew_managed(Path::new(
            "/usr/local/Cellar/codex/0.179.0/bin/codex"
        )));
        assert!(!macos_homebrew_managed(Path::new(
            "/opt/homebrew/bin/codex"
        )));
        assert_eq!(
            macos_homebrew_cask(Codex, Path::new("/opt/homebrew/Caskroom/codex/0.179.0/bin/codex")),
            Some("codex")
        );
        assert_eq!(
            macos_homebrew_cask(
                Agy,
                Path::new("/opt/homebrew/Caskroom/antigravity-cli/1.5.18/antigravity")
            ),
            Some("antigravity-cli")
        );
        assert_eq!(
            macos_homebrew_cask(
                Claude,
                Path::new("/opt/homebrew/Caskroom/claude-code/2.1.352/bin/claude")
            ),
            Some("claude-code")
        );
        assert_eq!(
            macos_homebrew_cask(
                Claude,
                Path::new("/opt/homebrew/Caskroom/claude-code@latest/2.1.353/bin/claude")
            ),
            Some("claude-code@latest")
        );
        assert_eq!(
            macos_homebrew_formula(
                Opencode,
                Path::new("/opt/homebrew/Cellar/opencode-v2/2.6.6/bin/opencode")
            ),
            Some("anomalyco/tap/opencode-v2")
        );
        assert_eq!(
            macos_homebrew_formula(
                Kimi,
                Path::new("/usr/local/Cellar/kimi-code/2.10.1/bin/kimi")
            ),
            Some("kimi-code")
        );
        assert_eq!(
            macos_brew(Path::new("/opt/homebrew/Caskroom/codex/0.1/bin/codex")),
            PathBuf::from("/opt/homebrew/bin/brew")
        );
        assert_eq!(
            macos_brew(Path::new("/usr/local/Caskroom/codex/0.1/bin/codex")),
            PathBuf::from("/usr/local/bin/brew")
        );
        assert_eq!(
            claude_channel_for_real(Path::new(
                "/opt/homebrew/Caskroom/claude-code/2.1.352/bin/claude"
            )),
            Some("stable")
        );
        assert_eq!(
            claude_channel_for_real(Path::new(
                "/opt/homebrew/Caskroom/claude-code@latest/2.1.353/bin/claude"
            )),
            Some("latest")
        );
        assert_eq!(
            claude_channel_for_real(Path::new("/Users/mac/.local/bin/claude")),
            None
        );
    }
    #[test]
    fn exit_zero_is_insufficient() {
        let local = |channel: &'static str| Local {
            version: "2.6.5".into(),
            path: "test".into(),
            channel,
            conflict: None,
        };
        assert!(verify(Ok(()), local("native"), "2.6.5", "2.6.6").is_err());
        assert!(verify(Err("failed".into()), local("native"), "2.6.5", "2.6.5").is_err());
        let lag = verify(Ok(()), local("winget"), "2.6.5", "2.6.6").unwrap_err();
        assert!(lag.contains("WinGet 仓库尚未收录"));
        let lag_nonzero = verify_with_context(
            Err("官方更新命令未完成".into()),
            local("winget"),
            "2.6.5",
            "2.6.6",
            "No applicable update found.",
            Some(-1978335189),
        )
        .unwrap_err();
        assert!(lag_nonzero.contains("WinGet 仓库尚未收录"));
        let brew_lag = verify(Ok(()), local("homebrew"), "2.6.5", "2.6.6").unwrap_err();
        assert!(brew_lag.contains("Homebrew 仓库尚未收录"));
    }

    #[test]
    fn verify_expected_identity_blocks_channel_version_and_path_drift() {
        let cur = Local {
            version: "2.1.0".into(),
            path: r"C:\Users\dev\AppData\Roaming\npm\node_modules\@opencode\cli\bin\opencode.exe".into(),
            channel: "npm",
            conflict: None,
        };
        assert!(verify_expected_identity(&cur, Some(&cur.path), Some("npm"), Some("2.1.0")).is_ok());
        assert!(verify_expected_identity(&cur, Some(&cur.path), Some("winget"), Some("2.1.0")).is_err());
        assert!(verify_expected_identity(&cur, Some(&cur.path), Some("npm"), Some("2.0.0")).is_err());
        assert!(verify_expected_identity(&cur, Some(r"C:\other\opencode.exe"), Some("npm"), Some("2.1.0")).is_err());
    }
    #[test]
    fn sanitizes_diagnostic_output() {
        let fake_home = concat!("C:", "\\Users\\alice");
        let raw = format!(
            "\x1b[31mError:\x1b[0m failed at {fake_home}\\AppData\\cli\nAuthorization: Bearer abcdef123456\nproxy http://user:pass@127.0.0.1:7897\ntoken=supersecret sk-1234567890abcd"
        );
        let out = sanitize_diag(&raw, Some(fake_home));
        assert!(!out.contains("\x1b["));
        assert!(!out.contains("alice"));
        assert!(out.contains("%USERPROFILE%"));
        assert!(!out.contains("abcdef123456"));
        assert!(!out.contains("user:pass"));
        assert!(!out.contains("supersecret"));
        assert!(!out.contains("sk-1234567890abcd"));
    }
    #[test]
    fn redacts_before_streaming_and_tail_truncation() {
        let pem_begin = concat!("-----BEGIN ", "PRIVATE KEY-----");
        let pem_end = concat!("-----END ", "PRIVATE KEY-----");
        let raw = format!("ok\npassword: FAKE1\nAPI_KEY = FAKE2\n{{\"ToKeN\": \"FAKE3\"}}\nhttps://example.invalid/?q=FAKE4\nAuthorization: Bearer\r\nFAKE5\n{pem_begin}\nFAKE6\n{pem_end}\n{}pass\x1b[32mword: FAKE7\nend", " ".repeat(4080));
        let (tx, rx) = mpsc::sync_channel(128);
        let tail = read_stream_tail(std::io::Cursor::new(&raw), 40, tx, None);
        let live = rx.try_iter().flatten().collect::<Vec<_>>().join("\n");
        for output in [
            live,
            sanitize_diag(&raw, None),
            String::from_utf8_lossy(&tail).into_owned(),
        ] {
            assert!(!output.contains("FAKE"));
            assert!(output.contains("end"));
        }
    }
    #[test]
    fn tail_caps_large_stream() {
        let data = "a".repeat(100) + "TAIL!";
        let tail = read_tail(std::io::Cursor::new(data), 10);
        assert_eq!(tail.len(), 10);
        assert!(String::from_utf8_lossy(&tail).ends_with("TAIL!"));
    }
    #[test]
    fn reject_unstable() {
        for v in ["v1.2.3", "2.3.1-beta", "3.0", "2.3.1+test", "2.6.6;cmd"] {
            assert!(stable(v).is_err())
        }
    }
    #[test]
    fn parses_github_latest_location() {
        assert_eq!(
            parse_github_latest_location(
                "https://github.com/openai/codex/releases/tag/rust-v0.179.0",
                "openai/codex",
                "rust-v"
            )
            .unwrap(),
            "0.179.0"
        );
        assert_eq!(
            parse_github_latest_location(
                "/openai/codex/releases/tag/rust-v0.179.0",
                "openai/codex",
                "rust-v"
            )
            .unwrap(),
            "0.179.0"
        );
        assert_eq!(
            parse_github_latest_location(
                "https://github.com/NousResearch/hermes-agent/releases/tag/v1.1.1",
                "NousResearch/hermes-agent",
                "v"
            )
            .unwrap(),
            "1.1.1"
        );
        for bad in [
            "https://evil.example/openai/codex/releases/tag/rust-v0.179.0",
            "https://github.com/openai/codex/releases/tag/rust-v0.180.0-alpha.15",
            "https://github.com/openai/codex/releases/tag/v0.179.0",
            "https://github.com/openai/codex/releases/tag/rust-v0.179.0?x=1",
        ] {
            assert!(
                parse_github_latest_location(bad, "openai/codex", "rust-v").is_err(),
                "should reject {bad}"
            );
        }
    }
    #[test]
    fn winget_dir_accepts_links_and_packages_fallback() {
        let local = Path::new(concat!("C:", "\\Users\\alice\\AppData\\Local"));
        let links = Path::new(concat!(
            "C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Links"
        ));
        let pkg = Path::new(concat!(
            "\\\\?\\C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe"
        ));
        let copilot_pkg = Path::new(concat!(
            "C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe"
        ));
        let other = Path::new(concat!(
            "C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Other.Tool_123"
        ));
        let random = Path::new(concat!("C:", "\\Tools\\bin"));
        assert!(windows_winget_dir_allowed(local, links, "Anthropic.ClaudeCode"));
        assert!(windows_winget_dir_allowed(local, pkg, "Anthropic.ClaudeCode"));
        assert!(windows_winget_dir_allowed(local, copilot_pkg, "GitHub.Copilot"));
        assert!(!windows_winget_dir_allowed(local, copilot_pkg, "Anthropic.ClaudeCode"));
        assert!(!windows_winget_dir_allowed(local, other, "Anthropic.ClaudeCode"));
        assert!(!windows_winget_dir_allowed(local, random, "Anthropic.ClaudeCode"));
    }

    #[test]
    fn windows_npm_prefix_detects_custom_prefix_and_rejects_incomplete_or_non_npm() {
        let base = env::temp_dir().join(format!(
            "orbit-win-npm-{}-{}",
            std::process::id(),
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();

        // Valid custom prefix layout (e.g. nvm-windows / fnm / custom npm_config_prefix)
        for (tool, pkg, bin) in [
            (Codex, "@openai/codex", "bin/codex.js"),
            (Claude, "@anthropic-ai/claude-code", "bin/claude.exe"),
            (Opencode, "@opencode/cli", "bin/opencode.exe"),
            (Kimi, "@moonshot-ai/kimi-code", "dist/main.mjs"),
            (Pi, "@earendil-works/pi-coding-agent", "dist/bundle/cli.js"),
            (Copilot, "@github/copilot", "npm-loader.js"),
            (Gemini, "@google/gemini-cli", "bundle/gemini.js"),
            (Qwen, "@qwen-code/qwen-code", "cli-entry.js"),
            (Minimax, "@minimax-ai/code", "cli.js"),
            (Qoder, "@qoder-ai/qodercli", "bundle/qodercli.js"),
            (Openclaw, "openclaw", "openclaw.mjs"),
        ] {
            let dir = base.join(tool.name());
            let pkg_dir = dir.join("node_modules").join(pkg);
            let bin_path = pkg_dir.join(bin);
            fs::create_dir_all(bin_path.parent().unwrap()).unwrap();
            fs::write(pkg_dir.join("package.json"), "{}").unwrap();
            fs::write(&bin_path, "stub").unwrap();
            assert_eq!(windows_npm_prefix_for(&dir, tool), Some(dir.clone()));
            for &other in crate::catalog::ALL_TOOLS {
                if other != tool {
                    assert_eq!(windows_npm_prefix_for(&dir, other), None);
                }
            }
        }

        // Fake shim directory without package.json / bin must be rejected so conflicts stay caught.
        let fake = base.join("fake");
        fs::create_dir_all(&fake).unwrap();
        fs::write(fake.join("opencode.cmd"), "@exit /b 1").unwrap();
        assert_eq!(windows_npm_prefix_for(&fake, Opencode), None);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn missing_blocked() {
        assert!(inspect(Opencode, Path::new("missing")).is_err())
    }
    #[test]
    fn classifies_unmanaged_sources_and_reads_npm_version_safely() {
        assert_eq!(
            classify_unmanaged_source(Path::new("/Users/a/scoop/shims/codex.exe"), None),
            ("scoop", "Scoop")
        );
        assert_eq!(
            classify_unmanaged_source(Path::new("/Users/a/.volta/bin/claude"), None),
            ("volta", "Volta")
        );
        assert_eq!(
            classify_unmanaged_source(Path::new("/Users/a/.local/share/pnpm/gemini"), None),
            ("pnpm", "pnpm")
        );
        assert_eq!(
            classify_unmanaged_source(Path::new("/Users/a/.bun/bin/qwen"), None),
            ("bun", "Bun")
        );
        assert_eq!(
            classify_unmanaged_source(Path::new("/Users/a/.cargo/bin/codex"), None),
            ("cargo", "Cargo")
        );
        assert_eq!(
            classify_unmanaged_source(
                Path::new("/usr/local/bin/codex"),
                Some(Path::new("/opt/homebrew/Caskroom/codex/0.180.0/codex"))
            ),
            ("homebrew", "Homebrew")
        );
        assert_eq!(
            classify_unmanaged_source(Path::new("/Users/a/.local/share/uv/tools/hermes"), None),
            ("python", "Python / uv")
        );
        assert_eq!(
            classify_unmanaged_source(Path::new("/opt/custom/bin/codex"), None),
            ("other", "其他目录")
        );

        let base = env::temp_dir().join(format!(
            "orbit-entry-ver-{}-{}",
            std::process::id(),
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        let pkg_dir = base.join("node_modules/@openai/codex");
        fs::create_dir_all(&pkg_dir).unwrap();
        fs::write(
            pkg_dir.join("package.json"),
            r#"{"name":"@openai/codex","version":"0.180.0"}"#,
        )
        .unwrap();
        assert_eq!(
            read_npm_pkg_version(&base, Codex, false).as_deref(),
            Some("0.180.0")
        );
        assert_eq!(read_npm_pkg_version(&base, Claude, false), None);

        // Pre-release or mismatched package name must be ignored safely.
        fs::write(
            pkg_dir.join("package.json"),
            r#"{"name":"@openai/codex","version":"0.181.0-alpha.1"}"#,
        )
        .unwrap();
        assert_eq!(read_npm_pkg_version(&base, Codex, false), None);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reveal_allowlist_only_permits_discovered_entries() {
        let allowed = vec![
            PathBuf::from(r"C:\Users\alice\AppData\Roaming\npm\codex.cmd"),
            PathBuf::from(r"C:\Users\alice\scoop\shims\codex.exe"),
        ];
        #[cfg(windows)]
        {
            assert!(is_allowed_reveal_target(
                r"c:\users\alice\appdata\roaming\npm\codex.cmd",
                &allowed
            ));
            assert!(is_allowed_reveal_target(
                r"C:/Users/alice/scoop/shims/codex.exe",
                &allowed
            ));
            assert!(!is_allowed_reveal_target(
                r"C:\Windows\System32\cmd.exe",
                &allowed
            ));
            assert!(!is_allowed_reveal_target(
                r"C:\Users\alice\AppData\Roaming\npm\other.cmd",
                &allowed
            ));
        }
        #[cfg(not(windows))]
        {
            let unix_allowed = vec![PathBuf::from("/opt/homebrew/bin/codex")];
            assert!(is_allowed_reveal_target(
                "/opt/homebrew/bin/codex",
                &unix_allowed
            ));
            assert!(!is_allowed_reveal_target("/etc/passwd", &unix_allowed));
        }
    }
    #[test]
    #[ignore]
    fn isolated() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".tmp")
            .join(format!(
                "fixture-{}-{}",
                std::process::id(),
                std::time::UNIX_EPOCH.elapsed().unwrap().as_millis()
            ));
        fs::create_dir_all(root.parent().unwrap()).unwrap();
        fs::create_dir(&root).unwrap();
        println!("fixture {}", root.display());
        let net = Network::new("auto").unwrap();
        let target = latest(Opencode, &net).unwrap().version;
        assert!(!crate::releases::one(Opencode, &target, &net)
            .unwrap()
            .body
            .is_empty());
        let task = Task::from_flag(false);
        npm(&task, Opencode, &root, "2.6.5", &net, &|_| {})
            .map_err(|(e, _, _)| e)
            .unwrap();
        let old = inspect(Opencode, &root).unwrap();
        assert_eq!(old.version, "2.6.5");
        assert!(upgrade(&task, Opencode, &net, &root, "2.6.4", &target, None, None, |_| panic!()).is_err());
        let new = upgrade(&task, Opencode, &net, &root, &old.version, &target, Some(&old.path), Some(old.channel), |s| {
            println!("{s}")
        })
        .unwrap();
        assert_eq!(old.path, new.path);
        println!("{} -> {}", old.version, new.version);
    }
}
