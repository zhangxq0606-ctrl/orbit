use crate::{
    engine::{stable, Result, Tool},
    network::Network,
    releases,
};
use serde::{Deserialize, Serialize};
use std::{env, fs, io::Read, path::Path};

const MAX_BYTES: usize = 64 * 1024;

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

pub(crate) fn parse(raw: &[u8], tool: Tool, version: &str) -> Result<Summary> {
    if raw.len() > MAX_BYTES {
        return Err("摘要体积超过限制".into());
    }
    let expected = stable(version)?.to_string();
    let expected_url = releases::page(tool, &expected)?;
    let mut s: Summary = serde_json::from_slice(raw).map_err(|_| "摘要格式异常")?;
    if s.schema != 1 || s.tool != tool || s.version != expected {
        return Err("摘要与目标版本不匹配".into());
    }
    if s.source_url != expected_url {
        return Err("摘要来源与官方发布页不一致".into());
    }
    let tldr = clip(&s.tldr, 160);
    if tldr.is_empty() {
        return Err("摘要内容为空".into());
    }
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

fn read_from_dir(dir: &Path, tool: Tool, version: &str) -> Result<Summary> {
    if !dir.is_absolute() {
        return Err("摘要目录须为绝对路径".into());
    }
    let base = dir.canonicalize().map_err(|_| "摘要目录不可用")?;
    let candidate = base.join(tool.name()).join(format!("{version}.json"));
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
    parse(&buf, tool, version)
}

fn read_from_url(base: &str, tool: Tool, version: &str, net: &Network) -> Result<Summary> {
    let mut url = validate_base_url(base)?;
    if !url.path().ends_with('/') {
        let next = format!("{}/", url.path());
        url.set_path(&next);
    }
    let target = url
        .join(&format!("{}/{version}.json", tool.name()))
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
    parse(&buf, tool, version)
}

pub fn one(tool: Tool, version: &str, net: &Network) -> Result<Option<Summary>> {
    if tool == Tool::Agy {
        return Ok(None);
    }
    let ver = stable(version)?.to_string();
    let _ = releases::repo(tool)?;
    if let Some(dir) = env::var_os("CLI_LIBRARY_SUMMARY_DIR").filter(|v| !v.is_empty()) {
        return Ok(match read_from_dir(Path::new(&dir), tool, &ver) {
            Ok(s) => Some(s),
            Err(e) => {
                eprintln!("摘要目录回退官方原文（{}）：{e}", tool.name());
                None
            }
        });
    }
    if let Some(base) = env::var("CLI_LIBRARY_SUMMARY_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
    {
        return Ok(match read_from_url(&base, tool, &ver, net) {
            Ok(s) => Some(s),
            Err(e) => {
                eprintln!("摘要源回退官方原文（{}）：{e}", tool.name());
                None
            }
        });
    }
    Ok(None)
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
        let parsed = read_from_dir(&dir, Tool::Opencode, "2.6.6").unwrap();
        assert_eq!(parsed.tool, Tool::Opencode);
        assert!(read_from_dir(&dir, Tool::Opencode, "../2.6.6").is_err());
        assert!(one(Tool::Agy, "1.6.1", &Network::new("direct").unwrap())
            .unwrap()
            .is_none());
    }
}
