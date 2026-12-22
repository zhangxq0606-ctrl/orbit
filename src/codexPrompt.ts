export type CodexPromptInput = {
  configPath: string;
  catalogPath: string;
  configExists: boolean;
  mounted: boolean;
  mountedOther?: string | null;
  globalOverrides: string[];
};

/** Format a filesystem path as a valid TOML string (literal string when safe, escaped basic string otherwise). */
export function formatTomlPath(path: string): string {
  if (!/['\r\n\t\x00-\x1f\x7f]/.test(path)) {
    return `'${path}'`;
  }
  const escaped = path
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

export function buildCodexAgentPrompt(st: CodexPromptInput): string {
  const tomlPath = formatTomlPath(st.catalogPath);
  const steps: string[] = [];

  if (!st.mounted) {
    if (!st.configExists) {
      steps.push(
        `1. 如该配置文件尚不存在则直接创建；在文件顶层（任何 [section] 标题之前）写入：\n   model_catalog_json = ${tomlPath}`,
      );
    } else if (st.mountedOther) {
      steps.push(
        `1. 该文件顶层当前已指向其他模型清单（${st.mountedOther}）；请先在回复中说明原值，再在顶层（任何 [section] 标题之前）将其更新为：\n   model_catalog_json = ${tomlPath}`,
      );
    } else {
      steps.push(
        `1. 在文件顶层（任何 [section] 标题之前）设置或更新：\n   model_catalog_json = ${tomlPath}`,
      );
    }
  }

  if (st.globalOverrides.length > 0) {
    steps.push(
      `${steps.length + 1}. 移除顶层的 ${st.globalOverrides.join("、")}，避免全局上限覆盖按模型独立设置的上下文窗口。`,
    );
  }

  steps.push(
    `${steps.length + 1}. 不要修改模型清单文件本身，也不要重排、格式化或改动 config.toml 的其余配置、注释、MCP 与插件项。`,
  );
  steps.push(
    `${steps.length + 1}. 保存后核对顶层仅有一处 model_catalog_json、无重复键且 TOML 可正常解析，然后告知我。`,
  );

  return [
    "请帮我为本机 Codex 关联 Orbit 生成的独立模型清单：",
    `配置文件：${st.configPath}`,
    `模型清单：${st.catalogPath}`,
    "",
    "请严格仅执行以下改动：",
    ...steps,
  ].join("\n");
}
