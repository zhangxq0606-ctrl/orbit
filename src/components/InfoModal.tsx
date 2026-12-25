import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Logo } from "../Icons";
import {
  catalog,
  hasConflictIssue,
  installChannel,
  type EntryInfo,
  type Item,
} from "../library";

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
  onRecheck,
  close,
}: {
  item: Item;
  busy: boolean;
  onUninstall: () => void;
  onRecheck?: () => void;
  close: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const [actionError, setActionError] = useState("");
  const [entries, setEntries] = useState<EntryInfo[] | null>(null);
  const [loadingEntries, setLoadingEntries] = useState(false);

  const { id, local, history, issue } = item;
  const hasConflict = hasConflictIssue(item);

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

  const probeGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runEntryProbe = useCallback(() => {
    if (!hasConflict) {
      probeGenRef.current++;
      setEntries(null);
      setLoadingEntries(false);
      return;
    }
    const gen = ++probeGenRef.current;
    setLoadingEntries(true);
    invoke<EntryInfo[]>("inspect_entries", { tool: id })
      .then((list) => {
        if (mountedRef.current && probeGenRef.current === gen) {
          setEntries(list);
        }
      })
      .catch(() => {
        if (mountedRef.current && probeGenRef.current === gen) {
          setEntries([]);
        }
      })
      .finally(() => {
        if (mountedRef.current && probeGenRef.current === gen) {
          setLoadingEntries(false);
        }
      });
  }, [id, hasConflict]);

  useEffect(() => {
    runEntryProbe();
  }, [runEntryProbe, local?.conflict, issue]);

  const canUninstall = Boolean(
    local &&
      !local.conflict &&
      local.channel &&
      local.channel !== "native",
  );
  const isNative = Boolean(local && !local.conflict && local.channel === "native");
  const modalTitle = hasConflict
    ? "冲突排查与历史"
    : canUninstall
      ? "路径、历史与卸载"
      : "安装位置与历史";
  const displayPath = local ? formatDisplayPath(local.path) : "";
  const displayConflict = local?.conflict ? formatDisplayPath(local.conflict) : "";
  const shadowedActive = Boolean(
    entries?.some((e) => e.pathFirst && !e.active) &&
      entries?.some((e) => e.active),
  );

  async function copyText(text: string, key: string) {
    if (!text) return;
    setActionError("");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? "" : prev));
      }, 1600);
    } catch {
      setActionError("无法写入剪贴板，请手动选中复制");
    }
  }

  async function revealPrimary() {
    setActionError("");
    try {
      await invoke("reveal_tool", { tool: id });
    } catch (e) {
      setActionError(String(e));
    }
  }

  async function revealEntry(entryPath: string) {
    setActionError("");
    try {
      await invoke("reveal_entry", { tool: id, path: entryPath });
    } catch (e) {
      setActionError(String(e));
    }
  }

  function handleRecheck() {
    setActionError("");
    onRecheck?.();
    runEntryProbe();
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
        className={"modal-panel info-modal" + (hasConflict ? " is-conflict" : "")}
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

        {hasConflict ? (
          <div className="info-section">
            <div className="info-label-row">
              <p className="info-label warn">
                多入口冲突排查
                {entries && entries.length > 0 ? `（按 PATH 顺序共 ${entries.length} 个）` : ""}
              </p>
              {onRecheck && (
                <button
                  type="button"
                  className="inline-link info-copy-btn"
                  disabled={busy || loadingEntries}
                  onClick={handleRecheck}
                >
                  {loadingEntries ? "扫描中…" : "重新检查"}
                </button>
              )}
            </div>

            <p className="conflict-guide">
              {shadowedActive
                ? "终端当前优先命中 #1 入口，已遮蔽 Orbit 识别的安装；保留单一渠道、移除其余入口后点重新检查即可恢复自动更新。"
                : "检测到多个同名命令或非支持目录入口，已暂停自动更新；点击定位文件移除多余副本后，点重新检查即可恢复。"}
            </p>

            {loadingEntries && !entries?.length ? (
              <p className="info-empty">正在梳理本机 PATH 入口顺序…</p>
            ) : entries && entries.length > 0 ? (
              <div className="conflict-list">
                {entries.map((entry) => {
                  const formatted = formatDisplayPath(entry.path);
                  const formattedTarget = entry.target
                    ? formatDisplayPath(entry.target)
                    : "";
                  const ver =
                    entry.version || (entry.active ? local?.version : undefined);
                  const key = `entry-${entry.rank}-${entry.path}`;
                  const isShadow = entry.pathFirst && !entry.active;
                  return (
                    <div
                      key={key}
                      className={
                        "conflict-item" +
                        (entry.active ? " is-active" : "") +
                        (isShadow ? " is-shadow" : "")
                      }
                    >
                      <div className="conflict-item-top">
                        <div className="conflict-meta">
                          <span className="conflict-rank">#{entry.rank}</span>
                          <span className="conflict-source">{entry.sourceLabel}</span>
                          {ver && <span className="conflict-ver">v{ver}</span>}
                          {entry.pathFirst && (
                            <span
                              className={
                                "conflict-tag" + (isShadow ? " is-warn" : "")
                              }
                            >
                              {isShadow ? "终端优先 · 遮蔽" : "终端优先"}
                            </span>
                          )}
                          {entry.active && (
                            <span className="conflict-tag is-ok">当前识别</span>
                          )}
                        </div>
                        <div className="info-path-actions">
                          <button
                            type="button"
                            className="inline-link info-copy-btn"
                            onClick={() => void revealEntry(entry.path)}
                          >
                            定位文件
                          </button>
                          <span className="info-action-sep" aria-hidden="true">·</span>
                          <button
                            type="button"
                            className={
                              "inline-link info-copy-btn" +
                              (copiedKey === key ? " is-copied" : "")
                            }
                            onClick={() => void copyText(formatted, key)}
                          >
                            {copiedKey === key ? "已复制" : "复制"}
                          </button>
                        </div>
                      </div>
                      <p className="conflict-path">{formatted}</p>
                      {formattedTarget && (
                        <p className="conflict-target">↳ {formattedTarget}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                {displayPath && (
                  <pre className="log-block info-path-box">{displayPath}</pre>
                )}
                {displayConflict && (
                  <pre className="log-block info-path-box warn-border">
                    {displayConflict}
                  </pre>
                )}
              </>
            )}
            {actionError && <p className="info-action-err">{actionError}</p>}
          </div>
        ) : (
          local && (
            <div className="info-section">
              <div className="info-label-row">
                <p className="info-label">安装路径（{installChannel(id, local)}）</p>
                <div className="info-path-actions">
                  <button
                    type="button"
                    className="inline-link info-copy-btn"
                    onClick={() => void revealPrimary()}
                  >
                    定位文件
                  </button>
                  <span className="info-action-sep" aria-hidden="true">·</span>
                  <button
                    type="button"
                    className={
                      "inline-link info-copy-btn" +
                      (copiedKey === "primary" ? " is-copied" : "")
                    }
                    onClick={() => void copyText(displayPath, "primary")}
                  >
                    {copiedKey === "primary" ? "已复制" : "复制路径"}
                  </button>
                </div>
              </div>
              <pre className="log-block info-path-box">{displayPath}</pre>
              {actionError && <p className="info-action-err">{actionError}</p>}
            </div>
          )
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
          ) : hasConflict ? (
            <span className="info-foot-note">Orbit 不自动删文件，定位后可安全手动清理</span>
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
