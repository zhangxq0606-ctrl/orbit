use crate::{
    config_store::{read_optional, restore_config, save_config, strip_bom, undo_revision},
    engine::{user_home, Result},
    jsonc::{jsonc_remove_path, jsonc_set_path, strip_jsonc},
};
use serde::Serialize;
use serde_json::Value;
#[cfg(test)]
use crate::config_store::undo_path;
#[cfg(test)]
use std::{
    env,
    time::{SystemTime, UNIX_EPOCH},
};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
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
    pub has_default: bool,
    pub max_window: u64,
    pub preset: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexContextState {
    pub undo_revision: Option<String>,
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
    pub undo_revision: Option<String>,
    pub exists: bool,
    pub config_path: String,
    pub compaction_auto: bool,
    pub keep_tokens: Option<u64>,
    pub compaction_buffer: Option<String>,
    pub current_model: Option<String>,
    pub models: Vec<OpenCodeModelItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KimiContextState {
    pub undo_revision: Option<String>,
    pub exists: bool,
    pub config_path: String,
    pub compaction_trigger_ratio: Option<f64>,
    pub reserved_context_size: Option<u64>,
}

fn home_dir() -> Result<PathBuf> {
    user_home()
}

fn restore_in(home: &Path, tool: crate::engine::Tool, revision: &str) -> Result<()> {
    use crate::engine::Tool;
    let path = match tool {
        Tool::Codex => home.join(".codex/model-catalog.json"),
        Tool::Opencode => opencode_config_path(home),
        Tool::Kimi => home.join(".kimi-code/config.toml"),
        _ => return Err("该工具不支持配置恢复".into()),
    };
    restore_config(&path, revision, |before| match tool {
        Tool::Codex => parse_catalog(before).map(|_| ()),
        Tool::Opencode => validate_opencode(before),
        Tool::Kimi => validate_kimi(before).map(|_| ()),
        _ => unreachable!(),
    })
}

pub fn restore(tool: crate::engine::Tool, revision: &str) -> Result<()> {
    restore_in(&home_dir()?, tool, revision)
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

struct CodexTomlMeta {
    current_model: Option<String>,
    catalog_json: Option<String>,
    global_overrides: Vec<String>,
}

fn inspect_codex_toml(raw: &str) -> Result<CodexTomlMeta> {
    let doc = strip_bom(raw)
        .parse::<toml_edit::DocumentMut>()
        .map_err(|_| "Codex config.toml 解析失败，请检查 TOML 语法")?;
    let mut meta = CodexTomlMeta {
        current_model: doc
            .get("model")
            .and_then(|v| v.as_str())
            .map(str::to_owned),
        catalog_json: doc
            .get("model_catalog_json")
            .and_then(|v| v.as_str())
            .map(str::to_owned),
        global_overrides: Vec::new(),
    };
    for key in ["model_context_window", "model_auto_compact_token_limit"] {
        if doc.contains_key(key) {
            meta.global_overrides.push(key.to_string());
        }
    }
    Ok(meta)
}

fn codex_inspect_in(home: &Path) -> Result<CodexContextState> {
    let codex_dir = home.join(".codex");
    let catalog_path = codex_dir.join("model-catalog.json");
    let config_path = codex_dir.join("config.toml");

    let catalog_exists = catalog_path.is_file();
    let config_exists = config_path.is_file();

    let toml_meta = if config_exists {
        let raw = fs::read_to_string(&config_path)
            .map_err(|_| "无法读取 Codex config.toml，请检查文件权限")?;
        inspect_codex_toml(&raw)?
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

    let cache_models = model_cache(home).unwrap_or_default();
    let catalog_models = match read_optional(&catalog_path)? {
        Some(raw) => parse_catalog(&raw)?["models"].as_array().unwrap().clone(),
        None => Vec::new(),
    };

    let mut catalog_map: HashMap<String, &Value> = HashMap::new();
    for m in &catalog_models {
        if let Some(slug) = m.get("slug").and_then(|s| s.as_str()) {
            catalog_map.insert(slug.to_string(), m);
        }
    }

    let usable_cache = !cache_models.is_empty();
    let source_list = cache_models.iter().chain(
        catalog_models
            .iter()
            .filter(|m| !cache_models.iter().any(|c| c["slug"] == m["slug"])),
    );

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
        let has_default = usable_cache && cache_models.iter().any(|c| c["slug"] == slug);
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
        let priority = m.get("priority").and_then(|v| v.as_u64()).unwrap_or(999);

        let cat_entry = catalog_map.get(slug).copied();
        let current_window = cat_entry
            .and_then(|c| c.get("context_window").and_then(|v| v.as_u64()))
            .unwrap_or(default_window);
        let compact_limit =
            cat_entry.and_then(|c| c.get("auto_compact_token_limit").and_then(|v| v.as_u64()));

        let preset = if current_window == 256_000 && compact_limit == Some(220_000) {
            "256"
        } else if current_window == 512_000 && compact_limit == Some(440_000) {
            "512"
        } else if has_default && current_window == default_window && compact_limit.is_none() {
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
                has_default,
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
        undo_revision: undo_revision(&catalog_path),
        cache_exists: usable_cache,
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

fn parse_catalog(raw: &str) -> Result<Value> {
    let val: Value = serde_json::from_str(strip_bom(raw)).map_err(|_| "模型文件格式异常，未写入")?;
    let models = val["models"].as_array().ok_or("缺少模型列表，未写入")?;
    if models.is_empty() {
        return Err("模型列表为空，未写入".into());
    }
    let mut seen = std::collections::HashSet::new();
    for model in models {
        let slug = model["slug"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("缺少模型标识，未写入")?;
        if model["context_window"].as_u64().unwrap_or(0) == 0 {
            return Err("模型窗口缺失或无效，未写入".into());
        }
        if !seen.insert(slug) {
            return Err("模型标识重复，未写入".into());
        }
    }
    Ok(val)
}

fn model_cache(home: &Path) -> Result<Vec<Value>> {
    let raw = read_optional(&home.join(".codex/models_cache.json"))?
        .ok_or("请先启动 Codex 生成模型缓存")?;
    let cache = parse_catalog(&raw)?;
    let models = cache["models"].as_array().unwrap();
    Ok(models.clone())
}

fn codex_sync_in(home: &Path) -> Result<CodexContextState> {
    let path = home.join(".codex/model-catalog.json");
    let before = read_optional(&path)?;
    let mut catalog = match &before {
        Some(s) => parse_catalog(s)?,
        None => serde_json::json!({"models":[]}),
    };
    let mut changed = false;
    // Add missing models and fields without discarding local-only entries or overrides.
    let models = catalog["models"].as_array_mut().unwrap();
    for cached in model_cache(home)? {
        if let Some(existing) = models.iter_mut().find(|m| m["slug"] == cached["slug"]) {
            let fields = existing.as_object_mut().unwrap();
            for (key, value) in cached.as_object().unwrap() {
                if key != "auto_compact_token_limit" && !fields.contains_key(key) {
                    changed = true;
                    fields.insert(key.clone(), value.clone());
                }
            }
        } else {
            changed = true;
            models.push(cached);
        }
    }
    if changed {
        save_config(&path, before.as_deref(), &catalog.to_string())?;
    }
    codex_inspect_in(home)
}

fn codex_set_model_in(home: &Path, slug: &str, preset: &str) -> Result<CodexContextState> {
    if !matches!(preset, "256" | "512" | "default") {
        return Err("不支持的档位，可选 256 / 512 / default".into());
    }
    let catalog_path = home.join(".codex/model-catalog.json");
    let before = read_optional(&catalog_path)?;
    let local = before.as_deref().map(parse_catalog).transpose()?;
    let needs_cache = preset == "default"
        || !local.as_ref().is_some_and(|v| {
            v["models"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["slug"] == slug)
        });
    let cache = if needs_cache {
        model_cache(home)?
    } else {
        Vec::new()
    };
    let cached = cache.iter().find(|m| m["slug"] == slug);
    let mut catalog = match local {
        Some(v) => v,
        None => serde_json::json!({"models":cache}),
    };
    let models = catalog["models"].as_array_mut().unwrap();
    if !models.iter().any(|m| m["slug"] == slug) {
        models.push(cached.ok_or("缓存中没有该模型，未写入")?.clone());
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
    let base_win = cached
        .and_then(|m| m["context_window"].as_u64())
        .or_else(|| target.get("context_window").and_then(|v| v.as_u64()))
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
            if max_win == 0 && base_win > 0 && base_win < 512_000 {
                return Err(format!(
                    "{slug} 未声明最大上下文上限，为防配置异常已拒绝直接设为 512k"
                ));
            }
            target.insert("context_window".into(), Value::from(512_000u64));
            target.insert("auto_compact_token_limit".into(), Value::from(440_000u64));
        }
        "default" => {
            let def_win = cached
                .and_then(|m| m["context_window"].as_u64())
                .ok_or("缓存中没有该模型的默认窗口，未修改")?;
            target.insert("context_window".into(), Value::from(def_win));
            target.remove("auto_compact_token_limit");
        }
        _ => unreachable!(),
    }

    let serialized = serde_json::to_string(&catalog).map_err(|_| "序列化模型目录失败")?;
    save_config(&catalog_path, before.as_deref(), &serialized)?;
    codex_inspect_in(home)
}

/* ==================== OpenCode (Lossless JSONC) ==================== */

fn validate_opencode(raw: &str) -> Result<()> {
    let v: Value =
        serde_json::from_str(&strip_jsonc(raw)).map_err(|_| "OpenCode 配置格式异常，未写入")?;
    if !v.is_object() {
        return Err("OpenCode 配置必须是对象".into());
    }
    Ok(())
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
    let Some(raw) = read_optional(&path)? else {
        return Ok(OpenCodeContextState {
            undo_revision: undo_revision(&path),
            exists: false,
            config_path: path.to_string_lossy().into_owned(),
            compaction_auto: true,
            keep_tokens: None,
            compaction_buffer: None,
            current_model: None,
            models: Vec::new(),
        });
    };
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
    let compaction_buffer = val
        .get("compaction")
        .and_then(|c| c.get("buffer"))
        .and_then(|v| {
            v.as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        });
    let current_model = val.get("model").and_then(|v| {
        v.as_str().map(str::to_string).or_else(|| {
            let obj = v.as_object()?;
            let pid = obj.get("providerID")?.as_str()?;
            let mid = obj.get("model")?.as_str()?;
            Some(format!("{pid}/{mid}"))
        })
    });

    let mut models = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for section in ["providers", "provider"] {
        if let Some(providers) = val.get(section).and_then(|p| p.as_object()) {
            for (pid, pval) in providers {
                if let Some(mobj) = pval.get("models").and_then(|m| m.as_object()) {
                    for (mid, mval) in mobj {
                        let full_id = format!("{pid}/{mid}");
                        if !seen.insert(full_id.clone()) {
                            continue;
                        }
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
    }
    models.sort_by(|a, b| {
        b.current
            .cmp(&a.current)
            .then_with(|| a.full_id.cmp(&b.full_id))
    });

    Ok(OpenCodeContextState {
        undo_revision: undo_revision(&path),
        exists: true,
        config_path: path.to_string_lossy().into_owned(),
        compaction_auto,
        keep_tokens,
        compaction_buffer,
        current_model,
        models,
    })
}

fn validate_opencode_buffer(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if let Some(pct_str) = trimmed.strip_suffix('%') {
        let pct: f64 = pct_str
            .parse()
            .map_err(|_| "压缩缓冲比例格式无效（例如 15%）")?;
        if !pct.is_finite() || !(5.0..=50.0).contains(&pct) {
            return Err("压缩缓冲比例须在 5%–50% 之间".into());
        }
        return Ok(serde_json::to_string(trimmed).map_err(|_| "缓冲值编码失败")?);
    }
    let tokens: u64 = trimmed
        .parse()
        .map_err(|_| "压缩缓冲格式无效（支持百分比或 token 数）")?;
    if !(1_000..=500_000).contains(&tokens) {
        return Err("压缩缓冲 token 数须在 1k–500k 之间".into());
    }
    Ok(tokens.to_string())
}

fn opencode_set_compaction_in(
    home: &Path,
    auto: Option<bool>,
    keep_tokens: Option<u64>,
    buffer: Option<&str>,
) -> Result<OpenCodeContextState> {
    let path = opencode_config_path(home);
    let before = read_optional(&path)?;
    let clearing_buffer = buffer.is_some_and(|b| {
        let t = b.trim();
        t.is_empty() || t.eq_ignore_ascii_case("default")
    });
    if before.is_none() && auto.is_none() && keep_tokens.is_none() && clearing_buffer {
        return opencode_inspect_in(home);
    }
    let mut raw = before.clone().unwrap_or_else(|| {
        r#"{
  "$schema": "https://opencode.ai/config.json"
}
"#
        .to_owned()
    });
    validate_opencode(&raw)?;
    if let Some(a) = auto {
        raw = jsonc_set_path(
            &raw,
            &["compaction", "auto"],
            if a { "true" } else { "false" },
        )?;
    }
    if let Some(tokens) = keep_tokens {
        if !(1_000..=500_000).contains(&tokens) {
            return Err("保留上下文大小超出合理范围".into());
        }
        raw = jsonc_set_path(&raw, &["compaction", "keep", "tokens"], &tokens.to_string())?;
    }
    if let Some(buf) = buffer {
        if clearing_buffer {
            raw = jsonc_remove_path(&raw, &["compaction", "buffer"])?;
        } else {
            let json_val = validate_opencode_buffer(buf)?;
            raw = jsonc_set_path(&raw, &["compaction", "buffer"], &json_val)?;
        }
    }
    save_config(&path, before.as_deref(), &raw)?;
    opencode_inspect_in(home)
}

fn opencode_set_model_context_in(
    home: &Path,
    provider_id: &str,
    model_id: &str,
    context_limit: u64,
) -> Result<OpenCodeContextState> {
    if provider_id.trim().is_empty() || model_id.trim().is_empty() {
        return Err("模型或提供商标识不能为空".into());
    }
    if !(8_192..=4_194_304).contains(&context_limit) {
        return Err("上下文窗口超出合理范围".into());
    }
    let path = opencode_config_path(home);
    let raw = read_optional(&path)?.ok_or("未找到 OpenCode 配置文件")?;
    validate_opencode(&raw)?;
    let val: Value =
        serde_json::from_str(&strip_jsonc(&raw)).map_err(|_| "OpenCode 配置文件解析失败")?;
    let section = ["providers", "provider"]
        .into_iter()
        .find(|s| {
            val.get(*s)
                .and_then(|p| p.get(provider_id))
                .and_then(|p| p.get("models"))
                .and_then(|m| m.get(model_id))
                .is_some()
        })
        .ok_or("配置文件中未找到对应模型定义")?;
    let updated = jsonc_set_path(
        &raw,
        &[
            section,
            provider_id,
            "models",
            model_id,
            "limit",
            "context",
        ],
        &context_limit.to_string(),
    )?;
    save_config(&path, Some(&raw), &updated)?;
    opencode_inspect_in(home)
}

/* ==================== Kimi Code (Lossless TOML) ==================== */

fn validate_kimi(raw: &str) -> Result<toml_edit::DocumentMut> {
    let doc = strip_bom(raw)
        .parse::<toml_edit::DocumentMut>()
        .map_err(|_| "Kimi 配置不是有效的 TOML，未写入")?;
    if let Some(item) = doc.get("loop_control") {
        let table = item
            .as_table_like()
            .ok_or("loop_control 格式异常，未写入")?;
        if table.get("compaction_trigger_ratio").is_some_and(|v| {
            !v.is_integer() && !v.is_float() || v.as_float().is_some_and(|n| !n.is_finite())
        }) || table
            .get("reserved_context_size")
            .is_some_and(|v| v.as_integer().is_none_or(|n| n < 0))
        {
            return Err("Kimi 压缩参数格式异常，未写入".into());
        }
    }
    Ok(doc)
}

fn kimi_inspect_in(home: &Path) -> Result<KimiContextState> {
    let path = home.join(".kimi-code/config.toml");
    let raw = read_optional(&path)?;
    let doc = validate_kimi(raw.as_deref().unwrap_or_default())?;
    let get = |key: &str| doc.get("loop_control")?.get(key);
    Ok(KimiContextState {
        undo_revision: undo_revision(&path),
        exists: raw.is_some(),
        config_path: path.to_string_lossy().into_owned(),
        compaction_trigger_ratio: get("compaction_trigger_ratio")
            .and_then(|v| v.as_float().or_else(|| v.as_integer().map(|n| n as f64))),
        reserved_context_size: get("reserved_context_size")
            .and_then(|v| v.as_integer())
            .map(|n| n as u64),
    })
}

fn kimi_set_in(
    home: &Path,
    ratio: Option<f64>,
    reserved: Option<u64>,
    clear_ratio: bool,
    clear_reserved: bool,
) -> Result<KimiContextState> {
    use toml_edit::{Item, Table, Value};
    let path = home.join(".kimi-code/config.toml");
    let raw = read_optional(&path)?;
    let mut doc = validate_kimi(raw.as_deref().unwrap_or_default())?;
    if ratio.is_none() && reserved.is_none() && !clear_ratio && !clear_reserved {
        return Err("未指定修改项".into());
    }
    if raw.is_none() && ratio.is_none() && reserved.is_none() {
        return kimi_inspect_in(home);
    }
    if ratio.is_some() || reserved.is_some() {
        let table = doc
            .entry("loop_control")
            .or_insert(Item::Table(Table::new()))
            .as_table_like_mut()
            .ok_or("压缩设置格式异常")?;
        let mut set = |key: &str, mut value: Value| {
            if let Some(old) = table.get_mut(key).and_then(Item::as_value_mut) {
                *value.decor_mut() = old.decor().clone();
                *old = value;
            } else {
                table.insert(key, Item::Value(value));
            }
        };
        if let Some(r) = ratio {
            if !(0.5..=0.98).contains(&r) {
                return Err("压缩触发比例须在 50%–98% 之间".into());
            }
            set("compaction_trigger_ratio", Value::from(r));
        }
        if let Some(n) = reserved {
            if !(8_000..=200_000).contains(&n) {
                return Err("预留输出空间须在 8k–200k 之间".into());
            }
            set("reserved_context_size", Value::from(n as i64));
        }
    }
    if let Some(table) = doc.get_mut("loop_control").and_then(Item::as_table_like_mut) {
        if clear_ratio && ratio.is_none() {
            table.remove("compaction_trigger_ratio");
        }
        if clear_reserved && reserved.is_none() {
            table.remove("reserved_context_size");
        }
    }
    let mut next = doc.to_string();
    if raw.as_ref().is_some_and(|s| s.contains("\r\n")) {
        next = next.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    if raw.as_deref().is_some_and(|s| s.starts_with('\u{FEFF}')) && !next.starts_with('\u{FEFF}') {
        next.insert(0, '\u{FEFF}');
    }
    validate_kimi(&next)?;
    save_config(&path, raw.as_deref(), &next)?;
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
    buffer: Option<String>,
) -> Result<OpenCodeContextState> {
    opencode_set_compaction_in(&home_dir()?, auto, keep_tokens, buffer.as_deref())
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

pub fn kimi_set(
    ratio: Option<f64>,
    reserved: Option<u64>,
    clear_ratio: bool,
    clear_reserved: bool,
) -> Result<KimiContextState> {
    kimi_set_in(&home_dir()?, ratio, reserved, clear_ratio, clear_reserved)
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

        let cfg_raw =
            "model = \"gpt-6.3-astra\"\nmodel_context_window = 272000\n[tui]\nfoo = true\n";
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
        assert_eq!(
            fs::read_to_string(codex.join("config.toml")).unwrap(),
            cfg_raw
        );

        /* 模拟 Agent 写入挂载行后立即识别为已挂载 */
        let catalog_str = codex
            .join("model-catalog.json")
            .to_string_lossy()
            .into_owned();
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

        let st =
            opencode_set_compaction_in(&home, Some(false), Some(30_000), Some("20%")).unwrap();
        assert!(!st.compaction_auto);
        assert_eq!(st.keep_tokens, Some(30_000));
        assert_eq!(st.compaction_buffer.as_deref(), Some("20%"));

        let st_def = opencode_set_compaction_in(&home, None, None, Some("")).unwrap();
        assert_eq!(st_def.compaction_buffer, None);
        assert!(!st_def.compaction_auto);
        assert_eq!(st_def.keep_tokens, Some(30_000));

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

        let st1 = kimi_set_in(&home, Some(0.85), Some(50_000), false, false).unwrap();
        assert_eq!(st1.compaction_trigger_ratio, Some(0.85));
        assert_eq!(st1.reserved_context_size, Some(50_000));

        let st2 = kimi_set_in(&home, Some(0.75), None, false, false).unwrap();
        assert_eq!(st2.compaction_trigger_ratio, Some(0.75));
        assert_eq!(st2.reserved_context_size, Some(50_000));

        let st3 = kimi_set_in(&home, None, None, true, false).unwrap();
        assert_eq!(st3.compaction_trigger_ratio, None);
        assert_eq!(st3.reserved_context_size, Some(50_000));

        let st4 = kimi_set_in(&home, None, None, false, true).unwrap();
        assert_eq!(st4.compaction_trigger_ratio, None);
        assert_eq!(st4.reserved_context_size, None);

        let final_raw = fs::read_to_string(&file).unwrap();
        assert!(final_raw.contains("[[hooks]]"));
        assert!(final_raw.contains("event = \"SessionStart\""));
        assert_eq!(final_raw.matches("[loop_control]").count(), 1);

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn kimi_guarded_restore() {
        use crate::engine::Tool::Kimi;
        let home = temp_home("undo");
        let path = home.join(".kimi-code/config.toml");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let original="note = \"\"\"\n[loop_control]\n\"\"\"\n[\"loop_control\"] # custom\ncompaction_trigger_ratio = 0.85 # retained\n[[hooks]]\ncommand = 'hello'\n";
        fs::write(&path, original).unwrap();
        let rev = kimi_set_in(&home, Some(0.75), None, false, false)
            .unwrap()
            .undo_revision
            .unwrap();
        let next = fs::read_to_string(&path).unwrap();
        assert!(next.contains("0.75 # retained") && next.contains("# custom"));
        assert_eq!(
            validate_kimi(&next).unwrap()["note"].as_str(),
            Some("[loop_control]\n")
        );
        assert_eq!(
            kimi_set_in(&home, Some(0.75), None, false, false)
                .unwrap()
                .undo_revision
                .as_ref(),
            Some(&rev)
        );
        restore_in(&home, Kimi, &rev).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        // Single-step undo cleans up the sensitive backup immediately after restore.
        assert!(undo_revision(&path).is_none());
        assert!(!undo_path(&path).exists());
        assert!(restore_in(&home, Kimi, &rev).is_err());

        let rev2 = kimi_set_in(&home, Some(0.75), None, false, false)
            .unwrap()
            .undo_revision
            .unwrap();
        fs::write(&path, "# external").unwrap();
        assert!(restore_in(&home, Kimi, &rev2).is_err());
        assert!(save_config(&path, Some(&next), "").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "# external");
        fs::write(&path, "[broken").unwrap();
        assert!(kimi_set_in(&home, Some(0.85), None, false, false).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "[broken");
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn codex_additive_sync() {
        let home = temp_home("sync");
        let dir = home.join(".codex");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("model-catalog.json");
        let cache = dir.join("models_cache.json");
        let original = r#"{"unknown":true,"models":[{"slug":"local","context_window":512000},{"slug":"a","context_window":256000,"custom":2}]}"#;
        fs::write(&path, original).unwrap();
        assert!(codex_set_model_in(&home, "local", "default").is_err());
        let bad = [
            "{",
            r#"{"models":[]}"#,
            r#"{"models":[{}]}"#,
            r#"{"models":[{"slug":"a","context_window":1},{"slug":"a","context_window":2}]}"#,
        ];
        for value in bad.into_iter().chain([r#"{"models":[{"slug":"a"}]}"#]) {
            fs::write(&cache, value).unwrap();
            assert!(codex_sync_in(&home).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
        }
        fs::write(&cache,r#"{"models":[{"slug":"a","context_window":500000},{"slug":"b","context_window":256000}]}"#).unwrap();
        let rev = codex_sync_in(&home).unwrap().undo_revision.unwrap();
        let out = parse_catalog(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(out["unknown"], true);
        assert_eq!(out["models"][0]["slug"], "local");
        assert_eq!(out["models"][1]["context_window"], 256000);
        assert_eq!(out["models"][1]["custom"], 2);
        assert_eq!(out["models"][2]["slug"], "b");
        restore_in(&home, crate::engine::Tool::Codex, &rev).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        for value in bad {
            fs::write(&path, value).unwrap();
            assert!(codex_sync_in(&home).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), value);
        }
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn opencode_comment_only_object_and_broken_backup() {
        let home = temp_home("empty");
        let path = opencode_config_path(&home);
        // First-time creation now produces a reversible undo entry that deletes the newly created file.
        let created_rev = opencode_set_compaction_in(&home, Some(true), None, None)
            .unwrap()
            .undo_revision
            .unwrap();
        assert!(path.is_file());
        restore_in(&home, crate::engine::Tool::Opencode, &created_rev).unwrap();
        assert!(!path.exists());
        assert!(!undo_path(&path).exists());
        let raw = r#"{"compaction":{/* keep */}}"#;
        fs::write(&path, raw).unwrap();
        let rev = opencode_set_compaction_in(&home, Some(false), None, Some("15%"))
            .unwrap()
            .undo_revision
            .unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("/* keep */"));
        assert!(fs::read_to_string(&path).unwrap().contains("\"15%\""));
        restore_in(&home, crate::engine::Tool::Opencode, &rev).unwrap();
        fs::write(undo_path(&path), "bad").unwrap();
        assert!(opencode_set_compaction_in(&home, Some(false), None, None).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn opencode_object_model_and_plural_providers() {
        let home = temp_home("plural");
        let dir = home.join(".config").join("opencode");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("opencode.jsonc");
        fs::write(
            &path,
            r#"{
  "model": { "providerID": "anthropic", "model": "claude-sonnet-4" },
  "providers": {
    "gw": {
      "models": {
        "custom-a": { "name": "Custom A", "limit": { "context": 131072 } }
      }
    }
  }
}"#,
        )
        .unwrap();
        let st = opencode_inspect_in(&home).unwrap();
        assert_eq!(st.current_model.as_deref(), Some("anthropic/claude-sonnet-4"));
        assert_eq!(st.models.len(), 1);
        assert_eq!(st.models[0].provider_id, "gw");

        let updated = opencode_set_model_context_in(&home, "gw", "custom-a", 262_144).unwrap();
        assert_eq!(updated.models[0].context_limit, Some(262_144));
        assert!(fs::read_to_string(&path).unwrap().contains("\"providers\""));
        assert!(opencode_set_model_context_in(&home, "", "custom-a", 262_144).is_err());
        assert!(opencode_set_model_context_in(&home, "gw", "missing", 262_144).is_err());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn handles_utf8_bom_across_codex_and_kimi() {
        let home = temp_home("bom");
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            "\u{FEFF}model = \"gpt-5.4\"\nmodel_context_window = 500000\n",
        )
        .unwrap();
        let codex = codex_inspect_in(&home).unwrap();
        assert_eq!(codex.current_model.as_deref(), Some("gpt-5.4"));
        assert_eq!(codex.global_overrides, vec!["model_context_window"]);

        fs::create_dir_all(home.join(".kimi-code")).unwrap();
        fs::write(
            home.join(".kimi-code/config.toml"),
            "\u{FEFF}[loop_control]\ncompaction_trigger_ratio = 0.8\n",
        )
        .unwrap();
        let kimi = kimi_inspect_in(&home).unwrap();
        assert_eq!(kimi.compaction_trigger_ratio, Some(0.8));
        let _ = fs::remove_dir_all(&home);
    }
}
