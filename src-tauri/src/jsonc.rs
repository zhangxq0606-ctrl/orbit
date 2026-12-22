//! Zero-dependency lossless JSONC parser and byte-span patcher.
//! Handles UTF-8 BOM, line/block comments, trailing commas, and preserves inline comments
//! attached to trailing properties when appending new keys.

use crate::engine::Result;
use serde_json::Value;

pub(crate) fn strip_jsonc(raw: &str) -> String {
    let raw = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
    let bytes = raw.as_bytes();
    let len = bytes.len();
    let mut no_comments = String::with_capacity(len);
    let mut i = 0;
    while i < len {
        let b = bytes[i];
        if b == b'"' {
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    i += 2;
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            no_comments.push_str(&raw[start..i.min(len)]);
        } else if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
        } else if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    no_comments.push('\n');
                }
                i += 1;
            }
            i = (i + 2).min(len);
        } else {
            let ch = raw[i..].chars().next().unwrap();
            no_comments.push(ch);
            i += ch.len_utf8();
        }
    }

    // Strip trailing commas before `}` or `]`.
    let b2 = no_comments.as_bytes();
    let l2 = b2.len();
    let mut out = String::with_capacity(l2);
    let mut j = 0;
    while j < l2 {
        if b2[j] == b'"' {
            let start = j;
            j += 1;
            while j < l2 {
                if b2[j] == b'\\' {
                    j += 2;
                } else if b2[j] == b'"' {
                    j += 1;
                    break;
                } else {
                    j += 1;
                }
            }
            out.push_str(&no_comments[start..j.min(l2)]);
        } else if b2[j] == b',' {
            let mut k = j + 1;
            while k < l2 && matches!(b2[k], b' ' | b'\t' | b'\r' | b'\n') {
                k += 1;
            }
            if k < l2 && matches!(b2[k], b'}' | b']') {
                j += 1;
                continue;
            }
            out.push(',');
            j += 1;
        } else {
            let ch = no_comments[j..].chars().next().unwrap();
            out.push(ch);
            j += ch.len_utf8();
        }
    }
    out
}

fn skip_ws_and_comments(bytes: &[u8], mut i: usize) -> usize {
    let len = bytes.len();
    if i == 0 && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        i = 3;
    }
    while i < len {
        match bytes[i] {
            b' ' | b'\t' | b'\r' | b'\n' => i += 1,
            b'/' if i + 1 < len && bytes[i + 1] == b'/' => {
                i += 2;
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if i + 1 < len && bytes[i + 1] == b'*' => {
                i += 2;
                while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                    i += 1;
                }
                i = (i + 2).min(len);
            }
            _ => break,
        }
    }
    i
}

fn scan_string(raw: &str, start: usize) -> Result<(String, usize)> {
    let bytes = raw.as_bytes();
    if bytes.get(start) != Some(&b'"') {
        return Err("JSONC 预期字符串".into());
    }
    let mut i = start + 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 2;
        } else if bytes[i] == b'"' {
            let decoded: String =
                serde_json::from_str(&raw[start..=i]).map_err(|_| "JSONC 字符串转义异常")?;
            return Ok((decoded, i + 1));
        } else {
            i += 1;
        }
    }
    Err("JSONC 字符串未闭合".into())
}

fn scan_value_span(raw: &str, start: usize) -> Result<(usize, usize)> {
    let bytes = raw.as_bytes();
    let i = skip_ws_and_comments(bytes, start);
    if i >= bytes.len() {
        return Err("JSONC 缺少值".into());
    }
    match bytes[i] {
        b'"' => {
            let (_, end) = scan_string(raw, i)?;
            Ok((i, end))
        }
        b'{' | b'[' => {
            let open = bytes[i];
            let close = if open == b'{' { b'}' } else { b']' };
            let mut depth = 0usize;
            let mut p = i;
            while p < bytes.len() {
                p = skip_ws_and_comments(bytes, p);
                if p >= bytes.len() {
                    break;
                }
                match bytes[p] {
                    b'"' => {
                        let (_, end) = scan_string(raw, p)?;
                        p = end;
                    }
                    b if b == open => {
                        depth += 1;
                        p += 1;
                    }
                    b if b == close => {
                        depth -= 1;
                        p += 1;
                        if depth == 0 {
                            return Ok((i, p));
                        }
                    }
                    _ => p += 1,
                }
            }
            Err("JSONC 容器未闭合".into())
        }
        _ => {
            let mut p = i;
            while p < bytes.len()
                && !matches!(
                    bytes[p],
                    b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n' | b'/'
                )
            {
                p += 1;
            }
            Ok((i, p))
        }
    }
}

struct ObjectProp {
    key: String,
    key_start: usize,
    val_start: usize,
    val_end: usize,
}

fn parse_object_props(raw: &str, obj_start: usize, obj_end: usize) -> Result<Vec<ObjectProp>> {
    let bytes = raw.as_bytes();
    if bytes.get(obj_start) != Some(&b'{') || bytes.get(obj_end.saturating_sub(1)) != Some(&b'}') {
        return Err("目标节点不是 JSON 对象".into());
    }
    let mut props = Vec::new();
    let mut p = obj_start + 1;
    let limit = obj_end - 1;
    loop {
        p = skip_ws_and_comments(bytes, p);
        if p >= limit {
            break;
        }
        if bytes[p] == b',' {
            p += 1;
            continue;
        }
        let key_start = p;
        let (key, after_key) = scan_string(raw, p)?;
        let colon = skip_ws_and_comments(bytes, after_key);
        if bytes.get(colon) != Some(&b':') {
            return Err("JSONC 缺少冒号".into());
        }
        let (val_start, val_end) = scan_value_span(raw, colon + 1)?;
        props.push(ObjectProp {
            key,
            key_start,
            val_start,
            val_end,
        });
        p = skip_ws_and_comments(bytes, val_end);
        if p < limit && bytes[p] == b',' {
            p += 1;
        }
    }
    Ok(props)
}

fn line_indent_at(raw: &str, pos: usize) -> String {
    let before = &raw[..pos];
    let line_start = before.rfind('\n').map(|i| i + 1).unwrap_or(0);
    before[line_start..]
        .chars()
        .take_while(|c| *c == ' ' || *c == '\t')
        .collect()
}

fn build_nested_json_fragment(keys: &[&str], val_literal: &str, indent: &str, nl: &str) -> String {
    let k = serde_json::to_string(keys[0]).unwrap();
    if keys.len() == 1 {
        return format!("{indent}{k}: {val_literal}");
    }
    let child_indent = format!("{indent}  ");
    let inner = build_nested_json_fragment(&keys[1..], val_literal, &child_indent, nl);
    format!("{indent}{k}: {{{nl}{inner}{nl}{indent}}}")
}

/// Advance past optional horizontal whitespace and a same-line `// ...` or `/* ... */` comment,
/// stopping right before `\r` / `\n` or `close_pos` so inline comments stay attached to their property.
fn same_line_comment_end(bytes: &[u8], mut pos: usize, close_pos: usize) -> usize {
    let start = pos;
    while pos < close_pos && matches!(bytes[pos], b' ' | b'\t') {
        pos += 1;
    }
    if pos + 1 < close_pos && bytes[pos] == b'/' && bytes[pos + 1] == b'/' {
        pos += 2;
        while pos < close_pos && bytes[pos] != b'\r' && bytes[pos] != b'\n' {
            pos += 1;
        }
        return pos;
    }
    if pos + 1 < close_pos && bytes[pos] == b'/' && bytes[pos + 1] == b'*' {
        let mut p = pos + 2;
        while p + 1 < close_pos && !(bytes[p] == b'*' && bytes[p + 1] == b'/') {
            if bytes[p] == b'\n' {
                return start;
            }
            p += 1;
        }
        if p + 1 < close_pos {
            return p + 2;
        }
    }
    start
}

pub(crate) fn jsonc_set_path(raw: &str, path: &[&str], val_literal: &str) -> Result<String> {
    if path.is_empty() {
        return Err("配置路径不能为空".into());
    }
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let (mut cur_start, mut cur_end) = scan_value_span(raw, 0)?;

    for (depth, key) in path.iter().enumerate() {
        let props = parse_object_props(raw, cur_start, cur_end)?;
        let matches: Vec<&ObjectProp> = props.iter().filter(|p| p.key == *key).collect();
        if matches.len() > 1 {
            return Err(format!("配置对象中存在重复键 \"{key}\"，请先手工清理重复字段后再保存"));
        }
        if let Some(found) = matches.first().copied() {
            if depth + 1 == path.len() {
                let mut out = String::with_capacity(raw.len() + val_literal.len());
                out.push_str(&raw[..found.val_start]);
                out.push_str(val_literal);
                out.push_str(&raw[found.val_end..]);
                serde_json::from_str::<Value>(&strip_jsonc(&out))
                    .map_err(|_| "修补后 JSONC 校验失败")?;
                return Ok(out);
            }
            cur_start = found.val_start;
            cur_end = found.val_end;
        } else {
            let remaining = &path[depth..];
            let close_pos = cur_end - 1;
            let parent_indent = line_indent_at(raw, cur_start);
            let child_indent = format!("{parent_indent}  ");
            let fragment = build_nested_json_fragment(remaining, val_literal, &child_indent, nl);

            let out = if let Some(last) = props.last() {
                let bytes = raw.as_bytes();
                let check = skip_ws_and_comments(bytes, last.val_end);
                let has_comma = check < close_pos && bytes[check] == b',';
                if has_comma {
                    let after_comma = check + 1;
                    let insert_at = same_line_comment_end(bytes, after_comma, close_pos);
                    format!(
                        "{}{nl}{fragment}{}",
                        &raw[..insert_at],
                        &raw[insert_at..]
                    )
                } else {
                    // Place comma right after value (before any inline `//` comment), then insert
                    // the new property on the line *after* the inline comment.
                    let comment_end = same_line_comment_end(bytes, last.val_end, close_pos);
                    format!(
                        "{},{}{nl}{fragment}{}",
                        &raw[..last.val_end],
                        &raw[last.val_end..comment_end],
                        &raw[comment_end..]
                    )
                }
            } else {
                format!(
                    "{}{nl}{fragment}{nl}{parent_indent}{}",
                    &raw[..close_pos],
                    &raw[close_pos..]
                )
            };

            serde_json::from_str::<Value>(&strip_jsonc(&out))
                .map_err(|_| "插入字段后 JSONC 校验失败")?;
            return Ok(out);
        }
    }
    Err("未能定位目标配置节点".into())
}

fn expand_whole_line_span(
    raw: &str,
    start: usize,
    end: usize,
    close_pos: usize,
) -> Option<(usize, usize)> {
    let bytes = raw.as_bytes();
    let line_start = raw[..start].rfind('\n').map(|i| i + 1).unwrap_or(0);
    if !bytes[line_start..start]
        .iter()
        .all(|b| matches!(b, b' ' | b'\t'))
    {
        return None;
    }
    let mut line_end = same_line_comment_end(bytes, end, close_pos);
    while line_end < close_pos && matches!(bytes[line_end], b' ' | b'\t') {
        line_end += 1;
    }
    if line_end < close_pos && bytes[line_end] == b'\r' {
        line_end += 1;
    }
    if line_end < close_pos && bytes[line_end] == b'\n' {
        return Some((line_start, line_end + 1));
    }
    None
}

pub(crate) fn jsonc_remove_path(raw: &str, path: &[&str]) -> Result<String> {
    if path.is_empty() {
        return Err("配置路径不能为空".into());
    }
    let bytes = raw.as_bytes();
    let (mut cur_start, mut cur_end) = scan_value_span(raw, 0)?;

    for (depth, key) in path.iter().enumerate() {
        let props = parse_object_props(raw, cur_start, cur_end)?;
        let matches: Vec<(usize, &ObjectProp)> = props
            .iter()
            .enumerate()
            .filter(|(_, p)| p.key == *key)
            .collect();
        if matches.len() > 1 {
            return Err(format!(
                "配置对象中存在重复键 \"{key}\"，请先手工清理重复字段后再保存"
            ));
        }
        let Some((idx, found)) = matches.first().copied() else {
            return Ok(raw.to_string());
        };
        if depth + 1 < path.len() {
            cur_start = found.val_start;
            cur_end = found.val_end;
            continue;
        }

        let close_pos = cur_end - 1;
        let after_val = skip_ws_and_comments(bytes, found.val_end);
        let has_trailing_comma = after_val < close_pos && bytes[after_val] == b',';

        let out = if has_trailing_comma {
            let mut end = after_val + 1;
            let (del_start, del_end) =
                if let Some(span) = expand_whole_line_span(raw, found.key_start, end, close_pos) {
                    span
                } else {
                    while end < close_pos && matches!(bytes[end], b' ' | b'\t') {
                        end += 1;
                    }
                    (found.key_start, end)
                };
            format!("{}{}", &raw[..del_start], &raw[del_end..])
        } else if idx == 0 {
            let (del_start, del_end) =
                expand_whole_line_span(raw, found.key_start, found.val_end, close_pos)
                    .unwrap_or((found.key_start, found.val_end));
            format!("{}{}", &raw[..del_start], &raw[del_end..])
        } else {
            let prev = &props[idx - 1];
            let prev_comma = skip_ws_and_comments(bytes, prev.val_end);
            let (del_start, del_end) =
                expand_whole_line_span(raw, found.key_start, found.val_end, close_pos)
                    .unwrap_or((found.key_start, found.val_end));
            if prev_comma < del_start && bytes[prev_comma] == b',' {
                let between = &bytes[prev_comma + 1..del_start];
                if between
                    .iter()
                    .all(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
                    && !between.contains(&b'\n')
                {
                    format!("{}{}", &raw[..prev_comma], &raw[del_end..])
                } else {
                    format!(
                        "{}{}{}",
                        &raw[..prev_comma],
                        &raw[prev_comma + 1..del_start],
                        &raw[del_end..]
                    )
                }
            } else {
                format!("{}{}", &raw[..del_start], &raw[del_end..])
            }
        };

        serde_json::from_str::<Value>(&strip_jsonc(&out))
            .map_err(|_| "移除字段后 JSONC 校验失败")?;
        return Ok(out);
    }
    Ok(raw.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_utf8_bom_without_error() {
        let raw = "\u{FEFF}{\n  // top comment\n  \"compaction\": {\n    \"auto\": true\n  }\n}\n";
        let updated = jsonc_set_path(raw, &["compaction", "buffer"], "\"15%\"").unwrap();
        let val: Value = serde_json::from_str(&strip_jsonc(&updated)).unwrap();
        assert_eq!(val["compaction"]["auto"], true);
        assert_eq!(val["compaction"]["buffer"], "15%");
        assert!(updated.contains("// top comment"));
    }

    #[test]
    fn keeps_inline_line_comments_attached_to_original_property() {
        let no_comma = "{\n  \"compaction\": {\n    \"auto\": true // keep auto on\n  }\n}\n";
        let out1 = jsonc_set_path(no_comma, &["compaction", "buffer"], "\"15%\"").unwrap();
        assert!(
            out1.contains("\"auto\": true, // keep auto on\n    \"buffer\": \"15%\""),
            "unexpected layout:\n{out1}"
        );

        let with_comma = "{\n  \"compaction\": {\n    \"auto\": true, // keep auto on\n  }\n}\n";
        let out2 = jsonc_set_path(with_comma, &["compaction", "buffer"], "\"15%\"").unwrap();
        assert!(
            out2.contains("\"auto\": true, // keep auto on\n    \"buffer\": \"15%\""),
            "unexpected layout:\n{out2}"
        );
    }

    #[test]
    fn rejects_duplicate_keys_on_target_path() {
        let dup = "{\n  \"compaction\": {\n    \"auto\": true,\n    \"auto\": false\n  }\n}\n";
        let err = jsonc_set_path(dup, &["compaction", "auto"], "true").unwrap_err();
        assert!(err.contains("重复键"));
    }

    #[test]
    fn removes_key_preserving_comments_and_json_validity() {
        let multi = "{\n  // keep top\n  \"compaction\": {\n    \"auto\": true, // keep auto\n    \"buffer\": \"15%\"\n  }\n}\n";
        let out = jsonc_remove_path(multi, &["compaction", "buffer"]).unwrap();
        let val: Value = serde_json::from_str(&strip_jsonc(&out)).unwrap();
        assert_eq!(val["compaction"]["auto"], true);
        assert!(val["compaction"].get("buffer").is_none());
        assert!(out.contains("// keep top"));
        assert!(out.contains("// keep auto"));

        let first = "{\n  \"compaction\": {\n    \"buffer\": \"20%\",\n    \"auto\": false\n  }\n}\n";
        let out2 = jsonc_remove_path(first, &["compaction", "buffer"]).unwrap();
        let val2: Value = serde_json::from_str(&strip_jsonc(&out2)).unwrap();
        assert_eq!(val2["compaction"]["auto"], false);
        assert!(val2["compaction"].get("buffer").is_none());

        let single = r#"{"compaction":{"auto":true,"buffer":"10%"}}"#;
        let out3 = jsonc_remove_path(single, &["compaction", "buffer"]).unwrap();
        assert_eq!(out3, r#"{"compaction":{"auto":true}}"#);

        // Idempotent when absent
        let out4 = jsonc_remove_path(&out3, &["compaction", "buffer"]).unwrap();
        assert_eq!(out4, out3);
    }
}
