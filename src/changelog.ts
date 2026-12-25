export type ChangelogEntry = {
  kind: "breaking" | "feat" | "perf" | "fix" | "change";
  text: string;
};

export type OrbitRelease = {
  version: string;
  lead: string;
  entries: ChangelogEntry[];
};

export const ORBIT_CHANGELOG: readonly OrbitRelease[] = [
  {
    version: "v0.4.0",
    lead: "扩展至 13 款主流 AI CLI 全渠道管理，正式落成「恒星 / 星座 / 星轨」三大观测视图、9 套行星地貌贴图，以及四星无轨设置页与排障闭环。",
    entries: [
      {
        kind: "feat",
        text: "**13 款 AI CLI 全渠道接入** 新增 Pi Coding Agent、GitHub Copilot CLI、Gemini CLI、Qwen Code、MiniMax Code、Qoder CLI、OpenClaw 与 Hermes Agent，覆盖 npm、WinGet、Homebrew 与官方原生渠道，并补齐安装前 Node.js 实时版本核验与卸载前通道复核。",
      },
      {
        kind: "feat",
        text: "**「星座」大尺度 3D 发现视图** 全新深空星野支持三区聚光筛选、`/` 快捷检索与键盘巡星，9 套高精度行星地貌贴图适配全 13 款 CLI，未装项可原地预览并一键直达安装。",
      },
      {
        kind: "feat",
        text: "**「星轨」本地只读用量观测台** 新增光变山脊、连续分光带、项目星群下钻、24 小时昼夜节律与缓存省流环，支持全 13 款 CLI（含 Antigravity 本地会话精确解析）与 16:9 / 3:4 无隐私星轨纪念卡导出；本地增量缓存全面采用路径摘要脱敏。",
      },
      {
        kind: "feat",
        text: "**四星无轨设置页与排障闭环** 顶栏主视图正式定名为「恒星 / 星座 / 星轨」；设置页升级为无轨引力星盘（网络连接、官方网站、开源仓库、更新日志），补齐四源并行延迟诊断与多入口冲突逐条定位排查。",
      },
    ],
  },
  {
    version: "v0.3.2",
    lead: "打磨详情页与侧栏的视觉层次：恢复星球常态亮度、补齐克制的待更新星点，并升级更新说明双栏排版与阅读动线。",
    entries: [
      {
        kind: "feat",
        text: "**待更新自动展开与版次同行** 选中未跳过的待更新 CLI 时自动展开更新说明，`最新版 / 当前版` 切换移至标题行右侧顶替日期（单版本仍显示日期），上下文窗口统一排在更新说明下方。",
      },
      {
        kind: "feat",
        text: "**更新说明杂志双栏排版** 短领词自动对齐左栏、正文防孤字换行，命令键帽改为无框柔底色（破坏性变更走暖琥珀色），底部图例同步微放大提升可读性。",
      },
      {
        kind: "feat",
        text: "**侧栏待更新星色微光点** 可批量更新项右侧补上静止星色微光点并提亮目标版本号，需单独确认项以空心环区分，已最新项压暗一档。",
      },
      {
        kind: "fix",
        text: "**恢复星球常态亮度** 将斜向渐隐收回到最左侧并微提常态透明度，仅在展开更新说明时压暗表面、保住外圈大气亮弧。",
      },
    ],
  },
  {
    version: "v0.3.1",
    lead: "修复展开更新说明时星球未压暗的视觉回归，并加固云端中文摘要生成流水线以彻底解决长日志丢翻译。",
    entries: [
      {
        kind: "fix",
        text: "**恢复星球斜向渐隐与阅读压暗** 保持单层静态星球与柔和切换幅度，恢复 `--limb-fade` 遮罩，展开更新说明时表面自动退暗并保住外圈大气亮弧。",
      },
      {
        kind: "fix",
        text: "**根治长日志摘要丢失** 生成端先过滤 `Changelog` / `Desktop` 等噪声章节、适配思考模型令牌上限并启用 3 级递进重试，部分失败不再静默显示绿灯。",
      },
    ],
  },
  {
    version: "v0.3.0",
    lead: "上线免签名 SHA-256 应用内更新与零层新版入口，明示卸载入口并优化行星合成层占用。",
    entries: [
      {
        kind: "feat",
        text: "**应用内更新与 SHA-256 校验** 支持在应用内下载当前平台安装包并核对 `SHA256SUMS.txt`、随时取消与本地复用；Windows 拉起安装向导并退出，macOS 唤起 DMG 并附一键放行命令。",
      },
      {
        kind: "feat",
        text: "**零层新版提醒入口** 发现新版时在顶栏 `Orbit` 旁直接显示 `新版 vX.Y.Z ↑`，设置页星盘中心同步显示 `v当前 → 最新`，点击直达更新弹窗。",
      },
      {
        kind: "feat",
        text: "**云端摘要质量升级** 启用 JSON 结构化输出并优先拉取 `/releases/latest`，提示词收紧去复读、去夸张词与开发者去噪。",
      },
      {
        kind: "perf",
        text: "**行星合成层精简与文案优化** 行星地平线改为单层贴图并移除全屏 `mask-composite` 遮罩（黑洞保持满帧满清），可卸载渠道底部明确标注「路径、历史与卸载」。",
      },
    ],
  },
  {
    version: "v0.2.1",
    lead: "修复官方更新日志多字节字符崩溃并接入 Claude Code 官方 npm 渠道，同步升级云端原文先行与 30 分钟巡检。",
    entries: [
      {
        kind: "fix",
        text: "**修复日志解析崩溃** 修复官方更新日志含 `→` 等多字节字符时触发的后台异常退出，并将重试冷却缩短至 1 分钟。",
      },
      {
        kind: "feat",
        text: "**云端原文先行与 30 分钟巡检** 优先读取云端预清洗的官方 Markdown 原文，摘要同步提频至每 30 分钟错峰运行。",
      },
      {
        kind: "fix",
        text: "**Claude Code npm 渠道适配** 双端支持识别、更新与卸载 `@anthropic-ai/claude-code` 全局安装，Windows 未装时一键安装仍优先 WinGet。",
      },
    ],
  },
  {
    version: "v0.2.0",
    lead: "单核聚焦 AI CLI 全生命周期：支持受控一键安装与干净卸载、光学天体环绕设置页、原生最大化星轨开屏与五款官方源统一。",
    entries: [
      {
        kind: "feat",
        text: "**受控一键安装与干净卸载** 支持 npm、WinGet 与 Homebrew 渠道直接安装未装工具，或干净卸载程序本体且绝不触碰个人配置与密钥。",
      },
      {
        kind: "feat",
        text: "**光学星盘设置与多版日志** 设置页升级为三维深空星盘，原处展开悬浮浮层并保留多版本更新日志；启动采用零白屏最大化星轨揭幕。",
      },
      {
        kind: "feat",
        text: "**上下文调校体验重构** Codex 自动静默补齐新模型缓存，Kimi 与 OpenCode 支持一键点回默认，修改后就地提供轻撤回。",
      },
      {
        kind: "fix",
        text: "**多环境兼容与全源统一** Windows 放宽非默认 npm 全局目录（nvm-windows / fnm / 自定义前缀）识别，Antigravity 切至官方 GitHub 发布源实时同步日志。",
      },
    ],
  },
  {
    version: "v0.1.1",
    lead: "缩小黑洞画布，降低显存占用与安装包体积。",
    entries: [
      {
        kind: "feat",
        text: "**黑洞画布局部化与离屏缓存** 将实时画布裁回右上角局部并缓存静态光环层，窗口隐藏或切入设置页自动释放显存缓冲。",
      },
      {
        kind: "feat",
        text: "**星球与星空贴图无损重采样** 五款星球与底图按高清窗口比例重采样，安装包瘦身约 1 MB，切页显存占用更轻。",
      },
      {
        kind: "feat",
        text: "**星轨遥测与全局设置** 无框实时网速曲线、全干线连通性测试、五款官方矢量标志与失败就地分层诊断。",
      },
      {
        kind: "fix",
        text: "**全量代理与多渠道可靠性** 覆盖 `.npmrc` 静态代理优先级，双端兼容原生 / npm / Homebrew / WinGet 更新与防锁保护。",
      },
    ],
  },
  {
    version: "v0.1.0",
    lead: "首个公开内测版，支持 Windows x64 和 macOS Apple Silicon。",
    entries: [
      {
        kind: "feat",
        text: "**五款 CLI 巡检** 集中检查 Codex、Claude Code、Antigravity、OpenCode 和 Kimi Code 的安装与版本状态。",
      },
      {
        kind: "feat",
        text: "**中文摘要** 阅读版本更新要点，随时对照官方原文。",
      },
    ],
  },
];
