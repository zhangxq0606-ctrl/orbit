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
    Pi,
    Copilot,
    Gemini,
    Qwen,
    Minimax,
    Qoder,
    Openclaw,
    Hermes,
}

#[allow(dead_code)]
pub const ALL_TOOLS: &[Tool] = &[
    Tool::Codex,
    Tool::Claude,
    Tool::Agy,
    Tool::Opencode,
    Tool::Kimi,
    Tool::Pi,
    Tool::Copilot,
    Tool::Gemini,
    Tool::Qwen,
    Tool::Minimax,
    Tool::Qoder,
    Tool::Openclaw,
    Tool::Hermes,
];

pub fn is_js_entry(bin: &str) -> bool {
    bin.ends_with(".js") || bin.ends_with(".mjs") || bin.ends_with(".cjs")
}

#[derive(Clone, Copy, Debug)]
pub struct NpmSpec {
    pub package: &'static str,
    #[allow(dead_code)]
    pub win_bin: &'static str,
    #[allow(dead_code)]
    pub unix_bin: &'static str,
    #[allow(dead_code)]
    pub min_node_major: u32,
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
            min_node_major: 20,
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
            min_node_major: 20,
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
            min_node_major: 20,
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
            min_node_major: 20,
        }),
        alt_npm: None,
        github_release: Some(("MoonshotAI/kimi-code", "@moonshot-ai/kimi-code@")),
        native_update_args: &["upgrade", "--yes"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Pi,
        id: "pi",
        manual_url: "https://github.com/earendil-works/pi",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@earendil-works/pi-coding-agent",
            win_bin: "dist/bundle/cli.js",
            unix_bin: "dist/bundle/cli.js",
            min_node_major: 22,
        }),
        alt_npm: None,
        github_release: Some(("earendil-works/pi", "v")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Copilot,
        id: "copilot",
        manual_url: "https://github.com/github/copilot-cli",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@github/copilot",
            win_bin: "npm-loader.js",
            unix_bin: "npm-loader.js",
            min_node_major: 22,
        }),
        alt_npm: None,
        github_release: Some(("github/copilot-cli", "v")),
        native_update_args: &["update"],
        winget_id: Some("GitHub.Copilot"),
    },
    ToolSpec {
        tool: Tool::Gemini,
        id: "gemini",
        manual_url: "https://github.com/google-gemini/gemini-cli",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@google/gemini-cli",
            win_bin: "bundle/gemini.js",
            unix_bin: "bundle/gemini.js",
            min_node_major: 20,
        }),
        alt_npm: None,
        github_release: Some(("google-gemini/gemini-cli", "v")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Qwen,
        id: "qwen",
        manual_url: "https://github.com/QwenLM/qwen-code",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@qwen-code/qwen-code",
            win_bin: "cli-entry.js",
            unix_bin: "cli-entry.js",
            min_node_major: 22,
        }),
        alt_npm: None,
        github_release: Some(("QwenLM/qwen-code", "v")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Minimax,
        id: "minimax",
        manual_url: "https://github.com/MiniMax-AI/minimax-code",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@minimax-ai/code",
            win_bin: "cli.js",
            unix_bin: "cli.js",
            min_node_major: 22,
        }),
        alt_npm: None,
        github_release: Some(("MiniMax-AI/minimax-code", "v")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Qoder,
        id: "qoder",
        manual_url: "https://qoder.com/cli",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "@qoder-ai/qodercli",
            win_bin: "bundle/qodercli.js",
            unix_bin: "bundle/qodercli.js",
            min_node_major: 20,
        }),
        alt_npm: None,
        github_release: Some(("QoderAI/changelog-CLI", "")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Openclaw,
        id: "openclaw",
        manual_url: "https://github.com/openclaw/openclaw",
        version_host: "registry.npmjs.org",
        npm: Some(NpmSpec {
            package: "openclaw",
            win_bin: "openclaw.mjs",
            unix_bin: "openclaw.mjs",
            min_node_major: 22,
        }),
        alt_npm: None,
        github_release: Some(("openclaw/openclaw", "v")),
        native_update_args: &["update"],
        winget_id: None,
    },
    ToolSpec {
        tool: Tool::Hermes,
        id: "hermes",
        manual_url: "https://github.com/NousResearch/hermes-agent",
        version_host: "github.com",
        npm: None,
        alt_npm: None,
        github_release: Some(("NousResearch/hermes-agent", "v")),
        native_update_args: &["update"],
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
            Tool::Pi => &SPECS[5],
            Tool::Copilot => &SPECS[6],
            Tool::Gemini => &SPECS[7],
            Tool::Qwen => &SPECS[8],
            Tool::Minimax => &SPECS[9],
            Tool::Qoder => &SPECS[10],
            Tool::Openclaw => &SPECS[11],
            Tool::Hermes => &SPECS[12],
        }
    }

    pub const fn name(self) -> &'static str {
        self.spec().id
    }

    pub const fn primary_bin(self) -> &'static str {
        self.entry_names()[0]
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

    pub const fn min_node_major(self) -> Option<u32> {
        match self.spec().npm {
            Some(n) => Some(n.min_node_major),
            None => match self.spec().alt_npm {
                Some(n) => Some(n.min_node_major),
                None => None,
            },
        }
    }

    pub const fn native_update_args(self) -> &'static [&'static str] {
        self.spec().native_update_args
    }

    pub const fn entry_names(self) -> &'static [&'static str] {
        match self {
            Tool::Opencode => &["opencode", "opencode2"],
            Tool::Codex => &["codex"],
            Tool::Claude => &["claude"],
            Tool::Agy => &["agy"],
            Tool::Kimi => &["kimi"],
            Tool::Pi => &["pi"],
            Tool::Copilot => &["copilot"],
            Tool::Gemini => &["gemini"],
            Tool::Qwen => &["qwen"],
            Tool::Minimax => &["mcode"],
            Tool::Qoder => &["qodercli", "qoder"],
            Tool::Openclaw => &["openclaw"],
            Tool::Hermes => &["hermes"],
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
        assert_eq!(SPECS.len(), ALL_TOOLS.len());
        for &tool in ALL_TOOLS {
            assert_eq!(tool.spec().tool, tool);
            assert!(!tool.name().is_empty());
            assert!(!tool.primary_bin().is_empty());
            assert!(tool.manual().starts_with("https://"));
            assert!(tool.spec().github_release.is_some());
        }
        assert_eq!(
            Tool::Claude.any_npm(),
            Some(("@anthropic-ai/claude-code", "bin/claude.exe"))
        );
        assert_eq!(Tool::Minimax.primary_bin(), "mcode");
        assert_eq!(Tool::Qoder.primary_bin(), "qodercli");
        assert!(is_js_entry("dist/main.mjs"));
        assert!(is_js_entry("bundle/qodercli.js"));
        assert!(!is_js_entry("bin/opencode.exe"));
    }
}
