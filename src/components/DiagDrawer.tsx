import React, { useState } from "react";
import { ChevronIcon } from "../Icons";
import type { LogEntry } from "../library";

export function DiagDrawer({
  entries,
  copied,
  onCopy,
  onNetwork,
}: {
  entries: LogEntry[];
  copied: boolean;
  onCopy: () => void;
  onNetwork: () => void;
}) {
  const [open, setOpen] = useState(false);
  const steps = entries.filter((e) => e.kind === "step" && e.text.trim());
  const raw = entries
    .filter((e) => e.kind === "raw" && e.text.trim())
    .map((e) => e.text.trim())
    .join("\n\n");

  return (
    <div className="diag-drawer">
      <div className="diag-bar">
        <button
          type="button"
          className="diag-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span>查看诊断详情（已脱敏）</span>
          <ChevronIcon />
        </button>
        <span className="diag-actions">
          <button type="button" className="inline-link" onClick={onCopy}>
            {copied ? "已复制" : "复制记录"}
          </button>
          <button type="button" className="inline-link" onClick={onNetwork}>
            检查网络
          </button>
        </span>
      </div>
      {open && (
        <div className="diag-panel">
          {steps.length > 0 && (
            <ul className="diag-steps">
              {steps.map((s, i) => (
                <li
                  key={`${s.time}-${i}`}
                  className={i === steps.length - 1 ? "is-last" : ""}
                >
                  {s.time && <span className="diag-time">{s.time}</span>}
                  <span className="diag-text">{s.text}</span>
                </li>
              ))}
            </ul>
          )}
          {raw && <pre className="log-block diag-raw">{raw}</pre>}
        </div>
      )}
    </div>
  );
}
