use crate::engine::{quiet, Result, Tool};
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
};

pub struct Lock {
    _file: File,
}

pub fn acquire(dir: &Path) -> Result<Lock> {
    fs::create_dir_all(dir).map_err(|_| "无法创建缓存目录")?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("update.lock"))
        .map_err(|_| "无法创建写入锁")?;
    file.try_lock().map_err(|_| "已有更新任务正在执行")?;
    Ok(Lock { _file: file })
}

// Only a boolean leaves the process probe. Never log process arguments.
#[cfg(windows)]
pub fn in_use(tool: Tool, root: &Path) -> Result<bool> {
    let package = crate::catalog::package_for(tool, root);
    let node_script = package.is_some() && matches!(tool, Tool::Kimi | Tool::Codex);
    // For native executables: if a same-named process exists but its Path is null (e.g. elevated
    // admin terminal running this CLI), conservatively treat it as in-use rather than clobbering it.
    let script = if node_script {
        r#"$ErrorActionPreference='Stop'; $m=Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf($env:LIBRARY_ENTRY,[StringComparison]::OrdinalIgnoreCase) -ge 0 }; if($m){exit 17};exit 0"#
    } else {
        r#"$ErrorActionPreference='Stop'; $procs=Get-Process -Name $env:LIBRARY_PROCESS -ErrorAction SilentlyContinue; $m=$procs | Where-Object { ($_.Path -and $_.Path.Equals($env:LIBRARY_ENTRY,[StringComparison]::OrdinalIgnoreCase)) -or (-not $_.Path) }; if($m){exit 17};exit 0"#
    };
    let raw_entry = match package {
        Some((pkg, bin)) => root.join("node_modules").join(pkg).join(bin),
        None => root.join(format!("{}.exe", tool.name())),
    };
    let entry = raw_entry.canonicalize().unwrap_or(raw_entry);
    let entry_str = entry.to_string_lossy().replace('/', "\\");
    let entry_env = entry_str.strip_prefix(r"\\?\").unwrap_or(&entry_str);
    let system = std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?;
    let mut proc = quiet(&Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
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
    let (entry, bin_link) = match crate::catalog::package_for(tool, root) {
        Some((pkg, bin)) => (
            root.join("lib/node_modules").join(pkg).join(bin),
            Some(root.join("bin").join(tool.name())),
        ),
        None => (root.join(tool.name()), None),
    };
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

    // 1. Check real executable path via `ps -ax -o pid=,comm=` (on macOS `comm` is the full path
    // even when argv[0] is bare `claude`, and it cleanly handles paths containing spaces).
    let mut comm_proc = quiet(Path::new("/bin/ps"));
    comm_proc.args(["-ax", "-o", "pid=", "-o", "comm="]);
    let comm_exit = crate::engine::probe_with_limit(&mut comm_proc, 8, 2 * 1024 * 1024)
        .map_err(|e| format!("无法检查进程占用：{e}"))?;
    if !comm_exit.status.success() {
        return Err("未能核对进程占用，已停止更新".into());
    }
    let self_pid = std::process::id();
    if matches_unix_comm(&comm_exit.out, self_pid, &needles) {
        return Ok(true);
    }

    // 2. Also inspect full command line for script runtimes (node/bun/deno) and wrapped paths.
    let mut cmd_proc = quiet(Path::new("/bin/ps"));
    cmd_proc.args(["-ax", "-o", "pid=", "-o", "command="]);
    let cmd_exit = crate::engine::probe_with_limit(&mut cmd_proc, 8, 4 * 1024 * 1024)
        .map_err(|e| format!("无法检查进程占用：{e}"))?;
    if !cmd_exit.status.success() {
        return Err("未能核对进程占用，已停止更新".into());
    }
    Ok(matches_unix_ps(&cmd_exit.out, self_pid, tool, &needles))
}

#[cfg(any(unix, test))]
fn matches_unix_comm(ps_comm_out: &str, self_pid: u32, needles: &[String]) -> bool {
    for line in ps_comm_out.lines() {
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
        let comm = parts.next().unwrap_or("").trim();
        if comm.is_empty() {
            continue;
        }
        if needles.iter().any(|n| !n.is_empty() && comm == n.as_str()) {
            return true;
        }
    }
    false
}

#[cfg(any(unix, test))]
fn matches_path_prefix(cmd: &str, needle: &str) -> bool {
    if cmd == needle {
        return true;
    }
    cmd.strip_prefix(needle)
        .is_some_and(|rest| rest.starts_with(char::is_whitespace))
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
                && (matches_path_prefix(cmd, n) || (script_runtime && cmd.contains(n.as_str())))
        });
        if matched {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn lock_is_exclusive() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orbit-lock-{stamp}"));
        let _first = acquire(&dir).unwrap();
        assert!(acquire(&dir).is_err());
        drop(_first);
        assert!(acquire(&dir).is_ok());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn matches_unix_ps_filters_self_and_detects_target() {
        let ps = "  100 /opt/homebrew/bin/claude\n  200 /usr/local/bin/node /Users/dev/.npm-global/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs --help\n  300 /bin/zsh\n";
        let claude = vec!["/opt/homebrew/bin/claude".to_owned()];
        assert!(!matches_unix_ps(ps, 100, Tool::Claude, &claude));
        assert!(matches_unix_ps(ps, 999, Tool::Claude, &claude));

        let kimi = vec![
            "/Users/dev/.npm-global/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs"
                .to_owned(),
        ];
        assert!(matches_unix_ps(ps, 999, Tool::Kimi, &kimi));
    }

    #[test]
    fn matches_unix_ps_handles_spaces_in_path_and_comm_handles_bare_argv0() {
        let needle = vec!["/Users/John Doe/.local/bin/claude".to_owned()];
        let ps_cmd = "  420 /Users/John Doe/.local/bin/claude --chat\n";
        assert!(matches_unix_ps(ps_cmd, 999, Tool::Claude, &needle));

        // Even if argv[0] is bare `claude`, macOS `ps -o comm=` still reports full path.
        let ps_comm = "  420 /Users/John Doe/.local/bin/claude\n";
        assert!(matches_unix_comm(ps_comm, 999, &needle));
        assert!(!matches_unix_comm(ps_comm, 420, &needle));
    }

    #[test]
    fn matches_unix_ps_requires_executable_or_script_runtime() {
        let ps = "  210 /usr/bin/grep /opt/homebrew/bin/claude /tmp/log\n  220 /usr/bin/vim /Users/dev/.npm-global/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs\n";
        let claude = vec!["/opt/homebrew/bin/claude".to_owned()];
        assert!(!matches_unix_ps(ps, 999, Tool::Claude, &claude));

        let kimi = vec![
            "/Users/dev/.npm-global/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs"
                .to_owned(),
        ];
        assert!(!matches_unix_ps(ps, 999, Tool::Kimi, &kimi));
    }

    #[cfg(windows)]
    #[test]
    fn no_matching_process_is_not_an_error() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orbit-proc-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        assert!(!in_use(Tool::Opencode, &dir).unwrap());
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn detects_active_kimi_node_process() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orbit-kimi-proc-{stamp}"));
        let entry = dir.join("node_modules/@moonshot-ai/kimi-code/dist/main.mjs");
        fs::create_dir_all(entry.parent().unwrap()).unwrap();
        fs::write(&entry, "setInterval(() => {}, 1000);\n").unwrap();
        let node = Path::new(&std::env::var_os("ProgramFiles").unwrap()).join("nodejs/node.exe");
        let mut child = quiet(&node).arg(&entry).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let busy = in_use(Tool::Kimi, &dir);
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_dir_all(dir);
        assert!(busy.unwrap());
    }
}
