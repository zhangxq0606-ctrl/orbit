import React, { useEffect, useRef, useState } from "react";
import { catalog, installChannel, type Item } from "../library";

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
  const modalTitle = canUninstall ? "路径、历史与卸载" : "安装位置与历史";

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
        <h2>{catalog[id][0]} · {modalTitle}</h2>
        {local && (
          <>
            <p className="info-label">安装路径（{installChannel(id, local)}）</p>
            <pre className="log-block">{local.path}</pre>
          </>
        )}
        {local?.conflict && (
          <>
            <p className="info-label warn">冲突入口（已暂停自动更新）</p>
            <pre className="log-block warn-border">{local.conflict}</pre>
          </>
        )}
        <p className="info-label">
          本机更新历史{history?.length ? ` · 最近 ${history.length} 次` : ""}
        </p>
        {history?.length ? (
          <div className="hist-list">
            {history.map((h, idx) => {
              const isOk =
                typeof h.ok === "boolean"
                  ? h.ok
                  : h.result.includes("成功") || h.result.includes("已核对");
              return (
                <div className="hist-row" key={`${h.time}-${idx}`}>
                  <span>{new Date(h.time).toLocaleString("zh-CN")}</span>
                  <span className="hist-ver">
                    {h.from} → {h.target}
                  </span>
                  <span className={isOk ? "hist-ok" : "hist-err"}>
                    {h.result}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="info-empty">暂无本机更新记录</p>
        )}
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
          ) : (
            <span />
          )}
          <button ref={closeBtnRef} className="btn-ghost" onClick={close}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
