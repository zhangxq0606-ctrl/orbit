use crate::network::Network;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Codex,
    Claude,
    Agy,
    Opencode,
    Kimi,
}
use Tool::*;
impl Tool {
    pub fn name(self) -> &'static str {
        match self {
            Codex => "codex",
            Claude => "claude",
            Agy => "agy",
            Opencode => "opencode",
            Kimi => "kimi",
        }
    }
    pub fn package(self) -> Option<(&'static str, &'static str)> {
        match self {
            Opencode => Some(("@opencode/cli", "bin/opencode.exe")),
            Kimi => Some(("@moonshot-ai/kimi-code", "dist/main.mjs")),
            _ => None,
        }
    }
    pub fn manual(self) -> &'static str {
        match self {
            Codex => "https://developers.openai.com/codex/cli/",
            Claude => "https://code.claude.com/docs/en/setup",
            Agy => "https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli",
            Opencode => "https://opencode.ai/docs/",
            Kimi => "https://moonshotai.github.io/kimi-code/en/guides/getting-started.html",
        }
    }
}
#[derive(Deserialize)]
struct Package {
    name: String,
    version: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Release {
    pub version: String,
    pub checked: u64,
}
#[derive(Serialize, Debug)]
pub struct Local {
    pub version: String,
    pub path: String,
}

pub(crate) fn stable(s: &str) -> Result<Version> {
    let v = Version::parse(s).map_err(|_| "无法识别版本号")?;
    if !v.pre.is_empty() || !v.build.is_empty() {
        return Err("非稳定版请沿原渠道管理".into());
    }
    Ok(v)
}
fn response(net: &Network, url: &str) -> Result<impl Read> {
    match request(net, url) {
        Err(msg)
            if msg.starts_with("连接超时")
                || msg.starts_with("无法连接")
                || msg.starts_with("官方来源返回 HTTP 5") =>
        {
            std::thread::sleep(Duration::from_millis(400));
            request(net, url)
        }
        result => result,
    }
}
fn request(net: &Network, url: &str) -> Result<impl Read> {
    let r = net.client()?.get(url).send().map_err(|e| {
        if e.is_timeout() {
            "连接超时，请检查网络或代理"
        } else {
            "无法连接官方来源，请检查网络或代理"
        }
    })?;
    if !r.status().is_success() {
        if url.starts_with("https://api.github.com/")
            && matches!(r.status().as_u16(), 403 | 429)
            && r.headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|v| v == "0")
        {
            return Err("GitHub 请求次数已达上限，请稍后重试".into());
        }
        return Err(format!("官方来源返回 HTTP {}", r.status().as_u16()));
    }

    Ok(r.take(2_000_000))
}
pub(crate) fn get<T: serde::de::DeserializeOwned>(net: &Network, url: &str) -> Result<T> {
    serde_json::from_reader(response(net, url)?).map_err(|_| "官方响应格式异常".into())
}
fn claude_channel() -> Result<&'static str> {
    let p = home("USERPROFILE")?.join(".claude/settings.json");
    if !p.exists() {
        return Ok("latest");
    }
    let data: serde_json::Value =
        serde_json::from_slice(&fs::read(p).map_err(|_| "无法读取 Claude 更新渠道")?)
            .map_err(|_| "Claude 设置格式异常")?;
    match data.get("autoUpdatesChannel").and_then(|v| v.as_str()) {
        Some("stable") => Ok("stable"),
        None | Some("latest") => Ok("latest"),
        _ => Err("未知 Claude 更新渠道".into()),
    }
}
pub fn latest(tool: Tool, net: &Network) -> Result<Release> {
    let version = match tool {
        Opencode | Kimi => {
            let (name, _) = tool.package().unwrap();
            let p: Package = get(
                net,
                &format!(
                    "https://registry.npmjs.org/{}/latest",
                    name.replace('/', "%2f")
                ),
            )?;
            if p.name != name {
                return Err("软件包名称不匹配".into());
            }
            p.version
        }
        Codex => {
            #[derive(Deserialize)]
            struct Tag {
                tag_name: String,
            }
            let t: Tag = get(
                net,
                "https://api.github.com/repos/openai/codex/releases/latest",
            )?;
            t.tag_name
                .strip_prefix("rust-v")
                .ok_or("无法确认 Codex 稳定版")?
                .into()
        }
        Claude => {
            let mut s = String::new();
            response(
                net,
                &format!(
                    "https://downloads.claude.ai/claude-code-releases/{}",
                    claude_channel()?
                ),
            )?
            .read_to_string(&mut s)
            .map_err(|_| "渠道版本无法读取")?;
            s.trim().to_owned()
        }
        Agy => {
            #[derive(Deserialize)]
            struct Manifest {
                version: String,
            }
            let m:Manifest=get(net,"https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json")?;
            m.version
        }
    };
    if stable(&version)?.major != 2 && tool == Opencode {
        return Err("OpenCode 发布线变化，请查阅官方说明".into());
    }
    Ok(Release {
        version,
        checked: std::time::UNIX_EPOCH
            .elapsed()
            .map_err(|_| "系统时间异常")?
            .as_secs(),
    })
}
fn home(key: &str) -> Result<PathBuf> {
    env::var_os(key)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("无法定位用户目录".into())
}
pub fn prefix(t: Tool) -> Result<PathBuf> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("当前仅验证 Windows x64".into());
    }
    let root = match t {
        Codex => home("LOCALAPPDATA")?.join("Programs/OpenAI/Codex/bin"),
        Agy => home("LOCALAPPDATA")?.join("agy/bin"),
        Claude => home("USERPROFILE")?.join(".local/bin"),
        _ => home("APPDATA")?.join("npm"),
    };
    let mut found = false;
    let names = if t == Opencode {
        vec!["opencode", "opencode2"]
    } else {
        vec![t.name()]
    };
    for d in env::split_paths(&env::var_os("PATH").unwrap_or_default()) {
        if t == Codex
            && d.starts_with(r"C:\Program Files\WindowsApps")
            && d.to_string_lossy().contains("OpenAI.Codex_")
        {
            continue;
        }
        for n in &names {
            for ext in ["exe", "cmd", "ps1", "bat", "com"] {
                if d.join(format!("{n}.{ext}")).is_file() {
                    if d.canonicalize().ok() != root.canonicalize().ok()
                        || !(if t.package().is_some() {
                            matches!(ext, "cmd" | "ps1")
                        } else {
                            ext == "exe"
                        })
                    {
                        return Err("发现其他安装入口，已暂停自动更新".into());
                    }
                    found = true;
                }
            }
        }
    }
    if !found {
        return Err("未检测到支持的安装".into());
    }
    Ok(root)
}
pub fn quiet(exe: &Path) -> Command {
    let mut c = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.stdin(Stdio::null());
    c
}
fn check_path(root: &Path, rel: &str) -> Result<PathBuf> {
    let p = root.join(rel);
    if !root.is_absolute()
        || !p.is_file()
        || p.canonicalize().map_err(|_| "无法定位文件")?
            != root.canonicalize().map_err(|_| "目录不可用")?.join(rel)
    {
        return Err("安装文件缺失或路径已重定向，已停止操作".into());
    }
    Ok(p)
}

fn node_dir() -> Result<PathBuf> {
    Ok(home("ProgramFiles")?.join("nodejs"))
}
pub fn inspect(tool: Tool, root: &Path) -> Result<Local> {
    let (exe, mut command, expected) = if let Some((pkg, bin)) = tool.package() {
        let base = format!("node_modules/{pkg}");
        let rel = format!("{base}/{bin}");
        let mut names = vec![tool.name()];
        if tool == Opencode {
            names.push("opencode2")
        }
        for n in names {
            for ext in ["cmd", "ps1"] {
                let file = format!("{n}.{ext}");
                if !root.join(&file).exists() && (ext == "ps1" || n != tool.name()) {
                    continue;
                }
                let script = fs::read_to_string(check_path(root, &file)?)
                    .map_err(|_| "无法读取 npm 入口")?;
                if !script.replace('\\', "/").contains(&rel) {
                    return Err("入口与官方包不匹配".into());
                }
            }
        }
        let p: Package = serde_json::from_slice(
            &fs::read(check_path(root, &format!("{base}/package.json"))?)
                .map_err(|_| "安装信息缺失")?,
        )
        .map_err(|_| "安装信息异常")?;
        if p.name != pkg || (stable(&p.version)?.major != 2 && tool == Opencode) {
            return Err("仅支持对应官方 npm 包，OpenCode 需为 2.x".into());
        }
        let exe = check_path(root, &rel)?;
        let command = if tool == Kimi {
            let mut c = quiet(&check_path(&node_dir()?, "node.exe")?);
            c.arg(&exe);
            c
        } else {
            quiet(&exe)
        };
        (exe, command, Some(p.version))
    } else {
        let exe = check_path(root, &format!("{}.exe", tool.name()))?;
        (exe.clone(), quiet(&exe), None)
    };
    let mut proc = command
        .arg("--version")
        .current_dir(root)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动版本检查")?;
    let start = Instant::now();
    while proc.try_wait().map_err(|_| "检查进程异常")?.is_none() {
        if start.elapsed() > Duration::from_secs(8) {
            let _ = proc.kill();
            let _ = proc.wait();
            return Err("本机版本检查超时".into());
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    let out = proc.wait_with_output().map_err(|_| "无法读取版本")?;
    let msg = String::from_utf8_lossy(&out.stdout);

    let version = msg
        .split_whitespace()
        .find_map(|v| {
            let v = v.trim_start_matches('v');
            stable(v).ok().map(|_| v.to_owned())
        })
        .ok_or("未识别稳定版，请沿原渠道管理")?;
    if !out.status.success() || expected.is_some_and(|s| s != version) {
        return Err("程序与安装记录版本不一致，请检查安装".into());
    }
    Ok(Local {
        version,
        path: exe.to_string_lossy().into_owned(),
    })
}
fn official(config: &str, scope: &str) -> bool {
    let mut global = None;
    let mut scoped = None;
    for line in config.lines() {
        if let Some(value) = line.strip_prefix("registry=") {
            global = Some(value)
        }
        if let Some(value) = line.strip_prefix(&format!("{scope}=")) {
            scoped = Some(value)
        }
    }
    matches!(
        scoped,
        Some("undefined" | "https://registry.npmjs.org/" | "https://registry.npmjs.org")
    ) && matches!(
        global,
        Some("https://registry.npmjs.org/" | "https://registry.npmjs.org")
    )
}
fn npm(tool: Tool, root: &Path, target: &str, net: &Network) -> Result<()> {
    stable(target)?;
    let (pkg, _) = tool.package().ok_or("渠道不匹配")?;
    let scope = format!("{}:registry", pkg.split('/').next().unwrap());
    let node_dir =
        PathBuf::from(env::var_os("ProgramFiles").ok_or("未找到 Node.js")?).join("nodejs");
    let node = check_path(&node_dir, "node.exe")?;
    let js = check_path(&node_dir, "node_modules/npm/bin/npm-cli.js")?;
    let config = quiet(&node)
        .arg(&js)
        .current_dir(root)
        .args(["config", "get", "registry", &scope, "--global"])
        .output()
        .map_err(|_| "无法核对 npm 源")?;
    if !config.status.success() || !official(&String::from_utf8_lossy(&config.stdout), &scope) {
        return Err("当前 npm 源与官方查询来源不一致，未切换源，请沿原渠道更新".into());
    }
    let mut cmd = quiet(&node);
    net.apply(&mut cmd);
    cmd.current_dir(root)
        .arg(js)
        .args(["install", "--global", "--prefix"])
        .arg(root)
        .args([
            "--no-audit",
            "--no-fund",
            "--prefer-online",
            "--fetch-retries=1",
            "--fetch-timeout=60000",
            "--include=optional",
        ])
        .arg(format!("{pkg}@{target}"));
    let out = cmd.output().map_err(|_| "无法启动 npm")?;
    if out.status.success() {
        return Ok(());
    }
    let e = String::from_utf8_lossy(&out.stderr);
    let msg = if [
        "ETIMEDOUT",
        "ECONNRESET",
        "ENOTFOUND",
        "ECONNREFUSED",
        "EAI_AGAIN",
    ]
    .iter()
    .any(|code| e.contains(code))
    {
        "下载连接失败，请检查网络与代理"
    } else if e.contains("EPERM") || e.contains("EBUSY") {
        "文件可能正被占用或缺少权限"
    } else {
        "npm 未完成安装，请检查软件源和本机环境"
    };
    Err(msg.into())
}
pub fn upgrade(
    tool: Tool,
    net: &Network,
    root: &Path,
    from: &str,
    target: &str,
    stage: impl Fn(&str),
) -> Result<Local> {
    if stable(target)? <= stable(from)?
        || latest(tool, net)?.version != target
        || inspect(tool, root)?.version != from
    {
        return Err("安装状态或发布版本已变，请重新检查".into());
    }
    if crate::safety::in_use(tool, root)? {
        return Err("检测到此安装正在运行。请保存工作并退出对应 CLI 后重试。".into());
    }
    stage("updating");
    let result = if tool.package().is_some() {
        npm(tool, root, target, net)
    } else {
        let mut command = quiet(&check_path(root, &format!("{}.exe", tool.name()))?);
        net.apply(&mut command);
        command
            .arg("update")
            .current_dir(root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| "无法启动官方更新程序".to_string())
            .and_then(|s| {
                if s.success() {
                    Ok(())
                } else {
                    Err("官方更新命令未完成，请检查网络、权限与运行中任务".into())
                }
            })
    };
    stage("verifying");
    let now = inspect(tool, root).map_err(|_| "执行后无法确认版本，请重新检查安装".to_string())?;
    verify(result, now, target)
}
fn verify(result: Result<()>, now: Local, target: &str) -> Result<Local> {
    result.map_err(|m| format!("{m}。实际版本 {}", now.version))?;
    if now.version != target {
        return Err(format!("未升至目标版本，实际版本为 {}", now.version));
    }
    Ok(now)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uncertain_registry_blocked() {
        let official = |s: &str| super::official(s, "@opencode:registry");
        let base = "registry=https://registry.npmjs.org/\r\n@opencode:registry=";
        assert!(official(&format!("{base}undefined")));
        assert!(!official(&format!("{base}https://example.org")));
        assert!(!official(""));
    }
    #[test]
    fn exit_zero_is_insufficient() {
        let local = || Local {
            version: "2.6.5".into(),
            path: "test".into(),
        };
        assert!(verify(Ok(()), local(), "2.6.6").is_err());
        assert!(verify(Err("failed".into()), local(), "2.6.5").is_err());
    }
    #[test]
    fn reject_unstable() {
        for v in ["v1.2.3", "2.3.1-beta", "3.0", "2.3.1+test", "2.6.6;cmd"] {
            assert!(stable(v).is_err())
        }
    }
    #[test]
    fn missing_blocked() {
        assert!(inspect(Opencode, Path::new("missing")).is_err())
    }
    #[test]
    #[ignore]
    fn isolated() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".tmp")
            .join(format!(
                "fixture-{}-{}",
                std::process::id(),
                std::time::UNIX_EPOCH.elapsed().unwrap().as_millis()
            ));
        fs::create_dir_all(root.parent().unwrap()).unwrap();
        fs::create_dir(&root).unwrap();
        println!("fixture {}", root.display());
        let net = Network::new("auto").unwrap();
        let target = latest(Opencode, &net).unwrap().version;
        assert!(!crate::releases::one(Opencode, &target, &net)
            .unwrap()
            .body
            .is_empty());
        npm(Opencode, &root, "2.6.5", &net).unwrap();
        let old = inspect(Opencode, &root).unwrap();
        assert_eq!(old.version, "2.6.5");
        assert!(upgrade(Opencode, &net, &root, "2.6.4", &target, |_| panic!()).is_err());
        let new = upgrade(Opencode, &net, &root, &old.version, &target, |s| {
            println!("{s}")
        })
        .unwrap();
        assert_eq!(old.path, new.path);
        println!("{} -> {}", old.version, new.version);
    }
}
