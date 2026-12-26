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

#[cfg(windows)]
fn windows_entry_candidates(raw_entry: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |p: &Path| {
        let s = p.to_string_lossy().replace('/', "\\");
        let s = s.strip_prefix(r"\\?\").unwrap_or(&s).to_owned();
        if !s.is_empty() && !out.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&s)) {
            out.push(s);
        }
    };
    push(raw_entry);
    if let Ok(real) = raw_entry.canonicalize() {
        push(&real);
    }
    out
}

// Native Windows process inspection via kernel32 Toolhelp + QueryFullProcessImageNameW
// (zero extra crate dependencies, millisecond latency, no PowerShell cold start for native CLIs).
#[cfg(windows)]
mod win_proc {
    use std::ffi::c_void;
    use std::path::Path;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const ERROR_ACCESS_DENIED: u32 = 5;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(dwFlags: u32, th32ProcessID: u32) -> *mut c_void;
        fn Process32FirstW(hSnapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(hSnapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: i32, dwProcessId: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            hProcess: *mut c_void,
            dwFlags: u32,
            lpExeName: *mut u16,
            lpdwSize: *mut u32,
        ) -> i32;
        fn CloseHandle(hObject: *mut c_void) -> i32;
        fn GetLastError() -> u32;
    }

    struct HandleGuard(*mut c_void);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    fn utf16_z_to_string(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    /// Return PIDs of all running processes whose executable file name matches `exe_name` (case-insensitive).
    pub fn find_pids_by_name(exe_name: &str) -> Result<Vec<u32>, String> {
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return Err("无法枚举系统进程".into());
        }
        let _guard = HandleGuard(snap);
        let mut entry = ProcessEntry32W {
            dw_size: std::mem::size_of::<ProcessEntry32W>() as u32,
            cnt_usage: 0,
            th32_process_id: 0,
            th32_default_heap_id: 0,
            th32_module_id: 0,
            cnt_threads: 0,
            th32_parent_process_id: 0,
            pc_pri_class_base: 0,
            dw_flags: 0,
            sz_exe_file: [0u16; 260],
        };
        let mut pids = Vec::new();
        let self_pid = std::process::id();
        let mut ok = unsafe { Process32FirstW(snap, &mut entry) };
        while ok != 0 {
            if entry.th32_process_id != 0 && entry.th32_process_id != self_pid {
                let name = utf16_z_to_string(&entry.sz_exe_file);
                if name.eq_ignore_ascii_case(exe_name) {
                    pids.push(entry.th32_process_id);
                }
            }
            entry.sz_exe_file[0] = 0;
            ok = unsafe { Process32NextW(snap, &mut entry) };
        }
        Ok(pids)
    }

    /// Check whether any process matching `exe_name` points to one of `candidates`,
    /// conservatively treating access-denied same-named processes (e.g. elevated terminals) as in-use.
    pub fn native_in_use(exe_name: &str, candidates: &[String]) -> Result<bool, String> {
        let pids = find_pids_by_name(exe_name)?;
        let mut path_buf = vec![0u16; 4096];
        for pid in pids {
            let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if handle.is_null() {
                let err = unsafe { GetLastError() };
                if err == ERROR_ACCESS_DENIED {
                    return Ok(true);
                }
                continue;
            }
            let _h = HandleGuard(handle);
            let mut len = path_buf.len() as u32;
            let ok = unsafe {
                QueryFullProcessImageNameW(handle, 0, path_buf.as_mut_ptr(), &mut len)
            };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                if err == ERROR_ACCESS_DENIED {
                    return Ok(true);
                }
                continue;
            }
            let raw = String::from_utf16_lossy(&path_buf[..len as usize]);
            let norm = raw.replace('/', "\\");
            let norm = norm.strip_prefix(r"\\?\").unwrap_or(&norm);
            let matches_raw = candidates.iter().any(|c| c.eq_ignore_ascii_case(norm));
            if matches_raw {
                return Ok(true);
            }
            if let Ok(canon) = Path::new(norm).canonicalize() {
                let cs = canon.to_string_lossy().replace('/', "\\");
                let cs = cs.strip_prefix(r"\\?\").unwrap_or(&cs);
                if candidates.iter().any(|c| c.eq_ignore_ascii_case(cs)) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

// Only a boolean leaves the process probe. Never log process arguments.
#[cfg(windows)]
pub fn in_use(tool: Tool, root: &Path) -> Result<bool> {
    let package = crate::catalog::package_for(tool, root);
    let node_script = package.is_some_and(|(_, bin)| crate::catalog::is_js_entry(bin));
    let bin_name = tool.primary_bin();
    let raw_entry = match package {
        Some((pkg, bin)) => root.join("node_modules").join(pkg).join(bin),
        None => root.join(format!("{bin_name}.exe")),
    };
    let candidates = windows_entry_candidates(&raw_entry);

    if !node_script {
        let exe_name = raw_entry
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{bin_name}.exe"));
        return win_proc::native_in_use(&exe_name, &candidates);
    }

    // Fast path for JS CLIs: skip PowerShell/CIM entirely when no `node.exe` is running.
    if win_proc::find_pids_by_name("node.exe")?.is_empty() {
        return Ok(false);
    }

    let script = r#"$ErrorActionPreference='Stop'; $entries=@($env:LIBRARY_ENTRIES -split "`n" | Where-Object { $_ }); $m=Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $cl=$_.CommandLine; if (-not $cl) { $false } else { $cl=$cl.Replace('/','\'); @($entries | Where-Object { $cl.IndexOf($_,[StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count -gt 0 } }; if($m){exit 17};exit 0"#;
    let entries = candidates.join("\n");
    let system = std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?;
    let mut proc = quiet(&Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    proc.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
    ])
    .env("LIBRARY_ENTRIES", entries)
    .env("LIBRARY_PROCESS", bin_name);
    let exit = crate::engine::probe(&mut proc, 8).map_err(|e| format!("无法检查进程占用：{e}"))?;
    match exit.status.code() {
        Some(0) => Ok(false),
        Some(17) => Ok(true),
        _ => Err("未能核对进程占用，已停止更新".into()),
    }
}

#[cfg(unix)]
pub fn in_use(tool: Tool, root: &Path) -> Result<bool> {
    let bin_name = tool.primary_bin();
    let (entry, bin_link) = match crate::catalog::package_for(tool, root) {
        Some((pkg, bin)) => (
            root.join("lib/node_modules").join(pkg).join(bin),
            Some(root.join("bin").join(bin_name)),
        ),
        None => (root.join(bin_name), None),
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
            Some("node" | "node.exe" | "bun" | "deno" | "python" | "python3")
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
    fn windows_entry_candidates_dedupes_and_strips_verbatim_prefix() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orbit-win-cand-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        let raw = dir.join("node_modules/@moonshot-ai/kimi-code/dist/main.mjs");
        fs::create_dir_all(raw.parent().unwrap()).unwrap();
        fs::write(&raw, "").unwrap();
        let candidates = windows_entry_candidates(&raw);
        assert!(!candidates.is_empty());
        assert!(candidates.iter().all(|c| !c.starts_with(r"\\?\") && !c.contains('/')));
        // Calling with a verbatim path produces the exact same normalized list.
        let verbatim = Path::new(&format!(r"\\?\{}", candidates[0])).to_path_buf();
        assert_eq!(windows_entry_candidates(&verbatim), candidates);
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
        let alive = child.try_wait().unwrap().is_none();
        let busy = in_use(Tool::Kimi, &dir);
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_dir_all(dir);
        assert!(alive, "node fixture exited before occupancy probe");
        assert!(
            busy.unwrap(),
            "expected active node process running Kimi entry to be detected"
        );
    }

    #[cfg(windows)]
    #[test]
    fn detects_active_kimi_node_process_via_non_canonical_path() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("orbit-kimi-junc-{stamp}"));
        let real_dir = base.join("real");
        let link_dir = base.join("link");
        let real_entry = real_dir.join("node_modules/@moonshot-ai/kimi-code/dist/main.mjs");
        let link_entry = link_dir.join("node_modules/@moonshot-ai/kimi-code/dist/main.mjs");
        fs::create_dir_all(real_entry.parent().unwrap()).unwrap();
        fs::write(&real_entry, "setInterval(() => {}, 1000);\n").unwrap();
        let status = quiet(Path::new("cmd.exe"))
            .args(["/C", "mklink", "/J"])
            .arg(&link_dir)
            .arg(&real_dir)
            .status()
            .unwrap();
        assert!(status.success(), "failed to create NTFS junction for test");
        let candidates = windows_entry_candidates(&link_entry);
        assert!(
            candidates.len() >= 2,
            "expected both raw and canonical paths, got {candidates:?}"
        );
        let node = Path::new(&std::env::var_os("ProgramFiles").unwrap()).join("nodejs/node.exe");
        let mut child = quiet(&node).arg(&link_entry).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let alive = child.try_wait().unwrap().is_none();
        let busy = in_use(Tool::Kimi, &link_dir);
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_dir(&link_dir);
        let _ = fs::remove_dir_all(&base);
        assert!(alive, "node fixture exited before occupancy probe");
        assert!(
            busy.unwrap(),
            "expected active node process started via junction path to be detected"
        );
    }
}
