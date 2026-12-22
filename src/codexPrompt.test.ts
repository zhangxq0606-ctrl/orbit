import { describe, expect, it } from "vitest";
import { buildCodexAgentPrompt, formatTomlPath } from "./codexPrompt";

describe("codexPrompt", () => {
  it("uses literal TOML string for standard Windows paths and escapes paths with single quotes", () => {
    expect(formatTomlPath("C:\\Users\\alice\\.codex\\orbit-models.json")).toBe(
      "'C:\\Users\\alice\\.codex\\orbit-models.json'",
    );
    expect(formatTomlPath("C:\\Users\\O'Connor\\.codex\\orbit-models.json")).toBe(
      '"C:\\\\Users\\\\O\'Connor\\\\.codex\\\\orbit-models.json"',
    );
  });

  it("handles missing config.toml, guardrails, and strict verification steps", () => {
    const prompt = buildCodexAgentPrompt({
      configPath: "C:\\Users\\alice\\.codex\\config.toml",
      catalogPath: "C:\\Users\\alice\\.codex\\orbit-models.json",
      configExists: false,
      mounted: false,
      mountedOther: null,
      globalOverrides: [],
    });
    expect(prompt).toContain("如该配置文件尚不存在则直接创建");
    expect(prompt).toContain("model_catalog_json = 'C:\\Users\\alice\\.codex\\orbit-models.json'");
    expect(prompt).toContain("不要修改模型清单文件本身");
    expect(prompt).toContain("顶层仅有一处 model_catalog_json、无重复键且 TOML 可正常解析");
  });

  it("warns before replacing an existing custom model_catalog_json and lists global overrides", () => {
    const prompt = buildCodexAgentPrompt({
      configPath: "/Users/alice/.codex/config.toml",
      catalogPath: "/Users/alice/.codex/orbit-models.json",
      configExists: true,
      mounted: false,
      mountedOther: "/Users/alice/custom-models.json",
      globalOverrides: ["model_context_window", "model_auto_compact_token_limit"],
    });
    expect(prompt).toContain("指向其他模型清单（/Users/alice/custom-models.json）");
    expect(prompt).toContain("先在回复中说明原值");
    expect(prompt).toContain("移除顶层的 model_context_window、model_auto_compact_token_limit");
  });
});
