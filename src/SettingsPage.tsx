import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronIcon, OrbitMark } from "./Icons";
import { OrbitalTrack } from "./Notes";
import { clearNotesCache, countNotesCache, observeNotes } from "./notesCache";
import { ids, type AppUpdate } from "./library";

const APP_VERSION = "0.1.1";

function openProjectLink(kind: "repo" | "releases" | "issues") {
  invoke("project_link", { kind }).catch((e) => {
    console.error("打开项目链接失败", e);
  });
}

const ORBIT_CHANGELOG = {
  version: "v0.1.1 · 2026.12",
  lead: "Orbit v0.1.1 轻量瘦身更新：画质与高刷流畅度保持不变，显著降低显存与安装包体积。",
  entries: [
    {
      kind: "feat" as const,
      text: "**黑洞画布局部化与离屏缓存** 将实时画布裁回右上角局部并缓存静态光环层，窗口隐藏或切入设置页自动释放显存缓冲。",
    },
    {
      kind: "feat" as const,
      text: "**星球与星空贴图无损重采样** 五款星球与底图按高清窗口比例重采样，安装包瘦身约 1 MB，切页显存占用更轻。",
    },
    {
      kind: "feat" as const,
      text: "**星轨遥测与全局设置** 无框实时网速曲线、全干线连通性测试、五款官方矢量标志与失败就地分层诊断。",
    },
    {
      kind: "fix" as const,
      text: "**全量代理与多渠道可靠性** 覆盖 `.npmrc` 静态代理优先级，双端兼容原生 / npm / Homebrew / WinGet 更新与防锁保护。",
    },
  ],
};

function ClockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function LoopIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 4v5h-5" />
    </svg>
  );
}

function OrbitWebIcon() {
  return (
    <svg
      className="idx-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M2 12a10 10 0 0 1 18-6M22 12a10 10 0 0 1-18 6" />
    </svg>
  );
}

function CodeIcon() {
  return (
    <svg
      className="idx-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="m8 18-6-6 6-6M16 6l6 6-6 6" />
    </svg>
  );
}

function IssueIcon() {
  return (
    <svg
      className="idx-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

export function SettingsPage({
  currentProxy,
  busy,
  reducedMotion,
  appUpdate,
  onSetReducedMotion,
  onApplyProxy,
  onClearCache,
  onClose,
}: {
  currentProxy: string;
  busy: boolean;
  reducedMotion: boolean;
  appUpdate?: AppUpdate | null;
  onSetReducedMotion: (next: boolean) => void;
  onApplyProxy: (value: string) => void;
  onClearCache: () => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<"main" | "about" | "changelog">("main");

  const [mode, setMode] = useState(
    currentProxy.startsWith("http") ? "manual" : currentProxy,
  );
  const [port, setPort] = useState(() =>
    currentProxy.startsWith("http://127.0.0.1:")
      ? currentProxy.split(":")[2]
      : "",
  );
  const [result, setResult] = useState("");
  const [ok, setOk] = useState(true);
  const [testing, setTesting] = useState(false);
  const [cacheCount, setCacheCount] = useState(() => countNotesCache(ids));
  const [cacheMessage, setCacheMessage] = useState("");
  useEffect(() => {
    const sync = () => {
      setCacheCount(countNotesCache(ids));
      setCacheMessage("");
    };
    sync();
    return observeNotes(sync);
  }, []);

  useEffect(() => {
    setMode(currentProxy.startsWith("http") ? "manual" : currentProxy);
    setPort(
      currentProxy.startsWith("http://127.0.0.1:")
        ? currentProxy.split(":")[2]
        : "",
    );
  }, [currentProxy]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (testing) return;
        if (view === "changelog") setView("about");
        else if (view === "about") setView("main");
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, view, testing]);

  const value = mode === "manual" ? "http://127.0.0.1:" + port : mode;
  const invalid =
    mode === "manual" &&
    (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535);
  const dirty = value !== currentProxy;
  const showNetSub = mode === "manual" || dirty || Boolean(result);

  async function runDiagnose() {
    if (invalid || testing) return;
    setTesting(true);
    try {
      const res = await invoke<string>("diagnose", {
        proxy: value,
      });
      setOk(true);
      setResult(res);
    } catch (e) {
      setOk(false);
      setResult(String(e));
    } finally {
      setTesting(false);
    }
  }

  return (
    <article className="sheet-article settings-sheet" aria-label="设置">
      <div className="sheet-inner settings-inner">
        <div className="settings-head">
          <h1>
            {view === "main" ? (
              "设置"
            ) : view === "about" ? (
              "关于 Orbit"
            ) : (
              <>
                更新日志
                <code className="about-ver-badge">
                  {ORBIT_CHANGELOG.version}
                </code>
              </>
            )}
          </h1>
          {view === "about" && (
            <button
              type="button"
              className="settings-back"
              onClick={() => setView("main")}
            >
              ← 返回设置
            </button>
          )}
          {view === "changelog" && (
            <button
              type="button"
              className="settings-back"
              onClick={() => setView("about")}
            >
              ← 返回关于
            </button>
          )}
        </div>

        {view === "main" ? (
          <div className="kv-list">
            <div className={"kv-row" + (showNetSub ? " no-border" : "")}>
              <div className="kv-label">
                <span className="kv-name">网络连接</span>
                <button
                  type="button"
                  className="kv-link"
                  disabled={invalid || testing}
                  onClick={() => void runDiagnose()}
                >
                  {testing ? "测试中…" : "测试连通性"}
                </button>
              </div>
              <div className="ctx-seg" role="radiogroup" aria-label="连接方式">
                {(
                  [
                    ["auto", "自动检测"],
                    ["direct", "直连"],
                    ["manual", "本地代理"],
                  ] as const
                ).map(([val, text]) => (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={mode === val}
                    className={mode === val ? "on" : ""}
                    disabled={testing}
                    onClick={() => {
                      setMode(val);
                      setResult("");
                    }}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>

            {showNetSub && (
              <div className="net-sub">
                <div className="net-sub-left">
                  {mode === "manual" && (
                    <div className="port-inline-wrap">
                      <span className="port-prefix">127.0.0.1 :</span>
                      <input
                        aria-label="本机端口"
                        className={
                          "port-inline-input" +
                          (port && invalid ? " invalid" : "")
                        }
                        value={port}
                        disabled={testing}
                        placeholder="端口"
                        onChange={(e) => {
                          setPort(e.target.value);
                          setResult("");
                        }}
                      />
                      {port && invalid && (
                        <span className="port-inline-err">1–65535</span>
                      )}
                    </div>
                  )}
                  {result && (
                    <span
                      className={"net-diag-inline " + (ok ? "ok" : "err")}
                      role="status"
                    >
                      {ok ? "✓ " : "✕ "}
                      {result}
                    </span>
                  )}
                </div>
                {dirty && (
                  <button
                    type="button"
                    className="btn-apply-compact"
                    disabled={invalid || busy || testing}
                    onClick={() => {
                      onApplyProxy(value);
                      onClose();
                    }}
                  >
                    {busy ? "等待任务结束" : "应用并重新检查"}
                  </button>
                )}
              </div>
            )}

            <div className="kv-row">
              <div className="kv-label">
                <span className="kv-name">空间动效</span>
              </div>
              <div
                className="ctx-seg"
                role="radiogroup"
                aria-label="空间动效"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!reducedMotion}
                  className={!reducedMotion ? "on" : ""}
                  onClick={() => onSetReducedMotion(false)}
                >
                  跟随系统
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={reducedMotion}
                  className={reducedMotion ? "on" : ""}
                  onClick={() => onSetReducedMotion(true)}
                >
                  减弱
                </button>
              </div>
            </div>

            <div className="kv-row">
              <div className="kv-label">
                <span className="kv-name">摘要缓存</span>
                <span className="kv-meta">
                  {cacheMessage
                    ? cacheMessage
                    : cacheCount > 0
                      ? `${cacheCount} 条`
                      : "空"}
                </span>
              </div>
              <button
                type="button"
                className="btn-quiet-sm"
                disabled={cacheCount === 0}
                onClick={() => {
                  const cleared = clearNotesCache(ids);
                  setCacheMessage(cleared ? "已清空" : "部分缓存未清除，请重试");
                  onClearCache();
                }}
              >
                清空
              </button>
            </div>

            <button
              type="button"
              className="kv-row kv-nav-row no-border"
              onClick={() => setView("about")}
            >
              <span className="kv-name">关于 Orbit</span>
              <span className="kv-nav-right">
                {appUpdate && (
                  <span className="kv-nav-update">有新版 v{appUpdate.latest}</span>
                )}
                <span className="kv-nav-ver">v{APP_VERSION}</span>
                <ChevronIcon />
              </span>
            </button>
          </div>
        ) : view === "changelog" ? (
          <div className="about-log-view">
            <OrbitalTrack
              lead={ORBIT_CHANGELOG.lead}
              entries={ORBIT_CHANGELOG.entries}
              showLegend={true}
            />
          </div>
        ) : (
          <div className="about-view">
            <div className="about-s1-hero">
              <div className="about-s1-mark">
                <OrbitMark />
              </div>
              <div className="about-s1-copy">
                <div className="about-s1-title">
                  <span className="about-s1-name">Orbit</span>
                  <code className="about-ver-badge">v{APP_VERSION}</code>
                  {appUpdate && (
                    <button
                      type="button"
                      className="about-update-pill"
                      onClick={() => openProjectLink("releases")}
                    >
                      新版本 v{appUpdate.latest} ↗
                    </button>
                  )}
                </div>
                <p className="about-s1-tagline">
                  你的 AI 命令行工具库 · 版本巡检、中文摘要与上下文调校
                </p>
                <div className="about-pills">
                  <button
                    type="button"
                    className="about-pill"
                    onClick={() => setView("changelog")}
                  >
                    <ClockIcon />
                    <span>更新日志</span>
                  </button>
                  <button
                    type="button"
                    className="about-pill"
                    onClick={() => openProjectLink("releases")}
                  >
                    <LoopIcon />
                    <span>查看新版本</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="about-links-sec">
              <div className="about-kicker">项目与支持</div>
              <div className="idx-list">
                <button
                  type="button"
                  className="idx-row is-link"
                  onClick={() => openProjectLink("repo")}
                >
                  <div className="idx-l">
                    <CodeIcon />
                    <span className="idx-title">开源仓库</span>
                  </div>
                  <div className="idx-r">
                    <span>github.com/zhangxq0606-ctrl/orbit</span>
                    <span>↗</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="idx-row is-link"
                  onClick={() => openProjectLink("releases")}
                >
                  <div className="idx-l">
                    <OrbitWebIcon />
                    <span className="idx-title">版本发布</span>
                  </div>
                  <div className="idx-r">
                    <span>GitHub Releases</span>
                    <span>↗</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="idx-row is-link"
                  onClick={() => openProjectLink("issues")}
                >
                  <div className="idx-l">
                    <IssueIcon />
                    <span className="idx-title">反馈问题</span>
                  </div>
                  <div className="idx-r">
                    <span>GitHub Issues</span>
                    <span>↗</span>
                  </div>
                </button>
              </div>
            </div>

            <div className="about-colophon">
              <span>内测版 · MIT 开源许可</span>
              <span>by 比特海盗</span>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
