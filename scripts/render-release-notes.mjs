import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TAG_RE = /^v(\d+\.\d+\.\d+)$/;
const KIND_LABELS = {
  breaking: "需注意",
  feat: "新增",
  perf: "优化",
  fix: "修复",
  change: "变更",
};

/**
 * Extracts a release entry matching `tag` (e.g. "v0.3.2") from `src/changelog.ts`
 * without requiring a TypeScript compiler or external dependencies.
 */
export function extractReleaseEntry(source, tag) {
  if (!TAG_RE.test(tag)) {
    throw new Error(`无效标签格式：${tag}（需要 vMAJOR.MINOR.PATCH）`);
  }
  const versionNeedle = `version: "${tag}"`;
  const idx = source.indexOf(versionNeedle);
  if (idx < 0) {
    throw new Error(`src/changelog.ts 中找不到版本 ${tag} 的更新日志`);
  }
  const blockStart = source.lastIndexOf("{", idx);
  if (blockStart < 0) throw new Error(`无法定位 ${tag} 区块起点`);
  const nextVersion = source.indexOf('version: "v', idx + versionNeedle.length);
  const block = nextVersion >= 0 ? source.slice(blockStart, nextVersion) : source.slice(blockStart);

  const leadMatch = block.match(/lead:\s*"((?:\\.|[^"\\])*)"/);
  if (!leadMatch) throw new Error(`src/changelog.ts 中 ${tag} 缺少 lead 摘要`);
  const lead = JSON.parse(`"${leadMatch[1]}"`);

  const entries = [];
  const entryRe = /kind:\s*"(breaking|feat|perf|fix|change)"\s*,\s*text:\s*"((?:\\.|[^"\\])*)"/g;
  for (const m of block.matchAll(entryRe)) {
    entries.push({
      kind: m[1],
      text: JSON.parse(`"${m[2]}"`),
    });
  }
  if (entries.length === 0) {
    throw new Error(`src/changelog.ts 中 ${tag} 缺少更新条目`);
  }
  return { version: tag, lead, entries };
}

export function renderReleaseNotes(release) {
  const lines = [
    `Orbit ${release.version}（Windows 10/11 x64 + macOS Apple Silicon）`,
    "",
    release.lead,
    "",
    "### 更新内容",
    ...release.entries.map((e) => `- **${KIND_LABELS[e.kind] || "变更"}**：${e.text}`),
    "",
    "### 下载与安装",
    "- **Windows x64**：下载 `Orbit_*_x64-setup.exe`（仅当前用户安装，内置 WebView2 轻引导器，无需管理员权限）。",
    "- **macOS (Apple Silicon)**：下载 `Orbit_*_aarch64.dmg`，打开后将 Orbit 拖入「应用程序」。",
    "- **完整性校验**：下载同批次 `SHA256SUMS.txt` 核对安装包哈希。",
    "",
    "### 首次打开提示（未签名版本）",
    "- **Windows SmartScreen**：遇到「已保护你的电脑」时，点击「更多信息」→「仍要运行」。",
    "- **macOS Gatekeeper**：首次打开若提示「已损坏，无法打开 / 移到废纸篓」（因未购 Apple 公证签名），拖入「应用程序」后在「终端」执行：",
    "  ```bash",
    "  xattr -dr com.apple.quarantine /Applications/Orbit.app",
    "  ```",
    "",
  ];
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  let tag = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tag" && args[i + 1]) {
      tag = args[++i];
    } else if (args[i].startsWith("--tag=")) {
      tag = args[i].slice("--tag=".length);
    }
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (!tag) {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    tag = `v${pkg.version}`;
  }
  const source = readFileSync(join(root, "src/changelog.ts"), "utf8");
  const entry = extractReleaseEntry(source, tag);
  process.stdout.write(renderReleaseNotes(entry));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) main();
