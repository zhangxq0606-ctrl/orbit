//! Atomic configuration storage with cross-process locking, owner-only permissions on Unix,
//! optimistic concurrency verification, and single-step guarded undo.

use crate::engine::Result;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(serde::Deserialize, serde::Serialize)]
pub(crate) struct Undo {
    pub revision: String,
    pub before: String,
    pub after: String,
}

/// Strip a leading UTF-8 BOM (`\u{FEFF}`) if present.
pub(crate) fn strip_bom(raw: &str) -> &str {
    raw.strip_prefix('\u{FEFF}').unwrap_or(raw)
}

pub(crate) fn read_optional(path: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(meta) if meta.file_type().is_file() => fs::read_to_string(path)
            .map(Some)
            .map_err(|_| "无法读取原文件，未覆盖配置".into()),
        Ok(meta) if meta.file_type().is_symlink() => {
            Err("配置文件为符号链接，暂不支持直接改写（请手动修改链接目标）".into())
        }
        _ => Err("配置或备份路径不可用，已停止写入".into()),
    }
}

pub(crate) fn replace_file(
    path: &Path,
    content: &str,
    owner_only: bool,
    verify: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间异常")?
        .as_nanos();
    let tmp = path.with_extension(format!("orbit-{}-{stamp}.tmp", std::process::id()));

    #[cfg(unix)]
    let existing_perms = fs::symlink_metadata(path).ok().map(|m| m.permissions());

    let mut open_opts = OpenOptions::new();
    open_opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Always create temp files with 0o600 so secrets are never world-readable even briefly.
        open_opts.mode(0o600);
    }

    let mut file = open_opts.open(&tmp).map_err(|_| "无法创建临时文件")?;
    let write_res = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);

    #[cfg(unix)]
    let perm_res: std::io::Result<()> = if owner_only {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))
    } else if let Some(perms) = existing_perms {
        fs::set_permissions(&tmp, perms)
    } else {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))
    };
    #[cfg(not(unix))]
    let perm_res: std::io::Result<()> = {
        let _ = owner_only;
        Ok(())
    };

    // Check after syncing the temporary file, immediately before replacement.
    let result = write_res
        .and(perm_res)
        .map_err(|_| "临时文件写入失败".to_string())
        .and_then(|_| verify())
        .and_then(|_| {
            fs::rename(&tmp, path)
                .map_err(|_| "保存失败，请检查文件占用、权限和可用空间".to_string())
        });
    if let Err(error) = result {
        if let Err(e) = fs::remove_file(&tmp) {
            eprintln!("清理临时配置失败：{:?}", e.kind());
        }
        return Err(error);
    }
    Ok(())
}

pub(crate) fn undo_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .expect("fixed config path")
        .to_string_lossy();
    path.with_file_name(format!(".{name}.orbit-undo"))
}

pub(crate) fn read_undo(path: &Path) -> Result<Option<Undo>> {
    read_optional(&undo_path(path))?
        .map(|s| serde_json::from_str(strip_bom(&s)).map_err(|_| "已有备份损坏，已停止覆盖".into()))
        .transpose()
}

pub(crate) fn undo_revision(path: &Path) -> Option<String> {
    match read_undo(path) {
        Ok(Some(entry)) if fs::read_to_string(path).is_ok_and(|s| s == entry.after) => {
            Some(entry.revision)
        }
        Err(e) => {
            eprintln!("{e}");
            None
        }
        _ => None,
    }
}

// Serialize Orbit writers across processes. Re-read under the lock before replacing.
pub(crate) fn save_config(path: &Path, expected: Option<&str>, next: &str) -> Result<()> {
    let dir = path.parent().ok_or("配置路径无效")?;
    fs::create_dir_all(dir).map_err(|_| "无法创建配置目录")?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(".orbit-write.lock"))
        .map_err(|_| "不能创建配置写入锁")?;
    lock.try_lock()
        .map_err(|_| "另一个窗口正在保存，请重新检测")?;
    let check = || -> Result<()> {
        if read_optional(path)?.as_deref() != expected {
            return Err("文件已被其他程序修改，请重新检测后再操作".into());
        }
        Ok(())
    };
    check()?;
    if expected == Some(next) {
        return Ok(());
    }
    if let Some(before) = expected {
        let previous = read_undo(path)?;
        let entry = Undo {
            revision: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "系统时间异常")?
                .as_nanos()
                .to_string(),
            before: before.to_owned(),
            after: next.to_owned(),
        };
        let u_path = undo_path(path);
        replace_file(
            &u_path,
            &serde_json::to_string(&entry).map_err(|_| "无法生成恢复记录")?,
            true,
            || Ok(()),
        )?;
        if let Err(error) = replace_file(path, next, false, check) {
            if let Some(old) = previous {
                let raw = serde_json::to_string(&old).map_err(|_| "无法还原上次备份")?;
                replace_file(&u_path, &raw, true, || Ok(()))
                    .map_err(|_| "未保存，且无法还原上次备份")?;
            } else {
                // Clean up orphan undo file created for the failed first write.
                let _ = fs::remove_file(&u_path);
            }
            return Err(error);
        }
        return Ok(());
    }
    if read_undo(path)?.is_some_and(|old| old.after == next) {
        return Err("检测到同名文件的旧备份，请先移走备份再创建".into());
    }
    replace_file(path, next, false, check)
}

/// Atomically restore from `.orbit-undo` under a single cross-process file lock so a concurrent
/// window cannot swap the undo revision between reading and writing.
pub(crate) fn restore_config(
    path: &Path,
    revision: &str,
    validate_before: impl FnOnce(&str) -> Result<()>,
) -> Result<()> {
    let dir = path.parent().ok_or("配置路径无效")?;
    fs::create_dir_all(dir).map_err(|_| "无法创建配置目录")?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(".orbit-write.lock"))
        .map_err(|_| "不能创建配置写入锁")?;
    lock.try_lock()
        .map_err(|_| "另一个窗口正在保存，请重新检测")?;
    let entry = read_undo(path)?.ok_or("没有可用备份")?;
    if entry.revision != revision {
        return Err("备份已变化，请重新检测后再操作".into());
    }
    validate_before(&entry.before)?;
    let check = || -> Result<()> {
        if read_optional(path)?.as_deref() != Some(entry.after.as_str()) {
            return Err("文件已被其他程序修改，请重新检测后再操作".into());
        }
        Ok(())
    };
    check()?;
    if entry.after == entry.before {
        return Ok(());
    }
    let flipped = Undo {
        revision: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "系统时间异常")?
            .as_nanos()
            .to_string(),
        before: entry.after.clone(),
        after: entry.before.clone(),
    };
    let u_path = undo_path(path);
    replace_file(
        &u_path,
        &serde_json::to_string(&flipped).map_err(|_| "无法生成恢复记录")?,
        true,
        || Ok(()),
    )?;
    if let Err(error) = replace_file(path, &entry.before, false, check) {
        let raw = serde_json::to_string(&entry).map_err(|_| "无法还原上次备份")?;
        replace_file(&u_path, &raw, true, || Ok(()))
            .map_err(|_| "未恢复，且无法还原上次备份")?;
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_bom_removes_only_leading_utf8_bom() {
        assert_eq!(strip_bom("\u{FEFF}{\"a\":1}"), "{\"a\":1}");
        assert_eq!(strip_bom("{\"a\":1}"), "{\"a\":1}");
    }

    #[test]
    fn failed_first_save_cleans_up_orphan_undo() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orbit-orphan-undo-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.json");
        fs::write(&file, "{\"a\":1}").unwrap();

        // Simulate external concurrent edit by passing mismatched expected content.
        assert!(save_config(&file, Some("{\"a\":0}"), "{\"a\":2}").is_err());
        assert!(!undo_path(&file).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn preserves_0600_permissions_and_locks_undo_file() {
        use std::os::unix::fs::PermissionsExt;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orbit-perms-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("opencode.jsonc");
        fs::write(&file, "{\"a\":1}").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();

        save_config(&file, Some("{\"a\":1}"), "{\"a\":2}").unwrap();
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        let undo_mode = fs::metadata(undo_path(&file)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(undo_mode, 0o600);

        let _ = fs::remove_dir_all(&dir);
    }
}
