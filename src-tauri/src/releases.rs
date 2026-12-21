use crate::{
    engine::{get, stable, Result, Tool},
    network::Network,
};
use serde::{Deserialize, Serialize};
use std::io::Read;

const AGY_CHANGELOG_MD: &str = "https://antigravity.google/docs/changelog.md";
const AGY_PAGE_URL: &str = "https://antigravity.google/docs/changelog/?tab=cli";
const AGY_MAX_BYTES: u64 = 2_500_000;

#[derive(Deserialize)]
struct Record {
    tag_name: String,
    body: Option<String>,
    published_at: Option<String>,
    prerelease: bool,
    draft: bool,
}
#[derive(Serialize, Debug, Clone)]
pub struct Note {
    pub version: String,
    pub body: String,
    pub date: String,
}

pub(crate) fn repo(t: Tool) -> Result<(&'static str, &'static str)> {
    Ok(match t {
        Tool::Codex => ("openai/codex", "rust-v"),
        Tool::Claude => ("anthropics/claude-code", "v"),
        Tool::Kimi => ("MoonshotAI/kimi-code", "@moonshot-ai/kimi-code@"),
        Tool::Opencode => ("anomalyco/opencode", "v"),
        Tool::Agy => return Err("Antigravity 不使用 GitHub 发布页".into()),
    })
}
fn parse(item: Record, prefix: &str) -> Option<Note> {
    if item.prerelease || item.draft {
        return None;
    }
    let version = stable(item.tag_name.strip_prefix(prefix)?)
        .ok()?
        .to_string();
    let body = item.body?;
    if body.trim().is_empty() {
        return None;
    }
    Some(Note {
        version,
        body,
        date: item.published_at.unwrap_or_default(),
    })
}

fn parse_english_date(raw: &str) -> String {
    let trimmed = raw.trim();
    let Some((month_day, year)) = trimmed.split_once(',') else {
        return String::new();
    };
    let year = year.trim();
    if year.len() != 4 || !year.chars().all(|c| c.is_ascii_digit()) {
        return String::new();
    }
    let mut parts = month_day.split_whitespace();
    let (Some(month), Some(day)) = (parts.next(), parts.next()) else {
        return String::new();
    };
    let Ok(day_num) = day.parse::<u32>() else {
        return String::new();
    };
    if !(1..=31).contains(&day_num) {
        return String::new();
    }
    let mm = match month.to_ascii_lowercase().as_str() {
        "january" => "01",
        "february" => "02",
        "march" => "03",
        "april" => "04",
        "may" => "05",
        "june" => "06",
        "july" => "07",
        "august" => "08",
        "september" => "09",
        "october" => "10",
        "november" => "11",
        "december" => "12",
        _ => return String::new(),
    };
    format!("{year}-{mm}-{day_num:02}T00:00:00Z")
}

fn parse_agy_header_version(line: &str) -> Option<String> {
    let rest = line.trim().strip_prefix("### [v")?;
    let (ver, tail) = rest.split_once("](/releases?tab=cli&version=")?;
    let stable_ver = stable(ver).ok()?.to_string();
    if !tail.starts_with(&stable_ver) {
        return None;
    }
    Some(stable_ver)
}

pub(crate) fn parse_agy_markdown(md: &str) -> Vec<Note> {
    let lines: Vec<&str> = md.lines().collect();
    let mut starts: Vec<(usize, String)> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if let Some(ver) = parse_agy_header_version(line) {
            starts.push((i, ver));
        }
    }
    let mut out = Vec::new();
    for (idx, (start_line, version)) in starts.iter().enumerate() {
        let end_line = starts
            .get(idx + 1)
            .map(|(n, _)| *n)
            .unwrap_or(lines.len());
        let mut date = String::new();
        let mut body_lines: Vec<&str> = Vec::new();
        for &raw in &lines[*start_line + 1..end_line] {
            let trimmed = raw.trim();
            if trimmed == "---" {
                break;
            }
            if date.is_empty() {
                if trimmed.is_empty() || trimmed == "Latest" {
                    continue;
                }
                let parsed = parse_english_date(trimmed);
                if !parsed.is_empty() {
                    date = parsed;
                    continue;
                }
            }
            body_lines.push(raw);
        }
        let body = body_lines.join("\n").trim().to_string();
        if !body.is_empty() {
            out.push(Note {
                version: version.clone(),
                body,
                date,
            });
        }
    }
    out
}

fn fetch_agy_markdown(net: &Network) -> Result<String> {
    let res = net
        .client()?
        .get(AGY_CHANGELOG_MD)
        .send()
        .map_err(|_| "无法连接 Google 官方日志，请检查网络或代理")?;
    if !res.status().is_success() {
        return Err(format!("Google 官方日志返回 HTTP {}", res.status().as_u16()));
    }
    let mut buf = Vec::new();
    res.take(AGY_MAX_BYTES)
        .read_to_end(&mut buf)
        .map_err(|_| "读取 Google 官方日志失败")?;
    String::from_utf8(buf).map_err(|_| "Google 官方日志编码异常".into())
}

pub fn page(tool: Tool, s: &str) -> Result<String> {
    if tool == Tool::Agy {
        let _ = stable(s)?;
        return Ok(AGY_PAGE_URL.into());
    }
    let (repo, p) = repo(tool)?;
    Ok(format!(
        "https://github.com/{repo}/releases/tag/{p}{}",
        stable(s)?
    ))
}

pub fn one(t: Tool, s: &str, net: &Network) -> Result<Note> {
    if t == Tool::Agy {
        let ver = stable(s)?.to_string();
        let md = fetch_agy_markdown(net)?;
        let entries = parse_agy_markdown(&md);
        if let Some(found) = entries.iter().find(|n| n.version == ver) {
            return Ok(found.clone());
        }
        if let Some(newest) = entries.first() {
            return Err(format!(
                "Google 官方日志暂更新至 v{}，当前版 v{ver} 尚未收录",
                newest.version
            ));
        }
        return Err("暂无该版官方日志".into());
    }
    let (repo, p) = repo(t)?;
    let tag = format!("{p}{}", stable(s)?).replace('/', "%2F");
    let item = get(
        net,
        &format!("https://api.github.com/repos/{repo}/releases/tags/{tag}"),
    )?;
    parse(item, p)
        .filter(|n| n.version == s)
        .ok_or("暂无该版官方原文".into())
}

pub fn latest_note(t: Tool, net: &Network) -> Result<Option<Note>> {
    if t != Tool::Agy {
        return Ok(None);
    }
    let md = fetch_agy_markdown(net)?;
    Ok(parse_agy_markdown(&md).into_iter().next())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unrelated_tags() {
        let item = |name: &str| Record {
            tag_name: name.to_owned(),
            body: Some("ok".into()),
            published_at: None,
            draft: false,
            prerelease: false,
        };
        assert!(parse(item("kimi-code-desktop@1.0.0"), repo(Tool::Kimi).unwrap().1).is_none());
        assert!(parse(item("v1.0.0-alpha"), "v").is_none());
        assert!(page(Tool::Codex, "../main").is_err());
        assert!(page(Tool::Agy, "../main").is_err());
    }

    #[test]
    fn parses_agy_cli_markdown_only() {
        let sample = r#"
### [v2.0.0](/releases?tab=ide&version=2.0.0 "View release 2.0.0")

December 19, 2026

IDE only release.

---

### [v1.5.30](/releases?tab=cli&version=1.5.30 "View release 1.5.30")

Latest

December 12, 2026

### Bundled Python fallback

Added automatic fallback to bundled Python.

---

### [v1.5.29](/releases?tab=cli&version=1.5.29 "View release 1.5.29")

December 11, 2026

Previous CLI note.
"#;
        let parsed = parse_agy_markdown(sample);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].version, "1.5.30");
        assert_eq!(parsed[0].date, "2026-12-12T00:00:00Z");
        assert!(parsed[0].body.contains("Bundled Python fallback"));
        assert_eq!(parsed[1].version, "1.5.29");
    }
}
