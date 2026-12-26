//! Zero-signing-key, SHA-256 verified, semi-auto in-app updater backed by GitHub Releases.
//! Streams platform installers to a staging file, verifies against SHA256SUMS.txt before atomic
//! rename, reuses verified cached downloads, and safely launches the native installer/DMG.

use crate::{
    engine::{stable, Result},
    network::Network,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::Instant,
};

#[derive(Clone, Debug)]
struct VerifiedTicket {
    path: PathBuf,
    sha256: String,
    size: u64,
}

static VERIFIED_UPDATES: OnceLock<Mutex<HashMap<String, VerifiedTicket>>> = OnceLock::new();

fn register_verified(file_name: &str, path: PathBuf, sha256: String, size: u64) {
    let lock = VERIFIED_UPDATES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut map) = lock.lock() {
        map.insert(file_name.to_owned(), VerifiedTicket { path, sha256, size });
    }
}

const DEFAULT_DOWNLOAD_BASE: &str = "https://github.com/zhangxq0606-ctrl/orbit/releases/download";
const MAX_CHECKSUM_BYTES: u64 = 64 * 1024;
const MAX_INSTALLER_BYTES: u64 = 120 * 1024 * 1024;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedUpdate {
    pub version: String,
    pub file_name: String,
    pub size: u64,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress<'a> {
    stage: &'a str,
    received: u64,
    total: Option<u64>,
}

pub fn platform_asset_suffix(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("windows", "x86_64") => Some("_x64-setup.exe"),
        ("macos", "aarch64") => Some("_aarch64.dmg"),
        _ => None,
    }
}

pub fn parse_sha256_entry(text: &str, file_name: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        let name = raw_name.trim_start_matches('*');
        if name == file_name && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn sha256_file(path: &Path) -> Result<(String, u64)> {
    let mut file = File::open(path).map_err(|_| "无法读取本地安装包")?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf).map_err(|_| "读取安装包校验失败")?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok((hex, total))
}

fn cleanup_stale_updates(dir: &Path, keep_file: &str, keep_part: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name != keep_file && name != keep_part && !name.ends_with(".staging") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn fetch_sums_with_retry(
    client: &reqwest::blocking::Client,
    sums_url: &str,
    cancel: &AtomicBool,
) -> Result<String> {
    let mut last_err = String::from("无法获取校验清单，请检查网络或代理");
    for attempt in 0..3u32 {
        if cancel.load(Ordering::SeqCst) {
            return Err("已取消下载".into());
        }
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(500 * u64::from(attempt)));
            if cancel.load(Ordering::SeqCst) {
                return Err("已取消下载".into());
            }
        }
        match client.get(sums_url).send() {
            Ok(res) => {
                if !res.status().is_success() {
                    let code = res.status().as_u16();
                    last_err = format!("校验清单返回 HTTP {code}");
                    if code < 500 && code != 429 {
                        return Err(last_err);
                    }
                    continue;
                }
                let mut sums_buf = Vec::new();
                if res
                    .take(MAX_CHECKSUM_BYTES + 1)
                    .read_to_end(&mut sums_buf)
                    .is_err()
                {
                    last_err = "读取校验清单失败".into();
                    continue;
                }
                if sums_buf.len() as u64 > MAX_CHECKSUM_BYTES {
                    return Err("校验清单体积异常".into());
                }
                return String::from_utf8(sums_buf).map_err(|_| "校验清单编码异常".into());
            }
            Err(_) => {
                last_err = "无法获取校验清单，请检查网络或代理".into();
            }
        }
    }
    Err(last_err)
}

fn emit_progress(on_progress: &impl Fn(&str), stage: &str, received: u64, total: Option<u64>) {
    if let Ok(json) = serde_json::to_string(&DownloadProgress {
        stage,
        received,
        total,
    }) {
        on_progress(&json);
    }
}

pub fn download_verified_from_base(
    base_url: &str,
    cache_dir: &Path,
    version: &str,
    os: &str,
    arch: &str,
    net: &Network,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str),
) -> Result<DownloadedUpdate> {
    let ver = stable(version)?.to_string();
    let suffix = platform_asset_suffix(os, arch)
        .ok_or("当前系统暂不支持应用内下载，请前往发布页获取")?;
    let file_name = format!("Orbit_{ver}{suffix}");
    let updates_dir = cache_dir.join("updates");
    fs::create_dir_all(&updates_dir).map_err(|_| "无法创建更新缓存目录")?;

    let client = net.download_client(300)?;
    let base = base_url.trim_end_matches('/');

    emit_progress(&on_progress, "正在获取安全校验清单…", 0, None);
    let sums_url = format!("{base}/v{ver}/SHA256SUMS.txt");
    let sums_text = fetch_sums_with_retry(&client, &sums_url, cancel)?;
    let expected_hash = parse_sha256_entry(&sums_text, &file_name)
        .ok_or_else(|| format!("校验清单中未找到 {file_name}"))?;

    let part_name = format!("{file_name}.{}.part", &expected_hash[..12]);
    cleanup_stale_updates(&updates_dir, &file_name, &part_name);

    if cancel.load(Ordering::SeqCst) {
        return Err("已取消下载".into());
    }

    let dest = updates_dir.join(&file_name);
    if fs::symlink_metadata(&dest).is_ok_and(|m| m.file_type().is_file()) {
        if let Ok((got, size)) = sha256_file(&dest) {
            if cancel.load(Ordering::SeqCst) {
                return Err("已取消下载".into());
            }
            if got == expected_hash {
                let _ = fs::remove_file(updates_dir.join(&part_name));
                register_verified(&file_name, dest.clone(), expected_hash, size);
                emit_progress(&on_progress, "已复用本地通过校验的安装包", size, Some(size));
                return Ok(DownloadedUpdate {
                    version: ver,
                    file_name,
                    size,
                });
            }
        }
        let _ = fs::remove_file(&dest);
    }

    if cancel.load(Ordering::SeqCst) {
        return Err("已取消下载".into());
    }

    let asset_url = format!("{base}/v{ver}/{file_name}");
    let staging = updates_dir.join(&part_name);
    let mut total: Option<u64> = None;
    let mut received: u64 = 0;

    // Resumable download with up to 3 automatic backoff retries on transient weak-network drops.
    let mut download_ok = false;
    let mut last_err = String::from("下载中断，请检查网络后重试");
    for attempt in 0..3u32 {
        if cancel.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&staging);
            return Err("已取消下载".into());
        }
        if attempt > 0 {
            emit_progress(
                &on_progress,
                &format!("网络波动，正在自动重试续传（{}/2）…", attempt),
                received,
                total,
            );
            std::thread::sleep(std::time::Duration::from_millis(700 * u64::from(attempt)));
            if cancel.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&staging);
                return Err("已取消下载".into());
            }
        }
        let existing_len = fs::symlink_metadata(&staging)
            .ok()
            .filter(|m| m.file_type().is_file())
            .map(|m| m.len())
            .filter(|&len| len > 0 && len < MAX_INSTALLER_BYTES)
            .unwrap_or(0);

        let mut req = client.get(&asset_url);
        if existing_len > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
        }
        emit_progress(
            &on_progress,
            if existing_len > 0 {
                "正在断点续传安装包…"
            } else {
                "正在连接下载通道…"
            },
            existing_len,
            total,
        );
        let mut res = match req.send() {
            Ok(r) => r,
            Err(_) => {
                last_err = "无法连接安装包下载地址，请检查网络或代理".into();
                continue;
            }
        };
        let status = res.status().as_u16();
        if status == 416 {
            let _ = fs::remove_file(&staging);
            received = 0;
            continue;
        }
        if status != 200 && status != 206 {
            last_err = format!("下载返回 HTTP {status}");
            if status < 500 && status != 429 {
                let _ = fs::remove_file(&staging);
                return Err(last_err);
            }
            continue;
        }

        let resuming = status == 206 && existing_len > 0;
        let expected_total = if resuming {
            res.content_length()
                .map(|rem| existing_len.saturating_add(rem))
                .filter(|&len| len > 0 && len <= MAX_INSTALLER_BYTES)
        } else {
            res.content_length()
                .filter(|&len| len > 0 && len <= MAX_INSTALLER_BYTES)
        };
        if expected_total.is_some() {
            total = expected_total;
        }

        let mut file = if resuming {
            fs::OpenOptions::new()
                .write(true)
                .append(true)
                .open(&staging)
                .map_err(|_| "无法续写临时安装包")?
        } else {
            File::create(&staging).map_err(|_| "无法写入临时安装包")?
        };
        received = if resuming { existing_len } else { 0 };
        let mut buf = [0u8; 64 * 1024];
        let mut last_emit = Instant::now();
        emit_progress(
            &on_progress,
            if resuming {
                "正在续传安装包…"
            } else {
                "正在下载安装包…"
            },
            received,
            total,
        );

        let chunk_res: Result<()> = (|| {
            loop {
                if cancel.load(Ordering::SeqCst) {
                    return Err("已取消下载".into());
                }
                let n = res
                    .read(&mut buf)
                    .map_err(|_| "下载中断，请检查网络后重试")?;
                if n == 0 {
                    break;
                }
                received = received.saturating_add(n as u64);
                if received > MAX_INSTALLER_BYTES {
                    return Err("安装包体积超出安全上限".into());
                }
                file.write_all(&buf[..n]).map_err(|_| "写入安装包失败")?;
                if last_emit.elapsed().as_millis() >= 120 {
                    emit_progress(&on_progress, "正在下载安装包…", received, total);
                    last_emit = Instant::now();
                }
            }
            file.flush().map_err(|_| "写入安装包失败")?;
            Ok(())
        })();
        drop(file);
        match chunk_res {
            Ok(()) => {
                download_ok = true;
                break;
            }
            Err(err) if err.contains("已取消") => {
                let _ = fs::remove_file(&staging);
                return Err(err);
            }
            Err(err) if err.contains("安全上限") || err.contains("写入安装包失败") => {
                let _ = fs::remove_file(&staging);
                return Err(err);
            }
            Err(err) => {
                last_err = err;
            }
        }
    }
    if !download_ok {
        return Err(last_err);
    }

    if cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&staging);
        return Err("已取消下载".into());
    }
    emit_progress(&on_progress, "正在校验 SHA-256 完整性…", received, total);
    let (got_hash, size) = match sha256_file(&staging) {
        Ok(pair) => pair,
        Err(err) => {
            let _ = fs::remove_file(&staging);
            return Err(err);
        }
    };
    if cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&staging);
        return Err("已取消下载".into());
    }
    if got_hash != expected_hash {
        let _ = fs::remove_file(&staging);
        return Err("安装包 SHA-256 校验未通过，已自动删除，请重试".into());
    }
    if dest.exists() {
        let _ = fs::remove_file(&dest);
    }
    fs::rename(&staging, &dest).map_err(|_| {
        let _ = fs::remove_file(&staging);
        "无法保存已校验的安装包".to_string()
    })?;
    register_verified(&file_name, dest, expected_hash, size);
    emit_progress(&on_progress, "校验通过", size, Some(size));
    Ok(DownloadedUpdate {
        version: ver,
        file_name,
        size,
    })
}

pub fn download_verified(
    cache_dir: &Path,
    version: &str,
    net: &Network,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str),
) -> Result<DownloadedUpdate> {
    download_verified_from_base(
        DEFAULT_DOWNLOAD_BASE,
        cache_dir,
        version,
        env::consts::OS,
        env::consts::ARCH,
        net,
        cancel,
        on_progress,
    )
}

pub fn resolve_install_path(
    cache_dir: &Path,
    file_name: &str,
    os: &str,
    arch: &str,
) -> Result<PathBuf> {
    let trimmed = file_name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err("非法的安装包文件名".into());
    }
    let suffix = platform_asset_suffix(os, arch)
        .ok_or("当前平台暂不支持自动打开安装包")?;
    if !trimmed.starts_with("Orbit_") || !trimmed.ends_with(suffix) {
        return Err("安装包与当前系统平台不匹配".into());
    }
    let path = cache_dir.join("updates").join(trimmed);
    let meta = fs::symlink_metadata(&path)
        .map_err(|_| "未找到已下载的安装包，请先重新下载")?;
    if !meta.file_type().is_file() {
        return Err("安装包路径异常或为符号链接，已拒绝启动".into());
    }
    Ok(path)
}

/// Re-verify a previously downloaded installer's path, type, size, and SHA-256 immediately before launch
/// so any on-disk tampering between download and click is blocked.
pub fn verify_registered_install(
    cache_dir: &Path,
    file_name: &str,
    os: &str,
    arch: &str,
) -> Result<PathBuf> {
    let path = resolve_install_path(cache_dir, file_name, os, arch)?;
    let ticket = VERIFIED_UPDATES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "更新校验状态不可用")?
        .get(file_name.trim())
        .cloned()
        .ok_or("该安装包未经本次下载安全校验，请先重新下载")?;
    let path_canon = path.canonicalize().map_err(|_| "无法定位安装包")?;
    let ticket_canon = ticket.path.canonicalize().map_err(|_| "安装包路径已失效，请重新下载")?;
    if path_canon != ticket_canon {
        return Err("安装包路径与校验记录不符，已拒绝启动".into());
    }
    let (got_hash, got_size) = sha256_file(&path)?;
    if got_size != ticket.size || got_hash != ticket.sha256 {
        let _ = fs::remove_file(&path);
        return Err("安装包完整性复核未通过，已自动清理，请重新下载".into());
    }
    Ok(path)
}

/// Launches the verified installer. Returns `true` when the app should exit so NSIS can replace it.
pub fn launch_installer(path: &Path) -> Result<bool> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(path)
            .spawn()
            .map_err(|_| "无法启动安装程序，请尝试从浏览器下载")?;
        Ok(true)
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg(path)
            .spawn()
            .map_err(|_| "无法打开磁盘镜像，请尝试从浏览器下载")?;
        Ok(false)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = path;
        Err("当前平台暂不支持自动拉起安装包".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
        thread,
        time::{SystemTime, UNIX_EPOCH},
    };

    fn tmp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("orbit-updater-{label}-{stamp}"))
    }

    #[test]
    fn parses_sha256_entries_strictly() {
        let sample = "# checksums\n434de66f1f03bd3e2fe67125ec1745147742b8ff17155ec9e359e5ffb24ab717  Orbit_0.2.1_x64-setup.exe\n39750301fcde2da602228dbd6e4c882b259f7943d015b5498099e155f2f75cf8 *Orbit_0.2.1_aarch64.dmg\n";
        assert_eq!(
            parse_sha256_entry(sample, "Orbit_0.2.1_x64-setup.exe").as_deref(),
            Some("434de66f1f03bd3e2fe67125ec1745147742b8ff17155ec9e359e5ffb24ab717")
        );
        assert_eq!(
            parse_sha256_entry(sample, "Orbit_0.2.1_aarch64.dmg").as_deref(),
            Some("39750301fcde2da602228dbd6e4c882b259f7943d015b5498099e155f2f75cf8")
        );
        assert!(parse_sha256_entry(sample, "Orbit_0.2.1_missing.exe").is_none());
        assert!(parse_sha256_entry("deadbeef  Orbit_0.2.1_x64-setup.exe", "Orbit_0.2.1_x64-setup.exe").is_none());
    }

    #[test]
    fn resolve_install_path_blocks_traversal_and_wrong_platform() {
        let dir = tmp_dir("resolve");
        let updates = dir.join("updates");
        fs::create_dir_all(&updates).unwrap();
        let exe = updates.join("Orbit_0.2.1_x64-setup.exe");
        fs::write(&exe, b"ok").unwrap();
        assert_eq!(
            resolve_install_path(&dir, "Orbit_0.2.1_x64-setup.exe", "windows", "x86_64").unwrap(),
            exe
        );
        assert!(resolve_install_path(&dir, "../Orbit_0.2.1_x64-setup.exe", "windows", "x86_64").is_err());
        assert!(resolve_install_path(&dir, "Orbit_0.2.1_x64-setup.exe", "macos", "aarch64").is_err());
        assert!(resolve_install_path(&dir, "Other_0.2.1_x64-setup.exe", "windows", "x86_64").is_err());
        let _ = fs::remove_dir_all(dir);
    }

    fn spawn_fixture_server(
        payload: Vec<u8>,
        sums: String,
        expected_requests: usize,
    ) -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            for _ in 0..expected_requests {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).is_err() {
                    continue;
                }
                loop {
                    let mut h = String::new();
                    if reader.read_line(&mut h).unwrap_or(0) == 0 || h == "\r\n" {
                        break;
                    }
                }
                let body = if req_line.contains("SHA256SUMS.txt") {
                    sums.as_bytes()
                } else {
                    payload.as_slice()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.write_all(body);
            }
        });
        (format!("http://127.0.0.1:{port}"), handle)
    }

    #[test]
    fn downloads_verifies_reuses_and_rejects_tampered_payload() {
        let payload = b"orbit-installer-payload-bytes".to_vec();
        let good_hash = {
            let mut h = Sha256::new();
            h.update(&payload);
            format!("{:x}", h.finalize())
        };
        let sums = format!("{good_hash}  Orbit_0.2.1_x64-setup.exe\n");
        let (base, srv) = spawn_fixture_server(payload.clone(), sums, 3);
        let dir = tmp_dir("flow");
        let net = Network::new("direct").unwrap();
        let cancel = AtomicBool::new(false);

        let dl = download_verified_from_base(
            &base, &dir, "0.2.1", "windows", "x86_64", &net, &cancel, |_| {},
        )
        .unwrap();
        assert_eq!(dl.file_name, "Orbit_0.2.1_x64-setup.exe");
        assert_eq!(dl.size, payload.len() as u64);

        // Reuse verified cached file without needing a second payload download.
        let reused = download_verified_from_base(
            &base, &dir, "0.2.1", "windows", "x86_64", &net, &cancel, |_| {},
        )
        .unwrap();
        assert_eq!(reused.size, dl.size);

        // Pre-launch re-verification succeeds for intact registered installer and rejects tampering.
        let verified_path =
            verify_registered_install(&dir, &dl.file_name, "windows", "x86_64").unwrap();
        assert!(verified_path.is_file());
        fs::write(&verified_path, b"tampered-after-download").unwrap();
        let tamper_err =
            verify_registered_install(&dir, &dl.file_name, "windows", "x86_64").unwrap_err();
        assert!(tamper_err.contains("完整性"));
        assert!(!verified_path.exists());

        // Unregistered files sitting in updates/ must never launch.
        let unreg = dir.join("updates/Orbit_9.9.9_x64-setup.exe");
        fs::write(&unreg, b"unregistered").unwrap();
        assert!(verify_registered_install(&dir, "Orbit_9.9.9_x64-setup.exe", "windows", "x86_64").is_err());

        let _ = fs::remove_dir_all(&dir);
        let _ = srv.join();

        // Tampered payload must fail verification and leave zero files behind.
        let bad_sums = format!("{}  Orbit_0.2.1_x64-setup.exe\n", "0".repeat(64));
        let (bad_base, bad_srv) = spawn_fixture_server(payload, bad_sums, 2);
        let bad_dir = tmp_dir("tampered");
        let err = download_verified_from_base(
            &bad_base, &bad_dir, "0.2.1", "windows", "x86_64", &net, &cancel, |_| {},
        )
        .unwrap_err();
        assert!(err.contains("SHA-256"));
        assert!(!bad_dir.join("updates/Orbit_0.2.1_x64-setup.exe").exists());
        let _ = fs::remove_dir_all(&bad_dir);
        let _ = bad_srv.join();
    }

    #[test]
    fn resumes_partial_download_via_http_206_range_and_verifies_full_sha256() {
        let payload = b"0123456789abcdefghijklmnopqrstuvwxyz-resumed-payload".to_vec();
        let good_hash = {
            let mut h = Sha256::new();
            h.update(&payload);
            format!("{:x}", h.finalize())
        };
        let sums = format!("{good_hash}  Orbit_0.2.2_x64-setup.exe\n");
        let split_at = 10usize;
        let payload_c = payload.clone();
        let sums_c = sums.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let srv = thread::spawn(move || {
            for _ in 0..2 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).is_err() {
                    continue;
                }
                let mut saw_range = false;
                loop {
                    let mut h = String::new();
                    if reader.read_line(&mut h).unwrap_or(0) == 0 || h == "\r\n" {
                        break;
                    }
                    if h.to_ascii_lowercase().starts_with("range: bytes=10-") {
                        saw_range = true;
                    }
                }
                if req_line.contains("SHA256SUMS.txt") {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        sums_c.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.write_all(sums_c.as_bytes());
                } else {
                    assert!(saw_range, "expected Range: bytes=10- header on resume");
                    let tail = &payload_c[split_at..];
                    let resp = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                        tail.len(),
                        split_at,
                        payload_c.len() - 1,
                        payload_c.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.write_all(tail);
                }
            }
        });

        let dir = tmp_dir("resume");
        let updates = dir.join("updates");
        fs::create_dir_all(&updates).unwrap();
        // Pre-seed partial staging file matching expected hash prefix
        let part = updates.join(format!("Orbit_0.2.2_x64-setup.exe.{}.part", &good_hash[..12]));
        fs::write(&part, &payload[..split_at]).unwrap();

        let net = Network::new("direct").unwrap();
        let cancel = AtomicBool::new(false);
        let base = format!("http://127.0.0.1:{port}");
        let dl = download_verified_from_base(
            &base, &dir, "0.2.2", "windows", "x86_64", &net, &cancel, |_| {},
        )
        .unwrap();
        assert_eq!(dl.size, payload.len() as u64);
        assert_eq!(fs::read(updates.join(&dl.file_name)).unwrap(), payload);
        let _ = fs::remove_dir_all(&dir);
        let _ = srv.join();
    }
}
