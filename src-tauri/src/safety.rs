use crate::engine::{quiet, Result, Tool};
use std::{
    fs::{File, OpenOptions},
    path::Path,
};

pub fn acquire(dir: &Path) -> Result<File> {
    std::fs::create_dir_all(dir).map_err(|_| "无法创建写入锁目录")?;
    let f = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("install.lock"))
        .map_err(|_| "无法打开更新锁")?;
    f.try_lock()
        .map_err(|_| "其他窗口正在更新，请等待完成再检查")?;
    Ok(f)
}

// Only a boolean leaves the process probe. Never log process arguments.
#[cfg(windows)]
pub fn in_use(tool: Tool, root: &Path) -> Result<bool> {
    let package = crate::engine::package_for(tool, root);
    let node_script = package.is_some() && matches!(tool, Tool::Kimi | Tool::Codex);
    let script = if node_script {
        r#"$ErrorActionPreference='Stop'; $m=Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf($env:LIBRARY_ENTRY,[StringComparison]::OrdinalIgnoreCase) -ge 0 }; if($m){exit 17};exit 0"#
    } else {
        r#"$ErrorActionPreference='Stop'; $m=Get-Process -Name $env:LIBRARY_PROCESS -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:LIBRARY_ENTRY}; if($m){exit 17};exit 0"#
    };
    let entry = match package {
        Some((pkg, bin)) => root.join("node_modules").join(pkg).join(bin),
        None => {
            let raw = root.join(format!("{}.exe", tool.name()));
            raw.canonicalize().unwrap_or(raw)
        }
    };
    let entry_str = entry.to_string_lossy().replace('/', "\\");
    let entry_env = entry_str.strip_prefix(r"\\?\").unwrap_or(&entry_str);
    let system = std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?;
    let mut proc =
        quiet(&Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    proc.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
    ])
    .env("LIBRARY_ENTRY", entry_env)
    .env("LIBRARY_PROCESS", tool.name());
    let exit = crate::engine::probe(&mut proc, 8).map_err(|e| format!("无法检查进程占用：{e}"))?;
    match exit.status.code() {
        Some(0) => Ok(false),
        Some(17) => Ok(true),
        _ => Err("未能核对进程占用，已停止更新".into()),
    }
}

#[cfg(unix)]
pub fn in_use(tool: Tool, root: &Path) -> Result<bool> {
    let (entry, bin_link) = match crate::engine::package_for(tool, root) {
        Some((pkg, bin)) => (
            root.join("lib/node_modules").join(pkg).join(bin),
            Some(root.join("bin").join(tool.name())),
        ),
        None => (root.join(tool.name()), None),
    };
    let mut proc = quiet(Path::new("/bin/ps"));
    proc.args(["-ax", "-o", "pid=", "-o", "command="]);
    // Real Macs easily exceed the 64 KB probe cap when many processes are running.
    let exit = crate::engine::probe_with_limit(&mut proc, 8, 4 * 1024 * 1024)
        .map_err(|e| format!("无法检查进程占用：{e}"))?;
    if !exit.status.success() {
        return Err("未能核对进程占用，已停止更新".into());
    }
    let real_entry = entry.canonicalize().ok();
    let real_bin = bin_link.as_deref().and_then(|p| p.canonicalize().ok());
    let mut needles = vec![entry.to_string_lossy().into_owned()];
    if let Some(p) = real_entry {
        needles.push(p.to_string_lossy().into_owned());
    }
    if let Some(p) = bin_link {
        needles.push(p.to_string_lossy().into_owned());
    }
    if let Some(p) = real_bin {
        needles.push(p.to_string_lossy().into_owned());
    }
    Ok(matches_unix_ps(&exit.out, std::process::id(), tool, &needles))
}

#[cfg(any(unix, test))]
fn matches_unix_ps(ps_out: &str, self_pid: u32, _tool: Tool, needles: &[String]) -> bool {
    for line in ps_out.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let Some(pid_str) = parts.next() else {
            continue;
        };
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        if pid == self_pid {
            continue;
        }
        let cmd = parts.next().unwrap_or("").trim();
        if cmd.is_empty() {
            continue;
        }
        let first = cmd.split_whitespace().next().unwrap_or("");
        let script_runtime = matches!(
            Path::new(first).file_name().and_then(|s| s.to_str()),
            Some("node" | "node.exe" | "bun" | "deno")
        );
        let matched = needles.iter().any(|n| {
            !n.is_empty()
                && (first == n.as_str() || (script_runtime && cmd.contains(n.as_str())))
        });
        if matched {
            return true;
        }
    }
    false
}

#[test]
fn lock_is_exclusive() {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.tmp/ab/test-lock");
    let f = acquire(&p).unwrap();
    assert!(acquire(&p).is_err());
    drop(f);
    assert!(acquire(&p).is_ok())
}

#[test]
fn matches_unix_ps_filters_self_and_detects_target() {
    let sample = "  101 /opt/homebrew/bin/node /opt/homebrew/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs\n  202 /Users/dev/.local/bin/claude --resume\n";
    let kimi_needles = vec!["/opt/homebrew/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs".into()];
    assert!(matches_unix_ps(sample, 999, Tool::Kimi, &kimi_needles));
    assert!(!matches_unix_ps(sample, 101, Tool::Kimi, &kimi_needles));
    let claude_needles = vec!["/Users/dev/.local/bin/claude".into()];
    assert!(matches_unix_ps(sample, 999, Tool::Claude, &claude_needles));
    assert!(!matches_unix_ps(sample, 999, Tool::Codex, &["/opt/homebrew/bin/codex".into()]));
}

#[test]
fn matches_unix_ps_requires_executable_or_script_runtime() {
    let sample = "  303 /bin/zsh -c stat /opt/homebrew/bin/agy\n  404 /opt/homebrew/bin/node /Users/dev/.nvm/versions/node/v24/bin/codex --version\n";
    assert!(!matches_unix_ps(
        sample,
        999,
        Tool::Agy,
        &["/opt/homebrew/bin/agy".into()]
    ));
    assert!(matches_unix_ps(
        sample,
        999,
        Tool::Codex,
        &[
            "/Users/dev/.nvm/versions/node/v24/lib/node_modules/@openai/codex/bin/codex.js".into(),
            "/Users/dev/.nvm/versions/node/v24/bin/codex".into(),
        ]
    ));
}

#[test]
#[cfg(unix)]
fn no_matching_process_is_not_an_error_unix() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("unused-fixture");
    for tool in [Tool::Opencode, Tool::Kimi, Tool::Claude] {
        assert!(!in_use(tool, &root).unwrap())
    }
}

#[test]
#[cfg(windows)]
fn no_matching_process_is_not_an_error() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("unused-fixture");
    for tool in [Tool::Opencode, Tool::Kimi] {
        assert!(!in_use(tool, &root).unwrap())
    }
}

#[test]
#[cfg(windows)]
fn detects_active_kimi_node_process() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../.tmp/ab/in-use-kimi")
        .to_path_buf();
    let entry = root.join("node_modules/@moonshot-ai/kimi-code/dist/main.mjs");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
    std::fs::write(&entry, "setTimeout(() => {}, 15000);").unwrap();
    let node = Path::new(&std::env::var_os("ProgramFiles").unwrap()).join("nodejs/node.exe");
    let mut child = quiet(&node).arg(&entry).spawn().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(350));
    let active = in_use(Tool::Kimi, &root);
    let _ = child.kill();
    let _ = child.wait();
    let after = in_use(Tool::Kimi, &root);
    let _ = std::fs::remove_dir_all(&root);
    assert!(
        active.unwrap(),
        "expected active node process running Kimi entry to be detected"
    );
    assert!(
        !after.unwrap(),
        "expected exited process to release detection"
    );
}
