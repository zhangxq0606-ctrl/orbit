use crate::engine::Result;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    env, fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexModelItem {
    pub slug: String,
    pub display_name: String,
    pub current: bool,
    pub current_window: u64,
    pub compact_limit: Option<u64>,
    pub default_window: u64,
    pub max_window: u64,
    pub preset: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexContextState {
    pub cache_exists: bool,
    pub catalog_exists: bool,
    pub config_exists: bool,
    pub catalog_path: String,
    pub config_path: String,
    pub mounted: bool,
    pub mounted_other: Option<String>,
    pub global_overrides: Vec<String>,
    pub current_model: Option<String>,
    pub models: Vec<CodexModelItem>,
    pub stale_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeModelItem {
    pub provider_id: String,
    pub model_id: String,
    pub full_id: String,
    pub display_name: String,
    pub current: bool,
    pub context_limit: Option<u64>,
    pub output_limit: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeContextState {
    pub exists: bool,
    pub config_path: String,
    pub compaction_auto: bool,
    pub keep_tokens: Option<u64>,
    pub current_model: Option<String>,
    pub models: Vec<OpenCodeModelItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KimiContextState {
    pub exists: bool,
    pub config_path: String,
    pub compaction_trigger_ratio: Option<f64>,
    pub reserved_context_size: Option<u64>,
}

fn home_dir() -> Result<PathBuf> {
    env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "无法定位用户主目录".into())
}

fn write_atomic(path: &Path, content: &str) -> Result<()> {
    let parent = path.parent().ok_or("无效的目标路径")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建配置目录")?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let tmp = parent.join(format!(".{name}.orbit-{}-{stamp}.tmp", std::process::id()));
    fs::write(&tmp, content.as_bytes()).map_err(|_| "写入临时配置文件失败")?;
    if fs::rename(&tmp, path).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err("原子替换配置文件失败，请检查文件是否被占用".into());
    }
    Ok(())
}

/* ==================== Codex ==================== */

fn normalize_path_key(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix(r"\\?\")
        .or_else(|| trimmed.strip_prefix("//?/"))
        .unwrap_or(trimmed);
    let unified = stripped.replace('/', "\\");
    if cfg!(windows) {
        unified.to_lowercase()
    } else {
        unified
    }
}

fn parse_toml_string_value(raw: &str) -> Option<String> {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix('\'') {
        let end = rest.find('\'')?;
        return Some(rest[..end].to_string());
    }
    if let Some(rest) = s.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => return Some(out),
                '\\' => match chars.next()? {
                    '\\' => out.push('\\'),
                    '"' => out.push('"'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    other => {
                        out.push('\\');
                        out.push(other);
                    }
                },
                other => out.push(other),
            }
        }
    }
    None
}

fn strip_toml_inline_comment(raw: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (idx, ch) in raw.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            }
        } else {
            match ch {
                '"' => in_double = true,
                '\'' => in_single = true,
                '#' => return raw[..idx].trim(),
                _ => {}
            }
        }
    }
    raw.trim()
}

struct CodexTomlMeta {
    current_model: Option<String>,
    catalog_json: Option<String>,
    global_overrides: Vec<String>,
}

fn inspect_codex_toml(raw: &str) -> CodexTomlMeta {
    let mut meta = CodexTomlMeta {
        current_model: None,
        catalog_json: None,
        global_overrides: Vec::new(),
    };
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            break;
        }
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let val = strip_toml_inline_comment(v);
        match key {
            "model" => {
                if let Some(m) = parse_toml_string_value(val) {
                    meta.current_model = Some(m);
                }
            }
            "model_catalog_json" => {
                if let Some(p) = parse_toml_string_value(val) {
                    meta.catalog_json = Some(p);
                }
            }
            "model_context_window" | "model_auto_compact_token_limit" => {
                if !meta.global_overrides.iter().any(|x| x == key) {
                    meta.global_overrides.push(key.to_string());
                }
            }
            _ => {}
        }
    }
    meta
}

fn read_json_value(path: &Path) -> Result<Value> {
    let raw = fs::read_to_string(path).map_err(|_| "读取配置文件失败")?;
    serde_json::from_str(&raw).map_err(|_| "JSON 配置文件格式异常".into())
}

fn codex_inspect_in(home: &Path) -> Result<CodexContextState> {
    let codex_dir = home.join(".codex");
    let cache_path = codex_dir.join("models_cache.json");
    let catalog_path = codex_dir.join("model-catalog.json");
    let config_path = codex_dir.join("config.toml");

    let cache_exists = cache_path.is_file();
    let catalog_exists = catalog_path.is_file();
    let config_exists = config_path.is_file();

    let toml_meta = if config_exists {
        fs::read_to_string(&config_path)
            .map(|s| inspect_codex_toml(&s))
            .unwrap_or(CodexTomlMeta {
                current_model: None,
                catalog_json: None,
                global_overrides: Vec::new(),
            })
    } else {
        CodexTomlMeta {
            current_model: None,
            catalog_json: None,
            global_overrides: Vec::new(),
        }
    };

    let expected_key = normalize_path_key(&catalog_path.to_string_lossy());
    let (mounted, mounted_other) = match &toml_meta.catalog_json {
        Some(configured) => {
            if normalize_path_key(configured) == expected_key {
                (true, None)
            } else {
                (false, Some(configured.clone()))
            }
        }
        None => (false, None),
    };

    let cache_models: Vec<Value> = if cache_exists {
        read_json_value(&cache_path)
            .ok()
            .and_then(|v| v.get("models").and_then(|m| m.as_array()).cloned())
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let catalog_models: Vec<Value> = if catalog_exists {
        read_json_value(&catalog_path)
            .ok()
            .and_then(|v| v.get("models").and_then(|m| m.as_array()).cloned())
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let mut catalog_map: HashMap<String, &Value> = HashMap::new();
    for m in &catalog_models {
        if let Some(slug) = m.get("slug").and_then(|s| s.as_str()) {
            catalog_map.insert(slug.to_string(), m);
        }
    }

    let source_list = if !cache_models.is_empty() {
        &cache_models
    } else {
        &catalog_models
    };

    let mut stale_count = 0usize;
    let mut rows: Vec<(u64, CodexModelItem)> = Vec::new();
    for m in source_list {
        let Some(slug) = m.get("slug").and_then(|s| s.as_str()) else {
            continue;
        };
        let is_current = toml_meta.current_model.as_deref() == Some(slug);
        let visible = m
            .get("visibility")
            .and_then(|v| v.as_str())
            .map(|v| v == "list")
            .unwrap_or(true);
        if !visible && !is_current {
            continue;
        }
        if catalog_exists && !catalog_map.contains_key(slug) {
            stale_count += 1;
        }
        let default_window = m
            .get("context_window")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let max_window = m
            .get("max_context_window")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let display_name = m
            .get("display_name")
            .and_then(|v| v.as_str())
            .unwrap_or(slug)
            .to_string();
        let priority = m
            .get("priority")
            .and_then(|v| v.as_u64())
            .unwrap_or(999);

        let cat_entry = catalog_map.get(slug).copied();
        let current_window = cat_entry
            .and_then(|c| c.get("context_window").and_then(|v| v.as_u64()))
            .unwrap_or(default_window);
        let compact_limit = cat_entry
            .and_then(|c| c.get("auto_compact_token_limit").and_then(|v| v.as_u64()));

        let preset = if current_window == 256_000 && compact_limit == Some(220_000) {
            "256"
        } else if current_window == 512_000 && compact_limit == Some(440_000) {
            "512"
        } else if current_window == default_window && compact_limit.is_none() {
            "default"
        } else {
            "custom"
        }
        .to_string();

        rows.push((
            priority,
            CodexModelItem {
                slug: slug.to_string(),
                display_name,
                current: is_current,
                current_window,
                compact_limit,
                default_window,
                max_window,
                preset,
            },
        ));
    }

    rows.sort_by(|(pa, a), (pb, b)| {
        b.current
            .cmp(&a.current)
            .then_with(|| pa.cmp(pb))
            .then_with(|| a.slug.cmp(&b.slug))
    });

    Ok(CodexContextState {
        cache_exists,
        catalog_exists,
        config_exists,
        catalog_path: catalog_path.to_string_lossy().into_owned(),
        config_path: config_path.to_string_lossy().into_owned(),
        mounted,
        mounted_other,
        global_overrides: toml_meta.global_overrides,
        current_model: toml_meta.current_model,
        models: rows.into_iter().map(|(_, m)| m).collect(),
        stale_count,
    })
}

fn codex_sync_in(home: &Path) -> Result<CodexContextState> {
    let codex_dir = home.join(".codex");
    let cache_path = codex_dir.join("models_cache.json");
    let catalog_path = codex_dir.join("model-catalog.json");
    if !cache_path.is_file() {
        return Err("未找到 Codex 模型缓存 models_cache.json，请先启动一次 Codex".into());
    }
    let cache_val = read_json_value(&cache_path)?;
    let mut cache_models = cache_val
        .get("models")
        .and_then(|m| m.as_array())
        .cloned()
        .ok_or("models_cache.json 缺少 models 字段")?;

    let mut old_overrides: HashMap<String, (u64, Option<u64>)> = HashMap::new();
    if catalog_path.is_file() {
        if let Ok(old_val) = read_json_value(&catalog_path) {
            if let Some(arr) = old_val.get("models").and_then(|m| m.as_array()) {
                for m in arr {
                    if let (Some(slug), Some(win)) = (
                        m.get("slug").and_then(|s| s.as_str()),
                        m.get("context_window").and_then(|v| v.as_u64()),
                    ) {
                        let ac = m.get("auto_compact_token_limit").and_then(|v| v.as_u64());
                        old_overrides.insert(slug.to_string(), (win, ac));
                    }
                }
            }
        }
    }

    for item in &mut cache_models {
        let Some(obj) = item.as_object_mut() else {
            continue;
        };
        let Some(slug) = obj.get("slug").and_then(|s| s.as_str()).map(str::to_string) else {
            continue;
        };
        let default_win = obj.get("context_window").and_then(|v| v.as_u64());
        if let Some((prev_win, prev_ac)) = old_overrides.get(&slug) {
            let customized = prev_ac.is_some() || default_win != Some(*prev_win);
            if customized {
                obj.insert("context_window".into(), Value::from(*prev_win));
                if let Some(ac) = prev_ac {
                    obj.insert("auto_compact_token_limit".into(), Value::from(*ac));
                }
            }
        }
    }

    let payload = serde_json::json!({ "models": cache_models });
    let serialized = serde_json::to_string(&payload).map_err(|_| "序列化模型目录失败")?;
    write_atomic(&catalog_path, &serialized)?;
    codex_inspect_in(home)
}

fn codex_set_model_in(home: &Path, slug: &str, preset: &str) -> Result<CodexContextState> {
    if !matches!(preset, "256" | "512" | "default") {
        return Err("不支持的档位，可选 256 / 512 / default".into());
    }
    let codex_dir = home.join(".codex");
    let cache_path = codex_dir.join("models_cache.json");
    let catalog_path = codex_dir.join("model-catalog.json");

    if !catalog_path.is_file() {
        codex_sync_in(home)?;
    }

    let cache_defaults: HashMap<String, Value> = if cache_path.is_file() {
        read_json_value(&cache_path)
            .ok()
            .and_then(|v| v.get("models").and_then(|m| m.as_array()).cloned())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|m| {
                let s = m.get("slug").and_then(|v| v.as_str())?.to_string();
                Some((s, m))
            })
            .collect()
    } else {
        HashMap::new()
    };

    let mut catalog = read_json_value(&catalog_path)?;
    let models = catalog
        .get_mut("models")
        .and_then(|m| m.as_array_mut())
        .ok_or("model-catalog.json 格式异常")?;

    if !models
        .iter()
        .any(|m| m.get("slug").and_then(|s| s.as_str()) == Some(slug))
    {
        if let Some(from_cache) = cache_defaults.get(slug) {
            models.push(from_cache.clone());
        } else {
            return Err(format!("模型目录中未找到 {slug}").into());
        }
    }

    let target = models
        .iter_mut()
        .find(|m| m.get("slug").and_then(|s| s.as_str()) == Some(slug))
        .and_then(|v| v.as_object_mut())
        .ok_or("目标模型条目异常")?;

    let max_win = target
        .get("max_context_window")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    match preset {
        "256" => {
            if max_win > 0 && 256_000 > max_win {
                return Err(format!("256k 超过 {slug} 的上限 {}k", max_win / 1000).into());
            }
            target.insert("context_window".into(), Value::from(256_000u64));
            target.insert("auto_compact_token_limit".into(), Value::from(220_000u64));
        }
        "512" => {
            if max_win > 0 && 512_000 > max_win {
                return Err(format!("512k 超过 {slug} 的上限 {}k", max_win / 1000).into());
            }
            target.insert("context_window".into(), Value::from(512_000u64));
            target.insert("auto_compact_token_limit".into(), Value::from(440_000u64));
        }
        "default" => {
            if let Some(def_win) = cache_defaults
                .get(slug)
                .and_then(|m| m.get("context_window"))
                .and_then(|v| v.as_u64())
            {
                target.insert("context_window".into(), Value::from(def_win));
            }
            target.remove("auto_compact_token_limit");
        }
        _ => unreachable!(),
    }

    let serialized = serde_json::to_string(&catalog).map_err(|_| "序列化模型目录失败")?;
    write_atomic(&catalog_path, &serialized)?;
    codex_inspect_in(home)
}

/* ==================== OpenCode (Lossless JSONC) ==================== */

fn strip_jsonc(raw: &str) -> String {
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

    /* 去除对象/数组末尾悬空逗号 */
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
        let (key, after_key) = scan_string(raw, p)?;
        let colon = skip_ws_and_comments(bytes, after_key);
        if bytes.get(colon) != Some(&b':') {
            return Err("JSONC 缺少冒号".into());
        }
        let (val_start, val_end) = scan_value_span(raw, colon + 1)?;
        props.push(ObjectProp {
            key,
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

fn jsonc_set_path(raw: &str, path: &[&str], val_literal: &str) -> Result<String> {
    if path.is_empty() {
        return Err("配置路径不能为空".into());
    }
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let (mut cur_start, mut cur_end) = scan_value_span(raw, 0)?;

    for (depth, key) in path.iter().enumerate() {
        let props = parse_object_props(raw, cur_start, cur_end)?;
        if let Some(found) = props.iter().find(|p| p.key == *key) {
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
                let mut check = skip_ws_and_comments(bytes, last.val_end);
                let has_comma = check < close_pos && bytes[check] == b',';
                if has_comma {
                    check += 1;
                }
                let insert_at = if has_comma { check } else { last.val_end };
                let comma = if has_comma { "" } else { "," };
                format!(
                    "{}{comma}{nl}{fragment}{}",
                    &raw[..insert_at],
                    &raw[insert_at..]
                )
            } else {
                format!(
                    "{}{nl}{fragment}{nl}{parent_indent}{}",
                    &raw[..cur_start + 1],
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

fn opencode_config_path(home: &Path) -> PathBuf {
    let dir = home.join(".config").join("opencode");
    let jsonc = dir.join("opencode.jsonc");
    if jsonc.is_file() {
        return jsonc;
    }
    let json = dir.join("opencode.json");
    if json.is_file() {
        return json;
    }
    jsonc
}

fn opencode_inspect_in(home: &Path) -> Result<OpenCodeContextState> {
    let path = opencode_config_path(home);
    if !path.is_file() {
        return Ok(OpenCodeContextState {
            exists: false,
            config_path: path.to_string_lossy().into_owned(),
            compaction_auto: true,
            keep_tokens: None,
            current_model: None,
            models: Vec::new(),
        });
    }
    let raw = fs::read_to_string(&path).map_err(|_| "无法读取 OpenCode 配置文件")?;
    let val: Value =
        serde_json::from_str(&strip_jsonc(&raw)).map_err(|_| "OpenCode 配置文件解析失败")?;

    let compaction_auto = val
        .get("compaction")
        .and_then(|c| c.get("auto"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let keep_tokens = val
        .get("compaction")
        .and_then(|c| c.get("keep"))
        .and_then(|k| k.get("tokens"))
        .and_then(|v| v.as_u64());
    let current_model = val
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let mut models = Vec::new();
    if let Some(providers) = val.get("provider").and_then(|p| p.as_object()) {
        for (pid, pval) in providers {
            if let Some(mobj) = pval.get("models").and_then(|m| m.as_object()) {
                for (mid, mval) in mobj {
                    let full_id = format!("{pid}/{mid}");
                    let display_name = mval
                        .get("name")
                        .and_then(|n| n.as_str())
                        .unwrap_or(&full_id)
                        .to_string();
                    let context_limit = mval
                        .get("limit")
                        .and_then(|l| l.get("context"))
                        .and_then(|v| v.as_u64());
                    let output_limit = mval
                        .get("limit")
                        .and_then(|l| l.get("output"))
                        .and_then(|v| v.as_u64());
                    let current = current_model.as_deref() == Some(full_id.as_str());
                    models.push(OpenCodeModelItem {
                        provider_id: pid.clone(),
                        model_id: mid.clone(),
                        full_id,
                        display_name,
                        current,
                        context_limit,
                        output_limit,
                    });
                }
            }
        }
    }
    models.sort_by(|a, b| {
        b.current
            .cmp(&a.current)
            .then_with(|| a.full_id.cmp(&b.full_id))
    });

    Ok(OpenCodeContextState {
        exists: true,
        config_path: path.to_string_lossy().into_owned(),
        compaction_auto,
        keep_tokens,
        current_model,
        models,
    })
}

fn opencode_set_compaction_in(
    home: &Path,
    auto: Option<bool>,
    keep_tokens: Option<u64>,
) -> Result<OpenCodeContextState> {
    let path = opencode_config_path(home);
    let mut raw = if path.is_file() {
        fs::read_to_string(&path).map_err(|_| "无法读取 OpenCode 配置文件")?
    } else {
        "{\n  \"$schema\": \"https://opencode.ai/config.json\"\n}\n".to_string()
    };
    if let Some(a) = auto {
        raw = jsonc_set_path(&raw, &["compaction", "auto"], if a { "true" } else { "false" })?;
    }
    if let Some(tokens) = keep_tokens {
        if !(1_000..=500_000).contains(&tokens) {
            return Err("保留上下文大小超出合理范围".into());
        }
        raw = jsonc_set_path(&raw, &["compaction", "keep", "tokens"], &tokens.to_string())?;
    }
    write_atomic(&path, &raw)?;
    opencode_inspect_in(home)
}

fn opencode_set_model_context_in(
    home: &Path,
    provider_id: &str,
    model_id: &str,
    context_limit: u64,
) -> Result<OpenCodeContextState> {
    if !(8_192..=4_194_304).contains(&context_limit) {
        return Err("上下文窗口超出合理范围".into());
    }
    let path = opencode_config_path(home);
    if !path.is_file() {
        return Err("未找到 OpenCode 配置文件".into());
    }
    let raw = fs::read_to_string(&path).map_err(|_| "无法读取 OpenCode 配置文件")?;
    let updated = jsonc_set_path(
        &raw,
        &["provider", provider_id, "models", model_id, "limit", "context"],
        &context_limit.to_string(),
    )?;
    write_atomic(&path, &updated)?;
    opencode_inspect_in(home)
}

/* ==================== Kimi Code (Lossless TOML) ==================== */

fn is_toml_section_header(trimmed: &str) -> bool {
    trimmed.starts_with('[') && !trimmed.starts_with("[[") && trimmed.ends_with(']')
}

fn is_toml_any_table(trimmed: &str) -> bool {
    trimmed.starts_with('[')
}

fn parse_kimi_loop_control(raw: &str) -> (Option<f64>, Option<u64>) {
    let mut in_loop = false;
    let mut ratio = None;
    let mut reserved = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if is_toml_any_table(trimmed) {
            in_loop = is_toml_section_header(trimmed)
                && trimmed[1..trimmed.len() - 1].trim() == "loop_control";
            continue;
        }
        if !in_loop {
            continue;
        }
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        let val = strip_toml_inline_comment(v).replace('_', "");
        match k.trim() {
            "compaction_trigger_ratio" => {
                if let Ok(parsed) = val.parse::<f64>() {
                    ratio = Some(parsed);
                }
            }
            "reserved_context_size" => {
                if let Ok(parsed) = val.parse::<u64>() {
                    reserved = Some(parsed);
                }
            }
            _ => {}
        }
    }
    (ratio, reserved)
}

fn toml_set_table_key(raw: &str, table: &str, key: &str, val_literal: &str) -> String {
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let ends_nl = raw.ends_with('\n');
    let mut lines: Vec<String> = if raw.is_empty() {
        Vec::new()
    } else {
        raw.lines().map(|l| l.to_string()).collect()
    };

    let mut section_start: Option<usize> = None;
    let mut section_end: usize = lines.len();

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if is_toml_any_table(trimmed) {
            if section_start.is_some() {
                section_end = idx;
                break;
            }
            if is_toml_section_header(trimmed) && trimmed[1..trimmed.len() - 1].trim() == table {
                section_start = Some(idx);
            }
        }
    }

    if let Some(start) = section_start {
        for line in &mut lines[start + 1..section_end] {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if let Some((k, rest)) = line.split_once('=') {
                if k.trim() == key {
                    let comment = rest
                        .find('#')
                        .map(|ci| format!(" {}", rest[ci..].trim()))
                        .unwrap_or_default();
                    *line = format!("{key} = {val_literal}{comment}");
                    let mut joined = lines.join(nl);
                    if ends_nl || !joined.is_empty() {
                        joined.push_str(nl);
                    }
                    return joined;
                }
            }
        }
        let mut insert_pos = section_end;
        while insert_pos > start + 1 && lines[insert_pos - 1].trim().is_empty() {
            insert_pos -= 1;
        }
        lines.insert(insert_pos, format!("{key} = {val_literal}"));
    } else {
        if !lines.is_empty() && !lines.last().unwrap().trim().is_empty() {
            lines.push(String::new());
        }
        lines.push(format!("[{table}]"));
        lines.push(format!("{key} = {val_literal}"));
    }

    let mut joined = lines.join(nl);
    if ends_nl || !joined.is_empty() {
        joined.push_str(nl);
    }
    joined
}

fn kimi_inspect_in(home: &Path) -> Result<KimiContextState> {
    let path = home.join(".kimi-code").join("config.toml");
    if !path.is_file() {
        return Ok(KimiContextState {
            exists: false,
            config_path: path.to_string_lossy().into_owned(),
            compaction_trigger_ratio: None,
            reserved_context_size: None,
        });
    }
    let raw = fs::read_to_string(&path).map_err(|_| "无法读取 Kimi Code 配置文件")?;
    let (ratio, reserved) = parse_kimi_loop_control(&raw);
    Ok(KimiContextState {
        exists: true,
        config_path: path.to_string_lossy().into_owned(),
        compaction_trigger_ratio: ratio,
        reserved_context_size: reserved,
    })
}

fn kimi_set_in(
    home: &Path,
    ratio: Option<f64>,
    reserved: Option<u64>,
) -> Result<KimiContextState> {
    let path = home.join(".kimi-code").join("config.toml");
    let mut raw = if path.is_file() {
        fs::read_to_string(&path).map_err(|_| "无法读取 Kimi Code 配置文件")?
    } else {
        String::new()
    };
    if let Some(r) = ratio {
        if !(0.5..=0.98).contains(&r) {
            return Err("压缩触发比例须在 50%–98% 之间".into());
        }
        let lit = format!("{r:.2}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string();
        raw = toml_set_table_key(&raw, "loop_control", "compaction_trigger_ratio", &lit);
    }
    if let Some(res) = reserved {
        if !(8_000..=200_000).contains(&res) {
            return Err("预留输出空间须在 8k–200k 之间".into());
        }
        raw = toml_set_table_key(
            &raw,
            "loop_control",
            "reserved_context_size",
            &res.to_string(),
        );
    }
    write_atomic(&path, &raw)?;
    kimi_inspect_in(home)
}

/* ==================== Public entrypoints ==================== */

pub fn codex_inspect() -> Result<CodexContextState> {
    codex_inspect_in(&home_dir()?)
}

pub fn codex_sync() -> Result<CodexContextState> {
    codex_sync_in(&home_dir()?)
}

pub fn codex_set_model(slug: &str, preset: &str) -> Result<CodexContextState> {
    codex_set_model_in(&home_dir()?, slug, preset)
}

pub fn opencode_inspect() -> Result<OpenCodeContextState> {
    opencode_inspect_in(&home_dir()?)
}

pub fn opencode_set_compaction(
    auto: Option<bool>,
    keep_tokens: Option<u64>,
) -> Result<OpenCodeContextState> {
    opencode_set_compaction_in(&home_dir()?, auto, keep_tokens)
}

pub fn opencode_set_model_context(
    provider_id: &str,
    model_id: &str,
    context_limit: u64,
) -> Result<OpenCodeContextState> {
    opencode_set_model_context_in(&home_dir()?, provider_id, model_id, context_limit)
}

pub fn kimi_inspect() -> Result<KimiContextState> {
    kimi_inspect_in(&home_dir()?)
}

pub fn kimi_set(ratio: Option<f64>, reserved: Option<u64>) -> Result<KimiContextState> {
    kimi_set_in(&home_dir()?, ratio, reserved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home(tag: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!(
            "orbit-ctx-test-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn codex_bootstraps_and_never_touches_config_toml() {
        let home = temp_home("codex");
        let codex = home.join(".codex");
        fs::create_dir_all(&codex).unwrap();

        let cfg_raw = "model = \"gpt-6.3-astra\"\nmodel_context_window = 272000\n[tui]\nfoo = true\n";
        fs::write(codex.join("config.toml"), cfg_raw).unwrap();
        fs::write(
            codex.join("models_cache.json"),
            r#"{"models":[
              {"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","context_window":272000,"max_context_window":872000,"visibility":"list","priority":1},
              {"slug":"gpt-6.2-sol","display_name":"GPT-6.2-Sol","context_window":500000,"max_context_window":300000,"visibility":"list","priority":2}
            ]}"#,
        )
        .unwrap();

        let st = codex_inspect_in(&home).unwrap();
        assert!(!st.mounted);
        assert_eq!(st.global_overrides, vec!["model_context_window"]);
        assert_eq!(st.models[0].slug, "gpt-6.3-astra");
        assert!(st.models[0].current);

        let after_256 = codex_set_model_in(&home, "gpt-6.3-astra", "256").unwrap();
        assert!(after_256.catalog_exists);
        assert_eq!(after_256.models[0].preset, "256");
        assert_eq!(after_256.models[0].current_window, 256_000);
        assert_eq!(after_256.models[0].compact_limit, Some(220_000));

        /* 超过上限应拒绝 */
        assert!(codex_set_model_in(&home, "gpt-6.2-sol", "512").is_err());

        /* 恢复默认应清空 auto_compact_token_limit */
        let after_def = codex_set_model_in(&home, "gpt-6.3-astra", "default").unwrap();
        assert_eq!(after_def.models[0].preset, "default");
        assert_eq!(after_def.models[0].current_window, 272_000);
        assert_eq!(after_def.models[0].compact_limit, None);

        /* 绝不修改 config.toml */
        assert_eq!(fs::read_to_string(codex.join("config.toml")).unwrap(), cfg_raw);

        /* 模拟 Agent 写入挂载行后立即识别为已挂载 */
        let catalog_str = codex.join("model-catalog.json").to_string_lossy().into_owned();
        fs::write(
            codex.join("config.toml"),
            format!("model = \"gpt-6.3-astra\"\nmodel_catalog_json = '{catalog_str}'\n[tui]\n"),
        )
        .unwrap();
        let mounted_st = codex_inspect_in(&home).unwrap();
        assert!(mounted_st.mounted);
        assert!(mounted_st.global_overrides.is_empty());

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn opencode_jsonc_preserves_comments_and_urls() {
        let home = temp_home("opencode");
        let dir = home.join(".config").join("opencode");
        fs::create_dir_all(&dir).unwrap();
        let raw = r#"{
  // 顶部注释必须保留
  "$schema": "https://opencode.ai/config.json",
  "model": "relay/workbuddy-cn/deepseek-v4.1-flash",
  "compaction": {
    /* 块注释也要保留 */
    "auto": true
  },
  "provider": {
    "relay": {
      "options": {
        "baseURL": "http://127.0.0.1:17777/v1"
      },
      "models": {
        "workbuddy-cn/deepseek-v4.1-flash": {
          "name": "deepseek",
          "limit": {
            "context": 262144,
            "output": 65536
          }
        }
      }
    }
  }
}
"#;
        let file = dir.join("opencode.jsonc");
        fs::write(&file, raw).unwrap();

        let st = opencode_set_compaction_in(&home, Some(false), Some(30_000)).unwrap();
        assert!(!st.compaction_auto);
        assert_eq!(st.keep_tokens, Some(30_000));

        let st2 = opencode_set_model_context_in(
            &home,
            "relay",
            "workbuddy-cn/deepseek-v4.1-flash",
            524_288,
        )
        .unwrap();
        assert_eq!(st2.models[0].context_limit, Some(524_288));

        let final_raw = fs::read_to_string(&file).unwrap();
        assert!(final_raw.contains("// 顶部注释必须保留"));
        assert!(final_raw.contains("/* 块注释也要保留 */"));
        assert!(final_raw.contains("http://127.0.0.1:17777/v1"));

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn kimi_toml_preserves_hooks_and_updates_loop_control() {
        let home = temp_home("kimi");
        let dir = home.join(".kimi-code");
        fs::create_dir_all(&dir).unwrap();
        let initial = "[[hooks]]\nevent = \"SessionStart\"\ncommand = \"echo hi\"\n";
        let file = dir.join("config.toml");
        fs::write(&file, initial).unwrap();

        let st1 = kimi_set_in(&home, Some(0.85), Some(50_000)).unwrap();
        assert_eq!(st1.compaction_trigger_ratio, Some(0.85));
        assert_eq!(st1.reserved_context_size, Some(50_000));

        let st2 = kimi_set_in(&home, Some(0.75), None).unwrap();
        assert_eq!(st2.compaction_trigger_ratio, Some(0.75));
        assert_eq!(st2.reserved_context_size, Some(50_000));

        let final_raw = fs::read_to_string(&file).unwrap();
        assert!(final_raw.contains("[[hooks]]"));
        assert!(final_raw.contains("event = \"SessionStart\""));
        assert_eq!(final_raw.matches("[loop_control]").count(), 1);

        let _ = fs::remove_dir_all(&home);
    }
}
