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
pub fn in_use(tool: Tool, root: &Path) -> Result<bool> {
    let script = match tool {
        Tool::Kimi => {
            r#"$ErrorActionPreference='Stop'; $m=Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf($env:LIBRARY_ENTRY,[StringComparison]::OrdinalIgnoreCase) -ge 0 }; if($m){exit 17};exit 0"#
        }
        _ => {
            r#"$ErrorActionPreference='Stop'; $m=Get-Process -Name $env:LIBRARY_PROCESS -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:LIBRARY_ENTRY}; if($m){exit 17};exit 0"#
        }
    };
    let entry = match tool.package() {
        Some((pkg, bin)) => root.join("node_modules").join(pkg).join(bin),
        None => root.join(format!("{}.exe", tool.name())),
    };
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
    .env("LIBRARY_ENTRY", entry.to_string_lossy().replace('/', "\\"))
    .env("LIBRARY_PROCESS", tool.name());
    let mut child = proc
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|_| "无法检查运行中的任务")?;
    let start = std::time::Instant::now();
    loop {
        if let Some(exit) = child.try_wait().map_err(|_| "进程检查失败")? {
            return match exit.code() {
                Some(0) => Ok(false),
                Some(17) => Ok(true),
                _ => Err("未能核对进程占用，已停止更新".into()),
            };
        }
        if start.elapsed().as_secs() >= 8 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("进程检查超时，未启动更新".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(60))
    }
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
