//! Declarative single source of truth for built-in AI CLI tools.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Codex,
    Claude,
    Agy,
    Opencode,
    Kimi,
}

#[derive(Clone, Copy, Debug)]
pub struct NpmSpec {
    pub package: &'static str,
    #[allow(dead_code)]
    pub win_bin: &'static str,
    #[allow(dead_code)]
    pub unix_bin: &'static str,
}

impl NpmSpec {
    pub const fn bin_for_current_os(self) -> &'static str {
        #[cfg(windows)]
        {
            self.win_bin
        }
        #[cfg(not(windows))]
        {
            self.unix_bin
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ToolSpec {
    #[allow(dead_code)]
    pub tool: Tool,
    pub id: &'static str,
    pub manual_url: &'static str,
    pub version_host: &'static str,
    /// Primary npm package spec (OpenCode, Kimi).
    pub npm: Option<NpmSpec>,
    /// Optional secondary npm package spec when tool supports both native and npm (Codex).
    pub alt_npm: Option<NpmSpec>,
    /// GitHub repo & release tag prefix for release notes / summaries.
    pub github_release: Option<(&'static str, &'static str)>,
    /// Native self-upgrade CLI arguments.
    pub native_update_args: &'static [&'static str],
    /// Windows WinGet package ID if supported.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub winget_id: Option<&'static str>,
}

pub const SPECS: &[ToolSpec] = &[
    ToolSpec {
        tool: Tool::Codex,
        id: "codex",
        manual_url: "https://developers.openai.com/codex/cli/",
        version_host: "github.com",
        npm: None,
        alt_npm: Some(NpmSpec {
            package: "@openai/codex",
            win_bin: "bin/codex.js",
            unix_bin: "bin/codex.js",
        }),
        github_release: Some(("openai/codex", "rust-v")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Claude,
        id: "claude",
        manual_url: "https://code.claude.com/docs/en/setup",
        version_host: "downloads.claude.ai",
        npm: None,
        // Official npm package ships a native binary at bin/claude.exe (same layout as @opencode/cli).
        alt_npm: Some(NpmSpec {
            package: "@anthropic-ai/claude-code",
            win_bin: "bin/claude.exe",
            unix_bin: "bin/claude.exe",
        }),
        github_release: Some(("anthropics/claude-code", "v")),
        native_update_args: &["update"],
        winget_id: Some("Anthropic.ClaudeCode"),
    },
    ToolSpec {
        tool: Tool::Agy,
        id: "agy",
        manual_url: "https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli",
        version_host: "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
        npm: None,
        alt_npm: None,
        github_release: Some(("google-antigravity/antigravity-cli", "")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Opencode,
        id: "opencode",
        manual_url: "https://opencode.ai/docs/",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@opencode/cli",
            win_bin: "bin/opencode.exe",
            // Verified on macOS arm64: @opencode/cli's package.json bin points to ./bin/opencode.exe
            // on both Windows and macOS/Linux (the file is a native Mach-O/ELF binary despite the suffix).
            unix_bin: "bin/opencode.exe",
        }),
        alt_npm: None,
        github_release: Some(("anomalyco/opencode", "v")),
        native_update_args: &["upgrade"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Kimi,
        id: "kimi",
        manual_url: "https://moonshotai.github.io/kimi-code/en/guides/getting-started.html",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@moonshot-ai/kimi-code",
            win_bin: "dist/main.mjs",
            unix_bin: "dist/main.mjs",
        }),
        alt_npm: None,
        github_release: Some(("MoonshotAI/kimi-code", "@moonshot-ai/kimi-code@")),
        native_update_args: &["upgrade", "--yes"],
        winget_id: None,
    },
];

impl Tool {
    pub const fn spec(self) -> &'static ToolSpec {
        match self {
            Tool::Codex => &SPECS[0],
            Tool::Claude => &SPECS[1],
            Tool::Agy => &SPECS[2],
            Tool::Opencode => &SPECS[3],
            Tool::Kimi => &SPECS[4],
        }
    }

    pub const fn name(self) -> &'static str {
        self.spec().id
    }

    pub const fn manual(self) -> &'static str {
        self.spec().manual_url
    }

    pub const fn version_host(self) -> &'static str {
        self.spec().version_host
    }

    pub const fn package(self) -> Option<(&'static str, &'static str)> {
        match self.spec().npm {
            Some(n) => Some((n.package, n.bin_for_current_os())),
            None => None,
        }
    }

    pub const fn any_npm(self) -> Option<(&'static str, &'static str)> {
        match self.spec().npm {
            Some(n) => Some((n.package, n.bin_for_current_os())),
            None => match self.spec().alt_npm {
                Some(n) => Some((n.package, n.bin_for_current_os())),
                None => None,
            },
        }
    }

    pub const fn native_update_args(self) -> &'static [&'static str] {
        self.spec().native_update_args
    }

    pub fn entry_names(self) -> &'static [&'static str] {
        match self {
            Tool::Opencode => &["opencode", "opencode2"],
            Tool::Codex => &["codex"],
            Tool::Claude => &["claude"],
            Tool::Agy => &["agy"],
            Tool::Kimi => &["kimi"],
        }
    }
}

/// Resolve whether `root` holds an npm global prefix installation of `tool`.
pub(crate) fn package_for(tool: Tool, root: &Path) -> Option<(&'static str, &'static str)> {
    let modules_dir = if cfg!(target_os = "macos") || cfg!(unix) {
        "lib/node_modules"
    } else {
        "node_modules"
    };
    if let Some((pkg, bin)) = tool.package() {
        return if root.join(modules_dir).is_dir() {
            Some((pkg, bin))
        } else {
            None
        };
    }
    if let Some(alt) = tool.spec().alt_npm {
        let bin = alt.bin_for_current_os();
        if root.join(modules_dir).join(alt.package).join(bin).is_file() {
            return Some((alt.package, bin));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_npm_bin_matches_platform() {
        let spec = Tool::Opencode.spec().npm.unwrap();
        assert_eq!(spec.win_bin, "bin/opencode.exe");
        assert_eq!(spec.unix_bin, "bin/opencode.exe");
        assert_eq!(Tool::Opencode.package(), Some(("@opencode/cli", "bin/opencode.exe")));
    }

    #[test]
    fn specs_match_enum_order() {
        for tool in [Tool::Codex, Tool::Claude, Tool::Agy, Tool::Opencode, Tool::Kimi] {
            assert_eq!(tool.spec().tool, tool);
            assert!(!tool.name().is_empty());
            assert!(tool.manual().starts_with("https://"));
        }
        assert_eq!(
            Tool::Claude.any_npm(),
            Some(("@anthropic-ai/claude-code", "bin/claude.exe"))
        );
    }
}
