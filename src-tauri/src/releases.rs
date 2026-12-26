use crate::{
    engine::{response_text, stable, Result, Tool},
    network::Network,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

const GITHUB_FEED_MAX_BYTES: u64 = 1_500_000;
const ATOM_CACHE_TTL: Duration = Duration::from_secs(120);

fn fetch_github_atom_cached(repo: &str, net: &Network) -> Result<String> {
    static ATOM_CACHE: OnceLock<Mutex<HashMap<(String, &'static str), (Instant, String)>>> =
        OnceLock::new();
    let key = (repo.to_owned(), net.label);
    let lock = ATOM_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = lock.lock() {
        if let Some((at, xml)) = map.get(&key) {
            if at.elapsed() < ATOM_CACHE_TTL {
                return Ok(xml.clone());
            }
        }
    }
    let atom_url = format!("https://github.com/{repo}/releases.atom");
    let xml = response_text(net, &atom_url, GITHUB_FEED_MAX_BYTES)?;
    if let Ok(mut map) = lock.lock() {
        if map.len() >= 16 {
            map.retain(|_, (at, _)| at.elapsed() < ATOM_CACHE_TTL);
        }
        map.insert(key, (Instant::now(), xml.clone()));
    }
    Ok(xml)
}

#[derive(Serialize, Debug, Clone)]
pub struct Note {
    pub version: String,
    pub body: String,
    pub date: String,
}

pub(crate) fn repo(t: Tool) -> Result<(&'static str, &'static str)> {
    t.spec()
        .github_release
        .ok_or_else(|| "该工具未配置 GitHub 发布页".into())
}

fn unescape_entities(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        if let Some(semi) = rest.as_bytes().iter().take(12).position(|&b| b == b';') {
            let entity = &rest[1..semi];
            let decoded = match entity {
                "lt" => Some('<'),
                "gt" => Some('>'),
                "amp" => Some('&'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "mdash" => Some('—'),
                "ndash" => Some('–'),
                "hellip" => Some('…'),
                "ldquo" => Some('“'),
                "rdquo" => Some('”'),
                "lsquo" => Some('‘'),
                "rsquo" => Some('’'),
                "times" => Some('×'),
                "rarr" => Some('→'),
                "copy" => Some('©'),
                s if s.starts_with("#x") || s.starts_with("#X") => {
                    u32::from_str_radix(&s[2..], 16).ok().and_then(char::from_u32)
                }
                s if s.starts_with('#') => s[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &rest[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &rest[1..];
    }
    out.push_str(rest);
    out
}

fn find_tag_end(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut quote: Option<u8> = None;
    for (i, &b) in bytes.iter().enumerate() {
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return Some(i),
            None => {}
        }
    }
    None
}

fn html_to_markdown(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    let mut in_pre = false;
    let mut in_code = false;
    let mut in_li = false;
    let mut skip_depth: Option<&'static str> = None;

    while !rest.is_empty() {
        if let Some(lt) = rest.find('<') {
            if lt > 0 && skip_depth.is_none() {
                let text = unescape_entities(&rest[..lt]);
                if in_pre {
                    out.push_str(&text);
                } else {
                    let mut prev_ws = out.ends_with([' ', '\n', '\t']) || out.is_empty();
                    for ch in text.chars() {
                        if ch.is_whitespace() {
                            if !prev_ws {
                                out.push(' ');
                                prev_ws = true;
                            }
                        } else {
                            out.push(ch);
                            prev_ws = false;
                        }
                    }
                }
            }
            rest = &rest[lt + 1..];
            let Some(gt) = find_tag_end(rest) else {
                break;
            };
            let raw_tag = rest[..gt].trim();
            rest = &rest[gt + 1..];
            if raw_tag.is_empty() || raw_tag.starts_with('!') || raw_tag.starts_with('?') {
                continue;
            }
            let closing = raw_tag.starts_with('/');
            let name = raw_tag
                .trim_start_matches('/')
                .split(|c: char| c.is_whitespace() || c == '/')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            if let Some(skip_tag) = skip_depth {
                if closing && name == skip_tag {
                    skip_depth = None;
                }
                continue;
            }
            match (name.as_str(), closing) {
                ("script", false) => {
                    skip_depth = Some("script");
                }
                ("style", false) => {
                    skip_depth = Some("style");
                }
                ("h1" | "h2" | "h3" | "h4" | "h5" | "h6", false) => {
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str("\n### ");
                }
                ("h1" | "h2" | "h3" | "h4" | "h5" | "h6", true) => {
                    out.push('\n');
                }
                ("li", false) => {
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str("- ");
                    in_li = true;
                }
                ("li", true) => {
                    in_li = false;
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
                ("p", false) => {
                    if !in_li && !out.is_empty() && !out.ends_with("\n\n") {
                        if !out.ends_with('\n') {
                            out.push('\n');
                        }
                        out.push('\n');
                    }
                }
                ("p", true) => {
                    if !in_li && !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
                ("br", _) => out.push('\n'),
                ("blockquote", false) => {
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str("> ");
                }
                ("blockquote", true) => out.push('\n'),
                ("pre", false) => {
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str("```\n");
                    in_pre = true;
                }
                ("pre", true) => {
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                    out.push_str("```\n");
                    in_pre = false;
                }
                ("code", false) if !in_pre => {
                    out.push('`');
                    in_code = true;
                }
                ("code", true) if !in_pre && in_code => {
                    out.push('`');
                    in_code = false;
                }
                ("strong" | "b", _) if !in_pre && !in_code => out.push_str("**"),
                _ => {}
            }
        } else {
            out.push_str(&unescape_entities(rest));
            break;
        }
    }

    let mut lines = Vec::new();
    let mut blank = false;
    for line in out.lines() {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            if !blank && !lines.is_empty() {
                lines.push(String::new());
                blank = true;
            }
        } else {
            lines.push(trimmed.to_owned());
            blank = false;
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

fn extract_tag_text<'a>(block: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}");
    let mut offset = 0usize;
    while let Some(rel) = block[offset..].find(&open) {
        let start = offset + rel;
        let after_open = &block[start + open.len()..];
        // Require a real tag name boundary after `<tag`.
        if !after_open
            .chars()
            .next()
            .is_some_and(|c| c == '>' || c == '/' || c.is_whitespace())
        {
            offset = start + open.len();
            continue;
        }
        let gt = find_tag_end(after_open)?;
        let body = &after_open[gt + 1..];
        let close = format!("</{tag}>");
        let end = body.find(&close)?;
        return Some(&body[..end]);
    }
    None
}

fn atom_entry_tag(id_text: &str) -> Option<&str> {
    // GitHub Atom <id>: tag:github.com,2008:Repository/<repo_id>/<tag_name>
    let after_repo = id_text.trim().split_once("Repository/")?.1;
    let (_, tag) = after_repo.split_once('/')?;
    Some(tag)
}

pub(crate) fn parse_github_atom(xml: &str, prefix: &str, version: &str) -> Option<Note> {
    let want_tag = format!("{prefix}{version}");
    let mut rest = xml;
    while let Some(start) = rest.find("<entry>") {
        rest = &rest[start + 7..];
        let Some(end) = rest.find("</entry>") else {
            break;
        };
        let entry = &rest[..end];
        rest = &rest[end + 8..];

        let Some(id_raw) = extract_tag_text(entry, "id") else {
            continue;
        };
        let id = unescape_entities(id_raw);
        let Some(tag) = atom_entry_tag(&id) else {
            continue;
        };
        if tag != want_tag {
            continue;
        }
        let date = extract_tag_text(entry, "updated")
            .map(|s| s.trim().to_owned())
            .unwrap_or_default();
        let content_escaped = extract_tag_text(entry, "content")?;
        let html = unescape_entities(content_escaped);
        let body = html_to_markdown(&html);
        if body.trim().is_empty() {
            return None;
        }
        return Some(Note {
            version: version.to_owned(),
            body,
            date,
        });
    }
    None
}

pub(crate) fn parse_github_tag_html(html: &str, version: &str) -> Option<Note> {
    // Find the release description container (<div ... class="...markdown-body...">...</div>).
    let marker = html.find("class=\"markdown-body")?;
    let div_start = html[..marker].rfind("<div")?;
    let after_start = &html[div_start..];
    let open_end = after_start.find('>')?;
    let scan = &after_start[open_end + 1..];
    let mut depth = 1usize;
    let mut pos = 0usize;
    while depth > 0 {
        let next_open = scan[pos..].find("<div");
        let next_close = scan[pos..].find("</div>")?;
        if let Some(o) = next_open {
            if o < next_close {
                depth += 1;
                pos += o + 4;
                continue;
            }
        }
        depth -= 1;
        if depth == 0 {
            let inner = &scan[..pos + next_close];
            let body = html_to_markdown(inner);
            if body.trim().is_empty() {
                return None;
            }
            let date = html[..div_start]
                .rsplit_once("datetime=\"")
                .and_then(|(_, tail)| tail.split('"').next())
                .map(str::to_owned)
                .unwrap_or_default();
            return Some(Note {
                version: version.to_owned(),
                body,
                date,
            });
        }
        pos += next_close + 6;
    }
    None
}

pub fn page(tool: Tool, s: &str) -> Result<String> {
    let (repo, p) = repo(tool)?;
    Ok(format!(
        "https://github.com/{repo}/releases/tag/{p}{}",
        stable(s)?
    ))
}

pub fn one(t: Tool, s: &str, net: &Network) -> Result<Note> {
    let ver = stable(s)?.to_string();
    let (repo, p) = repo(t)?;

    // 1. Prefer pre-cleaned Markdown JSON from the static summary host (no HTML scraping,
    // hot-fixable from CI whenever upstream release formatting changes).
    if let Ok(Some(note)) = crate::summaries::raw_note(t, &ver, net) {
        return Ok(note);
    }

    // 2. Fallback to github.com/<repo>/releases.atom (short repo-level cache, no api.github.com 60 req/hr limit).
    if let Ok(xml) = fetch_github_atom_cached(repo, net) {
        if let Some(note) = parse_github_atom(&xml, p, &ver) {
            return Ok(note);
        }
    }

    // 3. Fallback to the release tag web page for older versions outside the latest 10 Atom entries.
    let tag = format!("{p}{ver}")
        .replace('@', "%40")
        .replace('/', "%2F");
    let tag_url = format!("https://github.com/{repo}/releases/tag/{tag}");
    let html = response_text(net, &tag_url, GITHUB_FEED_MAX_BYTES)?;
    parse_github_tag_html(&html, &ver).ok_or_else(|| "暂无该版官方原文".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unrelated_tags() {
        let atom = r#"<feed>
<entry>
  <id>tag:github.com,2008:Repository/1246459259/kimi-code-desktop@2.10.2</id>
  <updated>2026-12-21T14:10:48Z</updated>
  <content type="html">&lt;p&gt;Desktop release&lt;/p&gt;</content>
</entry>
<entry>
  <id>tag:github.com,2008:Repository/1246459259/@moonshot-ai/kimi-code@2.10.2</id>
  <updated>2026-12-21T14:02:31Z</updated>
  <content type="html">&lt;h3&gt;Patch Changes&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;&lt;p&gt;Fixed &lt;code&gt;kimi upgrade&lt;/code&gt; handling.&lt;/p&gt;&lt;/li&gt;&lt;/ul&gt;</content>
</entry>
</feed>"#;
        let kimi_prefix = repo(Tool::Kimi).unwrap().1;
        let parsed = parse_github_atom(atom, kimi_prefix, "2.10.2").unwrap();
        assert_eq!(parsed.version, "2.10.2");
        assert_eq!(parsed.date, "2026-12-21T14:02:31Z");
        assert!(parsed.body.contains("### Patch Changes"));
        assert!(parsed.body.contains("- Fixed `kimi upgrade` handling."));
        assert!(!parsed.body.contains("Desktop release"));
        assert!(parse_github_atom(atom, kimi_prefix, "1.7.2").is_none());
        assert!(page(Tool::Codex, "../main").is_err());
        assert!(page(Tool::Agy, "../main").is_err());
    }

    #[test]
    fn parses_github_tag_page_markdown_body() {
        let html = r#"<html><body>
<relative-time datetime="2026-12-20T09:15:00Z">Dec 20</relative-time>
<div data-test-selector="body-content" class="markdown-body my-3">
  <h3>Highlights</h3>
  <div><ul><li>Added <strong>fast mode</strong> &amp; fixes.</li></ul></div>
</div>
<div class="footer">ignored</div>
</body></html>"#;
        let parsed = parse_github_tag_html(html, "2.6.5").unwrap();
        assert_eq!(parsed.version, "2.6.5");
        assert_eq!(parsed.date, "2026-12-20T09:15:00Z");
        assert!(parsed.body.contains("### Highlights"));
        assert!(parsed.body.contains("- Added **fast mode** & fixes."));
        assert!(!parsed.body.contains("ignored"));
    }

    #[test]
    fn html_to_markdown_skips_script_handles_quoted_gt_and_entities() {
        let html = r#"<p title="a > b">Fast &mdash; reliable &hellip;</p><script>alert("x")</script><style>.a{color:red}</style><p>Done &rarr; OK</p>"#;
        let md = html_to_markdown(html);
        assert!(md.contains("Fast — reliable …"));
        assert!(md.contains("Done → OK"));
        assert!(!md.contains("alert"));
        assert!(!md.contains("color:red"));
        assert!(!md.contains("title="));
    }

    #[test]
    fn unescape_entities_handles_multibyte_chars_near_entity() {
        // Exact sequence from OpenCode v2.6.7 Atom feed that previously panicked on byte index 12.
        let sample = "&lt;code&gt;Export → JSON&lt;/code&gt; and &lt;code&gt;Export → Markdown&lt;/code&gt;";
        let atom = format!(
            r#"<feed><entry><id>tag:github.com,2008:Repository/975734319/v2.6.7</id><updated>2026-12-22T10:06:34Z</updated><content type="html">{sample}</content></entry></feed>"#
        );
        let parsed = parse_github_atom(&atom, "v", "2.6.7").unwrap();
        assert!(parsed.body.contains("`Export → JSON`"));
        assert!(parsed.body.contains("`Export → Markdown`"));
        // Also cover trailing `&` with multi-byte text and no semicolon within 12 bytes.
        assert_eq!(unescape_entities("&你好世界测试长文本"), "&你好世界测试长文本");
    }

    #[test]
    fn parses_agy_github_atom_with_empty_prefix() {
        let atom = r#"<feed>
<entry>
  <id>tag:github.com,2008:Repository/1237979735/1.6.2</id>
  <updated>2026-12-22T07:01:54Z</updated>
  <content type="html">&lt;ul&gt;&lt;li&gt;Added &lt;code&gt;/rewind&lt;/code&gt; support.&lt;/li&gt;&lt;/ul&gt;</content>
</entry>
</feed>"#;
        let (repo_slug, prefix) = repo(Tool::Agy).unwrap();
        assert_eq!(repo_slug, "google-antigravity/antigravity-cli");
        assert_eq!(prefix, "");
        assert_eq!(
            page(Tool::Agy, "1.6.2").unwrap(),
            "https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.2"
        );
        let parsed = parse_github_atom(atom, prefix, "1.6.2").unwrap();
        assert_eq!(parsed.version, "1.6.2");
        assert_eq!(parsed.date, "2026-12-22T07:01:54Z");
        assert!(parsed.body.contains("`/rewind`"));
    }
}
