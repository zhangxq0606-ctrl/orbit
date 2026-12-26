import React, { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { type AppUpdate } from "../library";

type DownloadedUpdate = {
  version: string;
  fileName: string;
  size: number;
};

type ProgressPayload = {
  stage: string;
  received: number;
  total?: number | null;
};

const MAC_QUARANTINE_CMD = "xattr -dr com.apple.quarantine /Applications/Orbit.app";

function fmtSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function fmtSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}

export function AppUpdateModal({
  update,
  proxy,
  busy,
  close,
}: {
  update: AppUpdate;
  proxy: string;
  busy: boolean;
  close: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const isMac =
    typeof navigator !== "undefined" &&
    `${navigator.platform} ${navigator.userAgent}`.toLowerCase().includes("mac");

  const [phase, setPhase] = useState<"idle" | "downloading" | "ready" | "error">("idle");
  const [stage, setStage] = useState("");
  const [received, setReceived] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [speedBps, setSpeedBps] = useState(0);
  const speedRef = useRef<{ bytes: number; time: number; smooth: number }>({
    bytes: 0,
    time: 0,
    smooth: 0,
  });
  const [downloaded, setDownloaded] = useState<DownloadedUpdate | null>(null);
  const [error, setError] = useState("");
  const [installing, setInstalling] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prevFocus?.focus?.();
    };
  }, [close]);

  async function startDownload() {
    if (phase === "downloading") return;
    setPhase("downloading");
    setStage("正在准备下载…");
    setReceived(0);
    setTotal(null);
    setSpeedBps(0);
    speedRef.current = { bytes: 0, time: Date.now(), smooth: 0 };
    setError("");
    const ch = new Channel<string>();
    ch.onmessage = (raw) => {
      try {
        const p = JSON.parse(raw) as ProgressPayload;
        if (typeof p.stage === "string") setStage(p.stage);
        if (typeof p.received === "number") {
          setReceived(p.received);
          const now = Date.now();
          const prev = speedRef.current;
          const dt = (now - prev.time) / 1000;
          if (p.received > prev.bytes && dt >= 0.25) {
            const inst = (p.received - prev.bytes) / dt;
            const smooth = prev.smooth > 0 ? prev.smooth * 0.4 + inst * 0.6 : inst;
            speedRef.current = { bytes: p.received, time: now, smooth };
            setSpeedBps(smooth);
          } else if (p.received < prev.bytes) {
            speedRef.current = { bytes: p.received, time: now, smooth: 0 };
            setSpeedBps(0);
          }
        }
        if (p.total === null || typeof p.total === "number") setTotal(p.total ?? null);
      } catch {
        /* Ignore malformed progress frame */
      }
    };
    try {
      const res = await invoke<DownloadedUpdate>("download_app_update", {
        version: update.latest,
        proxy,
        progress: ch,
      });
      setDownloaded(res);
      setPhase("ready");
      setStage("校验通过");
    } catch (e) {
      const msg = String(e);
      if (msg.includes("已取消")) {
        setPhase("idle");
        setStage("");
      } else {
        setPhase("error");
        setError(msg);
      }
    }
  }

  async function cancelDownload() {
    try {
      await invoke("cancel_app_update");
    } catch {
      /* Best effort cancel */
    }
  }

  async function installNow() {
    if (!downloaded || installing) return;
    setInstalling(true);
    setError("");
    try {
      await invoke("install_app_update", { fileName: downloaded.fileName });
    } catch (e) {
      setError(String(e));
    } finally {
      setInstalling(false);
    }
  }

  async function copyMacCmd() {
    try {
      await navigator.clipboard.writeText(MAC_QUARANTINE_CMD);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Ignore clipboard failure */
    }
  }

  const pct = total && total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && phase !== "downloading") close();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel app-update-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Orbit 版本更新"
      >
        <h2>发现 Orbit 新版本</h2>
        <div className="au-version-row">
          <span className="au-ver">v{update.current}</span>
          <span className="au-arrow" aria-hidden="true">→</span>
          <span className="au-ver is-new">v{update.latest}</span>
        </div>
        <p className="au-desc">
          将从 GitHub Releases 下载安装包并在本地校验 SHA-256，不会改动你的 CLI 配置与密钥。
        </p>

        {phase === "downloading" && (
          <div className="au-progress">
            <div className="au-progress-meta">
              <span>{stage || "正在下载安装包…"}</span>
              <span>
                {received > 0 ? fmtSize(received) : ""}
                {total ? ` / ${fmtSize(total)}${pct !== null ? ` (${pct}%)` : ""}` : ""}
                {speedBps > 0 ? ` · ${fmtSpeed(speedBps)}` : ""}
              </span>
            </div>
            <div className="au-bar">
              <div style={{ width: `${Math.max(4, pct ?? 10)}%` }} />
            </div>
          </div>
        )}

        {phase === "ready" && downloaded && (
          <div className="au-ready">
            <p>
              已通过 SHA-256 校验（<code>{downloaded.fileName}</code> · {fmtSize(downloaded.size)}）。
              {isMac
                ? "点击打开磁盘镜像后将 Orbit.app 拖入「应用程序」覆盖即可。"
                : "点击安装将启动安装向导并自动退出当前 Orbit（保留你的设置）。"}
            </p>
            {isMac && (
              <div className="au-cmd">
                <code>{MAC_QUARANTINE_CMD}</code>
                <button type="button" className="btn-ghost" onClick={() => void copyMacCmd()}>
                  {copied ? "已复制" : "复制"}
                </button>
              </div>
            )}
          </div>
        )}

        {error && <p className="au-error">{error}</p>}

        <div className="modal-foot modal-foot-spread">
          <div className="au-links">
            <button
              type="button"
              className="inline-link"
              onClick={() => void invoke("project_link", { kind: "releases" }).catch(() => {})}
            >
              发布说明 ↗
            </button>
            <button
              type="button"
              className="inline-link"
              onClick={() =>
                void invoke("open_app_update_asset", { version: update.latest }).catch(() => {})
              }
            >
              浏览器下载 ↗
            </button>
          </div>
          <div className="au-actions">
            {phase === "downloading" ? (
              <button type="button" className="btn-ghost" onClick={() => void cancelDownload()}>
                取消下载
              </button>
            ) : phase === "ready" ? (
              <>
                <button type="button" className="btn-ghost" onClick={close}>
                  稍后
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={installing || (!isMac && busy)}
                  title={!isMac && busy ? "请等待当前 CLI 更新任务完成后再安装" : undefined}
                  onClick={() => void installNow()}
                >
                  {installing ? "正在启动…" : isMac ? "打开安装包" : "立即安装并退出"}
                </button>
              </>
            ) : (
              <>
                <button ref={closeBtnRef} type="button" className="btn-ghost" onClick={close}>
                  关闭
                </button>
                <button type="button" className="btn-primary" onClick={() => void startDownload()}>
                  {phase === "error" ? "重试下载" : "下载并校验"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
