use crate::{
    engine::{get, stable, Result, Tool},
    network::Network,
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Record {
    tag_name: String,
    body: Option<String>,
    published_at: Option<String>,
    prerelease: bool,
    draft: bool,
}
#[derive(Serialize)]
pub struct Note {
    version: String,
    pub body: String,
    date: String,
}

pub(crate) fn repo(t: Tool) -> Result<(&'static str, &'static str)> {
    Ok(match t {
        Tool::Codex => ("openai/codex", "rust-v"),
        Tool::Claude => ("anthropics/claude-code", "v"),
        Tool::Kimi => ("MoonshotAI/kimi-code", "@moonshot-ai/kimi-code@"),
        Tool::Opencode => ("anomalyco/opencode", "v"),
        Tool::Agy => return Err("请查看 Google 官方日志".into()),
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
pub fn page(tool: Tool, s: &str) -> Result<String> {
    if tool == Tool::Agy {
        return Ok("https://antigravity.google/docs/changelog/?tab=cli".into());
    }
    let (repo, p) = repo(tool)?;
    Ok(format!(
        "https://github.com/{repo}/releases/tag/{p}{}",
        stable(s)?
    ))
}
pub fn one(t: Tool, s: &str, net: &Network) -> Result<Note> {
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
}
