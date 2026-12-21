use crate::{
    engine::{stable, Result, Tool},
    network::Network,
    releases,
};
use serde::{Deserialize, Serialize};
use std::{env, fs, io::Read, path::Path};

const MAX_BYTES: usize = 64 * 1024;
const DEFAULT_SUMMARY_URL: &str = "https://orbit-data.captainxq.me";

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Feat,
    Fix,
    Perf,
    Breaking,
    Change,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SummaryItem {
    pub kind: ChangeKind,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub schema: u32,
    pub tool: Tool,
    pub version: String,
    pub source_url: String,
    #[serde(default)]
    pub source_published_at: String,
    pub tldr: String,
    #[serde(default)]
    pub changes: Vec<SummaryItem>,
    #[serde(default)]
    pub risk_note: String,
    #[serde(default)]
    pub generated_at: String,
}

fn validate_base_url(raw: &str) -> Result<reqwest::Url> {
    let u = reqwest::Url::parse(raw.trim()).map_err(|_| "摘要源地址无效")?;
    let loopback_http = u.scheme() == "http" && u.host_str() == Some("127.0.0.1");
    if (u.scheme() != "https" && !loopback_http)
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("摘要源仅支持 https 或本机回环地址".into());
    }
    Ok(u)
}

fn clip(s: &str, max_chars: usize) -> String {
    s.trim().chars().take(max_chars).collect()
}

fn validate_parsed(raw: &[u8], tool: Tool, expected_version: Option<&str>) -> Result<Summary> {
    if raw.len() > MAX_BYTES {
        return Err("摘要体积超过限制".into());
    }
    let mut s: Summary = serde_json::from_slice(raw).map_err(|_| "摘要格式异常")?;
    if s.schema != 1 || s.tool != tool {
        return Err("摘要与目标工具不匹配".into());
    }
    let parsed_ver = stable(&s.version)?.to_string();
    if let Some(expected) = expected_version {
        let want = stable(expected)?.to_string();
        if parsed_ver != want {
            return Err("摘要与目标版本不匹配".into());
        }
    }
    let expected_url = releases::page(tool, &parsed_ver)?;
    if s.source_url != expected_url {
        return Err("摘要来源与官方发布页不一致".into());
    }
    let tldr = clip(&s.tldr, 160);
    if tldr.is_empty() {
        return Err("摘要内容为空".into());
    }
    s.version = parsed_ver;
    s.tldr = tldr;
    s.source_published_at = clip(&s.source_published_at, 32);
    s.generated_at = clip(&s.generated_at, 32);
    s.risk_note = clip(&s.risk_note, 240);
    s.changes = s
        .changes
        .into_iter()
        .filter_map(|mut item| {
            let text = clip(&item.text, 200);
            if text.is_empty() {
                None
            } else {
                item.text = text;
                Some(item)
            }
        })
        .take(8)
        .collect();
    Ok(s)
}

#[cfg(test)]
pub(crate) fn parse(raw: &[u8], tool: Tool, version: &str) -> Result<Summary> {
    validate_parsed(raw, tool, Some(version))
}

fn read_from_dir(
    dir: &Path,
    tool: Tool,
    file_stem: &str,
    expected_version: Option<&str>,
) -> Result<Summary> {
    if !dir.is_absolute() {
        return Err("摘要目录须为绝对路径".into());
    }
    let base = dir.canonicalize().map_err(|_| "摘要目录不可用")?;
    let candidate = base.join(tool.name()).join(format!("{file_stem}.json"));
    if !candidate.is_file() {
        return Err("暂无对应中文摘要".into());
    }
    let real = candidate.canonicalize().map_err(|_| "摘要路径不可用")?;
    if !real.starts_with(&base) {
        return Err("摘要路径越界已拦截".into());
    }
    let mut buf = Vec::new();
    fs::File::open(real)
        .map_err(|_| "无法读取摘要文件")?
        .take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|_| "读取摘要失败")?;
    validate_parsed(&buf, tool, expected_version)
}

fn read_from_url(
    base: &str,
    tool: Tool,
    file_stem: &str,
    expected_version: Option<&str>,
    net: &Network,
) -> Result<Summary> {
    let mut url = validate_base_url(base)?;
    if !url.path().ends_with('/') {
        let next = format!("{}/", url.path());
        url.set_path(&next);
    }
    let target = url
        .join(&format!("{}/{file_stem}.json", tool.name()))
        .map_err(|_| "摘要地址拼接失败")?;
    let res = net
        .client()?
        .get(target)
        .send()
        .map_err(|_| "摘要源暂不可达")?;
    if !res.status().is_success() {
        return Err("暂无对应中文摘要".into());
    }
    let mut buf = Vec::new();
    res.take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|_| "读取摘要响应失败")?;
    validate_parsed(&buf, tool, expected_version)
}

fn fetch_stem(
    tool: Tool,
    file_stem: &str,
    expected_version: Option<&str>,
    net: &Network,
) -> Result<Option<Summary>> {
    if let Some(dir) = env::var_os("CLI_LIBRARY_SUMMARY_DIR").filter(|v| !v.is_empty()) {
        return Ok(
            match read_from_dir(Path::new(&dir), tool, file_stem, expected_version) {
                Ok(s) => Some(s),
                Err(e) => {
                    eprintln!("摘要目录回退官方原文（{}）：{e}", tool.name());
                    None
                }
            },
        );
    }
    if let Some(base) = env::var("CLI_LIBRARY_SUMMARY_URL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
    {
        if base.eq_ignore_ascii_case("off") || base.eq_ignore_ascii_case("none") {
            return Ok(None);
        }
        return Ok(
            match read_from_url(&base, tool, file_stem, expected_version, net) {
                Ok(s) => Some(s),
                Err(e) => {
                    eprintln!("摘要源回退官方原文（{}）：{e}", tool.name());
                    None
                }
            },
        );
    }
    Ok(
        match read_from_url(DEFAULT_SUMMARY_URL, tool, file_stem, expected_version, net) {
            Ok(s) => Some(s),
            Err(e) => {
                eprintln!("默认摘要源回退官方原文（{}）：{e}", tool.name());
                None
            }
        },
    )
}

pub fn one(tool: Tool, version: &str, net: &Network) -> Result<Option<Summary>> {
    let ver = stable(version)?.to_string();
    let _ = releases::page(tool, &ver)?;
    fetch_stem(tool, &ver, Some(&ver), net)
}

pub fn latest(tool: Tool, net: &Network) -> Result<Option<Summary>> {
    if tool != Tool::Agy {
        return Ok(None);
    }
    fetch_stem(tool, "latest", None, net)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_json(tool: &str, version: &str, url: &str) -> String {
        format!(
            r#"{{
  "schema": 1,
  "tool": "{tool}",
  "version": "{version}",
  "sourceUrl": "{url}",
  "sourcePublishedAt": "2026-12-20T08:00:00Z",
  "tldr": "修复若干稳定性问题并优化启动体验。",
  "changes": [
    {{ "kind": "feat", "text": "支持更轻量的会话恢复。" }},
    {{ "kind": "fix", "text": "修复 Windows 路径分隔符异常。" }}
  ],
  "riskNote": "",
  "generatedAt": "2026-12-20T09:00:00Z"
}}"#
        )
    }

    #[test]
    fn accepts_valid_matching_summary() {
        let raw = sample_json(
            "opencode",
            "2.6.6",
            "https://github.com/anomalyco/opencode/releases/tag/v2.6.6",
        );
        let parsed = parse(raw.as_bytes(), Tool::Opencode, "2.6.6").unwrap();
        assert_eq!(parsed.changes.len(), 2);
        assert_eq!(parsed.version, "2.6.6");

        let agy_raw = sample_json(
            "agy",
            "1.5.30",
            "https://antigravity.google/docs/changelog/?tab=cli",
        );
        let agy_parsed = validate_parsed(agy_raw.as_bytes(), Tool::Agy, None).unwrap();
        assert_eq!(agy_parsed.version, "1.5.30");
    }

    #[test]
    fn rejects_mismatched_source_or_version() {
        let bad_url = sample_json("opencode", "2.6.6", "https://evil.example/tag/v2.6.6");
        assert!(parse(bad_url.as_bytes(), Tool::Opencode, "2.6.6").is_err());

        let bad_ver = sample_json(
            "opencode",
            "2.6.5",
            "https://github.com/anomalyco/opencode/releases/tag/v2.6.5",
        );
        assert!(parse(bad_ver.as_bytes(), Tool::Opencode, "2.6.6").is_err());

        assert!(parse(vec![b' '; MAX_BYTES + 1].as_slice(), Tool::Opencode, "2.6.6").is_err());
    }

    #[test]
    fn url_validation_blocks_unsafe_schemes() {
        assert!(validate_base_url("https://example.com/summaries").is_ok());
        assert!(validate_base_url("http://127.0.0.1:8080/summaries").is_ok());
        for bad in [
            "http://example.com/summaries",
            "file:///etc/passwd",
            "https://user:pass@example.com/s",
            "https://example.com/s?token=1",
        ] {
            assert!(validate_base_url(bad).is_err(), "should reject {bad}");
        }
    }

    #[test]
    fn reads_fixture_from_dir_and_blocks_traversal() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/summaries");
        let parsed = read_from_dir(&dir, Tool::Opencode, "2.6.6", Some("2.6.6")).unwrap();
        assert_eq!(parsed.tool, Tool::Opencode);
        assert!(read_from_dir(&dir, Tool::Opencode, "../2.6.6", Some("2.6.6")).is_err());
    }

    #[test]
    #[ignore]
    fn fetches_live_default_summary() {
        let s = one(Tool::Codex, "0.179.0", &Network::new("auto").unwrap())
            .unwrap()
            .expect("expected live summary from default url");
        assert_eq!(s.tool, Tool::Codex);
        assert_eq!(s.version, "0.179.0");
        assert!(!s.tldr.is_empty());
        println!("LIVE_RUST_SUMMARY_OK: {}", s.tldr);
    }
}
