#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod app_updater;
mod catalog;
mod config_store;
mod context;
mod engine;
mod job;
mod jsonc;
mod lifecycle;
mod meter;
mod network;
mod process;
mod releases;
mod safety;
mod summaries;

use engine::{Local, Release, Result, Tool};
use network::Network;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, AppHandle, Manager};

static BUSY: AtomicBool = AtomicBool::new(false);
static QUEUE_BUSY: AtomicBool = AtomicBool::new(false);
static SHOWN: AtomicBool = AtomicBool::new(false);
static APP_UPDATE_CANCEL: AtomicBool = AtomicBool::new(false);
static APP_UPDATE_BUSY: AtomicBool = AtomicBool::new(false);

struct AppUpdateGuard;
impl Drop for AppUpdateGuard {
    fn drop(&mut self) {
        APP_UPDATE_BUSY.store(false, Ordering::SeqCst);
    }
}

struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

fn cache_root(app: &AppHandle) -> Result<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(&app.config().identifier))
        .or_else(|| app.path().app_cache_dir().ok())
        .ok_or_else(|| "无法定位缓存".into())
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(cache_root(app)?.join("cache"))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_extension(format!("tmp-{}-{stamp}", std::process::id()));
    let mut f = OpenOptions::new().create_new(true).write(true).open(&tmp)?;
    if let Err(err) = f.write_all(bytes).and_then(|_| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    drop(f);
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Append a redacted diagnostic line to rolling `<cache>/logs/orbit.log` (max 256 KB, 1 backup)
/// so Windows release GUI builds (`windows_subsystem = "windows"`) do not drop diagnostics.
fn log_diag(app: Option<&AppHandle>, msg: &str) {
    let profile = engine::user_home_str();
    let cleaned = process::sanitize_diag(msg, profile.as_deref());
    if cleaned.is_empty() {
        return;
    }
    #[cfg(debug_assertions)]
    eprintln!("[orbit] {cleaned}");

    let Some(dir) = app
        .and_then(|a| cache_root(a).ok())
        .map(|p| p.join("logs"))
    else {
        return;
    };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let log_path = dir.join("orbit.log");
    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len() > 256 * 1024 {
            let prev = dir.join("orbit.log.1");
            let _ = fs::remove_file(&prev);
            let _ = fs::rename(&log_path, &prev);
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = writeln!(f, "[{ts}] {cleaned}");
    }
}

async fn worker<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "后台任务异常退出")?
}

#[tauri::command]
async fn local(tool: Tool) -> Result<Local> {
    worker(move || engine::locate(tool)).await
}

#[tauri::command]
async fn release(app: AppHandle, tool: Tool, proxy: String, cached: bool) -> Result<Release> {
    worker(move || {
        let new_path = cache_dir(&app)?.join(format!("{}-v2.json", tool.name()));
        let legacy_path = cache_root(&app)?.join(format!("{}-v2.json", tool.name()));
        if cached {
            let raw = fs::read(&new_path)
                .or_else(|_| fs::read(&legacy_path))
                .map_err(|_| "尚无缓存")?;
            return serde_json::from_slice(&raw).map_err(|_| "缓存格式异常".into());
        }
        let r = engine::latest(tool, &Network::new(&proxy)?)?;
        if let Ok(bytes) = serde_json::to_vec(&r) {
            if write_atomic(&new_path, &bytes).is_err() {
                log_diag(Some(&app), "版本缓存写入失败");
            }
        }
        Ok(r)
    })
    .await
}

#[tauri::command]
async fn notes(tool: Tool, proxy: String, version: String) -> Result<releases::Note> {
    worker(move || releases::one(tool, &version, &Network::new(&proxy)?)).await
}

#[tauri::command]
async fn summary(tool: Tool, proxy: String, version: String) -> Result<Option<summaries::Summary>> {
    worker(move || summaries::one(tool, &version, &Network::new(&proxy)?)).await
}

#[tauri::command]
async fn proxy_down(proxy: String, tool: Tool) -> Result<bool> {
    worker(move || Ok(Network::new(&proxy)?.disconnected(tool))).await
}

#[tauri::command]
fn release_page(tool: Tool, version: String) -> Result<()> {
    open_url(&releases::page(tool, &version)?)
}

#[tauri::command]
fn set_queue_busy(active: bool) {
    QUEUE_BUSY.store(active, Ordering::SeqCst);
}

#[tauri::command]
async fn update(
    app: AppHandle,
    tool: Tool,
    proxy: String,
    from: String,
    target: String,
    task_id: String,
    progress: Channel<String>,
) -> Result<Local> {
    BUSY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有任务执行中")?;
    let guard = Guard;
    let task = engine::Task::begin(task_id)?;
    worker(move || {
        let _hold = guard;
        let _lock = safety::acquire(&cache_root(&app)?)?;
        engine::upgrade(
            &task,
            tool,
            &Network::new(&proxy)?,
            &engine::prefix(tool)?,
            &from,
            &target,
            |s| {
                if progress.send(s.to_string()).is_err() {
                    log_diag(Some(&app), "进度通道中断");
                }
            },
        )
    })
    .await
}

#[tauri::command]
fn cancel_update(task_id: String) -> Result<bool> {
    engine::cancel_active(&task_id)
}

#[tauri::command]
async fn install_plan(tool: Tool) -> Result<lifecycle::InstallPlan> {
    worker(move || Ok(lifecycle::install_plan(tool))).await
}

#[tauri::command]
async fn install_tool(
    app: AppHandle,
    tool: Tool,
    proxy: String,
    target: String,
    task_id: String,
    progress: Channel<String>,
) -> Result<Local> {
    BUSY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有任务执行中")?;
    let guard = Guard;
    let task = engine::Task::begin(task_id)?;
    worker(move || {
        let _hold = guard;
        let _lock = safety::acquire(&cache_root(&app)?)?;
        lifecycle::install(&task, tool, &Network::new(&proxy)?, &target, |s| {
            if progress.send(s.to_string()).is_err() {
                log_diag(Some(&app), "安装进度通道中断");
            }
        })
    })
    .await
}

#[tauri::command]
async fn uninstall_tool(
    app: AppHandle,
    tool: Tool,
    task_id: String,
    progress: Channel<String>,
) -> Result<()> {
    BUSY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有任务执行中")?;
    let guard = Guard;
    let task = engine::Task::begin(task_id)?;
    worker(move || {
        let _hold = guard;
        let _lock = safety::acquire(&cache_root(&app)?)?;
        lifecycle::uninstall(&task, tool, |s| {
            if progress.send(s.to_string()).is_err() {
                log_diag(Some(&app), "卸载进度通道中断");
            }
        })
    })
    .await
}

#[tauri::command]
async fn check_app_update(proxy: String) -> Result<Option<lifecycle::AppUpdate>> {
    worker(move || lifecycle::check_app_update(&Network::new(&proxy)?)).await
}

#[tauri::command]
async fn download_app_update(
    app: AppHandle,
    version: String,
    proxy: String,
    progress: Channel<String>,
) -> Result<app_updater::DownloadedUpdate> {
    APP_UPDATE_BUSY
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有应用更新正在下载")?;
    APP_UPDATE_CANCEL.store(false, Ordering::SeqCst);
    let guard = AppUpdateGuard;
    worker(move || {
        let _hold = guard;
        let dir = cache_root(&app)?;
        let net = Network::new(&proxy)?;
        app_updater::download_verified(&dir, &version, &net, &APP_UPDATE_CANCEL, |s| {
            let _ = progress.send(s.to_string());
        })
    })
    .await
}

#[tauri::command]
fn cancel_app_update() {
    APP_UPDATE_CANCEL.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn install_app_update(app: AppHandle, file_name: String) -> Result<()> {
    let dir = cache_root(&app)?;
    let path = app_updater::resolve_install_path(
        &dir,
        &file_name,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )?;
    #[cfg(target_os = "windows")]
    if BUSY.load(Ordering::SeqCst) || QUEUE_BUSY.load(Ordering::SeqCst) {
        return Err("当前有 CLI 正在更新，请等待完成后再安装新版 Orbit".into());
    }
    let should_exit = app_updater::launch_installer(&path)?;
    if should_exit {
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
fn open_app_update_asset(version: String) -> Result<()> {
    let ver = engine::stable(&version)?;
    let suffix = app_updater::platform_asset_suffix(std::env::consts::OS, std::env::consts::ARCH)
        .ok_or("当前系统暂不支持直接下载，请前往发布页")?;
    let url = format!(
        "https://github.com/zhangxq0606-ctrl/orbit/releases/download/v{ver}/Orbit_{ver}{suffix}"
    );
    open_url(&url)
}

#[tauri::command]
async fn diagnose(proxy: String) -> Result<String> {
    worker(move || {
        let net = Network::new(&proxy)?;
        let client = net.client()?;
        let started = std::time::Instant::now();
        let probe = |url: &str, head: bool, allow_redirect: bool| -> std::result::Result<(), String> {
            let req = if head {
                client.head(url)
            } else {
                client.get(url)
            };
            match req.send() {
                Ok(r) if r.status().is_success() || (allow_redirect && r.status().is_redirection()) => Ok(()),
                Ok(r) => Err(format!("HTTP {}", r.status().as_u16())),
                Err(_) => Err("连接失败".to_owned()),
            }
        };
        let (npm, gh) = std::thread::scope(|s| {
            let a = s.spawn(|| probe("https://registry.npmjs.org/-/ping", false, false));
            let b = s.spawn(|| probe("https://github.com", true, true));
            (
                a.join().unwrap_or_else(|_| Err("检查异常".to_owned())),
                b.join().unwrap_or_else(|_| Err("检查异常".to_owned())),
            )
        });
        let ms = started.elapsed().as_millis();
        match (npm, gh) {
            (Ok(()), Ok(())) => Ok(format!("{} · npm 源与 GitHub 均可达（{ms} ms）", net.label)),
            (Ok(()), Err(e)) => Err(format!("{} · npm 源可达，GitHub 不可达（{e}）", net.label)),
            (Err(e), Ok(())) => Err(format!("{} · GitHub 可达，npm 源不可达（{e}）", net.label)),
            (Err(_), Err(_)) => Err(format!(
                "{} · npm 源与 GitHub 均不可达，请检查网络或代理设置",
                net.label
            )),
        }
    })
    .await
}

#[tauri::command]
fn official_page(tool: Tool) -> Result<()> {
    open_url(tool.manual())
}

#[tauri::command]
fn project_link(kind: String) -> Result<()> {
    let url = match kind.as_str() {
        "repo" => "https://github.com/zhangxq0606-ctrl/orbit",
        "releases" => "https://github.com/zhangxq0606-ctrl/orbit/releases",
        "issues" => "https://github.com/zhangxq0606-ctrl/orbit/issues",
        _ => return Err("未知项目链接".into()),
    };
    open_url(url)
}

#[tauri::command]
async fn restore_context(tool: Tool, revision: String) -> Result<()> {
    worker(move || context::restore(tool, &revision)).await
}

#[tauri::command]
async fn codex_context_get() -> Result<context::CodexContextState> {
    worker(context::codex_inspect).await
}

#[tauri::command]
async fn codex_context_sync() -> Result<context::CodexContextState> {
    worker(context::codex_sync).await
}

#[tauri::command]
async fn codex_context_set(slug: String, preset: String) -> Result<context::CodexContextState> {
    worker(move || context::codex_set_model(&slug, &preset)).await
}

#[tauri::command]
async fn opencode_context_get() -> Result<context::OpenCodeContextState> {
    worker(context::opencode_inspect).await
}

#[tauri::command]
async fn opencode_context_compaction(
    auto: Option<bool>,
    keep_tokens: Option<u64>,
    buffer: Option<String>,
) -> Result<context::OpenCodeContextState> {
    worker(move || context::opencode_set_compaction(auto, keep_tokens, buffer)).await
}

#[tauri::command]
async fn opencode_context_model(
    provider_id: String,
    model_id: String,
    context_limit: u64,
) -> Result<context::OpenCodeContextState> {
    worker(move || context::opencode_set_model_context(&provider_id, &model_id, context_limit))
        .await
}

#[tauri::command]
async fn kimi_context_get() -> Result<context::KimiContextState> {
    worker(context::kimi_inspect).await
}

#[tauri::command]
async fn kimi_context_set(
    ratio: Option<f64>,
    reserved: Option<u64>,
    clear_ratio: Option<bool>,
    clear_reserved: Option<bool>,
) -> Result<context::KimiContextState> {
    worker(move || {
        context::kimi_set(
            ratio,
            reserved,
            clear_ratio.unwrap_or(false),
            clear_reserved.unwrap_or(false),
        )
    })
    .await
}

fn validate_external_url(raw: &str) -> Result<String> {
    if raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("链接包含非法字符".into());
    }
    let parsed = reqwest::Url::parse(raw).map_err(|_| "仅允许打开合法网页链接")?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        return Err("仅允许打开网页链接".into());
    }
    Ok(parsed.into())
}

fn open_url(url: &str) -> Result<()> {
    let safe_url = validate_external_url(url)?;
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot").ok_or("未找到系统目录")?;
        engine::quiet(&PathBuf::from(root).join("explorer.exe"))
            .arg(&safe_url)
            .spawn()
            .map_err(|_| "无法打开浏览器")?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut child = engine::quiet(Path::new("/usr/bin/open"))
            .arg(&safe_url)
            .spawn()
            .map_err(|_| "无法打开浏览器")?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut child = engine::quiet(Path::new("xdg-open"))
            .arg(&safe_url)
            .spawn()
            .map_err(|_| "无法打开浏览器")?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    Ok(())
}

fn normalize_reveal_path(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c == '"') {
        return Err("安装路径异常，无法定位".into());
    }
    #[cfg(windows)]
    {
        let stripped = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
        return Ok(stripped.replace('/', r"\"));
    }
    #[cfg(not(windows))]
    {
        Ok(trimmed.to_string())
    }
}

#[tauri::command]
async fn reveal_tool(tool: Tool) -> Result<()> {
    worker(move || {
        let located = engine::locate(tool)?;
        let clean = normalize_reveal_path(&located.path)?;
        let path = PathBuf::from(&clean);
        if !path.exists() {
            return Err("安装文件已不存在，请刷新检查".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let root = std::env::var_os("SystemRoot").ok_or("未找到系统目录")?;
            let mut cmd = engine::quiet(&PathBuf::from(root).join("explorer.exe"));
            cmd.raw_arg(format!(r#"/select,"{clean}""#))
                .spawn()
                .map_err(|_| "无法打开资源管理器")?;
        }
        #[cfg(target_os = "macos")]
        {
            let mut child = engine::quiet(Path::new("/usr/bin/open"))
                .arg("-R")
                .arg(&path)
                .spawn()
                .map_err(|_| "无法打开访达")?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let parent = path.parent().ok_or("无法定位所在目录")?;
            let mut child = engine::quiet(Path::new("xdg-open"))
                .arg(parent)
                .spawn()
                .map_err(|_| "无法打开文件管理器")?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Ok(())
    })
    .await
}

fn reveal_main_window(app: &tauri::AppHandle) {
    if SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.maximize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    reveal_main_window(&app);
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let monitor = win
                    .current_monitor()
                    .ok()
                    .flatten()
                    .or_else(|| win.primary_monitor().ok().flatten());
                if let Some(monitor) = monitor {
                    let area = monitor.work_area();
                    let _ = win.set_position(tauri::Position::Physical(area.position));
                    let _ = win.set_size(tauri::Size::Physical(area.size));
                }
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                reveal_main_window(&handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            show_main_window,
            local,
            release,
            notes,
            summary,
            update,
            cancel_update,
            install_plan,
            install_tool,
            uninstall_tool,
            check_app_update,
            download_app_update,
            cancel_app_update,
            install_app_update,
            open_app_update_asset,
            set_queue_busy,
            diagnose,
            release_page,
            proxy_down,
            official_page,
            reveal_tool,
            project_link,
            restore_context,
            codex_context_get,
            codex_context_sync,
            codex_context_set,
            opencode_context_get,
            opencode_context_compaction,
            opencode_context_model,
            kimi_context_get,
            kimi_context_set
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if BUSY.load(Ordering::SeqCst) || QUEUE_BUSY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    if let Some(view) = window.get_webview_window("main") {
                        if view
                            .eval("window.dispatchEvent(new Event('busy-close'))")
                            .is_err()
                        {
                            log_diag(Some(window.app_handle()), "无法通知窗口");
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("桌面启动失败")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_external_url_enforces_http_and_rejects_control_chars() {
        assert!(validate_external_url("https://github.com/zhangxq0606-ctrl/orbit").is_ok());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://example.com/a b").is_err());
        assert!(validate_external_url("https://example.com/\nfoo").is_err());
    }

    #[test]
    fn normalize_reveal_path_rejects_control_or_quote_and_cleans_separators() {
        assert!(normalize_reveal_path("").is_err());
        assert!(normalize_reveal_path(r#"C:\bad"path\a.exe"#).is_err());
        assert!(normalize_reveal_path("C:\\bad\npath\\a.exe").is_err());
        #[cfg(windows)]
        {
            let input = [r"\\?\Z:", "tools", "agy/bin", "agy.exe"].join(r"\");
            let want = ["Z:", "tools", "agy", "bin", "agy.exe"].join(r"\");
            assert_eq!(normalize_reveal_path(&input).unwrap(), want);
        }
        #[cfg(not(windows))]
        assert_eq!(
            normalize_reveal_path("/usr/local/bin/agy").unwrap(),
            "/usr/local/bin/agy"
        );
    }
}
