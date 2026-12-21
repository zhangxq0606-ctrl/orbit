use crate::network::Network;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};

// The bridge never receives a PID. Only the owner of the current job can stop it.
static ACTIVE: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);

pub struct Task(Arc<AtomicBool>);
impl Task {
    pub fn begin(id: String) -> Result<Self> {
        if id.is_empty() || id.len() > 128 {
            return Err("更新任务标识无效".into());
        }
        let mut active = ACTIVE.lock().map_err(|_| "更新状态不可用")?;
        if active.is_some() {
            return Err("已有任务执行中".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        *active = Some((id, flag.clone()));
        Ok(Self(flag))
    }

    fn requested(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    fn try_stop(&self, stop: impl FnOnce() -> std::io::Result<()>, stage: &impl Fn(&str)) -> bool {
        if !self.requested() {
            return false;
        }
        if stop().is_err() {
            self.0.store(false, Ordering::Release);
            stage("cancel_failed");
            return false;
        }
        true
    }

    fn finish(&self) {
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if active
            .as_ref()
            .is_some_and(|(_, flag)| Arc::ptr_eq(flag, &self.0))
        {
            *active = None;
        }
    }
}
impl Drop for Task {
    fn drop(&mut self) {
        self.finish();
    }
}

pub fn cancel_active(task_id: &str) -> Result<bool> {
    let active = ACTIVE.lock().map_err(|_| "更新状态不可用")?;
    if let Some((id, flag)) = active.as_ref() {
        if id == task_id {
            flag.store(true, Ordering::Release);
            return Ok(true);
        }
    }
    Ok(false)
}

pub type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Codex,
    Claude,
    Agy,
    Opencode,
    Kimi,
}
use Tool::*;
impl Tool {
    pub fn name(self) -> &'static str {
        match self {
            Codex => "codex",
            Claude => "claude",
            Agy => "agy",
            Opencode => "opencode",
            Kimi => "kimi",
        }
    }
    pub fn package(self) -> Option<(&'static str, &'static str)> {
        match self {
            Opencode => Some(("@opencode/cli", "bin/opencode.exe")),
            Kimi => Some(("@moonshot-ai/kimi-code", "dist/main.mjs")),
            _ => None,
        }
    }
    pub fn manual(self) -> &'static str {
        match self {
            Codex => "https://developers.openai.com/codex/cli/",
            Claude => "https://code.claude.com/docs/en/setup",
            Agy => "https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli",
            Opencode => "https://opencode.ai/docs/",
            Kimi => "https://moonshotai.github.io/kimi-code/en/guides/getting-started.html",
        }
    }
}
// Codex 与 macOS 上的 OpenCode / Kimi 既可能是 npm 全局安装，也可能是原生/脚本/Homebrew 安装；
// 仅当根目录确实具备 npm 前缀布局时按 npm 渠道管理，其余保持原生逻辑。
pub(crate) fn package_for(tool: Tool, root: &Path) -> Option<(&'static str, &'static str)> {
    if let Some((pkg, bin)) = tool.package() {
        let has_npm_layout = if cfg!(target_os = "macos") {
            root.join("lib/node_modules").is_dir()
        } else {
            root.join("node_modules").is_dir()
        };
        return if has_npm_layout { Some((pkg, bin)) } else { None };
    }
    if tool == Codex {
        let npm_entry = if cfg!(target_os = "macos") {
            root.join("lib/node_modules/@openai/codex/bin/codex.js")
        } else {
            root.join("node_modules/@openai/codex/bin/codex.js")
        };
        if npm_entry.is_file() {
            return Some(("@openai/codex", "bin/codex.js"));
        }
    }
    None
}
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

pub(crate) fn stable(s: &str) -> Result<Version> {
    let v = Version::parse(s).map_err(|_| "无法识别版本号")?;
    if !v.pre.is_empty() || !v.build.is_empty() {
        return Err("非稳定版请沿原渠道管理".into());
    }
    Ok(v)
}
fn response(net: &Network, url: &str) -> Result<impl Read> {
    match request(net, url) {
        Err(msg)
            if msg.starts_with("连接超时")
                || msg.starts_with("无法连接")
                || msg.starts_with("官方来源返回 HTTP 5") =>
        {
            std::thread::sleep(Duration::from_millis(400));
            request(net, url)
        }
        result => result,
    }
}
fn request(net: &Network, url: &str) -> Result<impl Read> {
    let r = net.client()?.get(url).send().map_err(|e| {
        if e.is_timeout() {
            "连接超时，请检查网络或代理"
        } else {
            "无法连接官方来源，请检查网络或代理"
        }
    })?;
    if !r.status().is_success() {
        if r.status().is_redirection() {
            return Err(format!(
                "官方来源发生地址跳转（HTTP {}），已停止自动跟随",
                r.status().as_u16()
            ));
        }
        if url.starts_with("https://api.github.com/")
            && matches!(r.status().as_u16(), 403 | 429)
            && r.headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|v| v == "0")
        {
            return Err("GitHub 请求次数已达上限，请稍后重试".into());
        }
        return Err(format!("官方来源返回 HTTP {}", r.status().as_u16()));
    }

    Ok(r.take(2_000_000))
}
pub(crate) fn get<T: serde::de::DeserializeOwned>(net: &Network, url: &str) -> Result<T> {
    serde_json::from_reader(response(net, url)?).map_err(|_| "官方响应格式异常".into())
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
    let mut buf = Vec::new();
    response(net, url)?
        .take(max_bytes)
        .read_to_end(&mut buf)
        .map_err(|_| "官方内容读取失败")?;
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
fn parse_codex_latest_location(loc: &str) -> Result<String> {
    let trimmed = loc.trim();
    let ver = trimmed
        .strip_prefix("https://github.com/openai/codex/releases/tag/rust-v")
        .or_else(|| trimmed.strip_prefix("/openai/codex/releases/tag/rust-v"))
        .ok_or("无法确认 Codex 稳定版")?;
    Ok(stable(ver)?.to_string())
}
fn codex_latest(net: &Network) -> Result<String> {
    let url = "https://github.com/openai/codex/releases/latest";
    let fetch = || -> Result<String> {
        let r = net.client()?.head(url).send().map_err(|e| {
            if e.is_timeout() {
                "连接超时，请检查网络或代理"
            } else {
                "无法连接官方来源，请检查网络或代理"
            }
        })?;
        if r.status().is_redirection() {
            let loc = r
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("Codex 发布页跳转缺少目标地址")?;
            return parse_codex_latest_location(loc);
        }
        Err(format!("官方来源返回 HTTP {}", r.status().as_u16()))
    };
    match fetch() {
        Err(msg)
            if msg.starts_with("连接超时")
                || msg.starts_with("无法连接")
                || msg.starts_with("官方来源返回 HTTP 5") =>
        {
            std::thread::sleep(Duration::from_millis(400));
            fetch()
        }
        result => result,
    }
}
pub fn latest(tool: Tool, net: &Network) -> Result<Release> {
    let version = match tool {
        Opencode | Kimi => {
            let (name, _) = tool.package().unwrap();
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
        }
        Codex => codex_latest(net)?,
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
fn home(key: &str) -> Result<PathBuf> {
    env::var_os(key)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("无法定位用户目录".into())
}

fn user_home() -> Result<PathBuf> {
    #[cfg(windows)]
    let primary = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"));
    #[cfg(not(windows))]
    let primary = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"));
    primary
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("无法定位用户目录".into())
}

fn user_home_str() -> Option<String> {
    user_home().ok().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(windows)]
fn scan_entries(t: Tool) -> Result<(PathBuf, Vec<PathBuf>)> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("当前仅验证 Windows x64".into());
    }
    let native_root = match t {
        Codex => Some(home("LOCALAPPDATA")?.join("Programs/OpenAI/Codex/bin")),
        Agy => Some(home("LOCALAPPDATA")?.join("agy/bin")),
        Claude => Some(home("USERPROFILE")?.join(".local/bin")),
        Kimi => Some(home("USERPROFILE")?.join(".kimi-code/bin")),
        _ => None,
    };
    let npm_root = if t.package().is_some() || t == Codex {
        Some(home("APPDATA")?.join("npm"))
    } else {
        None
    };
    let local_app = home("LOCALAPPDATA")?;
    let local_canon = local_app.canonicalize().unwrap_or(local_app);
    let native_canon = native_root.as_ref().and_then(|p| p.canonicalize().ok());
    let npm_canon = npm_root.as_ref().and_then(|p| p.canonicalize().ok());
    let mut chosen_root: Option<PathBuf> = None;
    let mut chosen_canon: Option<PathBuf> = None;
    let mut conflicts: Vec<PathBuf> = Vec::new();
    let names = if t == Opencode {
        vec!["opencode", "opencode2"]
    } else {
        vec![t.name()]
    };
    for d in env::split_paths(&env::var_os("PATH").unwrap_or_default()) {
        if t == Codex
            && d.starts_with(r"C:\Program Files\WindowsApps")
            && d.to_string_lossy().contains("OpenAI.Codex_")
        {
            continue;
        }
        let d_canon = d.canonicalize().ok();
        for n in &names {
            for ext in ["exe", "cmd", "ps1", "bat", "com"] {
                let candidate = d.join(format!("{n}.{ext}"));
                if !candidate.is_file() {
                    continue;
                }
                let mut matched_root: Option<PathBuf> = None;
                let mut matched_canon: Option<PathBuf> = None;
                if (t.package().is_some() || t == Codex)
                    && matches!(ext, "cmd" | "ps1")
                    && d_canon.is_some()
                    && d_canon == npm_canon
                {
                    matched_root = npm_root.clone();
                }
                if matched_root.is_none()
                    && t == Claude
                    && ext == "exe"
                    && d_canon
                        .as_deref()
                        .is_some_and(|dc| windows_winget_claude_dir_allowed(&local_canon, dc))
                    && matches!(windows_winget_claude_entry(&d), Ok(Some(_)))
                {
                    matched_root = Some(d.clone());
                    matched_canon = candidate
                        .canonicalize()
                        .ok()
                        .and_then(|real| real.parent().map(Path::to_path_buf));
                }
                if matched_root.is_none()
                    && native_root.is_some()
                    && ext == "exe"
                    && d_canon.is_some()
                    && d_canon == native_canon
                {
                    matched_root = native_root.clone();
                }
                if let Some(root) = matched_root {
                    let canon = matched_canon
                        .or_else(|| root.canonicalize().ok())
                        .unwrap_or_else(|| root.clone());
                    if chosen_root.is_none() {
                        chosen_root = Some(root);
                        chosen_canon = Some(canon);
                    } else if chosen_canon.as_ref() != Some(&canon)
                        && !conflicts.contains(&candidate)
                    {
                        conflicts.push(candidate);
                    }
                } else if !conflicts.contains(&candidate) {
                    conflicts.push(candidate);
                }
            }
        }
    }
    let Some(root) = chosen_root else {
        if let Some(first) = conflicts.first() {
            return Err(format!(
                "未在支持目录找到安装，另检测到其他入口：{}",
                first.display()
            ));
        }
        return Err("未检测到支持的安装".into());
    };
    Ok((root, conflicts))
}

#[cfg(target_os = "macos")]
fn macos_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if p.is_absolute() && !dirs.iter().any(|existing: &PathBuf| existing == &p) {
            dirs.push(p);
        }
    };
    if let Some(raw) = env::var_os("PATH") {
        for d in env::split_paths(&raw) {
            push_unique(d);
        }
    }
    if let Ok(h) = user_home() {
        push_unique(h.join(".local/bin"));
        push_unique(h.join(".opencode/bin"));
        push_unique(h.join(".kimi-code/bin"));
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
    push_unique(PathBuf::from("/opt/homebrew/bin"));
    push_unique(PathBuf::from("/usr/local/bin"));
    push_unique(PathBuf::from("/usr/bin"));
    push_unique(PathBuf::from("/bin"));
    dirs
}

#[cfg(target_os = "macos")]
fn macos_path_env() -> std::ffi::OsString {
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
        Codex => vec![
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
    })
}

#[cfg(target_os = "macos")]
fn scan_entries(t: Tool) -> Result<(PathBuf, Vec<PathBuf>)> {
    let names = if t == Opencode {
        vec!["opencode", "opencode2"]
    } else {
        vec![t.name()]
    };
    let supported_native = macos_supported_native_dirs(t)?
        .into_iter()
        .filter_map(|p| p.canonicalize().ok().or(Some(p)))
        .collect::<Vec<_>>();

    let mut chosen_root: Option<PathBuf> = None;
    let mut chosen_canon: Option<PathBuf> = None;
    let mut conflicts: Vec<PathBuf> = Vec::new();

    for d in macos_search_dirs() {
        for n in &names {
            let candidate = d.join(n);
            if !is_executable_file(&candidate) {
                continue;
            }
            let npm_spec = t.package().or(if t == Codex {
                Some(("@openai/codex", "bin/codex.js"))
            } else {
                None
            });
            if let Some((pkg, bin)) = npm_spec {
                if let Some(prefix) = macos_npm_prefix_for(&candidate, pkg, bin) {
                    let prefix_canon = prefix.canonicalize().ok().unwrap_or_else(|| prefix.clone());
                    if chosen_root.is_none() {
                        chosen_root = Some(prefix);
                        chosen_canon = Some(prefix_canon);
                    } else if chosen_canon.as_ref() != Some(&prefix_canon)
                        && !conflicts.contains(&candidate)
                    {
                        conflicts.push(candidate);
                    }
                    continue;
                }
            }
            // 不匹配 npm 前缀布局时按原生入口判断（脚本安装、Homebrew、独立二进制）。
            let d_canon = d.canonicalize().ok().unwrap_or_else(|| d.clone());
            let is_supported = supported_native.iter().any(|s| s == &d_canon);
            if is_supported && chosen_root.is_none() {
                chosen_root = Some(d.clone());
                chosen_canon = Some(d_canon);
            } else if chosen_canon.as_ref() != Some(&d_canon)
                && !conflicts.contains(&candidate)
            {
                conflicts.push(candidate);
            }
        }
    }

    let Some(root) = chosen_root else {
        if let Some(first) = conflicts.first() {
            return Err(format!(
                "未在支持目录找到安装，另检测到其他入口：{}",
                first.display()
            ));
        }
        return Err("未检测到支持的安装".into());
    };
    Ok((root, conflicts))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn scan_entries(_: Tool) -> Result<(PathBuf, Vec<PathBuf>)> {
    Err("当前仅支持 Windows x64 与 macOS".into())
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
pub fn quiet(exe: &Path) -> Command {
    let mut c = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.stdin(Stdio::null());
    c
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
fn node_dir() -> Result<PathBuf> {
    Ok(home("ProgramFiles")?.join("nodejs"))
}

#[cfg(any(windows, test))]
fn normalize_win_path(p: &Path) -> String {
    let raw = p.to_string_lossy().replace('/', "\\");
    raw.strip_prefix(r"\\?\")
        .unwrap_or(&raw)
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

// WinGet 在管理员/开发者模式下通过 Links\claude.exe 软链到 Packages\Anthropic.ClaudeCode_*；
// 普通非提权 Win11 无法创建软链时，WinGet 会直接把 Packages\Anthropic.ClaudeCode_* 加入 PATH。
#[cfg(any(windows, test))]
fn windows_winget_claude_dir_allowed(local_app_data: &Path, dir: &Path) -> bool {
    let base = normalize_win_path(local_app_data);
    let cand = normalize_win_path(dir);
    let links = format!("{base}\\microsoft\\winget\\links");
    let pkg_prefix = format!("{base}\\microsoft\\winget\\packages\\anthropic.claudecode_");
    cand == links || cand.starts_with(&pkg_prefix)
}

#[cfg(windows)]
fn windows_winget_claude_entry(root: &Path) -> Result<Option<PathBuf>> {
    let exe = root.join("claude.exe");
    if !exe.is_file() {
        return Ok(None);
    }
    let real = exe.canonicalize().map_err(|_| "无法定位文件")?;
    let local = home("LOCALAPPDATA")?;
    let local_c = local.canonicalize().unwrap_or(local);
    let prefix = format!(
        "{}\\microsoft\\winget\\packages\\anthropic.claudecode_",
        normalize_win_path(&local_c)
    );
    Ok(if normalize_win_path(&real).starts_with(&prefix) {
        Some(exe)
    } else {
        None
    })
}

#[cfg(windows)]
fn windows_winget_exe() -> Result<PathBuf> {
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
    Err("未找到 WinGet，请在终端运行 winget upgrade Anthropic.ClaudeCode 更新".into())
}

#[cfg(windows)]
pub fn inspect(tool: Tool, root: &Path) -> Result<Local> {
    let package = package_for(tool, root);
    let winget = if tool == Claude && package.is_none() {
        windows_winget_claude_entry(root)?
    } else {
        None
    };
    let is_winget = winget.is_some();
    let (exe, mut command, expected) = if let Some((pkg, bin)) = package {
        let base = format!("node_modules/{pkg}");
        let rel = format!("{base}/{bin}");
        let mut names = vec![tool.name()];
        if tool == Opencode {
            names.push("opencode2")
        }
        for n in names {
            for ext in ["cmd", "ps1"] {
                let file = format!("{n}.{ext}");
                if !root.join(&file).exists() && (ext == "ps1" || n != tool.name()) {
                    continue;
                }
                let script = fs::read_to_string(check_path(root, &file)?)
                    .map_err(|_| "无法读取 npm 入口")?;
                if !script.replace('\\', "/").contains(&rel) {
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
        let command = if tool == Kimi || pkg == "@openai/codex" {
            let mut c = quiet(&check_path(&node_dir()?, "node.exe")?);
            c.arg(&exe);
            c
        } else {
            quiet(&exe)
        };
        (exe, command, Some(p.version))
    } else if let Some(exe) = winget {
        (exe.clone(), quiet(&exe), None)
    } else {
        let exe = check_path(root, &format!("{}.exe", tool.name()))?;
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
fn macos_node_and_npm(root: &Path) -> Result<(PathBuf, PathBuf)> {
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
fn macos_homebrew_managed(real: &Path) -> bool {
    real.starts_with("/opt/homebrew/Caskroom/")
        || real.starts_with("/opt/homebrew/Cellar/")
        || real.starts_with("/usr/local/Caskroom/")
        || real.starts_with("/usr/local/Cellar/")
}

#[cfg(target_os = "macos")]
fn macos_brew(real: &Path) -> PathBuf {
    let prefix = if real.starts_with("/opt/homebrew/") {
        "/opt/homebrew"
    } else {
        "/usr/local"
    };
    PathBuf::from(prefix).join("bin/brew")
}

#[cfg(target_os = "macos")]
fn macos_homebrew_cask(tool: Tool, real: &Path) -> Option<&'static str> {
    let token = real.to_str()?.split("/Caskroom/").nth(1)?.split('/').next()?;
    match (tool, token) {
        (Codex, "codex") => Some("codex"),
        (Agy, "antigravity-cli") => Some("antigravity-cli"),
        (Claude, "claude-code") => Some("claude-code"),
        (Claude, "claude-code@latest") => Some("claude-code@latest"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn macos_homebrew_formula(tool: Tool, real: &Path) -> Option<&'static str> {
    let token = real.to_str()?.split("/Cellar/").nth(1)?.split('/').next()?;
    match (tool, token) {
        (Opencode, "opencode-v2") => Some("anomalyco/tap/opencode-v2"),
        (Opencode, "opencode") => Some("opencode"),
        (Kimi, "kimi-code") => Some("kimi-code"),
        _ => None,
    }
}

fn native_update_args(tool: Tool) -> &'static [&'static str] {
    match tool {
        Opencode => &["upgrade"],
        Kimi => &["upgrade", "--yes"],
        _ => &["update"],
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
        let target = root.join(&base).join(bin);
        if !target.is_file() {
            return Err("安装文件缺失，已停止操作".into());
        }
        let target_canon = target.canonicalize().map_err(|_| "无法定位文件")?;
        let mut names = vec![tool.name()];
        if tool == Opencode {
            names.push("opencode2");
        }
        let mut matched_any = false;
        for n in names {
            let link = root.join("bin").join(n);
            if !link.exists() {
                continue;
            }
            if link.canonicalize().map_err(|_| "无法定位入口")? != target_canon {
                return Err("入口与官方包不匹配".into());
            }
            matched_any = true;
        }
        if !matched_any {
            return Err("安装入口缺失".into());
        }
        let command = if tool == Kimi || pkg == "@openai/codex" {
            let (node, _) = macos_node_and_npm(root)?;
            let mut c = quiet(&node);
            c.arg(&target);
            c
        } else {
            quiet(&target)
        };
        (target, command, Some(p.version))
    } else {
        let exe = root.join(tool.name());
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
        let real = root.join(tool.name()).canonicalize().ok();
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
pub fn inspect(_: Tool, _: Path) -> Result<Local> {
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

fn classify_registry(config: &str, scope: &str) -> RegistryPolicy {
    let mut global = None;
    let mut scoped = None;
    for line in config.lines() {
        if let Some(value) = line.strip_prefix("registry=") {
            global = Some(value.trim());
        }
        if let Some(value) = line.strip_prefix(&format!("{scope}=")) {
            scoped = Some(value.trim());
        }
    }
    let scope_ok = matches!(
        scoped,
        Some("undefined" | "https://registry.npmjs.org/" | "https://registry.npmjs.org")
    );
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
fn official(config: &str, scope: &str) -> bool {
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
fn read_stream_tail(
    mut r: impl Read,
    limit: usize,
    tx: mpsc::SyncSender<Option<String>>,
    profile: Option<String>,
) -> Vec<u8> {
    let mut tail = Vec::new();
    let mut line_buf = Vec::new();
    let mut buf = [0u8; 4096];
    let mut redactor = LogRedactor::default();
    let mut flush_line =
        |buf: &mut Vec<u8>, tx: &mpsc::SyncSender<Option<String>>, profile: Option<&str>| {
            if buf.is_empty() {
                return;
            }
            let raw = String::from_utf8_lossy(buf);
            let cleaned = strip_ansi(&raw);
            let mut redacted = redactor.line(&cleaned, profile);
            if buf.len() > 4096 {
                redacted = "[超长输出已隐藏]".into();
            }
            // Bound the retained diagnostics only after masking complete lines.
            tail.extend_from_slice(redacted.as_bytes());
            tail.push(b'\n');
            if tail.len() > limit {
                tail.drain(..tail.len() - limit);
            }
            let trimmed = redacted.trim();
            if !trimmed.is_empty() {
                let mut clipped: String = trimmed.chars().take(120).collect();
                if trimmed.chars().count() > 120 {
                    clipped.push('…');
                }
                let _ = tx.try_send(Some(clipped));
            }
            buf.clear();
        };
    loop {
        match r.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let slice = &buf[..n];
                let mut emitted_line = false;
                for &b in slice {
                    if b == b'\n' || b == b'\r' {
                        if !line_buf.is_empty() {
                            flush_line(&mut line_buf, &tx, profile.as_deref());
                            emitted_line = true;
                        }
                    } else if line_buf.len() <= 4096 {
                        line_buf.push(b);
                    }
                }
                if !emitted_line {
                    let _ = tx.try_send(None);
                }
            }
        }
    }
    flush_line(&mut line_buf, &tx, profile.as_deref());
    tail
}
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for ch in chars.by_ref() {
                    if ('@'..='~').contains(&ch) {
                        break;
                    }
                }
            }
            continue;
        }
        if c == '\n' || c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}
#[derive(Default)]
struct LogRedactor {
    pending: bool,
    private_key: bool,
}

impl LogRedactor {
    fn line(&mut self, line: &str, profile: Option<&str>) -> String {
        let lower = line.trim().to_ascii_lowercase();
        if lower.is_empty() {
            return String::new();
        }
        if lower.contains("-----begin") && lower.contains("private key") {
            self.private_key = true;
        }
        if self.private_key {
            self.private_key = !lower.contains("-----end");
            return "[已隐藏]".into();
        }
        let key: String = lower.chars().filter(char::is_ascii_alphanumeric).collect();
        let labeled = [
            "password",
            "passwd",
            "token",
            "secret",
            "apikey",
            "authorization",
            "bearer",
            "credential",
            "cookie",
            "privatekey",
            "accesskey",
            "proxyauth",
        ]
        .iter()
        .any(|label| key.contains(label));
        let hide = self.pending
            || labeled
            || lower.contains("://") && lower.contains(['@', '?', '#'])
            || [
                "basic ",
                "sk-",
                "ghp_",
                "gho_",
                "ghu_",
                "ghs_",
                "github_pat_",
                "npm_",
                "_auth",
                "auth:",
                "auth=",
            ]
            .iter()
            .any(|prefix| lower.contains(prefix));
        self.pending = hide
            && (lower.ends_with([':', '='])
                || lower.ends_with("bearer")
                || lower.ends_with("basic"));
        if hide {
            return "[已隐藏]".into();
        }
        let mut s = line.trim_end().to_owned();
        if let Some(p) = profile.filter(|p| p.len() > 3) {
            let placeholder = if p.contains('\\') { "%USERPROFILE%" } else { "~" };
            for needle in [p.to_owned(), p.replace('\\', "/")] {
                let lower_needle = needle.to_ascii_lowercase();
                loop {
                    let Some(pos) = s.to_ascii_lowercase().find(&lower_needle) else {
                        break;
                    };
                    s.replace_range(pos..pos + needle.len(), placeholder);
                }
            }
        }
        s
    }
}

pub(crate) fn sanitize_diag(raw: &str, profile: Option<&str>) -> String {
    let cleaned = strip_ansi(raw);
    let mut redactor = LogRedactor::default();
    let mut lines: Vec<String> = cleaned
        .lines()
        .map(|l| redactor.line(l, profile))
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.len() > 8 {
        lines.drain(..lines.len() - 8);
    }
    let mut out = String::new();
    for line in lines {
        let mut clipped: String = line.chars().take(160).collect();
        if line.chars().count() > 160 {
            clipped.push('…');
        }
        if !out.is_empty() {
            if out.chars().count() + 1 + clipped.chars().count() > 600 {
                break;
            }
            out.push('\n');
        }
        out.push_str(&clipped);
    }
    out
}
pub(crate) struct StreamResult {
    pub status: std::process::ExitStatus,
    pub out: String,
    err: String,
    cancelled: bool,
}

const UPDATE_LIMIT: Duration = Duration::from_secs(15 * 60);
const STOP_LIMIT: Duration = Duration::from_secs(4);

const PROBE_OUTPUT_LIMIT: usize = 64 * 1024;

pub(crate) fn probe(cmd: &mut Command, seconds: u64) -> Result<StreamResult> {
    run_process(
        cmd,
        None,
        Duration::from_secs(seconds),
        false,
        &|_| {},
        PROBE_OUTPUT_LIMIT,
        None,
    )
}

#[cfg(unix)]
pub(crate) fn probe_with_limit(
    cmd: &mut Command,
    seconds: u64,
    output_limit: usize,
) -> Result<StreamResult> {
    run_process(
        cmd,
        None,
        Duration::from_secs(seconds),
        false,
        &|_| {},
        output_limit,
        None,
    )
}

fn run_process(
    cmd: &mut Command,
    task: Option<&Task>,
    timeout: Duration,
    stream: bool,
    stage: &impl Fn(&str),
    output_limit: usize,
    meter: Option<&crate::meter::TrafficMeter>,
) -> Result<StreamResult> {
    if task.is_some_and(Task::requested) {
        return Err("已中止，未启动命令".into());
    }
    cmd.stdout(Stdio::piped()).stderr(if stream {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    let (job, mut child) =
        crate::job::Job::spawn(cmd).map_err(|_| "无法安全启动子进程，请检查系统权限")?;
    let started = Instant::now();
    if stream {
        stage("updating");
    }
    let (tx, rx) = mpsc::sync_channel(128);
    let (done, outputs) = mpsc::channel();
    let profile = user_home_str();
    let read = |mut pipe: Box<dyn Read + Send>, stderr: bool| {
        let (tx, done, profile) = (tx.clone(), done.clone(), profile.clone());
        std::thread::spawn(move || {
            // Probes use raw output internally only. Never expose it to the log channel.
            let output = if stream {
                Ok(read_stream_tail(pipe, 64 * 1024, tx, profile))
            } else {
                let mut bytes = Vec::new();
                pipe.by_ref()
                    .take(output_limit as u64 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "无法读取检查结果")
                    .and_then(|_| {
                        if bytes.len() > output_limit {
                            Err("检查输出过长")
                        } else {
                            Ok(bytes)
                        }
                    })
            };
            let _ = done.send((stderr, output));
        });
    };
    read(Box::new(child.stdout.take().unwrap()), false);
    if let Some(pipe) = child.stderr.take() {
        read(Box::new(pipe), true);
    }
    drop(done);
    drop(tx);
    let mut last_emit = started - Duration::from_secs(2);
    let mut last_net = started;
    let mut prev_bytes = 0u64;
    let mut smooth_bps = 0u64;
    let mut zero_ticks = 0u8;
    let mut pending_line = None;
    let mut saw_bytes = false;
    let mut stopping: Option<Instant> = None;
    let mut timed_out = false;
    let status = loop {
        for ev in rx.try_iter().take(128) {
            saw_bytes = true;
            if let Some(line) = ev {
                pending_line = Some(line);
            }
        }
        if stream {
            if let Some(m) = meter {
                if last_net.elapsed() >= Duration::from_millis(500) {
                    let dt = last_net.elapsed().as_secs_f64().max(0.1);
                    let total = m.downloaded();
                    let delta = total.saturating_sub(prev_bytes);
                    prev_bytes = total;
                    last_net = Instant::now();
                    if delta > 0 {
                        let inst = (delta as f64 / dt).round() as u64;
                        smooth_bps = if smooth_bps == 0 {
                            inst
                        } else {
                            (smooth_bps * 3 + inst * 7) / 10
                        };
                        zero_ticks = 0;
                        saw_bytes = true;
                    } else {
                        zero_ticks = zero_ticks.saturating_add(1);
                        if zero_ticks >= 2 {
                            smooth_bps = 0;
                        }
                    }
                    if total > 0 {
                        stage(&format!("net:{total}:{smooth_bps}"));
                    }
                }
            }
        }
        if saw_bytes && last_emit.elapsed() >= Duration::from_millis(900) {
            if let Some(line) = pending_line.take() {
                stage(&format!("live:{line}"));
            } else {
                stage("ping");
            }
            saw_bytes = false;
            last_emit = Instant::now();
        }
        if let Some(status) = child.try_wait().map_err(|_| "无法确认命令退出状态")? {
            if job.active().map_err(|_| "无法确认子进程退出状态")? == 0 {
                break status;
            }
        }
        if let Some(stop) = stopping {
            if stop.elapsed() >= STOP_LIMIT {
                return Err("未确认进程退出，请关闭对应 CLI 并重新检查安装".into());
            }
        } else {
            timed_out = started.elapsed() >= timeout;
            if timed_out {
                job.stop()
                    .map_err(|_| "命令超时且未确认退出，请关闭对应 CLI 并重新检查安装")?;
                stopping = Some(Instant::now());
            } else if task.is_some_and(|t| t.try_stop(|| job.stop(), stage)) {
                stopping = Some(Instant::now());
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    if timed_out {
        return Err("命令超时，已停止进程".into());
    }
    let mut result = StreamResult {
        status,
        out: String::new(),
        err: String::new(),
        cancelled: stopping.is_some(),
    };
    for _ in 0..if stream { 2 } else { 1 } {
        let (stderr, bytes) = outputs
            .recv_timeout(Duration::from_secs(1))
            .map_err(|_| "命令已退出，但无法收齐输出")?;
        let text = String::from_utf8_lossy(&bytes?).into_owned();
        if stderr {
            result.err = text;
        } else {
            result.out = text;
        }
    }
    Ok(result)
}

fn emit_diag(raw: &str, stage: &impl Fn(&str)) {
    let profile = user_home_str();
    let diag = sanitize_diag(raw, profile.as_deref());
    if !diag.is_empty() {
        stage(&format!("diag:{diag}"));
    }
}

fn resolve_node_and_npm(root: &Path) -> Result<(PathBuf, PathBuf)> {
    #[cfg(windows)]
    {
        let _ = root;
        let dir = PathBuf::from(env::var_os("ProgramFiles").ok_or("未找到 Node.js")?).join("nodejs");
        let node = check_path(&dir, "node.exe")?;
        let js = check_path(&dir, "node_modules/npm/bin/npm-cli.js")?;
        Ok((node, js))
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

fn npm(
    task: &Task,
    tool: Tool,
    root: &Path,
    target: &str,
    net: &Network,
    stage: &impl Fn(&str),
) -> std::result::Result<(String, bool), (String, String, bool)> {
    stable(target).map_err(|e| (e, String::new(), false))?;
    let (pkg, _) = package_for(tool, root)
        .ok_or_else(|| ("渠道不匹配".to_string(), String::new(), false))?;
    let scope = format!("{}:registry", pkg.split('/').next().unwrap());
    let (node, js) = resolve_node_and_npm(root).map_err(|e| (e, String::new(), false))?;
    stage("info:正在核对 npm 软件源");
    let mut cfg_cmd = quiet(&node);
    #[cfg(target_os = "macos")]
    cfg_cmd.env("PATH", macos_path_env());
    let config = run_process(
        cfg_cmd
            .arg(&js)
            .current_dir(root)
            .args(["config", "get", "registry", &scope, "--global"]),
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
    let reg_policy = classify_registry(&config.out, &scope);
    if reg_policy == RegistryPolicy::Blocked {
        return Err((
            "当前 npm 源与官方查询来源不一致，未切换源，请沿原渠道更新".into(),
            String::new(),
            false,
        ));
    }
    if reg_policy == RegistryPolicy::PublicMirror {
        stage("info:检测到本机使用公共镜像源，本次更新临时使用官方 npm 源（未改动本机配置）");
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
    .map_err(|e| (format!("npm 更新失败：{e}"), String::new(), false))?;
    let raw = if res.err.trim().is_empty() {
        res.out
    } else {
        res.err
    };
    if res.cancelled {
        return Err(("已中止本次更新".into(), raw, true));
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
    } else if raw.contains("EPERM") || raw.contains("EBUSY") {
        "文件可能正被占用或缺少权限"
    } else {
        "npm 未完成安装，请检查软件源和本机环境"
    };
    Err((msg.into(), raw, false))
}
pub fn upgrade(
    task: &Task,
    tool: Tool,
    net: &Network,
    root: &Path,
    from: &str,
    target: &str,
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
    if stable(target)? <= stable(from)? || latest(tool, net)?.version != target {
        return Err("安装状态或发布版本已变，请重新检查".into());
    }
    check_cancel()?;
    if inspect(tool, root)?.version != from {
        return Err("安装状态或发布版本已变，请重新检查".into());
    }
    check_cancel()?;
    if crate::safety::in_use(tool, root)? {
        return Err("检测到此安装正在运行。请保存工作并退出对应 CLI 后重试。".into());
    }
    check_cancel()?;
    let (result, raw_output, cancelled) = if package_for(tool, root).is_some() {
        match npm(task, tool, root, target, net, &stage) {
            Ok((raw, c)) => (Ok(()), raw, c),
            Err((msg, raw, c)) => (Err(msg), raw, c),
        }
    } else {
        let update_args = native_update_args(tool);
        #[cfg(windows)]
        let (mut command, extra_args, use_meter): (Command, &'static [&'static str], bool) = {
            if tool == Claude && windows_winget_claude_entry(root)?.is_some() {
                let winget = windows_winget_exe()?;
                let mut c = quiet(&winget);
                c.args([
                    "upgrade",
                    "--id",
                    "Anthropic.ClaudeCode",
                    "--exact",
                    "--silent",
                    "--accept-package-agreements",
                    "--accept-source-agreements",
                    "--disable-interactivity",
                ]);
                (c, &[], false)
            } else {
                (
                    quiet(&check_path(root, &format!("{}.exe", tool.name()))?),
                    update_args,
                    true,
                )
            }
        };
        #[cfg(target_os = "macos")]
        let (mut command, extra_args, use_meter): (Command, &'static [&'static str], bool) = {
            let exe = root.join(tool.name());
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
                let raw = if res.err.trim().is_empty() {
                    res.out
                } else {
                    res.err
                };
                if res.cancelled {
                    (Err("已中止本次更新".into()), raw, true)
                } else if res.status.success() {
                    (Ok(()), raw, false)
                } else {
                    (
                        Err("官方更新命令未完成，请检查网络、权限与运行中任务".into()),
                        raw,
                        false,
                    )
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
    let checked = verify(result, now, target);
    if checked.is_err() {
        emit_diag(&raw_output, &stage);
    }
    checked
}
fn verify(result: Result<()>, now: Local, target: &str) -> Result<Local> {
    result.map_err(|m| format!("{m}。实际版本 {}", now.version))?;
    if now.version != target {
        return Err(format!("未升至目标版本，实际版本为 {}", now.version));
    }
    Ok(now)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uncertain_registry_blocked() {
        let official = |s: &str| super::official(s, "@opencode:registry");
        let base = "registry=https://registry.npmjs.org/\r\n@opencode:registry=";
        assert!(official(&format!("{base}undefined")));
        assert!(!official(&format!("{base}https://example.org")));
        assert!(!official(""));

        /* 常见公共镜像仅在未覆写私有作用域时允许当次临时切官方源 */
        assert_eq!(
            classify_registry(
                "registry=https://registry.npmmirror.com/\r\n@opencode:registry=undefined",
                "@opencode:registry"
            ),
            RegistryPolicy::PublicMirror
        );
        assert_eq!(
            classify_registry(
                "registry=https://registry.npmmirror.com/\r\n@opencode:registry=https://corp.internal/npm/",
                "@opencode:registry"
            ),
            RegistryPolicy::Blocked
        );
        assert_eq!(
            classify_registry(
                "registry=https://private.corp.local/\r\n@opencode:registry=undefined",
                "@opencode:registry"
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
        let task = Task(Arc::new(AtomicBool::new(false)));
        for cancel in [false, true] {
            #[cfg(windows)]
            let mut cmd = {
                let mut c = quiet(&node_dir().unwrap().join("node.exe"));
                c.args(["-e", "setTimeout(()=>{},30000)"]);
                c
            };
            #[cfg(unix)]
            let mut cmd = {
                let mut c = quiet(Path::new("/bin/sleep"));
                c.arg("30");
                c
            };
            let flag = task.0.clone();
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
        let task = Task(Arc::new(AtomicBool::new(true)));
        let event = std::cell::Cell::new(false);
        assert!(
            !task.try_stop(|| Err(std::io::ErrorKind::PermissionDenied.into()), &|e| {
                event.set(e == "cancel_failed")
            })
        );
        assert!(event.get() && !task.requested());
        task.0.store(true, Ordering::Release);
        assert!(task.try_stop(|| Ok(()), &|_| panic!()));
    }

    #[test]
    #[cfg(any(windows, unix))]
    fn closing_owner_handle_stops_the_command() {
        #[cfg(windows)]
        let mut cmd = {
            let mut c = quiet(&node_dir().unwrap().join("node.exe"));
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
        let local = || Local {
            version: "2.6.5".into(),
            path: "test".into(),
            channel: "native",
            conflict: None,
        };
        assert!(verify(Ok(()), local(), "2.6.6").is_err());
        assert!(verify(Err("failed".into()), local(), "2.6.5").is_err());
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
    fn parses_codex_latest_location() {
        assert_eq!(
            parse_codex_latest_location(
                "https://github.com/openai/codex/releases/tag/rust-v0.179.0"
            )
            .unwrap(),
            "0.179.0"
        );
        assert_eq!(
            parse_codex_latest_location("/openai/codex/releases/tag/rust-v0.179.0").unwrap(),
            "0.179.0"
        );
        for bad in [
            "https://evil.example/openai/codex/releases/tag/rust-v0.179.0",
            "https://github.com/openai/codex/releases/tag/rust-v0.180.0-alpha.15",
            "https://github.com/openai/codex/releases/tag/v0.179.0",
            "https://github.com/openai/codex/releases/tag/rust-v0.179.0?x=1",
        ] {
            assert!(
                parse_codex_latest_location(bad).is_err(),
                "should reject {bad}"
            );
        }
    }
    #[test]
    fn winget_claude_dir_accepts_links_and_packages_fallback() {
        let local = Path::new(concat!("C:", "\\Users\\alice\\AppData\\Local"));
        let links = Path::new(concat!(
            "C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Links"
        ));
        let pkg = Path::new(concat!(
            "\\\\?\\C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe"
        ));
        let other = Path::new(concat!(
            "C:",
            "\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Other.Tool_123"
        ));
        let random = Path::new(concat!("C:", "\\Tools\\bin"));
        assert!(windows_winget_claude_dir_allowed(local, links));
        assert!(windows_winget_claude_dir_allowed(local, pkg));
        assert!(!windows_winget_claude_dir_allowed(local, other));
        assert!(!windows_winget_claude_dir_allowed(local, random));
    }

    #[test]
    fn missing_blocked() {
        assert!(inspect(Opencode, Path::new("missing")).is_err())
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
        let task = Task(Arc::new(AtomicBool::new(false)));
        npm(&task, Opencode, &root, "2.6.5", &net, &|_| {})
            .map_err(|(e, _, _)| e)
            .unwrap();
        let old = inspect(Opencode, &root).unwrap();
        assert_eq!(old.version, "2.6.5");
        assert!(upgrade(&task, Opencode, &net, &root, "2.6.4", &target, |_| panic!()).is_err());
        let new = upgrade(&task, Opencode, &net, &root, &old.version, &target, |s| {
            println!("{s}")
        })
        .unwrap();
        assert_eq!(old.path, new.path);
        println!("{} -> {}", old.version, new.version);
    }
}
