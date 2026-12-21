#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod context;
mod engine;
mod job;
mod releases;
mod safety;
mod summaries;
fn cache(app: &AppHandle) -> Result<std::path::PathBuf> {
    Ok(std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(&app.config().identifier))
        .or_else(|| app.path().app_cache_dir().ok())
        .ok_or("无法定位缓存")?)
}
mod network;
use engine::Tool;
use engine::{Local, Release, Result};
use network::Network;
use std::{
    fs,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{ipc::Channel, AppHandle, Manager};
static BUSY: AtomicBool = AtomicBool::new(false);
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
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
        let path = cache(&app)?.join(format!("{}-v2.json", tool.name()));
        if cached {
            return serde_json::from_slice(&fs::read(path).map_err(|_| "尚无缓存")?)
                .map_err(|_| "缓存格式异常".into());
        }
        let r = engine::latest(tool, &Network::new(&proxy)?)?;
        if fs::create_dir_all(path.parent().unwrap())
            .and_then(|_| fs::write(path, serde_json::to_vec(&r)?))
            .is_err()
        {
            eprintln!("版本缓存写入失败")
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
async fn notes_latest(tool: Tool, proxy: String) -> Result<Option<releases::Note>> {
    worker(move || releases::latest_note(tool, &Network::new(&proxy)?)).await
}
#[tauri::command]
async fn summary(tool: Tool, proxy: String, version: String) -> Result<Option<summaries::Summary>> {
    worker(move || summaries::one(tool, &version, &Network::new(&proxy)?)).await
}
#[tauri::command]
async fn summary_latest(tool: Tool, proxy: String) -> Result<Option<summaries::Summary>> {
    worker(move || summaries::latest(tool, &Network::new(&proxy)?)).await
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
        let _lock = safety::acquire(&cache(&app)?)?;
        engine::upgrade(
            &task,
            tool,
            &Network::new(&proxy)?,
            &engine::prefix(tool)?,
            &from,
            &target,
            |s| {
                if progress.send(s.to_string()).is_err() {
                    eprintln!("进度通道中断")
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
async fn diagnose(tool: Tool, proxy: String) -> Result<String> {
    worker(move || {
        let net = Network::new(&proxy)?;
        let release = match engine::latest(tool, &net) {
            Ok(r) => r,
            Err(e) => return Ok(format!("{} · 版本源检查失败 · {e}", net.label)),
        };
        let mut report = format!("{} · 版本源可用 · {}", net.label, release.version);
        if let Some((pkg, _)) = tool.package() {
            let name = pkg.split('/').next_back().unwrap();
            let url = format!(
                "https://registry.npmjs.org/{pkg}/-/{name}-{}.tgz",
                release.version
            );
            let detail = match net.client()?.head(url).send() {
                Ok(r) if r.status().is_success() => "主包地址可达".to_owned(),
                Ok(r) if matches!(r.status().as_u16(), 403 | 405) => {
                    format!("主包地址拒绝探测请求（HTTP {}）", r.status().as_u16())
                }
                Ok(r) if r.status().is_redirection() => {
                    format!("主包地址发生跳转（HTTP {}）", r.status().as_u16())
                }
                Ok(r) => format!("主包地址返回 HTTP {}", r.status().as_u16()),
                Err(_) => "无法连接主包地址".to_owned(),
            };
            report.push_str(&format!("。{detail}，未下载内容或检查其他依赖。"));
        } else {
            report.push_str("。官方程序自行选择下载地址，未测试安装包。")
        }
        Ok(report)
    })
    .await
}
#[tauri::command]
fn official_page(tool: Tool) -> Result<()> {
    open_url(tool.manual())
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
) -> Result<context::OpenCodeContextState> {
    worker(move || context::opencode_set_compaction(auto, keep_tokens)).await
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
) -> Result<context::KimiContextState> {
    worker(move || context::kimi_set(ratio, reserved)).await
}
fn open_url(url: &str) -> Result<()> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("仅允许打开网页链接".into());
    }
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot").ok_or("未找到系统目录")?;
        engine::quiet(&std::path::PathBuf::from(root).join("explorer.exe"))
            .arg(url)
            .spawn()
            .map_err(|_| "无法打开浏览器")?;
    }
    #[cfg(target_os = "macos")]
    {
        engine::quiet(std::path::Path::new("/usr/bin/open"))
            .arg(url)
            .spawn()
            .map_err(|_| "无法打开浏览器")?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        engine::quiet(std::path::Path::new("xdg-open"))
            .arg(url)
            .spawn()
            .map_err(|_| "无法打开浏览器")?;
    }
    Ok(())
}
fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            local,
            release,
            notes,
            notes_latest,
            summary,
            summary_latest,
            update,
            cancel_update,
            diagnose,
            release_page,
            proxy_down,
            official_page,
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
                if BUSY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    if let Some(view) = window.get_webview_window("main") {
                        if view
                            .eval("window.dispatchEvent(new Event('busy-close'))")
                            .is_err()
                        {
                            eprintln!("无法通知窗口")
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("桌面启动失败")
}
