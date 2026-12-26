//! Controlled child-process runner, ANSI/OSC cleaner, streaming log redactor, and cancellation task token.

use crate::engine::{user_home_str, Result};
use std::{
    io::Read,
    path::Path,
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

    pub(crate) fn requested(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    pub(crate) fn try_stop(
        &self,
        stop: impl FnOnce() -> std::io::Result<()>,
        stage: &impl Fn(&str),
    ) -> bool {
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

    pub(crate) fn finish(&self) {
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if active
            .as_ref()
            .is_some_and(|(_, flag)| Arc::ptr_eq(flag, &self.0))
        {
            *active = None;
        }
    }

    #[cfg(test)]
    pub(crate) fn from_flag(requested: bool) -> Self {
        Self(Arc::new(AtomicBool::new(requested)))
    }

    #[cfg(test)]
    pub(crate) fn set_requested(&self, val: bool) {
        self.0.store(val, Ordering::Release);
    }

    #[cfg(test)]
    pub(crate) fn flag_clone(&self) -> Arc<AtomicBool> {
        self.0.clone()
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

/// Strip ANSI CSI (`\x1b[...`) and OSC (`\x1b]...\x07` / `\x1b\\`) escape sequences.
pub(crate) fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for ch in chars.by_ref() {
                        if ('@'..='~').contains(&ch) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // OSC sequence terminated by BEL (\x07) or ST (\x1b\\)
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' {
                            break;
                        }
                        if ch == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some('(' | ')' | '*' | '+') => {
                    chars.next();
                    let _ = chars.next();
                }
                _ => {}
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
pub(crate) struct LogRedactor {
    pending: bool,
    private_key: bool,
}

fn has_labeled_secret(lower: &str) -> bool {
    // Avoid false positives on harmless error messages like "Unexpected token in JSON".
    if (lower.contains("unexpected token")
        || lower.contains("invalid token")
        || lower.contains("token ") && !lower.contains(['=', ':']))
        && !lower.contains("bearer")
        && !lower.contains("auth")
    {
        return false;
    }
    let key: String = lower.chars().filter(char::is_ascii_alphanumeric).collect();
    [
        "password",
        "passwd",
        "secret",
        "apikey",
        "authorization",
        "bearer",
        "credential",
        "cookie",
        "privatekey",
        "accesskey",
        "proxyauth",
        "authtoken",
        "accesstoken",
        "refreshtoken",
        "idtoken",
        "sessiontoken",
        "githubtoken",
        "npmtoken",
    ]
    .iter()
    .any(|label| key.contains(label))
        || (lower.contains("token") && lower.contains(['=', ':']))
}

fn has_unlabeled_secret_pattern(raw: &str, lower: &str) -> bool {
    if lower.contains("://") && lower.contains(['@', '?', '#']) {
        return true;
    }
    if [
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
        "akia", // AWS access key prefix (case-insensitive check below refined)
    ]
    .iter()
    .any(|prefix| {
        if *prefix == "akia" {
            raw.contains("AKIA")
        } else {
            lower.contains(prefix)
        }
    }) {
        return true;
    }
    // Google API Key (`AIza...`) or JWT (`eyJ... . eyJ... . ...`)
    if raw.contains("AIza") {
        return true;
    }
    if let Some(idx) = raw.find("eyJ") {
        let rest = &raw[idx..];
        let token = rest
            .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';'))
            .next()
            .unwrap_or("");
        if token.len() >= 32 && token.matches('.').count() == 2 {
            return true;
        }
    }
    false
}

impl LogRedactor {
    pub(crate) fn line(&mut self, line: &str, profile: Option<&str>) -> String {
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
        let hide = self.pending
            || has_labeled_secret(&lower)
            || has_unlabeled_secret_pattern(line, &lower);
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

pub(crate) fn read_stream_tail(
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

pub(crate) struct StreamResult {
    pub status: std::process::ExitStatus,
    pub out: String,
    pub err: String,
    pub cancelled: bool,
}

pub(crate) const UPDATE_LIMIT: Duration = Duration::from_secs(15 * 60);
const STOP_LIMIT: Duration = Duration::from_secs(4);
pub(crate) const PROBE_OUTPUT_LIMIT: usize = 64 * 1024;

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

pub(crate) fn run_process(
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
    let mut readers = Vec::with_capacity(2);
    let mut spawn_reader = |mut pipe: Box<dyn Read + Send>, stderr: bool| {
        let (tx, done, profile) = (tx.clone(), done.clone(), profile.clone());
        readers.push(std::thread::spawn(move || {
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
        }));
    };
    spawn_reader(Box::new(child.stdout.take().unwrap()), false);
    if let Some(pipe) = child.stderr.take() {
        spawn_reader(Box::new(pipe), true);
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
    let reader_count = readers.len();
    if timed_out {
        drop(job);
        // Bound pipe-draining wait so an escaped grandchild holding stdio handles can never lock the app forever.
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut finished = 0usize;
        for _ in 0..reader_count {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            if outputs.recv_timeout(rem).is_ok() {
                finished += 1;
            } else {
                break;
            }
        }
        if finished == reader_count {
            for h in readers {
                let _ = h.join();
            }
        }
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
    for h in readers {
        let _ = h.join();
    }
    Ok(result)
}

pub(crate) fn emit_diag(raw: &str, stage: &impl Fn(&str)) {
    let profile = user_home_str();
    let diag = sanitize_diag(raw, profile.as_deref());
    if !diag.is_empty() {
        stage(&format!("diag:{diag}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_ansi_removes_csi_and_osc_sequences() {
        let raw = "\x1b[32mOK\x1b[0m \x1b]8;;https://example.com\x07link\x1b]8;;\x07 \x1b]0;title\x1b\\done";
        assert_eq!(strip_ansi(raw), "OK link done");
    }

    #[test]
    fn redactor_preserves_json_syntax_errors_and_hides_jwt_aws_google_keys() {
        let mut r = LogRedactor::default();
        assert_eq!(
            r.line("SyntaxError: Unexpected token '}' in JSON at position 12", None),
            "SyntaxError: Unexpected token '}' in JSON at position 12"
        );
        assert_eq!(r.line("Authorization: Bearer abc", None), "[已隐藏]");
        assert_eq!(r.line("token=mysecretvalue", None), "[已隐藏]");
        let fake_aws = format!("AWS key {} leaked", concat!("AKIA", "IOSFODNN7EXAMPLE"));
        let fake_google = format!("Google {}", concat!("AIza", "SyD-1234567890abcdef"));
        assert_eq!(r.line(&fake_aws, None), "[已隐藏]");
        assert_eq!(r.line(&fake_google, None), "[已隐藏]");
        assert_eq!(
            r.line("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345", None),
            "[已隐藏]"
        );
    }
}
