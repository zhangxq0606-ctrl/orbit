//! Controlled install, clean uninstall (never touches user configs/keys), and Orbit app update check.

use crate::{
    catalog::{package_for, Tool},
    engine::{
        self, inspect, latest, locate, npm_install_pkg, prefix, resolve_node_and_npm,
        response_text, scan_entries, stable, Local, Result,
    },
    network::Network,
    process::{emit_diag, probe, quiet, run_process, Task, PROBE_OUTPUT_LIMIT, UPDATE_LIMIT},
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::UNIX_EPOCH,
};
#[cfg(target_os = "macos")]
use std::path::Path;

pub(crate) fn parse_node_major(raw: &str) -> Option<(u32, String)> {
    let trimmed = raw.trim().trim_start_matches('v');
    let first = trimmed.split_whitespace().next()?;
    let major: u32 = first.split('.').next()?.parse().ok()?;
    Some((major, first.to_owned()))
}

fn node_file_sig(node_exe: &std::path::Path) -> Option<(PathBuf, u128, u64)> {
    let canon = node_exe.canonicalize().ok()?;
    let meta = fs::metadata(&canon).ok()?;
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some((canon, mtime_ns, meta.len()))
}

fn check_node_version(node_exe: &std::path::Path, min_major: u32) -> std::result::Result<(), String> {
    static NODE_VER_CACHE: OnceLock<Mutex<HashMap<PathBuf, (u128, u64, u32, String)>>> =
        OnceLock::new();
    let sig = node_file_sig(node_exe);
    let cached = sig.as_ref().and_then(|(canon, mtime_ns, size)| {
        NODE_VER_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .ok()
            .and_then(|m| {
                m.get(canon)
                    .filter(|(cm, cs, _, _)| *cm == *mtime_ns && *cs == *size)
                    .map(|(_, _, maj, full)| (*maj, full.clone()))
            })
    });

    let detected = if let Some(hit) = cached {
        Some(hit)
    } else {
        let mut cmd = quiet(node_exe);
        cmd.arg("--version");
        let probed = probe(&mut cmd, 4)
            .ok()
            .filter(|r| r.status.success())
            .and_then(|r| parse_node_major(&r.out));
        if let (Some((canon, mtime_ns, size)), Some((maj, ref full))) = (sig, &probed) {
            if let Ok(mut m) = NODE_VER_CACHE
                .get_or_init(|| Mutex::new(HashMap::new()))
                .lock()
            {
                m.insert(canon, (mtime_ns, size, *maj, full.clone()));
            }
        }
        probed
    };

    let Some((major, full)) = detected else {
        return Err(format!(
            "无法确认本机 Node.js 版本（该工具要求 Node.js {min_major}+），请检查 Node.js 环境后再安装"
        ));
    };
    if major < min_major {
        return Err(format!(
            "该工具要求 Node.js {min_major}+（当前本机为 v{full}），请先升级 Node.js 后再安装"
        ));
    }
    Ok(())
}

const ORBIT_RELEASES_ATOM: &str = "https://github.com/zhangxq0606-ctrl/orbit/releases.atom";
const ORBIT_ATOM_MAX_BYTES: u64 = 512 * 1024;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstallPlan {
    pub supported: bool,
    pub channel: &'static str,
    pub pin_version: bool,
    pub label: String,
    pub target_dir: String,
    pub reason: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    pub current: String,
    pub latest: String,
    pub url: String,
}

#[cfg(target_os = "macos")]
fn find_macos_brew() -> Option<PathBuf> {
    for p in ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"] {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn macos_install_spec(tool: Tool) -> Option<(&'static str, bool, &'static str)> {
    // Align Claude install with default `latest` channel when no local settings exist.
    match tool {
        Tool::Codex => Some(("homebrew", true, "codex")),
        Tool::Claude => Some(("homebrew", true, "claude-code@latest")),
        Tool::Agy => Some(("homebrew", true, "antigravity-cli")),
        Tool::Opencode => Some(("homebrew", false, "anomalyco/tap/opencode-v2")),
        Tool::Kimi => Some(("homebrew", false, "kimi-code")),
        Tool::Copilot => Some(("homebrew", true, "copilot-cli")),
        Tool::Qwen => Some(("homebrew", false, "qwen-code")),
        Tool::Qoder => Some(("homebrew", true, "qoderai/qoder/qodercli")),
        Tool::Pi | Tool::Gemini | Tool::Minimax | Tool::Openclaw | Tool::Hermes => None,
    }
}

pub fn install_plan(tool: Tool) -> InstallPlan {
    #[cfg(windows)]
    {
        let min_node = tool.min_node_major().unwrap_or(20);
        let npm_plan = |pkg: &str| -> std::result::Result<InstallPlan, Option<String>> {
            let Ok(npm_root) = engine::windows_default_npm_prefix() else {
                return Err(None);
            };
            let Ok((node_exe, _)) = resolve_node_and_npm(&npm_root) else {
                return Err(None);
            };
            if let Err(msg) = check_node_version(&node_exe, min_node) {
                return Err(Some(msg));
            }
            Ok(InstallPlan {
                supported: true,
                channel: "npm",
                pin_version: true,
                label: format!("npm · 用户级 ({pkg})"),
                target_dir: npm_root.to_string_lossy().into_owned(),
                reason: None,
            })
        };
        let mut npm_fail_reason: Option<String> = None;
        if let Some((pkg, _)) = tool.package() {
            match npm_plan(pkg) {
                Ok(plan) => return plan,
                Err(reason) => {
                    npm_fail_reason = Some(reason.unwrap_or_else(|| {
                        "未检测到本机 Node.js 与 npm，请先安装 Node.js 或按官方指引安装".into()
                    }));
                    // Only short-circuit to manual when no WinGet fallback exists.
                    if tool.spec().winget_id.is_none() {
                        return InstallPlan {
                            supported: false,
                            channel: "manual",
                            pin_version: false,
                            label: "官方指引".into(),
                            target_dir: String::new(),
                            reason: npm_fail_reason,
                        };
                    }
                }
            }
        }
        if let Some(winget_id) = tool.spec().winget_id {
            if engine::windows_winget_exe().is_ok() {
                return InstallPlan {
                    supported: true,
                    channel: "winget",
                    pin_version: false,
                    label: format!("WinGet 渠道最新版 ({winget_id})"),
                    target_dir: "Windows WinGet 用户目录".into(),
                    reason: None,
                };
            }
            if let Some(reason) = npm_fail_reason {
                return InstallPlan {
                    supported: false,
                    channel: "manual",
                    pin_version: false,
                    label: "官方指引".into(),
                    target_dir: String::new(),
                    reason: Some(reason),
                };
            }
            if let Some((pkg, _)) = tool.any_npm() {
                match npm_plan(pkg) {
                    Ok(plan) => return plan,
                    Err(Some(msg)) => {
                        return InstallPlan {
                            supported: false,
                            channel: "manual",
                            pin_version: false,
                            label: "官方指引".into(),
                            target_dir: String::new(),
                            reason: Some(msg),
                        };
                    }
                    Err(None) => {}
                }
            }
            return InstallPlan {
                supported: false,
                channel: "manual",
                pin_version: false,
                label: "官方指引".into(),
                target_dir: String::new(),
                reason: Some("未检测到本机 WinGet 或 Node.js，请按官方指引安装".into()),
            };
        }
        if let Some((pkg, _)) = tool.any_npm() {
            match npm_plan(pkg) {
                Ok(plan) => return plan,
                Err(reason) => {
                    return InstallPlan {
                        supported: false,
                        channel: "manual",
                        pin_version: false,
                        label: "官方指引".into(),
                        target_dir: String::new(),
                        reason: Some(reason.unwrap_or_else(|| {
                            "未检测到本机 Node.js 与 npm，请先安装 Node.js 或按官方指引安装"
                                .into()
                        })),
                    };
                }
            }
        }
        return InstallPlan {
            supported: false,
            channel: "manual",
            pin_version: false,
            label: "官方指引".into(),
            target_dir: String::new(),
            reason: Some("该工具在 Windows 仅提供独立安装器，请前往官方指引安装".into()),
        };
    }

    #[cfg(target_os = "macos")]
    {
        if let Some((_ch, is_cask, token)) = macos_install_spec(tool) {
            if let Some(brew) = find_macos_brew() {
                let prefix = brew
                    .parent()
                    .and_then(Path::parent)
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "/opt/homebrew".into());
                return InstallPlan {
                    supported: true,
                    channel: "homebrew",
                    pin_version: false,
                    label: format!(
                        "Homebrew{} 渠道最新版 ({token})",
                        if is_cask { " Cask" } else { "" }
                    ),
                    target_dir: prefix,
                    reason: None,
                };
            }
        }
        if let Some((pkg, _)) = tool.any_npm() {
            if let Ok(home) = engine::user_home() {
                let npm_root = home.join(".npm-global");
                if let Ok((node_exe, _)) = engine::macos_node_and_npm(&npm_root) {
                    let min_node = tool.min_node_major().unwrap_or(20);
                    if let Err(msg) = check_node_version(&node_exe, min_node) {
                        return InstallPlan {
                            supported: false,
                            channel: "manual",
                            pin_version: false,
                            label: "官方指引".into(),
                            target_dir: String::new(),
                            reason: Some(msg),
                        };
                    }
                    return InstallPlan {
                        supported: true,
                        channel: "npm",
                        pin_version: true,
                        label: format!("npm · 用户级 ({pkg})"),
                        target_dir: npm_root.to_string_lossy().into_owned(),
                        reason: None,
                    };
                }
            }
        }
        return InstallPlan {
            supported: false,
            channel: "manual",
            pin_version: false,
            label: "官方指引".into(),
            target_dir: String::new(),
            reason: Some(
                "未检测到 Homebrew 或 Node.js 运行环境，请先配置或按官方指引安装".into(),
            ),
        };
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = tool;
        InstallPlan {
            supported: false,
            channel: "manual",
            pin_version: false,
            label: "官方指引".into(),
            target_dir: String::new(),
            reason: Some("当前平台暂不支持一键安装".into()),
        }
    }
}

fn check_existing_target(tool: Tool, plan: &InstallPlan) -> Result<()> {
    match scan_entries(tool) {
        Ok(_) => return Err("检测到该工具已存在安装，请直接刷新并使用更新".into()),
        Err(e) if e.contains("另检测到其他入口") => {
            return Err(format!("检测到其他安装入口，请先清理冲突后再安装（{e}）"));
        }
        Err(_) => {}
    }
    // Also inspect the concrete target directory even if it is not yet in the current process PATH.
    if plan.channel == "npm" && !plan.target_dir.is_empty() {
        let root = PathBuf::from(&plan.target_dir);
        if inspect(tool, &root).is_ok() {
            return Err(format!(
                "目标目录（{}）已存在该工具安装，但未加入当前 PATH；请配置 PATH 后重新检查",
                plan.target_dir
            ));
        }
    }
    #[cfg(windows)]
    if plan.channel == "winget" && tool.spec().winget_id.is_some() {
        if let Some(root) = engine::windows_find_winget_root(tool) {
            if inspect(tool, &root).is_ok() {
                return Err("本机 WinGet 目录已存在该工具安装，请重启应用或检查 PATH 后重试".into());
            }
        }
    }
    Ok(())
}

fn verify_installed_target(tool: Tool, plan: &InstallPlan) -> Result<Local> {
    if let Ok(local) = locate(tool) {
        if local.conflict.is_some() {
            return Err("安装已完成，但同时检测到多个冲突入口，请清理冗余入口后重新检查".into());
        }
        return Ok(local);
    }
    // On Windows, a first-time npm/WinGet install may update registry PATH after Orbit launched.
    // Directly inspect the known drop directory and remember it for this session so refreshes keep finding it.
    if plan.channel == "npm" && !plan.target_dir.is_empty() {
        let root = PathBuf::from(&plan.target_dir);
        if let Ok(local) = inspect(tool, &root) {
            engine::remember_installed_root(&root);
            return Ok(local);
        }
    }
    #[cfg(windows)]
    if plan.channel == "winget" && tool.spec().winget_id.is_some() {
        if let Some(root) = engine::windows_find_winget_root(tool) {
            if let Ok(local) = inspect(tool, &root) {
                engine::remember_installed_root(&root);
                return Ok(local);
            }
        }
    }
    #[cfg(target_os = "macos")]
    if plan.channel == "homebrew" && !plan.target_dir.is_empty() {
        let bin_dir = PathBuf::from(&plan.target_dir).join("bin");
        if let Ok(local) = inspect(tool, &bin_dir) {
            engine::remember_installed_root(&bin_dir);
            return Ok(local);
        }
    }
    Err("安装命令已结束，但未能在目标目录检测到有效可执行入口，请检查 PATH 后重新检查".into())
}

pub fn install(
    task: &Task,
    tool: Tool,
    net: &Network,
    target: &str,
    stage: impl Fn(&str),
) -> Result<Local> {
    if task.requested() {
        return Err("已中止，未执行安装".into());
    }
    let plan = install_plan(tool);
    if !plan.supported {
        return Err(plan.reason.unwrap_or_else(|| "当前环境不支持一键安装".into()));
    }
    check_existing_target(tool, &plan)?;
    let target_ver = stable(target)?.to_string();
    if plan.pin_version && latest(tool, net)?.version != target_ver {
        return Err("官方最新版本已变化，请重新检查后再安装".into());
    }
    if task.requested() {
        return Err("已中止，未执行安装".into());
    }

    let (result, raw_output, cancelled) = match plan.channel {
        "npm" => {
            let (pkg, _) = tool.any_npm().ok_or("工具不支持 npm 安装")?;
            let root = PathBuf::from(&plan.target_dir);
            fs::create_dir_all(&root).map_err(|_| "无法准备用户级 npm 安装目录")?;
            match npm_install_pkg(task, pkg, &root, &target_ver, net, &stage) {
                Ok((raw, c)) => (Ok(()), raw, c),
                Err((msg, raw, c)) => (Err(msg), raw, c),
            }
        }
        #[cfg(windows)]
        "winget" => {
            let winget_id = tool.spec().winget_id.ok_or("工具不支持 WinGet 安装")?;
            let winget = engine::windows_winget_exe()?;
            let mut cmd = quiet(&winget);
            cmd.args([
                "install",
                "--id",
                winget_id,
                "--exact",
                "--silent",
                "--accept-package-agreements",
                "--accept-source-agreements",
                "--disable-interactivity",
            ]);
            net.apply(&mut cmd);
            stage(&format!("info:正在通过 WinGet 安装 {winget_id}"));
            match run_process(
                &mut cmd,
                Some(task),
                UPDATE_LIMIT,
                true,
                &stage,
                PROBE_OUTPUT_LIMIT,
                None,
            ) {
                Ok(res) => {
                    let raw = if res.err.trim().is_empty() {
                        res.out
                    } else {
                        res.err
                    };
                    if res.cancelled {
                        (Err("已中止本次安装".into()), raw, true)
                    } else if res.status.success() {
                        (Ok(()), raw, false)
                    } else {
                        (
                            Err("WinGet 安装未完成，请检查网络或环境权限".into()),
                            raw,
                            false,
                        )
                    }
                }
                Err(e) => (Err(e), String::new(), false),
            }
        }
        #[cfg(target_os = "macos")]
        "homebrew" => {
            let Some((_, is_cask, token)) = macos_install_spec(tool) else {
                return Err("工具不支持 Homebrew 安装".into());
            };
            let brew = find_macos_brew().ok_or("未找到 Homebrew")?;
            let mut cmd = quiet(&brew);
            cmd.env("PATH", engine::macos_path_env());
            if is_cask {
                cmd.args(["install", "--cask", token]);
            } else {
                cmd.args(["install", token]);
            }
            let meter = net
                .meter_upstream()
                .and_then(|(up, bp)| crate::meter::TrafficMeter::start(up, bp).ok());
            if let Some(m) = meter.as_ref() {
                net.apply_with_meter(&mut cmd, &m.proxy_url());
            } else {
                net.apply(&mut cmd);
            }
            stage(&format!("info:正在通过 Homebrew 安装 {token}"));
            match run_process(
                &mut cmd,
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
                        (Err("已中止本次安装".into()), raw, true)
                    } else if res.status.success() {
                        (Ok(()), raw, false)
                    } else {
                        (
                            Err("Homebrew 安装未完成，请检查网络或终端权限".into()),
                            raw,
                            false,
                        )
                    }
                }
                Err(e) => (Err(e), String::new(), false),
            }
        }
        _ => return Err("当前平台不支持该安装渠道".into()),
    };

    task.finish();
    if cancelled {
        stage("stopped");
    }
    stage("verifying");
    if let Err(msg) = result {
        emit_diag(&raw_output, &stage);
        return Err(msg);
    }
    let local = verify_installed_target(tool, &plan).map_err(|e| {
        emit_diag(&raw_output, &stage);
        e
    })?;
    if plan.pin_version && local.version != target_ver {
        emit_diag(&raw_output, &stage);
        return Err(format!(
            "安装后版本复核不符：预期 v{target_ver}，实际为 v{}",
            local.version
        ));
    }
    Ok(local)
}

/// Cleanly uninstall a package-manager-controlled CLI binary without ever touching user configs or keys.
pub fn uninstall(
    task: &Task,
    tool: Tool,
    expected_path: Option<&str>,
    expected_channel: Option<&str>,
    expected_version: Option<&str>,
    stage: impl Fn(&str),
) -> Result<()> {
    if task.requested() {
        return Err("已中止，未执行卸载".into());
    }
    let root = prefix(tool)?;
    // Re-verify live installation identity & channel before invoking any package manager.
    let current = inspect(tool, &root)?;
    engine::verify_expected_identity(
        &current,
        expected_path,
        expected_channel,
        expected_version,
    )?;
    let expected_channel = current.channel;
    if expected_channel == "native" {
        return Err("原生独立安装请按官方说明卸载，Orbit 不执行盲目删除。".into());
    }
    if crate::safety::in_use(tool, &root)? {
        return Err("检测到此安装正在运行。请保存工作并退出对应 CLI 后再卸载。".into());
    }

    let (mut cmd, channel_label): (std::process::Command, &'static str) =
        if expected_channel == "npm" {
            let Some((pkg, _)) = package_for(tool, &root) else {
                return Err("安装入口已变化，当前不再归属受控 npm 包目录，已中止卸载。".into());
            };
            let (node, js) = resolve_node_and_npm(&root)?;
            let mut c = quiet(&node);
            #[cfg(target_os = "macos")]
            c.env("PATH", engine::macos_path_env());
            c.current_dir(&root)
                .arg(js)
                .args(["uninstall", "--global", "--prefix"])
                .arg(&root)
                .arg(pkg);
            (c, "npm")
        } else {
            #[cfg(windows)]
            {
                if expected_channel == "winget" {
                    if let Some(winget_id) = tool.spec().winget_id {
                        if engine::windows_winget_entry(tool, &root)?.is_some() {
                            let winget = engine::windows_winget_exe()?;
                            let mut c = quiet(&winget);
                            c.args([
                                "uninstall",
                                "--id",
                                winget_id,
                                "--exact",
                                "--silent",
                                "--disable-interactivity",
                            ]);
                            (c, "WinGet")
                        } else {
                            return Err("安装入口已变化，当前不再归属 WinGet 渠道，已中止卸载。".into());
                        }
                    } else {
                        return Err("原生独立安装请按官方说明卸载，Orbit 不执行盲目删除。".into());
                    }
                } else {
                    return Err("原生独立安装请按官方说明卸载，Orbit 不执行盲目删除。".into());
                }
            }
            #[cfg(target_os = "macos")]
            {
                if expected_channel != "homebrew" {
                    return Err("原生独立安装请按官方说明卸载，Orbit 不执行盲目删除。".into());
                }
                let exe = root.join(tool.primary_bin());
                let real = exe.canonicalize().map_err(|_| "无法定位安装目标")?;
                if !engine::macos_homebrew_managed(&real) {
                    return Err("安装入口已变化，当前不再归属 Homebrew 渠道，已中止卸载。".into());
                }
                let brew = engine::macos_brew(&real);
                let mut c = quiet(&brew);
                c.env("PATH", engine::macos_path_env());
                if let Some(cask) = engine::macos_homebrew_cask(tool, &real) {
                    c.args(["uninstall", "--cask", cask]);
                } else if let Some(formula) = engine::macos_homebrew_formula(tool, &real) {
                    c.args(["uninstall", formula]);
                } else {
                    return Err("无法识别 Homebrew 包名，请手动执行 brew uninstall。".into());
                }
                (c, "Homebrew")
            }
            #[cfg(not(any(windows, target_os = "macos")))]
            {
                return Err("当前平台暂不支持一键卸载".into());
            }
        };

    stage(&format!(
        "info:正在通过 {channel_label} 卸载程序本体（保留个人配置与密钥）"
    ));
    let res = run_process(
        &mut cmd,
        Some(task),
        UPDATE_LIMIT,
        true,
        &stage,
        PROBE_OUTPUT_LIMIT,
        None,
    )?;
    task.finish();
    let raw = if res.err.trim().is_empty() {
        res.out
    } else {
        res.err
    };
    if res.cancelled {
        emit_diag(&raw, &stage);
        return Err("已中止卸载，请重新检查安装状态".into());
    }
    if !res.status.success() {
        emit_diag(&raw, &stage);
        return Err(format!("{channel_label} 卸载未完成，请检查占用与权限"));
    }
    stage("verifying");
    if inspect(tool, &root).is_ok() || scan_entries(tool).is_ok() {
        emit_diag(&raw, &stage);
        return Err("卸载命令已结束，但仍检测到可执行入口，请检查是否有多份安装".into());
    }
    Ok(())
}

/// Extract the highest stable `vMAJOR.MINOR.PATCH` release from Orbit's GitHub Atom feed
/// (covers both public beta prereleases and stable releases without hitting GitHub REST rate limits).
pub(crate) fn parse_orbit_atom_latest(xml: &str) -> Option<semver::Version> {
    let mut best: Option<semver::Version> = None;
    let mut rest = xml;
    while let Some(start) = rest.find("<entry>") {
        rest = &rest[start + 7..];
        let Some(end) = rest.find("</entry>") else {
            break;
        };
        let entry = &rest[..end];
        rest = &rest[end + 8..];
        let Some(id_start) = entry.find("<id>") else {
            continue;
        };
        let after = &entry[id_start + 4..];
        let Some(id_end) = after.find("</id>") else {
            continue;
        };
        let id = after[..id_end].trim();
        let Some((_, tag)) = id
            .split_once("Repository/")
            .and_then(|(_, tail)| tail.split_once('/'))
        else {
            continue;
        };
        let Some(ver_str) = tag.strip_prefix('v') else {
            continue;
        };
        if let Ok(ver) = stable(ver_str) {
            if best.as_ref().is_none_or(|b| ver > *b) {
                best = Some(ver);
            }
        }
    }
    best
}

pub fn check_app_update(net: &Network) -> Result<Option<AppUpdate>> {
    let current = env!("CARGO_PKG_VERSION").to_owned();
    let current_ver = stable(&current)?;
    let xml = response_text(net, ORBIT_RELEASES_ATOM, ORBIT_ATOM_MAX_BYTES)?;
    let latest_ver = parse_orbit_atom_latest(&xml)
        .ok_or_else(|| "无法解析 Orbit 发布版本信息，请稍后重试".to_string())?;
    if latest_ver > current_ver {
        let latest = latest_ver.to_string();
        Ok(Some(AppUpdate {
            current,
            url: format!("https://github.com/zhangxq0606-ctrl/orbit/releases/tag/v{latest}"),
            latest,
        }))
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_highest_stable_version_from_orbit_releases_atom() {
        let atom = r#"<feed>
<entry>
  <id>tag:github.com,2008:Repository/12345/v0.2.0-rc.1</id>
</entry>
<entry>
  <id>tag:github.com,2008:Repository/12345/v0.1.1</id>
</entry>
<entry>
  <id>tag:github.com,2008:Repository/12345/v0.2.0</id>
</entry>
<entry>
  <id>tag:github.com,2008:Repository/12345/v0.1.0</id>
</entry>
</feed>"#;
        assert_eq!(
            parse_orbit_atom_latest(atom).map(|v| v.to_string()).as_deref(),
            Some("0.2.0")
        );
        assert!(parse_orbit_atom_latest("<feed></feed>").is_none());
    }

    #[test]
    fn install_plan_reports_structured_capabilities() {
        let agy = install_plan(Tool::Agy);
        assert!(!agy.pin_version);
        assert!(!agy.label.is_empty());
        #[cfg(windows)]
        {
            assert!(!agy.supported);
            assert_eq!(agy.channel, "manual");
            assert!(agy.reason.is_some());
        }
        #[cfg(target_os = "macos")]
        {
            assert!(agy.channel == "homebrew" || agy.channel == "manual");
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            assert!(!agy.supported);
        }
        let hermes = install_plan(Tool::Hermes);
        assert!(!hermes.pin_version);
        assert_eq!(hermes.channel, "manual");
        assert!(!hermes.supported);
        let opencode = install_plan(Tool::Opencode);
        assert!(!opencode.label.is_empty());
        let pi = install_plan(Tool::Pi);
        assert!(!pi.label.is_empty());
        let openclaw = install_plan(Tool::Openclaw);
        assert!(!openclaw.label.is_empty());
        assert_eq!(parse_node_major("v25.2.1\n"), Some((25, "25.2.1".into())));
        assert_eq!(parse_node_major("v18.20.4"), Some((18, "18.20.4".into())));
        assert_eq!(parse_node_major("invalid"), None);
        #[cfg(windows)]
        {
            let claude = install_plan(Tool::Claude);
            if engine::windows_winget_exe().is_ok() {
                assert_eq!(claude.channel, "winget");
            }
        }
    }
}
