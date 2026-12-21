import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { OrbitMark } from "./Icons";
import { OrbitalTrack } from "./Notes";
import { clearNotesCache, countNotesCache, observeNotes } from "./notesCache";
import { catalog, ids, type Id } from "./library";

const APP_VERSION = "0.1.0";

const ORBIT_CHANGELOG = {
  version: "v0.1.0 · 2026.12",
  lead: "Orbit 预览版上线：统一巡检五款主流 AI CLI，原地调校上下文窗口与中文更新摘要。",
  entries: [
    {
      kind: "feat" as const,
      text: "**2B 轨线更新说明** 接入默认中文摘要源，左轴微光轨线配几何节点与唯一官方发布页。",
    },
    {
      kind: "feat" as const,
      text: "**原地上下文管理** 支持 Codex 独立目录体检、OpenCode 保注释 JSONC 与 Kimi 压缩策略。",
    },
    {
      kind: "feat" as const,
      text: "**独立设置与关于** 统一极净键值设置表，常规配置与关于页面各自独立成页。",
    },
    {
      kind: "fix" as const,
      text: "**更新可靠性底座** 进程占用拦截、入口冲突只读隔离、尾部脱敏记录与本地文件锁。",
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
  activeTool,
  currentProxy,
  busy,
  reducedMotion,
  onSetReducedMotion,
  onApplyProxy,
  onClearCache,
  onClose,
}: {
  activeTool: Id;
  currentProxy: string;
  busy: boolean;
  reducedMotion: boolean;
  onSetReducedMotion: (next: boolean) => void;
  onApplyProxy: (value: string) => void;
  onClearCache: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"general" | "about">("general");
  const [showLog, setShowLog] = useState(false);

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
        if (showLog) setShowLog(false);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, showLog]);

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
        tool: activeTool,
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
          <div className="settings-head-l">
            <h1>设置</h1>
            <nav className="settings-tabs" aria-label="设置分区">
              <button
                type="button"
                className={"settings-tab" + (tab === "general" ? " on" : "")}
                aria-current={tab === "general" ? "page" : undefined}
                onClick={() => {
                  setTab("general");
                  setShowLog(false);
                }}
              >
                常规
              </button>
              <button
                type="button"
                className={"settings-tab" + (tab === "about" ? " on" : "")}
                aria-current={tab === "about" ? "page" : undefined}
                onClick={() => {
                  setTab("about");
                  setShowLog(false);
                }}
              >
                关于
              </button>
            </nav>
          </div>
          <button
            type="button"
            className="settings-back"
            onClick={onClose}
          >
            ← 返回 {catalog[activeTool][0]}
          </button>
        </div>

        {tab === "general" ? (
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
                  {testing
                    ? "测试中…"
                    : "测试 " + catalog[activeTool][0]}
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

            <div className="kv-row no-border">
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
          </div>
        ) : showLog ? (
          <div className="about-log-view">
            <div className="about-log-bar">
              <span className="about-log-title">
                更新日志
                <code className="about-ver-badge">
                  {ORBIT_CHANGELOG.version}
                </code>
              </span>
              <button
                type="button"
                className="settings-back"
                onClick={() => setShowLog(false)}
              >
                ← 返回关于
              </button>
            </div>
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
                </div>
                <p className="about-s1-tagline">
                  你的 AI 命令行工具库 · 版本巡检、中文摘要与上下文调校
                </p>
                <div className="about-pills">
                  <button
                    type="button"
                    className="about-pill"
                    onClick={() => setShowLog(true)}
                  >
                    <ClockIcon />
                    <span>更新日志</span>
                  </button>
                  <button
                    type="button"
                    className="about-pill"
                    disabled
                    title="公开发布后开放"
                  >
                    <LoopIcon />
                    <span>检查更新 · 筹备中</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="about-links-sec">
              <div className="about-kicker">项目与支持</div>
              <div className="idx-list">
                <div className="idx-row dim">
                  <div className="idx-l">
                    <OrbitWebIcon />
                    <span className="idx-title">官方网站</span>
                  </div>
                  <div className="idx-r">
                    <span>orbit.captainxq.me</span>
                    <span className="soon-tag">筹备中</span>
                  </div>
                </div>
                <div className="idx-row dim">
                  <div className="idx-l">
                    <CodeIcon />
                    <span className="idx-title">开源仓库</span>
                  </div>
                  <div className="idx-r">
                    <span className="soon-tag">公开发布后开放</span>
                  </div>
                </div>
                <div className="idx-row dim">
                  <div className="idx-l">
                    <IssueIcon />
                    <span className="idx-title">反馈问题</span>
                  </div>
                  <div className="idx-r">
                    <span className="soon-tag">公开发布后开放</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="about-colophon">
              <span>预览版 · 开源许可待定</span>
              <span>by 比特海盗</span>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
