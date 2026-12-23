import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Logo } from "../Icons";
import { catalog, installChannel, type Item } from "../library";

function formatDisplayPath(raw: string): string {
  return raw.includes("\\") ? raw.replaceAll("/", "\\") : raw;
}

function formatHistTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function InfoModal({
  item,
  busy,
  onUninstall,
  close,
}: {
  item: Item;
  busy: boolean;
  onUninstall: () => void;
  close: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prevFocus?.focus?.();
    };
  }, [close]);

  const { id, local, history } = item;
  const canUninstall = Boolean(
    local &&
      !local.conflict &&
      local.channel &&
      local.channel !== "native",
  );
  const isNative = Boolean(local && !local.conflict && local.channel === "native");
  const modalTitle = canUninstall ? "路径、历史与卸载" : "安装位置与历史";
  const displayPath = local ? formatDisplayPath(local.path) : "";
  const displayConflict = local?.conflict ? formatDisplayPath(local.conflict) : "";

  async function copyPath() {
    if (!displayPath) return;
    setActionError("");
    try {
      await navigator.clipboard.writeText(displayPath);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setActionError("无法写入剪贴板，请手动选中复制");
    }
  }

  async function revealPath() {
    setActionError("");
    try {
      await invoke("reveal_tool", { tool: id });
    } catch (e) {
      setActionError(String(e));
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel info-modal"
        role="dialog"
        aria-modal="true"
        aria-label={modalTitle}
      >
        <div className="info-modal-head">
          <span className="info-modal-logo">
            <Logo id={id} />
          </span>
          <h2>
            {catalog[id][0]}
            <span className="info-modal-sep">·</span>
            <span className="info-modal-sub">{modalTitle}</span>
          </h2>
        </div>

        {local && (
          <div className="info-section">
            <div className="info-label-row">
              <p className="info-label">安装路径（{installChannel(id, local)}）</p>
              <div className="info-path-actions">
                <button
                  type="button"
                  className="inline-link info-copy-btn"
                  onClick={() => void revealPath()}
                >
                  定位文件
                </button>
                <span className="info-action-sep" aria-hidden="true">·</span>
                <button
                  type="button"
                  className={"inline-link info-copy-btn" + (copied ? " is-copied" : "")}
                  onClick={() => void copyPath()}
                >
                  {copied ? "已复制" : "复制路径"}
                </button>
              </div>
            </div>
            <pre className="log-block info-path-box">{displayPath}</pre>
            {actionError && <p className="info-action-err">{actionError}</p>}
          </div>
        )}

        {displayConflict && (
          <div className="info-section">
            <p className="info-label warn">冲突入口（已暂停自动更新）</p>
            <pre className="log-block info-path-box warn-border">{displayConflict}</pre>
          </div>
        )}

        <div className="info-section">
          <div className="info-label-row">
            <p className="info-label">本机更新历史</p>
            {history?.length ? (
              <span className="info-count">最近 {history.length} 次</span>
            ) : null}
          </div>
          {history?.length ? (
            <div className="hist-list">
              {history.map((h, idx) => {
                const isOk =
                  typeof h.ok === "boolean"
                    ? h.ok
                    : h.result.includes("成功") || h.result.includes("已核对");
                const isDetail = h.result.length > 8;
                const badge = isOk ? (isDetail ? "已完成" : h.result) : isDetail ? "未完成" : h.result;
                return (
                  <div className="hist-item" key={`${h.time}-${idx}`}>
                    <div className="hist-row">
                      <span className="hist-main">
                        <span
                          className="hist-time"
                          title={new Date(h.time).toLocaleString("zh-CN")}
                        >
                          {formatHistTime(h.time)}
                        </span>
                        <span className="hist-ver">
                          {h.from} <span className="hist-arrow">→</span>{" "}
                          <span className="hist-target">{h.target}</span>
                        </span>
                      </span>
                      <span className={isOk ? "hist-ok" : "hist-err"}>
                        {badge}
                      </span>
                    </div>
                    {isDetail && <p className="hist-detail">{h.result}</p>}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="info-empty">暂无本机更新记录</p>
          )}
        </div>

        {confirmUninstall && canUninstall && (
          <div className="modal-uninstall-box">
            <p>
              将通过 {installChannel(id, local)} 移除 {catalog[id][0]} 程序本体，绝不删除你的个人配置与 API 密钥。
            </p>
            <div className="modal-uninstall-actions">
              <button
                className="btn-warn-outline"
                disabled={busy}
                onClick={() => {
                  setConfirmUninstall(false);
                  close();
                  onUninstall();
                }}
              >
                确认卸载
              </button>
              <button
                className="btn-ghost"
                onClick={() => setConfirmUninstall(false)}
              >
                取消
              </button>
            </div>
          </div>
        )}

        <div className="modal-foot modal-foot-spread">
          {canUninstall && !confirmUninstall ? (
            <button
              className="inline-link warn-link"
              disabled={busy}
              onClick={() => setConfirmUninstall(true)}
            >
              卸载程序本体…
            </button>
          ) : isNative && !confirmUninstall ? (
            <span className="info-foot-note">原生安装需手动移除</span>
          ) : (
            <span />
          )}
          <button
            ref={closeBtnRef}
            className="btn-ghost info-close-btn"
            onClick={close}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
