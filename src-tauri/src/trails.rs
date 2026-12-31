//! Read-only local session & token usage ledger scanner for Orbit's "Star Trails" (星轨).
//!
//! Strictly read-only: never modifies any CLI data file, never reads or exposes prompt text,
//! code snippets, full file paths, usernames, or credentials.

use crate::engine::{user_home, Result};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env,
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const CACHE_SCHEMA: u32 = 6;
const MAX_JSONL_LINE_BYTES: usize = 8 * 1024 * 1024;
const MAX_JSON_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ZSTD_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_AGY_GEN_BLOB_BYTES: i64 = 2 * 1024 * 1024;
const MAX_AGY_STEP_META_BYTES: i64 = 256 * 1024;
const MAX_AGY_TRAJ_META_BYTES: i64 = 512 * 1024;
const MAX_FILES_PER_TOOL: usize = 6000;
const MAX_SCAN_CANDIDATES: usize = 50_000;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PARSE_WORKERS: usize = 4;

type ParseResult = std::result::Result<Vec<HourModelBucket>, ()>;

static TRAILS_SCAN_LOCK: Mutex<()> = Mutex::new(());
static CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct HourModelBucket {
    hour_utc: i64,
    model: String,
    #[serde(default)]
    project: String,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    turns: u32,
    sessions: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedFileEntry {
    tool: String,
    mtime: u64,
    #[serde(default)]
    mtime_nanos: u32,
    size: u64,
    #[serde(default)]
    wal_mtime: u64,
    #[serde(default)]
    wal_mtime_nanos: u32,
    #[serde(default)]
    wal_size: u64,
    #[serde(default)]
    retry: bool,
    buckets: Vec<HourModelBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TrailsCacheFile {
    schema: u32,
    files: HashMap<String, CachedFileEntry>,
}

impl Default for TrailsCacheFile {
    fn default() -> Self {
        Self {
            schema: CACHE_SCHEMA,
            files: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailDayRecord {
    pub date: String,
    pub tool: String,
    pub model: String,
    pub project: String,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub turns: u32,
    pub sessions: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailHourSlot {
    pub date: String,
    pub hour: u8,
    pub tool: String,
    pub project: String,
    pub total: u64,
    pub sessions: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailsReport {
    pub generated_at: u64,
    pub scan_ms: u64,
    pub cache_hits: u32,
    pub parsed_files: u32,
    pub token_tools: Vec<&'static str>,
    pub activity_tools: Vec<&'static str>,
    pub records: Vec<TrailDayRecord>,
    pub hourly: Vec<TrailHourSlot>,
}

/// Convert Unix epoch seconds + timezone offset (minutes east of UTC) into `(YYYY-MM-DD, hour)`.
/// Uses Howard Hinnant's exact civil-from-days algorithm (zero external calendar crates).
pub(crate) fn local_date_hour(unix_secs: i64, tz_offset_minutes: i32) -> (String, u8) {
    let shifted = unix_secs.saturating_add(i64::from(tz_offset_minutes) * 60);
    let days = shifted.div_euclid(86_400);
    let secs_of_day = shifted.rem_euclid(86_400);
    let hour = (secs_of_day / 3_600) as u8;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    (format!("{year:04}-{m:02}-{d:02}"), hour)
}

/// Extract a sanitized workspace leaf name from a raw `cwd` string without ever exposing
/// full directory paths or OS usernames (home directory itself maps to `"~"`).
pub(crate) fn project_name_from_cwd(raw: &str, home_dir: Option<&Path>) -> String {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return String::new();
    }
    let norm = trimmed
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_owned();
    if norm.is_empty() || norm.ends_with(':') {
        return String::new();
    }
    if let Some(home) = home_dir {
        let home_norm = home
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_owned();
        if !home_norm.is_empty() && norm.eq_ignore_ascii_case(&home_norm) {
            return "~".into();
        }
    }
    let leaf = norm.rsplit('/').next().unwrap_or("").trim();
    if leaf.is_empty() || leaf == "." || leaf == ".." || leaf.ends_with(':') {
        return String::new();
    }
    // Avoid leaking OS user folder names when the path directly equals `/Users/<name>` or `C:/Users/<name>`
    let parts: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() == 2 && parts[0].eq_ignore_ascii_case("users") {
        return "~".into();
    }
    if parts.len() == 3 && parts[0].ends_with(':') && parts[1].eq_ignore_ascii_case("users") {
        return "~".into();
    }
    leaf.chars().take(48).collect()
}

pub(crate) fn parse_timestamp_secs(v: &Value) -> Option<i64> {
    if let Some(n) = v.as_i64() {
        return normalize_epoch(n);
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() && f > 0.0 {
            return normalize_epoch(f as i64);
        }
    }
    let s = v.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(n) = s.parse::<i64>() {
        return normalize_epoch(n);
    }
    parse_iso8601_secs(s)
}

fn normalize_epoch(n: i64) -> Option<i64> {
    if n <= 0 {
        return None;
    }
    let secs = if n > 10_000_000_000 { n / 1_000 } else { n };
    if (1_577_836_800..=4_102_444_800).contains(&secs) {
        Some(secs)
    } else {
        None
    }
}

pub(crate) fn parse_iso8601_secs(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b' ') {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=60).contains(&sec)
    {
        return None;
    }

    let mut tz_secs: i64 = 0;
    let tail = s.get(19..).unwrap_or("");
    if let Some(pos) = tail.find(['+', '-']) {
        let sign = if tail.as_bytes().get(pos) == Some(&b'-') { -1 } else { 1 };
        let tz_part = tail.get(pos + 1..).unwrap_or("");
        let (th, tm) = if tz_part.as_bytes().get(2) == Some(&b':') {
            if let (Some(h_str), Some(m_str)) = (tz_part.get(0..2), tz_part.get(3..5)) {
                (h_str.parse::<i64>().ok()?, m_str.parse::<i64>().ok()?)
            } else {
                (0, 0)
            }
        } else if let (Some(h_str), Some(m_str)) = (tz_part.get(0..2), tz_part.get(2..4)) {
            (h_str.parse::<i64>().ok()?, m_str.parse::<i64>().ok()?)
        } else {
            (0, 0)
        };
        tz_secs = sign * (th * 3600 + tm * 60);
    }

    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + (doe as i64) - 719_468;

    let utc = days * 86_400 + hour * 3_600 + min * 60 + sec - tz_secs;
    normalize_epoch(utc)
}

fn clean_model_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "unknown".into();
    }
    let short = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(trimmed)
        .trim();
    let base = if short.is_empty() { trimmed } else { short };
    base.chars().take(64).collect()
}

fn file_sig(path: &Path) -> Option<(u64, u32, u64)> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let (mtime, mtime_nanos) = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| (d.as_secs(), d.subsec_nanos()))
        .unwrap_or((0, 0));
    Some((mtime, mtime_nanos, meta.len()))
}

fn collect_files(
    dir: &Path,
    predicate: &impl Fn(&Path) -> bool,
    out: &mut Vec<PathBuf>,
    limit: usize,
) {
    if out.len() >= limit || !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= limit {
            break;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            collect_files(&path, predicate, out, limit);
        } else if ft.is_file() && predicate(&path) {
            out.push(path);
        }
    }
}

/// Keep the newest `limit` files by modification time so active sessions are never evicted
/// by older archives when a tool accumulates more than `MAX_FILES_PER_TOOL` files.
fn cap_newest(files: Vec<PathBuf>, limit: usize) -> Vec<PathBuf> {
    if files.len() <= limit {
        return files;
    }
    let mut scored: Vec<((u64, u32), PathBuf)> = files
        .into_iter()
        .map(|p| {
            let key = file_sig(&p).map(|(s, ns, _)| (s, ns)).unwrap_or((0, 0));
            (key, p)
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.truncate(limit);
    scored.into_iter().map(|(_, p)| p).collect()
}

#[derive(Default)]
struct BucketBuilder {
    map: HashMap<(i64, String, String), HourModelBucket>,
    session_key: Option<(i64, String, String)>,
}

impl BucketBuilder {
    fn add_turn(
        &mut self,
        ts_secs: i64,
        model: &str,
        project: &str,
        input: u64,
        output: u64,
        cache_read: u64,
        cache_write: u64,
    ) {
        if input == 0 && output == 0 && cache_read == 0 && cache_write == 0 {
            return;
        }
        let hour_utc = ts_secs.div_euclid(3_600);
        let model_clean = clean_model_name(model);
        let project_clean = project.to_owned();
        let key = (hour_utc, model_clean.clone(), project_clean.clone());
        if self.session_key.is_none() {
            self.session_key = Some(key.clone());
        }
        let entry = self.map.entry(key).or_insert_with(|| HourModelBucket {
            hour_utc,
            model: model_clean,
            project: project_clean,
            ..Default::default()
        });
        entry.input = entry.input.saturating_add(input);
        entry.output = entry.output.saturating_add(output);
        entry.cache_read = entry.cache_read.saturating_add(cache_read);
        entry.cache_write = entry.cache_write.saturating_add(cache_write);
        entry.turns = entry.turns.saturating_add(1);
    }

    fn finish_single_session(
        mut self,
        fallback_ts: Option<i64>,
        fallback_project: &str,
    ) -> Vec<HourModelBucket> {
        if let Some(key) = self.session_key {
            if let Some(entry) = self.map.get_mut(&key) {
                entry.sessions = entry.sessions.saturating_add(1);
            }
        } else if let Some(ts) = fallback_ts.and_then(normalize_epoch) {
            let hour_utc = ts.div_euclid(3_600);
            self.map.insert(
                (hour_utc, String::new(), fallback_project.to_owned()),
                HourModelBucket {
                    hour_utc,
                    model: String::new(),
                    project: fallback_project.to_owned(),
                    sessions: 1,
                    ..Default::default()
                },
            );
        }
        self.map.into_values().collect()
    }
}

fn read_lines_bounded<R: BufRead>(mut reader: R, mut on_line: impl FnMut(&str)) -> bool {
    let mut buf = Vec::with_capacity(8192);
    loop {
        buf.clear();
        let mut oversized = false;
        let mut saw_any = false;
        loop {
            let chunk = match reader.fill_buf() {
                Ok([]) => break,
                Ok(c) => c,
                Err(_) => return false,
            };
            saw_any = true;
            if let Some(nl) = chunk.iter().position(|&b| b == b'\n') {
                let take = nl + 1;
                if !oversized {
                    if buf.len().saturating_add(take) <= MAX_JSONL_LINE_BYTES {
                        buf.extend_from_slice(&chunk[..take]);
                    } else {
                        oversized = true;
                        buf.clear();
                    }
                }
                reader.consume(take);
                break;
            }
            let len = chunk.len();
            if !oversized {
                if buf.len().saturating_add(len) <= MAX_JSONL_LINE_BYTES {
                    buf.extend_from_slice(chunk);
                } else {
                    oversized = true;
                    buf.clear();
                }
            }
            reader.consume(len);
        }
        if !saw_any {
            break;
        }
        if oversized {
            continue;
        }
        if let Ok(line) = std::str::from_utf8(&buf) {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                on_line(trimmed);
            }
        }
    }
    true
}

fn u64_at(v: &Value, keys: &[&str]) -> u64 {
    for &k in keys {
        if let Some(n) = v.get(k).and_then(Value::as_u64) {
            return n;
        }
    }
    0
}

fn extract_usage_tuple(u: &Value) -> (u64, u64, u64, u64) {
    let mut input = u64_at(
        u,
        &[
            "input_tokens",
            "inputTokens",
            "input",
            "prompt_tokens",
            "promptTokens",
            "promptTokenCount",
        ],
    );
    let output = u64_at(
        u,
        &[
            "output_tokens",
            "outputTokens",
            "output",
            "completion_tokens",
            "completionTokens",
            "candidatesTokenCount",
        ],
    )
    .saturating_add(u64_at(u, &["thoughts", "thoughtsTokenCount"]));
    let mut cache_r = u64_at(
        u,
        &[
            "cache_read_input_tokens",
            "cacheReadInputTokens",
            "cacheRead",
            "cache_read",
            "cached_input_tokens",
            "cachedTokens",
            "cached",
            "cachedContentTokenCount",
        ],
    );
    let mut cache_w = u64_at(
        u,
        &[
            "cache_creation_input_tokens",
            "cacheCreationInputTokens",
            "cacheWrite",
            "cache_write",
            "cache_write_input_tokens",
        ],
    );
    if let Some(cache_obj) = u.get("cache") {
        if cache_r == 0 {
            cache_r = u64_at(cache_obj, &["read", "read_tokens"]);
        }
        if cache_w == 0 {
            cache_w = u64_at(cache_obj, &["write", "write_tokens"]);
        }
    }
    let total = u64_at(u, &["total_tokens", "totalTokens", "total", "totalTokenCount"]);
    if total > 0
        && input
            .saturating_add(output)
            .saturating_add(cache_r)
            .saturating_add(cache_w)
            > total
        && input >= cache_r
    {
        input -= cache_r;
    }
    (input, output, cache_r, cache_w)
}

/* ==================== Codex (.jsonl & .jsonl.zst) ==================== */

fn parse_codex_reader_checked<R: BufRead>(
    reader: R,
    fallback_mtime: u64,
    home_dir: Option<&Path>,
) -> ParseResult {
    let mut builder = BucketBuilder::default();
    let mut current_model = String::from("codex");
    let mut current_project = String::new();
    let mut prev_total: Option<(u64, u64, u64, u64)> = None;
    let mut first_ts: Option<i64> = None;
    let mut saw_valid_record = false;

    let io_ok = read_lines_bounded(reader, |line| {
        if !line.contains("\"token_count\"")
            && !line.contains("\"turn_context\"")
            && !line.contains("\"session_meta\"")
        {
            return;
        }
        let Ok(obj) = serde_json::from_str::<Value>(line) else {
            return;
        };
        saw_valid_record = true;
        let ts = obj.get("timestamp").and_then(parse_timestamp_secs);
        if first_ts.is_none() {
            first_ts = ts;
        }
        let kind = obj.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "session_meta" || kind == "turn_context" {
            if let Some(payload) = obj.get("payload") {
                if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                    let p = project_name_from_cwd(cwd, home_dir);
                    if !p.is_empty() {
                        current_project = p;
                    }
                }
                if kind == "turn_context" {
                    if let Some(m) = payload.get("model").and_then(Value::as_str) {
                        if !m.trim().is_empty() {
                            current_model = m.trim().to_owned();
                        }
                    }
                }
            }
            return;
        }
        if kind != "event_msg" {
            return;
        }
        let Some(payload) = obj.get("payload") else {
            return;
        };
        if payload.get("type").and_then(Value::as_str) != Some("token_count") {
            return;
        }
        let Some(info) = payload.get("info") else {
            return;
        };
        let ts_secs = ts.unwrap_or(fallback_mtime as i64);

        if let Some(total) = info.get("total_token_usage") {
            let raw_in = u64_at(total, &["input_tokens"]);
            let cache_r = u64_at(total, &["cached_input_tokens", "cache_read_input_tokens"]);
            let cache_w = u64_at(total, &["cache_write_input_tokens"]);
            let out = u64_at(total, &["output_tokens"]);
            let non_cache_in = raw_in.saturating_sub(cache_r);
            let tuple = (non_cache_in, out, cache_r, cache_w);
            if Some(tuple) == prev_total {
                return;
            }
            let (di, do_, dcr, dcw) = if let Some((pi, po, pcr, pcw)) = prev_total {
                if non_cache_in >= pi && out >= po && cache_r >= pcr && cache_w >= pcw {
                    (non_cache_in - pi, out - po, cache_r - pcr, cache_w - pcw)
                } else {
                    extract_codex_last(info).unwrap_or(tuple)
                }
            } else {
                tuple
            };
            prev_total = Some(tuple);
            builder.add_turn(ts_secs, &current_model, &current_project, di, do_, dcr, dcw);
        } else if let Some((di, do_, dcr, dcw)) = extract_codex_last(info) {
            builder.add_turn(ts_secs, &current_model, &current_project, di, do_, dcr, dcw);
        }
    });
    if !io_ok {
        return Err(());
    }
    let fallback = if saw_valid_record {
        first_ts.or(Some(fallback_mtime as i64))
    } else {
        None
    };
    Ok(builder.finish_single_session(fallback, &current_project))
}

#[cfg(test)]
pub(crate) fn parse_codex_reader<R: BufRead>(
    reader: R,
    fallback_mtime: u64,
    home_dir: Option<&Path>,
) -> Vec<HourModelBucket> {
    parse_codex_reader_checked(reader, fallback_mtime, home_dir).unwrap_or_default()
}

fn extract_codex_last(info: &Value) -> Option<(u64, u64, u64, u64)> {
    let last = info.get("last_token_usage")?;
    let raw_in = u64_at(last, &["input_tokens"]);
    let cache_r = u64_at(last, &["cached_input_tokens", "cache_read_input_tokens"]);
    let cache_w = u64_at(last, &["cache_write_input_tokens"]);
    let out = u64_at(last, &["output_tokens"]);
    Some((raw_in.saturating_sub(cache_r), out, cache_r, cache_w))
}

fn parse_codex_file(path: &Path, mtime: u64, home_dir: Option<&Path>) -> ParseResult {
    let file = File::open(path).map_err(|_| ())?;
    let is_zst = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("zst"));
    if is_zst {
        let decoder = ruzstd::StreamingDecoder::new(file).map_err(|_| ())?;
        parse_codex_reader_checked(
            BufReader::new(decoder.take(MAX_ZSTD_UNCOMPRESSED_BYTES)),
            mtime,
            home_dir,
        )
    } else {
        parse_codex_reader_checked(BufReader::new(file), mtime, home_dir)
    }
}

/* ==================== Claude Code (.jsonl) ==================== */

fn parse_claude_reader_checked<R: BufRead>(
    reader: R,
    fallback_mtime: u64,
    home_dir: Option<&Path>,
) -> ParseResult {
    let mut builder = BucketBuilder::default();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut current_project = String::new();
    let mut first_ts: Option<i64> = None;
    let mut saw_valid_record = false;

    let io_ok = read_lines_bounded(reader, |line| {
        if !line.contains("\"usage\"") && !line.contains("\"cwd\"") {
            return;
        }
        let Ok(obj) = serde_json::from_str::<Value>(line) else {
            return;
        };
        saw_valid_record = true;
        if let Some(cwd) = obj.get("cwd").and_then(Value::as_str) {
            let p = project_name_from_cwd(cwd, home_dir);
            if !p.is_empty() {
                current_project = p;
            }
        }
        let ts = obj.get("timestamp").and_then(parse_timestamp_secs);
        if first_ts.is_none() {
            first_ts = ts;
        }
        let msg = obj.get("message").unwrap_or(&obj);
        if let Some(role) = msg.get("role").and_then(Value::as_str) {
            if role != "assistant" {
                return;
            }
        }
        let Some(usage) = msg.get("usage").or_else(|| obj.get("usage")) else {
            return;
        };
        let msg_id = msg
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| obj.get("requestId").and_then(Value::as_str));
        if let Some(id) = msg_id {
            if !id.is_empty() && !seen_ids.insert(id.to_owned()) {
                return;
            }
        }
        let model = msg
            .get("model")
            .and_then(Value::as_str)
            .or_else(|| obj.get("model").and_then(Value::as_str))
            .unwrap_or("claude");
        let input = u64_at(usage, &["input_tokens"]);
        let output = u64_at(usage, &["output_tokens"]);
        let cache_r = u64_at(usage, &["cache_read_input_tokens"]);
        let cache_w = u64_at(usage, &["cache_creation_input_tokens"]);
        let ts_secs = ts.unwrap_or(fallback_mtime as i64);
        builder.add_turn(
            ts_secs,
            model,
            &current_project,
            input,
            output,
            cache_r,
            cache_w,
        );
    });
    if !io_ok {
        return Err(());
    }
    let fallback = if saw_valid_record {
        first_ts.or(Some(fallback_mtime as i64))
    } else {
        None
    };
    Ok(builder.finish_single_session(fallback, &current_project))
}

#[cfg(test)]
pub(crate) fn parse_claude_reader<R: BufRead>(
    reader: R,
    fallback_mtime: u64,
    home_dir: Option<&Path>,
) -> Vec<HourModelBucket> {
    parse_claude_reader_checked(reader, fallback_mtime, home_dir).unwrap_or_default()
}

/* ==================== Gemini CLI (.json & .jsonl) ==================== */

pub(crate) fn parse_gemini_json_bytes(
    bytes: &[u8],
    fallback_mtime: u64,
    home_dir: Option<&Path>,
) -> Vec<HourModelBucket> {
    let Ok(root) = serde_json::from_slice::<Value>(bytes) else {
        return Vec::new();
    };
    let mut builder = BucketBuilder::default();
    let project = root
        .get("cwd")
        .or_else(|| root.get("projectPath"))
        .or_else(|| root.get("workspace"))
        .and_then(Value::as_str)
        .map(|c| project_name_from_cwd(c, home_dir))
        .unwrap_or_default();
    let session_ts = root
        .get("startTime")
        .or_else(|| root.get("lastUpdated"))
        .or_else(|| root.get("timestamp"))
        .and_then(parse_timestamp_secs);

    if let Some(messages) = root.get("messages").and_then(Value::as_array) {
        let mut current_model = String::from("gemini");
        for msg in messages {
            if let Some(m) = msg.get("model").and_then(Value::as_str) {
                if !m.trim().is_empty() {
                    current_model = m.trim().to_owned();
                }
            }
            let Some(usage) = msg
                .get("tokens")
                .or_else(|| msg.get("usage"))
                .or_else(|| msg.get("usageMetadata"))
            else {
                continue;
            };
            let ts = msg
                .get("timestamp")
                .and_then(parse_timestamp_secs)
                .or(session_ts)
                .unwrap_or(fallback_mtime as i64);
            let (input, output, cache_r, cache_w) = extract_usage_tuple(usage);
            builder.add_turn(ts, &current_model, &project, input, output, cache_r, cache_w);
        }
    }
    builder.finish_single_session(session_ts.or(Some(fallback_mtime as i64)), &project)
}

fn parse_gemini_file(path: &Path, mtime: u64, home_dir: Option<&Path>) -> ParseResult {
    if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"))
    {
        let meta = fs::metadata(path).map_err(|_| ())?;
        if meta.len() > MAX_JSON_FILE_BYTES {
            return Ok(Vec::new());
        }
        let bytes = fs::read(path).map_err(|_| ())?;
        Ok(parse_gemini_json_bytes(&bytes, mtime, home_dir))
    } else {
        let f = File::open(path).map_err(|_| ())?;
        parse_generic_jsonl_reader_checked(BufReader::new(f), "gemini", mtime, home_dir)
    }
}

/* ==================== Generic JSONL (Kimi / Pi / Copilot / Qwen / MiniMax / Qoder / OpenClaw) ==================== */

fn parse_generic_jsonl_reader_checked<R: BufRead>(
    reader: R,
    default_model: &str,
    fallback_mtime: u64,
    home_dir: Option<&Path>,
) -> ParseResult {
    let mut builder = BucketBuilder::default();
    let mut current_model = default_model.to_owned();
    let mut current_project = String::new();
    let mut first_ts: Option<i64> = None;
    let mut saw_valid_json = false;

    let io_ok = read_lines_bounded(reader, |line| {
        if !line.contains("usage")
            && !line.contains("Usage")
            && !line.contains("token")
            && !line.contains("\"model\"")
            && !line.contains("\"cwd\"")
        {
            return;
        }
        let Ok(obj) = serde_json::from_str::<Value>(line) else {
            return;
        };
        saw_valid_json = true;
        let ts = obj
            .get("timestamp")
            .or_else(|| obj.get("created_at"))
            .or_else(|| obj.get("createdAt"))
            .or_else(|| obj.get("time"))
            .and_then(parse_timestamp_secs);
        if first_ts.is_none() {
            first_ts = ts;
        }

        let found_cwd = obj
            .get("cwd")
            .and_then(Value::as_str)
            .or_else(|| obj.get("workingDirectory").and_then(Value::as_str))
            .or_else(|| obj.get("workspace").and_then(Value::as_str))
            .or_else(|| obj.get("payload").and_then(|p| p.get("cwd")).and_then(Value::as_str))
            .or_else(|| obj.get("data").and_then(|d| d.get("cwd")).and_then(Value::as_str));
        if let Some(c) = found_cwd {
            let p = project_name_from_cwd(c, home_dir);
            if !p.is_empty() {
                current_project = p;
            }
        }

        let found_model = obj
            .get("model")
            .and_then(Value::as_str)
            .or_else(|| obj.get("modelId").and_then(Value::as_str))
            .or_else(|| obj.get("modelID").and_then(Value::as_str))
            .or_else(|| obj.get("message").and_then(|m| m.get("model")).and_then(Value::as_str))
            .or_else(|| obj.get("data").and_then(|d| d.get("model")).and_then(Value::as_str))
            .or_else(|| obj.get("payload").and_then(|p| p.get("model")).and_then(Value::as_str));
        if let Some(m) = found_model {
            if !m.trim().is_empty() {
                current_model = m.trim().to_owned();
            }
        }

        let usage = obj
            .get("usage")
            .or_else(|| obj.get("tokens"))
            .or_else(|| obj.get("token_usage"))
            .or_else(|| obj.get("tokenUsage"))
            .or_else(|| obj.get("usageMetadata"))
            .or_else(|| obj.get("message").and_then(|m| m.get("usage")))
            .or_else(|| obj.get("data").and_then(|d| d.get("usage")))
            .or_else(|| obj.get("payload").and_then(|p| p.get("usage")))
            .or_else(|| obj.get("payload").and_then(|p| p.get("token_usage")));

        let Some(u) = usage else {
            return;
        };

        let (input, output, cache_r, cache_w) = extract_usage_tuple(u);
        let ts_secs = ts.unwrap_or(fallback_mtime as i64);
        builder.add_turn(
            ts_secs,
            &current_model,
            &current_project,
            input,
            output,
            cache_r,
            cache_w,
        );
    });
    if !io_ok {
        return Err(());
    }
    // Only emit a zero-token fallback session when valid session JSON was actually parsed.
    let fallback = if saw_valid_json {
        first_ts.or(Some(fallback_mtime as i64))
    } else {
        None
    };
    Ok(builder.finish_single_session(fallback, &current_project))
}

fn is_sqlite_failure(err: &rusqlite::Error) -> bool {
    matches!(err, rusqlite::Error::SqliteFailure(_, _))
}

/* ==================== OpenCode (SQLite read-only) ==================== */

pub(crate) fn parse_opencode_sqlite(path: &Path, home_dir: Option<&Path>) -> ParseResult {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags).map_err(|_| ())?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));
    let _ = conn.execute_batch("PRAGMA query_only = ON;");

    // Read session -> workspace leaf mapping from both legacy `session` and newer `session_v2`
    // (strictly sanitized, never full paths; `session_v2` wins when both exist for the same id).
    let mut session_projects: HashMap<String, String> = HashMap::new();
    for table in ["session", "session_v2"] {
        let sql = format!("SELECT id, directory FROM {table} WHERE id IS NOT NULL");
        if let Ok(mut s_stmt) = conn.prepare(&sql) {
            let s_rows = s_stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    ))
                })
                .map_err(|_| ())?;
            for row in s_rows {
                let (sid, dir) = match row {
                    Ok(v) => v,
                    Err(ref e) if is_sqlite_failure(e) => return Err(()),
                    Err(_) => continue,
                };
                let p = project_name_from_cwd(&dir, home_dir);
                if !p.is_empty() {
                    session_projects.insert(sid, p);
                }
            }
        }
    }

    let mut map: HashMap<(i64, String, String), HourModelBucket> = HashMap::new();
    let mut seen_sessions: HashSet<String> = HashSet::new();
    let mut seen_messages: HashSet<String> = HashSet::new();
    let mut queried_any_table = false;

    let mut ingest_row =
        |msg_id: String, msg_type: Option<&str>, session_id: String, time_created: i64, data: String| {
            if !msg_id.is_empty() && !seen_messages.insert(msg_id) {
                return;
            }
            let Some(ts_secs) = normalize_epoch(time_created) else {
                return;
            };
            let Ok(obj) = serde_json::from_str::<Value>(&data) else {
                return;
            };
            let is_assistant = msg_type
                .map(|t| t.eq_ignore_ascii_case("assistant"))
                .unwrap_or(false)
                || obj.get("role").and_then(Value::as_str) == Some("assistant");
            if !is_assistant {
                return;
            }
            let Some(t) = obj.get("tokens") else {
                return;
            };
            let mut input = u64_at(t, &["input"]);
            let output = u64_at(t, &["output"]).saturating_add(u64_at(t, &["reasoning"]));
            let cache = t.get("cache");
            let cache_r = cache.map(|c| u64_at(c, &["read"])).unwrap_or(0);
            let cache_w = cache.map(|c| u64_at(c, &["write"])).unwrap_or(0);
            let total = u64_at(t, &["total"]);
            if total > 0
                && input
                    .saturating_add(output)
                    .saturating_add(cache_r)
                    .saturating_add(cache_w)
                    > total
                && input >= cache_r
            {
                input -= cache_r;
            }
            if input == 0 && output == 0 && cache_r == 0 && cache_w == 0 {
                return;
            }
            let model = obj
                .get("modelID")
                .and_then(Value::as_str)
                .or_else(|| obj.get("model").and_then(Value::as_str))
                .or_else(|| {
                    obj.get("model")
                        .and_then(Value::as_object)
                        .and_then(|m| {
                            m.get("id")
                                .or_else(|| m.get("modelID"))
                                .and_then(Value::as_str)
                        })
                })
                .unwrap_or("opencode");
            let model_clean = clean_model_name(model);
            let project = session_projects
                .get(&session_id)
                .cloned()
                .unwrap_or_default();
            let hour_utc = ts_secs.div_euclid(3_600);
            let entry = map
                .entry((hour_utc, model_clean.clone(), project.clone()))
                .or_insert_with(|| HourModelBucket {
                    hour_utc,
                    model: model_clean,
                    project,
                    ..Default::default()
                });
            entry.input = entry.input.saturating_add(input);
            entry.output = entry.output.saturating_add(output);
            entry.cache_read = entry.cache_read.saturating_add(cache_r);
            entry.cache_write = entry.cache_write.saturating_add(cache_w);
            entry.turns = entry.turns.saturating_add(1);
            if !session_id.is_empty() && seen_sessions.insert(session_id) {
                entry.sessions = entry.sessions.saturating_add(1);
            }
        };

    // Newer schema (`session_message`): read first so newer records win on duplicate message ids.
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, type, session_id, time_created, data FROM session_message WHERE session_id IS NOT NULL AND time_created IS NOT NULL AND data IS NOT NULL AND data LIKE '%\"tokens\"%' ORDER BY time_created ASC",
    ) {
        queried_any_table = true;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|_| ())?;
        for row in rows {
            let (msg_id, msg_type, session_id, time_created, data) = match row {
                Ok(v) => v,
                Err(ref e) if is_sqlite_failure(e) => return Err(()),
                Err(_) => continue,
            };
            ingest_row(msg_id, msg_type.as_deref(), session_id, time_created, data);
        }
    }

    // Legacy schema (`message`): fill any older records absent from `session_message`.
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, session_id, time_created, data FROM message WHERE session_id IS NOT NULL AND time_created IS NOT NULL AND data IS NOT NULL AND data LIKE '%\"tokens\"%' ORDER BY time_created ASC",
    ) {
        queried_any_table = true;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|_| ())?;
        for row in rows {
            let (msg_id, session_id, time_created, data) = match row {
                Ok(v) => v,
                Err(ref e) if is_sqlite_failure(e) => return Err(()),
                Err(_) => continue,
            };
            ingest_row(msg_id, None, session_id, time_created, data);
        }
    }

    if !queried_any_table {
        return Err(());
    }

    Ok(map.into_values().collect())
}

/* ==================== Hermes Agent (SQLite read-only with dynamic column discovery) ==================== */

pub(crate) fn parse_hermes_sqlite(path: &Path, home_dir: Option<&Path>) -> ParseResult {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags).map_err(|_| ())?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));
    let _ = conn.execute_batch("PRAGMA query_only = ON;");

    let mut cols: HashSet<String> = HashSet::new();
    let mut info = conn.prepare("PRAGMA table_info(sessions)").map_err(|_| ())?;
    let col_rows = info
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|_| ())?;
    for row in col_rows {
        cols.insert(row.map_err(|_| ())?.to_ascii_lowercase());
    }
    if cols.is_empty() {
        return Ok(Vec::new());
    }

    let pick = |candidates: &[&str], fallback: &str| -> String {
        for &c in candidates {
            if cols.contains(c) {
                return format!("COALESCE({c}, {fallback})");
            }
        }
        fallback.to_owned()
    };

    let sql = format!(
        "SELECT {ts}, {model}, {cwd}, {inp}, {out}, {cr}, {cw} FROM sessions",
        ts = pick(&["updated_at", "started_at", "created_at", "timestamp"], "0"),
        model = pick(&["model", "model_name"], "'hermes'"),
        cwd = pick(&["cwd", "working_dir", "directory"], "''"),
        inp = pick(&["input_tokens", "prompt_tokens"], "0"),
        out = pick(&["output_tokens", "completion_tokens"], "0"),
        cr = pick(&["cache_read_tokens", "cached_tokens", "cache_read_input_tokens"], "0"),
        cw = pick(&["cache_write_tokens", "cache_creation_input_tokens"], "0"),
    );

    let mut stmt = conn.prepare(&sql).map_err(|_| ())?;

    let mut map: HashMap<(i64, String, String), HourModelBucket> = HashMap::new();
    let rows = stmt
        .query_map([], |row| {
            let ts_val: rusqlite::types::Value = row.get(0)?;
            let model: String = row.get::<_, String>(1).unwrap_or_else(|_| "hermes".into());
            let cwd: String = row.get::<_, String>(2).unwrap_or_default();
            let inp: i64 = row.get::<_, i64>(3).unwrap_or(0);
            let out: i64 = row.get::<_, i64>(4).unwrap_or(0);
            let cr: i64 = row.get::<_, i64>(5).unwrap_or(0);
            let cw: i64 = row.get::<_, i64>(6).unwrap_or(0);
            Ok((ts_val, model, cwd, inp, out, cr, cw))
        })
        .map_err(|_| ())?;

    for row in rows {
        let (ts_val, model, cwd, inp, out, cr, cw) = match row {
            Ok(v) => v,
            Err(ref e) if is_sqlite_failure(e) => return Err(()),
            Err(_) => continue,
        };
        let ts_secs = match ts_val {
            rusqlite::types::Value::Integer(n) => normalize_epoch(n),
            rusqlite::types::Value::Real(f) => normalize_epoch(f as i64),
            rusqlite::types::Value::Text(s) => parse_iso8601_secs(&s),
            _ => None,
        };
        let Some(ts) = ts_secs else {
            continue;
        };
        let input = inp.max(0) as u64;
        let output = out.max(0) as u64;
        let cache_r = cr.max(0) as u64;
        let cache_w = cw.max(0) as u64;
        let hour_utc = ts.div_euclid(3_600);
        let model_clean = clean_model_name(&model);
        let project = project_name_from_cwd(&cwd, home_dir);
        let entry = map
            .entry((hour_utc, model_clean.clone(), project.clone()))
            .or_insert_with(|| HourModelBucket {
                hour_utc,
                model: model_clean,
                project,
                ..Default::default()
            });
        entry.input = entry.input.saturating_add(input);
        entry.output = entry.output.saturating_add(output);
        entry.cache_read = entry.cache_read.saturating_add(cache_r);
        entry.cache_write = entry.cache_write.saturating_add(cache_w);
        entry.turns = entry.turns.saturating_add(1);
        entry.sessions = entry.sessions.saturating_add(1);
    }

    Ok(map.into_values().collect())
}

/* ==================== Antigravity (SQLite + Protobuf exact usage) ==================== */

fn pb_read_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    while *pos < buf.len() && shift < 64 {
        let b = buf[*pos];
        *pos += 1;
        if shift == 63 && b > 1 {
            return None;
        }
        val |= u64::from(b & 0x7f) << shift;
        if (b & 0x80) == 0 {
            return Some(val);
        }
        shift += 7;
    }
    None
}

fn pb_next_field<'a>(buf: &'a [u8], pos: &mut usize) -> Option<(u32, u8, u64, &'a [u8])> {
    if *pos >= buf.len() {
        return None;
    }
    let tag = pb_read_varint(buf, pos)?;
    let field = (tag >> 3) as u32;
    let wire = (tag & 7) as u8;
    if field == 0 {
        return None;
    }
    match wire {
        0 => {
            let v = pb_read_varint(buf, pos)?;
            Some((field, wire, v, &[]))
        }
        1 => {
            let end = pos.checked_add(8)?;
            if end > buf.len() {
                return None;
            }
            let slice = &buf[*pos..end];
            *pos = end;
            Some((field, wire, 0, slice))
        }
        2 => {
            let len = usize::try_from(pb_read_varint(buf, pos)?).ok()?;
            let end = pos.checked_add(len)?;
            if end > buf.len() {
                return None;
            }
            let slice = &buf[*pos..end];
            *pos = end;
            Some((field, wire, 0, slice))
        }
        5 => {
            let end = pos.checked_add(4)?;
            if end > buf.len() {
                return None;
            }
            let slice = &buf[*pos..end];
            *pos = end;
            Some((field, wire, 0, slice))
        }
        _ => None,
    }
}

fn percent_decode_simple(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = |c: u8| -> Option<u8> {
                match c {
                    b'0'..=b'9' => Some(c - b'0'),
                    b'a'..=b'f' => Some(c - b'a' + 10),
                    b'A'..=b'F' => Some(c - b'A' + 10),
                    _ => None,
                }
            };
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn project_from_file_uri(raw: &str, home_dir: Option<&Path>) -> String {
    let decoded = percent_decode_simple(raw.trim());
    let stripped = decoded
        .strip_prefix("file:///")
        .or_else(|| decoded.strip_prefix("file://"))
        .unwrap_or(&decoded);
    // Keep leading `/` on POSIX paths (`file:///Users/...` -> `/Users/...`), strip on Windows (`d:/...`)
    let path_str = if stripped.as_bytes().get(1) == Some(&b':') {
        stripped.to_owned()
    } else if decoded.starts_with("file:///") {
        format!("/{stripped}")
    } else {
        stripped.to_owned()
    };
    project_name_from_cwd(&path_str, home_dir)
}

fn extract_pb_timestamp(buf: &[u8]) -> Option<i64> {
    let mut pos = 0;
    while let Some((_f, wire, _v, bytes)) = pb_next_field(buf, &mut pos) {
        if wire == 2 && bytes.len() <= 24 {
            let mut sub = 0;
            while let Some((sf, sw, sv, _)) = pb_next_field(bytes, &mut sub) {
                if sf == 1 && sw == 0 {
                    if let Some(secs) = normalize_epoch(sv as i64) {
                        return Some(secs);
                    }
                }
            }
        }
    }
    None
}

fn parse_agy_usage_msg(buf: &[u8]) -> (u64, u64, u64, u64) {
    let mut input = 0u64;
    let mut output = 0u64;
    let mut cache_write = 0u64;
    let mut cache_read = 0u64;
    let mut pos = 0;
    while let Some((f, wire, v, _)) = pb_next_field(buf, &mut pos) {
        if wire != 0 {
            continue;
        }
        match f {
            2 => input = v,
            3 => output = v,
            4 => cache_write = v,
            5 => cache_read = v,
            _ => {}
        }
    }
    (input, output, cache_read, cache_write)
}

fn parse_agy_trajectory_meta(buf: &[u8], home_dir: Option<&Path>) -> (String, Option<i64>) {
    let mut project = String::new();
    let mut created_ts = None;
    let mut pos = 0;
    while let Some((f, wire, _v, bytes)) = pb_next_field(buf, &mut pos) {
        if wire != 2 {
            continue;
        }
        match f {
            1 if project.is_empty() => {
                let mut sub = 0;
                while let Some((sf, sw, _, sb)) = pb_next_field(bytes, &mut sub) {
                    if sf == 1 && sw == 2 {
                        if let Ok(s) = std::str::from_utf8(sb) {
                            project = project_from_file_uri(s, home_dir);
                            if !project.is_empty() {
                                break;
                            }
                        }
                    }
                }
            }
            7 if project.is_empty() => {
                if let Ok(s) = std::str::from_utf8(bytes) {
                    project = project_from_file_uri(s, home_dir);
                }
            }
            2 if created_ts.is_none() => {
                let mut sub = 0;
                while let Some((sf, sw, sv, _)) = pb_next_field(bytes, &mut sub) {
                    if sf == 1 && sw == 0 {
                        created_ts = normalize_epoch(sv as i64);
                    }
                }
            }
            _ => {}
        }
    }
    (project, created_ts)
}

struct AgyGenEntry {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    model: String,
    step_idx: Option<i64>,
}

fn parse_agy_gen_blob(buf: &[u8]) -> Option<AgyGenEntry> {
    let mut pos = 0;
    while let Some((f, wire, _v, f1_bytes)) = pb_next_field(buf, &mut pos) {
        if f != 1 || wire != 2 {
            continue;
        }
        let mut usage = (0u64, 0u64, 0u64, 0u64);
        let mut fallback_usage = (0u64, 0u64, 0u64, 0u64);
        let mut model = String::new();
        let mut display_model = String::new();
        let mut step_idx: Option<i64> = None;

        let mut p1 = 0;
        while let Some((sf, sw, _sv, sb)) = pb_next_field(f1_bytes, &mut p1) {
            if sw != 2 {
                continue;
            }
            match sf {
                4 => usage = parse_agy_usage_msg(sb),
                17 => {
                    let mut p17 = 0;
                    while let Some((k, kw, _, kb)) = pb_next_field(sb, &mut p17) {
                        if k == 2 && kw == 2 {
                            fallback_usage = parse_agy_usage_msg(kb);
                        }
                    }
                }
                19 => {
                    if let Ok(s) = std::str::from_utf8(sb) {
                        if !s.trim().is_empty() {
                            model = clean_model_name(s);
                        }
                    }
                }
                21 => {
                    if let Ok(s) = std::str::from_utf8(sb) {
                        if !s.trim().is_empty() {
                            display_model = clean_model_name(s);
                        }
                    }
                }
                20 => {
                    let mut p20 = 0;
                    let mut k_str = "";
                    let mut v_str = "";
                    while let Some((mf, mw, _, mb)) = pb_next_field(sb, &mut p20) {
                        if mw == 2 {
                            if let Ok(s) = std::str::from_utf8(mb) {
                                if mf == 1 {
                                    k_str = s;
                                } else if mf == 2 {
                                    v_str = s;
                                }
                            }
                        }
                    }
                    if k_str == "last_step_index" {
                        step_idx = v_str.trim().parse::<i64>().ok();
                    }
                }
                _ => {}
            }
        }

        let has_primary = usage.0 > 0 || usage.1 > 0 || usage.2 > 0 || usage.3 > 0;
        let (input, output, cache_read, cache_write) =
            if has_primary { usage } else { fallback_usage };
        if input == 0 && output == 0 && cache_read == 0 && cache_write == 0 {
            return None;
        }
        let final_model = if !model.is_empty() {
            model
        } else if !display_model.is_empty() {
            display_model
        } else {
            "antigravity".into()
        };
        return Some(AgyGenEntry {
            input,
            output,
            cache_read,
            cache_write,
            model: final_model,
            step_idx,
        });
    }
    None
}

pub(crate) fn parse_agy_sqlite(
    path: &Path,
    mtime: u64,
    home_dir: Option<&Path>,
) -> ParseResult {
    let fallback_activity = |project: &str| -> Vec<HourModelBucket> {
        let Some(ts_secs) = normalize_epoch(mtime as i64) else {
            return Vec::new();
        };
        vec![HourModelBucket {
            hour_utc: ts_secs.div_euclid(3_600),
            model: String::new(),
            project: project.to_owned(),
            sessions: 1,
            ..Default::default()
        }]
    };

    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| ())?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(400));
    let _ = conn.execute_batch("PRAGMA query_only = ON;");

    let mut project = String::new();
    let mut created_ts = None;
    if let Ok(mut stmt) = conn.prepare(
        "SELECT data FROM trajectory_metadata_blob WHERE data IS NOT NULL AND length(data) <= ?1 LIMIT 1",
    ) {
        match stmt.query_row([MAX_AGY_TRAJ_META_BYTES], |r| r.get::<_, Vec<u8>>(0)) {
            Ok(blob) => {
                let (p, ts) = parse_agy_trajectory_meta(&blob, home_dir);
                project = p;
                created_ts = ts;
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => {}
            Err(ref e) if is_sqlite_failure(e) => return Err(()),
            Err(_) => {}
        }
    }

    // Collect step timestamps in one pass to avoid per-generation SQL queries
    let mut step_ts: HashMap<i64, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT idx, metadata FROM steps WHERE idx IS NOT NULL AND metadata IS NOT NULL AND length(metadata) <= ?1",
    ) {
        let rows = stmt
            .query_map([MAX_AGY_STEP_META_BYTES], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?))
            })
            .map_err(|_| ())?;
        for row in rows {
            let (idx, blob) = match row {
                Ok(v) => v,
                Err(ref e) if is_sqlite_failure(e) => return Err(()),
                Err(_) => continue,
            };
            if let Some(ts) = extract_pb_timestamp(&blob) {
                step_ts.insert(idx, ts);
            }
        }
    }

    let mut stmt = match conn.prepare(
        "SELECT data FROM gen_metadata WHERE data IS NOT NULL AND length(data) <= ?1 ORDER BY idx",
    ) {
        Ok(s) => s,
        Err(rusqlite::Error::SqliteFailure(err, _))
            if err.code == rusqlite::ErrorCode::DatabaseBusy
                || err.code == rusqlite::ErrorCode::DatabaseLocked =>
        {
            return Err(());
        }
        Err(_) => return Ok(fallback_activity(&project)),
    };
    let rows = stmt
        .query_map([MAX_AGY_GEN_BLOB_BYTES], |r| r.get::<_, Vec<u8>>(0))
        .map_err(|_| ())?;

    let mut map: HashMap<(i64, String, String), HourModelBucket> = HashMap::new();
    let mut first_key: Option<(i64, String, String)> = None;
    let mut last_ts = created_ts.or_else(|| normalize_epoch(mtime as i64));

    for row in rows {
        let blob = match row {
            Ok(v) => v,
            Err(ref e) if is_sqlite_failure(e) => return Err(()),
            Err(_) => continue,
        };
        let Some(entry) = parse_agy_gen_blob(&blob) else {
            continue;
        };
        let ts = entry
            .step_idx
            .and_then(|idx| step_ts.get(&idx).copied())
            .or(last_ts)
            .or_else(|| normalize_epoch(mtime as i64));
        let Some(ts_secs) = ts else {
            continue;
        };
        last_ts = Some(ts_secs);
        let hour_utc = ts_secs.div_euclid(3_600);
        let key = (hour_utc, entry.model.clone(), project.clone());
        if first_key.is_none() {
            first_key = Some(key.clone());
        }
        let bucket = map.entry(key).or_insert_with(|| HourModelBucket {
            hour_utc,
            model: entry.model,
            project: project.clone(),
            ..Default::default()
        });
        bucket.input = bucket.input.saturating_add(entry.input);
        bucket.output = bucket.output.saturating_add(entry.output);
        bucket.cache_read = bucket.cache_read.saturating_add(entry.cache_read);
        bucket.cache_write = bucket.cache_write.saturating_add(entry.cache_write);
        bucket.turns = bucket.turns.saturating_add(1);
    }

    if let Some(fk) = first_key {
        if let Some(b) = map.get_mut(&fk) {
            b.sessions = b.sessions.saturating_add(1);
        }
        Ok(map.into_values().collect())
    } else {
        Ok(fallback_activity(&project))
    }
}

/* ==================== Source discovery (all 13 CLIs) ==================== */

struct SourceItem {
    tool: &'static str,
    path: PathBuf,
    kind: SourceKind,
}

#[derive(Clone, Copy)]
enum SourceKind {
    Codex,
    Claude,
    OpenCodeDb,
    GeminiFile,
    HermesDb,
    GenericJsonl(&'static str),
    AgyDb,
}

fn discover_sources(home: &Path) -> Vec<SourceItem> {
    let mut items = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    let mut push_unique = |tool: &'static str, path: PathBuf, kind: SourceKind| {
        let key = path.canonicalize().unwrap_or_else(|_| path.clone());
        if seen_paths.insert(key) {
            items.push(SourceItem { tool, path, kind });
        }
    };

    let is_jsonl = |p: &Path| {
        p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("jsonl"))
    };

    // 1. Codex
    let codex_home = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".codex"));
    let mut codex_files = Vec::new();
    let is_codex = |p: &Path| {
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        name.ends_with(".jsonl") || name.ends_with(".jsonl.zst")
    };
    collect_files(&codex_home.join("sessions"), &is_codex, &mut codex_files, MAX_SCAN_CANDIDATES);
    collect_files(
        &codex_home.join("archived_sessions"),
        &is_codex,
        &mut codex_files,
        MAX_SCAN_CANDIDATES,
    );
    for f in cap_newest(codex_files, MAX_FILES_PER_TOOL) {
        push_unique("codex", f, SourceKind::Codex);
    }

    // 2. Claude Code
    let claude_home = env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".claude"));
    let mut claude_files = Vec::new();
    collect_files(&claude_home.join("projects"), &is_jsonl, &mut claude_files, MAX_SCAN_CANDIDATES);
    for f in cap_newest(claude_files, MAX_FILES_PER_TOOL) {
        push_unique("claude", f, SourceKind::Claude);
    }

    // 3. OpenCode SQLite
    let mut oc_candidates = Vec::new();
    if let Some(raw) = env::var_os("OPENCODE_DB") {
        let p = PathBuf::from(raw);
        if p.is_absolute() {
            oc_candidates.push(p);
        }
    }
    oc_candidates.push(home.join(".local/share/opencode/opencode.db"));
    #[cfg(windows)]
    if let Some(appdata) = env::var_os("APPDATA") {
        oc_candidates.push(PathBuf::from(appdata).join("opencode/opencode.db"));
    }
    #[cfg(target_os = "macos")]
    oc_candidates.push(home.join("Library/Application Support/opencode/opencode.db"));
    for db in oc_candidates {
        if db.is_file() {
            push_unique("opencode", db, SourceKind::OpenCodeDb);
        }
    }

    // 4. Kimi Code
    let kimi_home = env::var_os("KIMI_CODE_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".kimi-code"));
    let mut kimi_files = Vec::new();
    collect_files(&kimi_home.join("sessions"), &is_jsonl, &mut kimi_files, MAX_SCAN_CANDIDATES);
    for f in cap_newest(kimi_files, MAX_FILES_PER_TOOL) {
        push_unique("kimi", f, SourceKind::GenericJsonl("kimi"));
    }

    // 5. Pi Coding Agent
    let pi_home = env::var_os("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".pi/agent"));
    let mut pi_files = Vec::new();
    collect_files(&pi_home.join("sessions"), &is_jsonl, &mut pi_files, MAX_SCAN_CANDIDATES);
    for f in cap_newest(pi_files, MAX_FILES_PER_TOOL) {
        push_unique("pi", f, SourceKind::GenericJsonl("pi"));
    }

    // 6. GitHub Copilot CLI
    let copilot_home = env::var_os("COPILOT_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".copilot"));
    let mut copilot_files = Vec::new();
    collect_files(
        &copilot_home.join("session-state"),
        &is_jsonl,
        &mut copilot_files,
        MAX_SCAN_CANDIDATES,
    );
    for f in cap_newest(copilot_files, MAX_FILES_PER_TOOL) {
        push_unique("copilot", f, SourceKind::GenericJsonl("copilot"));
    }

    // 7. Gemini CLI (~/.gemini/tmp/<hash>/chats/*.json|*.jsonl)
    let gemini_tmp = home.join(".gemini/tmp");
    let mut gemini_files = Vec::new();
    let is_gemini_chat = |p: &Path| {
        let in_chats = p
            .parent()
            .and_then(|d| d.file_name())
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("chats"));
        if !in_chats {
            return false;
        }
        p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("json") || e.eq_ignore_ascii_case("jsonl"))
    };
    collect_files(&gemini_tmp, &is_gemini_chat, &mut gemini_files, MAX_SCAN_CANDIDATES);
    for f in cap_newest(gemini_files, MAX_FILES_PER_TOOL) {
        push_unique("gemini", f, SourceKind::GeminiFile);
    }

    // 8. Qwen Code
    let qwen_home = home.join(".qwen");
    let mut qwen_files = Vec::new();
    collect_files(&qwen_home.join("projects"), &is_jsonl, &mut qwen_files, MAX_SCAN_CANDIDATES);
    collect_files(&qwen_home.join("sessions"), &is_jsonl, &mut qwen_files, MAX_SCAN_CANDIDATES);
    for f in cap_newest(qwen_files, MAX_FILES_PER_TOOL) {
        push_unique("qwen", f, SourceKind::GenericJsonl("qwen"));
    }

    // 9. MiniMax Code
    let minimax_home = env::var_os("MINIMAX_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".minimax"));
    let mut minimax_files = Vec::new();
    collect_files(
        &minimax_home.join("v2/sessions"),
        &is_jsonl,
        &mut minimax_files,
        MAX_SCAN_CANDIDATES,
    );
    collect_files(
        &minimax_home.join("sessions"),
        &is_jsonl,
        &mut minimax_files,
        MAX_SCAN_CANDIDATES,
    );
    collect_files(
        &home.join(".minimax-code/sessions"),
        &is_jsonl,
        &mut minimax_files,
        MAX_SCAN_CANDIDATES,
    );
    for f in cap_newest(minimax_files, MAX_FILES_PER_TOOL) {
        push_unique("minimax", f, SourceKind::GenericJsonl("minimax"));
    }

    // 10. Qoder CLI
    let mut qoder_roots = vec![home.join(".qoder"), home.join(".qoder-cn")];
    for var in ["QODER_CLI_HOME", "QODER_CONFIG_DIR"] {
        if let Some(raw) = env::var_os(var) {
            let p = PathBuf::from(raw);
            if p.is_absolute() {
                qoder_roots.push(p);
            }
        }
    }
    let mut qoder_files = Vec::new();
    for root in qoder_roots {
        collect_files(&root.join("projects"), &is_jsonl, &mut qoder_files, MAX_SCAN_CANDIDATES);
        collect_files(
            &root.join("logs/sessions"),
            &is_jsonl,
            &mut qoder_files,
            MAX_SCAN_CANDIDATES,
        );
    }
    for f in cap_newest(qoder_files, MAX_FILES_PER_TOOL) {
        push_unique("qoder", f, SourceKind::GenericJsonl("qoder"));
    }

    // 11. OpenClaw
    let openclaw_home = env::var_os("OPENCLAW_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".openclaw"));
    let mut openclaw_files = Vec::new();
    collect_files(
        &openclaw_home.join("agents"),
        &is_jsonl,
        &mut openclaw_files,
        MAX_SCAN_CANDIDATES,
    );
    collect_files(
        &openclaw_home.join("sessions"),
        &is_jsonl,
        &mut openclaw_files,
        MAX_SCAN_CANDIDATES,
    );
    for f in cap_newest(openclaw_files, MAX_FILES_PER_TOOL) {
        push_unique("openclaw", f, SourceKind::GenericJsonl("openclaw"));
    }

    // 12. Hermes Agent SQLite (state.db)
    let mut hermes_dbs = Vec::new();
    if let Some(raw) = env::var_os("HERMES_HOME") {
        let p = PathBuf::from(raw);
        if p.is_absolute() {
            hermes_dbs.push(p.join("state.db"));
        }
    }
    hermes_dbs.push(home.join(".hermes/state.db"));
    #[cfg(windows)]
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        hermes_dbs.push(PathBuf::from(local).join("hermes/state.db"));
    }
    let hermes_profiles = home.join(".hermes/profiles");
    if let Ok(entries) = fs::read_dir(&hermes_profiles) {
        for e in entries.flatten() {
            let db = e.path().join("state.db");
            if db.is_file() {
                hermes_dbs.push(db);
            }
        }
    }
    for db in hermes_dbs {
        if db.is_file() {
            push_unique("hermes", db, SourceKind::HermesDb);
        }
    }

    // 13. Antigravity SQLite conversations (desktop, CLI, and T3 Code ACP instances)
    let is_db = |p: &Path| {
        p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("db"))
    };
    let mut agy_roots = vec![
        home.join(".gemini/antigravity/conversations"),
        home.join(".gemini/antigravity-cli/conversations"),
    ];
    let t3_agy = home.join(".t3/userdata/providers/antigravity");
    if let Ok(entries) = fs::read_dir(&t3_agy) {
        for entry in entries.flatten() {
            let conv = entry.path().join("antigravity-acp/conversations");
            if conv.is_dir() {
                agy_roots.push(conv);
            }
        }
    }
    let mut agy_files = Vec::new();
    for root in agy_roots {
        collect_files(&root, &is_db, &mut agy_files, MAX_SCAN_CANDIDATES);
    }
    // Deduplicate same-UUID conversation DBs across standalone and T3 directories BEFORE applying
    // the newest-N cap so duplicate copies never evict unique sessions.
    let mut best_agy_by_name: HashMap<String, ((u64, u32), u64, PathBuf)> = HashMap::new();
    let mut unnamed_agy: Vec<((u64, u32), PathBuf)> = Vec::new();
    for f in agy_files {
        let Some((mtime, mtime_ns, size)) = file_sig(&f) else {
            continue;
        };
        let (wal_m, wal_ns, wal_s) = wal_sig(&f);
        let eff_time = (mtime, mtime_ns).max((wal_m, wal_ns));
        let eff_size = size.saturating_add(wal_s);
        let dedupe_key = f
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if dedupe_key.is_empty() {
            unnamed_agy.push((eff_time, f));
            continue;
        }
        match best_agy_by_name.get(&dedupe_key) {
            Some((prev_t, prev_s, _)) if (*prev_t, *prev_s) >= (eff_time, eff_size) => {}
            _ => {
                best_agy_by_name.insert(dedupe_key, (eff_time, eff_size, f));
            }
        }
    }
    let mut agy_ranked: Vec<((u64, u32), PathBuf)> = best_agy_by_name
        .into_values()
        .map(|(t, _, p)| (t, p))
        .chain(unnamed_agy)
        .collect();
    agy_ranked.sort_by(|a, b| b.0.cmp(&a.0));
    agy_ranked.truncate(MAX_FILES_PER_TOOL);
    for (_, f) in agy_ranked {
        push_unique("agy", f, SourceKind::AgyDb);
    }

    items
}

fn cache_key_for_path(path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn wal_sig(db_path: &Path) -> (u64, u32, u64) {
    let mut raw = db_path.as_os_str().to_os_string();
    raw.push("-wal");
    file_sig(Path::new(&raw)).unwrap_or((0, 0, 0))
}

fn load_cache(cache_path: &Path) -> TrailsCacheFile {
    let Ok(meta) = fs::metadata(cache_path) else {
        return TrailsCacheFile::default();
    };
    if !meta.is_file() || meta.len() > MAX_CACHE_BYTES {
        return TrailsCacheFile::default();
    }
    fs::read(cache_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<TrailsCacheFile>(&bytes).ok())
        .filter(|c| c.schema == CACHE_SCHEMA)
        .unwrap_or_default()
}

fn save_cache(cache_path: &Path, cache: &TrailsCacheFile) {
    let Ok(bytes) = serde_json::to_vec(cache) else {
        return;
    };
    if let Some(parent) = cache_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let seq = CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = cache_path.with_extension(format!("tmp-{}-{seq}", std::process::id()));
    if fs::write(&tmp, &bytes).is_ok() {
        if fs::rename(&tmp, cache_path).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    } else {
        let _ = fs::remove_file(&tmp);
    }
}

pub fn scan_trails(
    cache_dir: &Path,
    tz_offset_minutes: i32,
    force_refresh: bool,
) -> Result<TrailsReport> {
    let _guard = TRAILS_SCAN_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let started = Instant::now();
    let tz = tz_offset_minutes.clamp(-720, 840);
    let cache_path = cache_dir.join("trails-v6.json");
    // Remove legacy caches (v2/v3 stored plaintext paths; v4 used second-precision signatures;
    // v5 missed OpenCode `session_message` / `session_v2`, `antigravity-cli`, and 4 GiB zstd cap).
    for legacy in ["trails-v2.json", "trails-v3.json", "trails-v4.json", "trails-v5.json"] {
        let _ = fs::remove_file(cache_dir.join(legacy));
    }
    // Always load previous cache as a fallback so transient SQLite locks never wipe known-good history,
    // even during force_refresh (which merely skips cache-hit shortcuts).
    let mut prev_cache = load_cache(&cache_path);
    let prev_count = prev_cache.files.len();

    let home = user_home().ok();
    let sources = home.as_deref().map(discover_sources).unwrap_or_default();
    let mut next_files: HashMap<String, CachedFileEntry> = HashMap::with_capacity(sources.len());
    let mut cache_hits = 0u32;
    let mut dirty = false;

    struct PendingParse {
        key: String,
        src: SourceItem,
        is_sqlite: bool,
        mtime: u64,
        mtime_nanos: u32,
        size: u64,
        wal_mtime: u64,
        wal_mtime_nanos: u32,
        wal_size: u64,
        prev_entry: Option<CachedFileEntry>,
    }

    let mut pending: Vec<PendingParse> = Vec::new();

    for src in sources {
        let Some((mtime, mtime_nanos, size)) = file_sig(&src.path) else {
            continue;
        };
        let is_sqlite = matches!(
            src.kind,
            SourceKind::OpenCodeDb | SourceKind::HermesDb | SourceKind::AgyDb
        );
        let (wal_mtime, wal_mtime_nanos, wal_size) = if is_sqlite {
            wal_sig(&src.path)
        } else {
            (0, 0, 0)
        };
        let key = cache_key_for_path(&src.path);
        let prev_entry = prev_cache.files.remove(&key);
        if !force_refresh {
            if let Some(cached) = prev_entry.as_ref() {
                if !cached.retry
                    && cached.tool == src.tool
                    && cached.mtime == mtime
                    && cached.mtime_nanos == mtime_nanos
                    && cached.size == size
                    && cached.wal_mtime == wal_mtime
                    && cached.wal_mtime_nanos == wal_mtime_nanos
                    && cached.wal_size == wal_size
                {
                    cache_hits = cache_hits.saturating_add(1);
                    // Move ownership out of prev_cache without cloning bucket vectors.
                    next_files.insert(key, prev_entry.unwrap());
                    continue;
                }
            }
        }
        pending.push(PendingParse {
            key,
            src,
            is_sqlite,
            mtime,
            mtime_nanos,
            size,
            wal_mtime,
            wal_mtime_nanos,
            wal_size,
            prev_entry,
        });
    }

    let parse_one = |job: PendingParse, home_dir: Option<&Path>| -> (String, Option<CachedFileEntry>, bool) {
        let parsed = match job.src.kind {
            SourceKind::Codex => parse_codex_file(&job.src.path, job.mtime, home_dir),
            SourceKind::Claude => File::open(&job.src.path)
                .map_err(|_| ())
                .and_then(|f| parse_claude_reader_checked(BufReader::new(f), job.mtime, home_dir)),
            SourceKind::OpenCodeDb => parse_opencode_sqlite(&job.src.path, home_dir),
            SourceKind::GeminiFile => parse_gemini_file(&job.src.path, job.mtime, home_dir),
            SourceKind::HermesDb => parse_hermes_sqlite(&job.src.path, home_dir),
            SourceKind::GenericJsonl(default_model) => File::open(&job.src.path)
                .map_err(|_| ())
                .and_then(|f| {
                    parse_generic_jsonl_reader_checked(
                        BufReader::new(f),
                        default_model,
                        job.mtime,
                        home_dir,
                    )
                }),
            SourceKind::AgyDb => parse_agy_sqlite(&job.src.path, job.mtime, home_dir),
        };

        match parsed {
            Ok(buckets) => {
                // Re-check high-precision signature after reading: if the CLI mutated the file
                // mid-parse, keep the parsed buckets for this view but mark `retry = true` so
                // the next scan re-parses the quiescent state.
                let sig_after = file_sig(&job.src.path);
                let wal_after = if job.is_sqlite {
                    wal_sig(&job.src.path)
                } else {
                    (0, 0, 0)
                };
                let mutated_mid_read = sig_after != Some((job.mtime, job.mtime_nanos, job.size))
                    || wal_after != (job.wal_mtime, job.wal_mtime_nanos, job.wal_size);
                (
                    job.key,
                    Some(CachedFileEntry {
                        tool: job.src.tool.to_owned(),
                        mtime: job.mtime,
                        mtime_nanos: job.mtime_nanos,
                        size: job.size,
                        wal_mtime: job.wal_mtime,
                        wal_mtime_nanos: job.wal_mtime_nanos,
                        wal_size: job.wal_size,
                        retry: mutated_mid_read,
                        buckets,
                    }),
                    true,
                )
            }
            Err(()) => {
                // Transient failure (e.g. SQLite locked by active CLI): preserve previous
                // known-good buckets and flag `retry = true` so we never overwrite history with 0.
                if let Some(mut old) = job.prev_entry {
                    let changed = !old.retry;
                    old.retry = true;
                    (job.key, Some(old), changed)
                } else {
                    (job.key, None, false)
                }
            }
        }
    };

    let parsed_files = pending.len() as u32;
    let home_ref = home.as_deref();
    let results: Vec<(String, Option<CachedFileEntry>, bool)> = if pending.len() <= 1 {
        pending
            .into_iter()
            .map(|job| parse_one(job, home_ref))
            .collect()
    } else {
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, MAX_PARSE_WORKERS))
            .unwrap_or(2)
            .min(pending.len());
        let queue = Mutex::new(std::collections::VecDeque::from(pending));
        let out = Mutex::new(Vec::with_capacity(parsed_files as usize));
        std::thread::scope(|s| {
            for _ in 0..worker_count {
                s.spawn(|| loop {
                    let job = {
                        let Ok(mut q) = queue.lock() else { break };
                        q.pop_front()
                    };
                    let Some(job) = job else { break };
                    let res = parse_one(job, home_ref);
                    if let Ok(mut acc) = out.lock() {
                        acc.push(res);
                    }
                });
            }
        });
        out.into_inner().unwrap_or_default()
    };

    for (key, entry, changed) in results {
        if changed {
            dirty = true;
        }
        if let Some(e) = entry {
            next_files.insert(key, e);
        }
    }

    if next_files.len() != prev_count {
        dirty = true;
    }

    let cache = TrailsCacheFile {
        schema: CACHE_SCHEMA,
        files: next_files,
    };
    if dirty {
        save_cache(&cache_path, &cache);
    }

    let mut day_map: BTreeMap<(String, String, String, String), TrailDayRecord> = BTreeMap::new();
    let mut hour_map: BTreeMap<(String, u8, String, String), TrailHourSlot> = BTreeMap::new();

    for entry in cache.files.values() {
        for b in &entry.buckets {
            let (date, hour) = local_date_hour(b.hour_utc * 3_600, tz);
            let day_key = (
                date.clone(),
                entry.tool.clone(),
                b.model.clone(),
                b.project.clone(),
            );
            let d = day_map.entry(day_key).or_insert_with(|| TrailDayRecord {
                date: date.clone(),
                tool: entry.tool.clone(),
                model: b.model.clone(),
                project: b.project.clone(),
                input: 0,
                output: 0,
                cache_read: 0,
                cache_write: 0,
                turns: 0,
                sessions: 0,
            });
            d.input = d.input.saturating_add(b.input);
            d.output = d.output.saturating_add(b.output);
            d.cache_read = d.cache_read.saturating_add(b.cache_read);
            d.cache_write = d.cache_write.saturating_add(b.cache_write);
            d.turns = d.turns.saturating_add(b.turns);
            d.sessions = d.sessions.saturating_add(b.sessions);

            let total = b
                .input
                .saturating_add(b.output)
                .saturating_add(b.cache_read)
                .saturating_add(b.cache_write);
            if total > 0 || b.sessions > 0 {
                let h_key = (date.clone(), hour, entry.tool.clone(), b.project.clone());
                let h = hour_map.entry(h_key).or_insert_with(|| TrailHourSlot {
                    date,
                    hour,
                    tool: entry.tool.clone(),
                    project: b.project.clone(),
                    total: 0,
                    sessions: 0,
                });
                h.total = h.total.saturating_add(total);
                h.sessions = h.sessions.saturating_add(b.sessions);
            }
        }
    }

    let generated_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    Ok(TrailsReport {
        generated_at,
        scan_ms: started.elapsed().as_millis() as u64,
        cache_hits,
        parsed_files,
        token_tools: vec![
            "codex", "claude", "opencode", "kimi", "agy", "pi", "copilot", "gemini", "qwen",
            "minimax", "qoder", "openclaw", "hermes",
        ],
        activity_tools: vec![],
        records: day_map.into_values().collect(),
        hourly: hour_map.into_values().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn converts_iso8601_and_local_timezone_accurately() {
        let secs = parse_iso8601_secs("2026-12-25T16:30:00.500Z").unwrap();
        assert_eq!(local_date_hour(secs, 0), ("2026-12-25".into(), 16));
        assert_eq!(local_date_hour(secs, 480), ("2026-12-26".into(), 0));
        let leap = parse_iso8601_secs("2024-02-29T23:15:00Z").unwrap();
        assert_eq!(local_date_hour(leap, 0), ("2024-02-29".into(), 23));
    }

    #[test]
    fn sanitizes_project_names_without_leaking_usernames_or_full_paths() {
        let home = Path::new(r"C:\Users\alice");
        assert_eq!(project_name_from_cwd(r"D:\project\cli-update\", Some(home)), "cli-update");
        assert_eq!(project_name_from_cwd("/Users/alice/dev/orbit", Some(Path::new("/Users/alice"))), "orbit");
        assert_eq!(project_name_from_cwd(r"C:\Users\alice", Some(home)), "~");
        assert_eq!(project_name_from_cwd("/Users/bob/", None), "~");
        assert_eq!(project_name_from_cwd(r"C:\", Some(home)), "");
    }

    #[test]
    fn codex_parser_extracts_project_and_dedupes_totals() {
        let sample = concat!(
            r#"{"timestamp":"2026-12-25T12:31:01.000Z","type":"turn_context","payload":{"model":"gpt-6.2-sol","cwd":"D:\\project\\cli-update"}}"#,
            "\n",
            r#"{"timestamp":"2026-12-25T12:31:06.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":23594,"cached_input_tokens":14080,"cache_write_input_tokens":0,"output_tokens":127,"total_tokens":23721}}}}"#,
            "\n",
            r#"{"timestamp":"2026-12-25T12:31:07.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":23594,"cached_input_tokens":14080,"cache_write_input_tokens":0,"output_tokens":127,"total_tokens":23721}}}}"#,
            "\n",
            r#"{"timestamp":"2026-12-25T12:32:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":33594,"cached_input_tokens":22080,"cache_write_input_tokens":0,"output_tokens":327,"total_tokens":33921}}}}"#,
            "\n",
        );
        let buckets = parse_codex_reader(Cursor::new(sample), 0, None);
        assert_eq!(buckets.len(), 1);
        let b = &buckets[0];
        assert_eq!(b.model, "gpt-6.2-sol");
        assert_eq!(b.project, "cli-update");
        assert_eq!(b.input, 11_514);
        assert_eq!(b.cache_read, 22_080);
        assert_eq!(b.output, 327);
        assert_eq!(b.turns, 2);
        assert_eq!(b.sessions, 1);
    }

    #[test]
    fn claude_parser_dedupes_message_ids_and_reads_project() {
        let sample = concat!(
            r#"{"timestamp":"2026-12-25T10:00:00Z","cwd":"/Users/dev/orbit","message":{"id":"msg_1","role":"assistant","model":"claude-opus-4-5","usage":{"input_tokens":1000,"output_tokens":250,"cache_read_input_tokens":5000,"cache_creation_input_tokens":400}}}"#,
            "\n",
            r#"{"timestamp":"2026-12-25T10:00:01Z","cwd":"/Users/dev/orbit","message":{"id":"msg_1","role":"assistant","model":"claude-opus-4-5","usage":{"input_tokens":1000,"output_tokens":250,"cache_read_input_tokens":5000,"cache_creation_input_tokens":400}}}"#,
            "\n",
        );
        let buckets = parse_claude_reader(Cursor::new(sample), 0, None);
        assert_eq!(buckets.len(), 1);
        let b = &buckets[0];
        assert_eq!(b.model, "claude-opus-4-5");
        assert_eq!(b.project, "orbit");
        assert_eq!(b.input, 1000);
        assert_eq!(b.cache_read, 5000);
    }

    #[test]
    fn gemini_json_parser_reads_messages_and_thoughts() {
        let json = r#"{
            "startTime": "2026-12-25T09:00:00Z",
            "cwd": "D:\\code\\web-app",
            "messages": [
                {"model": "gemini-2.5-pro", "timestamp": "2026-12-25T09:01:00Z", "tokens": {"input": 4000, "output": 300, "cached": 2500, "thoughts": 150, "total": 4450}}
            ]
        }"#;
        let buckets = parse_gemini_json_bytes(json.as_bytes(), 0, None);
        assert_eq!(buckets.len(), 1);
        let b = &buckets[0];
        assert_eq!(b.model, "gemini-2.5-pro");
        assert_eq!(b.project, "web-app");
        assert_eq!(b.input, 1500);
        assert_eq!(b.cache_read, 2500);
        assert_eq!(b.output, 450);
    }

    #[test]
    fn opencode_and_hermes_sqlite_parsers_read_projects_and_tokens() {
        let dir = env::temp_dir().join(format!(
            "orbit-trails-sql-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();

        let oc_path = dir.join("opencode.db");
        {
            let conn = Connection::open(&oc_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
                 CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
                 CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
                 CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);",
            )
            .unwrap();
            conn.execute("INSERT INTO session VALUES ('s1', 'D:\\project\\orbit')", [])
                .unwrap();
            conn.execute(
                "INSERT INTO message VALUES ('m1', 's1', 1798200000000, ?)",
                [r#"{"role":"assistant","modelID":"relay/deepseek-v4.1-flash","tokens":{"total":3000,"input":2500,"output":500,"reasoning":0,"cache":{"read":0,"write":0}}}"#],
            )
            .unwrap();
            // Duplicate message id `m1` in newer table must be deduplicated (newer table wins)
            conn.execute(
                "INSERT INTO session_message VALUES ('m1', 's1', 'assistant', 1798200000000, ?)",
                [r#"{"model":{"providerID":"relay","id":"deepseek-v4.1-flash","variant":"high"},"tokens":{"input":2500,"output":500,"reasoning":0,"cache":{"read":0,"write":0}}}"#],
            )
            .unwrap();
            // Newer session_v2 + object model + assistant type stored in column (not JSON role)
            conn.execute("INSERT INTO session_v2 VALUES ('s2', 'D:\\project\\carpool')", [])
                .unwrap();
            conn.execute(
                "INSERT INTO session_message VALUES ('m2', 's2', 'assistant', 1798200001000, ?)",
                [r#"{"model":{"providerID":"opencode","id":"glm-5.3-flash"},"tokens":{"input":1000,"output":200,"reasoning":50,"cache":{"read":400,"write":0}}}"#],
            )
            .unwrap();
        }
        let oc_buckets = parse_opencode_sqlite(&oc_path, None).unwrap();
        assert_eq!(oc_buckets.len(), 2);
        let b1 = oc_buckets.iter().find(|b| b.project == "orbit").unwrap();
        assert_eq!(b1.model, "deepseek-v4.1-flash");
        assert_eq!(b1.input, 2500);
        assert_eq!(b1.turns, 1);
        let b2 = oc_buckets.iter().find(|b| b.project == "carpool").unwrap();
        assert_eq!(b2.model, "glm-5.3-flash");
        assert_eq!(b2.input, 1000);
        assert_eq!(b2.output, 250);
        assert_eq!(b2.cache_read, 400);
        assert_eq!(b2.turns, 1);

        let hermes_path = dir.join("state.db");
        {
            let conn = Connection::open(&hermes_path).unwrap();
            conn.execute(
                "CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at INTEGER, model TEXT, cwd TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions VALUES ('h1', 1798200000, 'nous/hermes-4', '/work/agent-lab', 1200, 300, 600)",
                [],
            )
            .unwrap();
        }
        let h_buckets = parse_hermes_sqlite(&hermes_path, None).unwrap();
        assert_eq!(h_buckets.len(), 1);
        assert_eq!(h_buckets[0].model, "hermes-4");
        assert_eq!(h_buckets[0].project, "agent-lab");
        assert_eq!(h_buckets[0].input, 1200);
        assert_eq!(h_buckets[0].cache_read, 600);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn agy_sqlite_protobuf_parser_extracts_tokens_cache_and_project() {
        fn pb_varint(out: &mut Vec<u8>, mut v: u64) {
            loop {
                let mut b = (v & 0x7f) as u8;
                v >>= 7;
                if v != 0 {
                    b |= 0x80;
                }
                out.push(b);
                if v == 0 {
                    break;
                }
            }
        }
        fn pb_field_varint(out: &mut Vec<u8>, f: u32, v: u64) {
            pb_varint(out, ((f as u64) << 3) | 0);
            pb_varint(out, v);
        }
        fn pb_field_bytes(out: &mut Vec<u8>, f: u32, data: &[u8]) {
            pb_varint(out, ((f as u64) << 3) | 2);
            pb_varint(out, data.len() as u64);
            out.extend_from_slice(data);
        }

        let dir = env::temp_dir().join(format!(
            "orbit-trails-agy-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let agy_path = dir.join("conv.db");
        {
            let conn = Connection::open(&agy_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
                 CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);
                 CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);",
            )
            .unwrap();

            // trajectory_metadata_blob: f1 { f1: "file:///d%3A/project/cli-update" }, f2 { f1: 1798200000 }
            let mut ws_msg = Vec::new();
            pb_field_bytes(&mut ws_msg, 1, b"file:///d%3A/project/cli-update");
            let mut ts_msg = Vec::new();
            pb_field_varint(&mut ts_msg, 1, 1_798_200_000);
            let mut tm = Vec::new();
            pb_field_bytes(&mut tm, 1, &ws_msg);
            pb_field_bytes(&mut tm, 2, &ts_msg);
            conn.execute("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)", [&tm])
                .unwrap();

            // steps[7].metadata: f1 { f1: 1798203600 }
            let mut step_ts_inner = Vec::new();
            pb_field_varint(&mut step_ts_inner, 1, 1_798_203_600);
            let mut step_meta = Vec::new();
            pb_field_bytes(&mut step_meta, 1, &step_ts_inner);
            conn.execute("INSERT INTO steps VALUES (7, ?)", [&step_meta])
                .unwrap();

            // gen_metadata[0]: f1 { f4 { f1: 1532, f2: 10035, f3: 494, f5: 18318 }, f19: "gemini-4-neon-b", f20 { f1: "last_step_index", f2: "7" } }
            let mut u4 = Vec::new();
            pb_field_varint(&mut u4, 1, 1532);
            pb_field_varint(&mut u4, 2, 10_035);
            pb_field_varint(&mut u4, 3, 494);
            pb_field_varint(&mut u4, 5, 18_318);
            let mut kv = Vec::new();
            pb_field_bytes(&mut kv, 1, b"last_step_index");
            pb_field_bytes(&mut kv, 2, b"7");
            let mut f1 = Vec::new();
            pb_field_bytes(&mut f1, 4, &u4);
            pb_field_bytes(&mut f1, 19, b"gemini-4-neon-b");
            pb_field_bytes(&mut f1, 20, &kv);
            let mut gen = Vec::new();
            pb_field_bytes(&mut gen, 1, &f1);
            conn.execute("INSERT INTO gen_metadata VALUES (0, ?)", [&gen])
                .unwrap();

            // Second turn in the same hour: delta input/output/cache_read accumulate cleanly
            let mut u4_b = Vec::new();
            pb_field_varint(&mut u4_b, 1, 1532);
            pb_field_varint(&mut u4_b, 2, 2_000);
            pb_field_varint(&mut u4_b, 3, 300);
            pb_field_varint(&mut u4_b, 5, 28_353);
            let mut f1_b = Vec::new();
            pb_field_bytes(&mut f1_b, 4, &u4_b);
            pb_field_bytes(&mut f1_b, 19, b"gemini-4-neon-b");
            pb_field_bytes(&mut f1_b, 20, &kv);
            let mut gen_b = Vec::new();
            pb_field_bytes(&mut gen_b, 1, &f1_b);
            conn.execute("INSERT INTO gen_metadata VALUES (1, ?)", [&gen_b])
                .unwrap();
        }

        let buckets = parse_agy_sqlite(&agy_path, 0, None).unwrap();
        assert_eq!(buckets.len(), 1);
        let b = &buckets[0];
        assert_eq!(b.project, "cli-update");
        assert_eq!(b.model, "gemini-4-neon-b");
        assert_eq!(b.hour_utc, 1_798_203_600 / 3_600);
        assert_eq!(b.input, 12_035);
        assert_eq!(b.output, 794);
        assert_eq!(b.cache_read, 46_671);
        assert_eq!(b.turns, 2);
        assert_eq!(b.sessions, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn guards_iso8601_multibyte_pb_overflow_and_hashed_cache_keys() {
        // Non-ASCII bytes after +/- must never panic
        let _ = parse_iso8601_secs("2026-12-25T16:30:00+中文时区");
        let _ = parse_iso8601_secs("2026-12-25T16:30:00+0:中");

        // 10th varint byte > 1 overflows u64 and must be rejected
        let overflow_varint = [0x80u8, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02];
        let mut pos = 0;
        assert!(pb_read_varint(&overflow_varint, &mut pos).is_none());

        // Cache key must be a 64-char hex SHA-256 digest without raw username or path
        let secret_path = Path::new(r"C:\Users\alice_secret\.codex\sessions\abc.jsonl");
        let key = cache_key_for_path(secret_path);
        assert_eq!(key.len(), 64);
        assert!(!key.contains("alice_secret"));
        assert!(!key.contains("codex"));

        // Windows backslash model paths must be stripped to leaf model name
        assert_eq!(clean_model_name(r"C:\Users\alice\models\gpt-6.3"), "gpt-6.3");

        // Empty or invalid generic JSONL must not fabricate a phantom zero-token session
        let empty_buckets = parse_generic_jsonl_reader_checked(Cursor::new(""), "kimi", 1_798_200_000, None).unwrap();
        assert!(empty_buckets.is_empty());
        let garbage_buckets = parse_generic_jsonl_reader_checked(Cursor::new("not json\n"), "kimi", 1_798_200_000, None).unwrap();
        assert!(garbage_buckets.is_empty());

        // Missing or unreadable SQLite file must return Err(()) so caller preserves previous cache
        let missing_db = env::temp_dir().join("orbit-trails-nonexistent-999999.db");
        assert!(parse_opencode_sqlite(&missing_db, None).is_err());
        assert!(parse_hermes_sqlite(&missing_db, None).is_err());
        assert!(parse_agy_sqlite(&missing_db, 1_798_200_000, None).is_err());
    }

    #[test]
    #[ignore]
    fn live_local_smoke_and_cache_hit() {
        let dir = env::temp_dir().join(format!(
            "orbit-trails-live-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let cold = scan_trails(&dir, 480, false).unwrap();
        let warm = scan_trails(&dir, 480, false).unwrap();
        let mut by_tool: BTreeMap<String, (u64, u32)> = BTreeMap::new();
        let mut by_proj: BTreeMap<String, u64> = BTreeMap::new();
        for r in &cold.records {
            let tok = r.input + r.output + r.cache_read + r.cache_write;
            let e = by_tool.entry(r.tool.clone()).or_default();
            e.0 = e.0.saturating_add(tok);
            e.1 = e.1.saturating_add(r.sessions);
            if !r.project.is_empty() && tok > 0 {
                *by_proj.entry(r.project.clone()).or_default() += tok;
            }
        }
        println!(
            "cold={}ms (parsed={}, hits={}) | warm={}ms | tools={:?} | projects={}",
            cold.scan_ms,
            cold.parsed_files,
            cold.cache_hits,
            warm.scan_ms,
            by_tool,
            by_proj.len()
        );
        // Allow 1-2 live active session files written concurrently during the 4s cold scan.
        assert!(warm.cache_hits + 2 >= cold.parsed_files);
        assert!(warm.scan_ms <= cold.scan_ms);
        let _ = fs::remove_dir_all(&dir);
    }
}
