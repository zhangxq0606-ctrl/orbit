import React, { useEffect, useState } from "react";
import { status, type Id, type Item } from "../library";

function fmtBytes(n: number) {
  if (n >= 1024 * 1024)
    return (n / (1024 * 1024)).toFixed(n >= 100 * 1024 * 1024 ? 0 : 1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}

function fmtSpeedParts(bps: number): [string, string] {
  if (bps >= 1024 * 1024) return [(bps / (1024 * 1024)).toFixed(2), "MB/s"];
  if (bps >= 1024)
    return [(bps / 1024).toFixed(bps >= 100 * 1024 ? 0 : 1), "KB/s"];
  return [String(bps), "B/s"];
}

function NetWave({
  id,
  history,
  active,
}: {
  id: Id;
  history: number[];
  active: boolean;
}) {
  const slots = 32;
  const w = 460;
  const h = 44;
  const baseY = 41;
  const topY = 9;
  const padR = 7;
  const usableW = w - padR;
  const padded = new Array(Math.max(0, slots - history.length))
    .fill(0)
    .concat(history.slice(-slots));
  const peak = Math.max(...padded, 256 * 1024);
  const step = usableW / (slots - 1);
  const coords = padded.map((v, i) => ({
    x: i * step,
    y: baseY - (v / peak) * (baseY - topY),
  }));
  let line = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const mx = ((a.x + b.x) / 2).toFixed(1);
    line += ` C ${mx} ${a.y.toFixed(1)}, ${mx} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  const last = coords[coords.length - 1];
  const area = `${line} L ${last.x.toFixed(1)} ${baseY} L 0 ${baseY} Z`;
  const fillId = `wave-fill-${id}`;
  const lineId = `wave-line-${id}`;
  const dotId = `wave-dot-${id}`;
  return (
    <svg
      className={"net-wave" + (active ? " is-live" : "")}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={lineId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.18" />
          <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#e6f0ff" stopOpacity="1" />
        </linearGradient>
        <radialGradient id={dotId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="45%" stopColor="var(--accent)" stopOpacity="0.72" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <line
        x1="0"
        y1={baseY + 0.5}
        x2={w}
        y2={baseY + 0.5}
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="1"
      />
      <path d={area} fill={`url(#${fillId})`} />
      <path
        d={line}
        fill="none"
        stroke={`url(#${lineId})`}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle
        className="net-wave-halo"
        cx={last.x}
        cy={last.y}
        r="7"
        fill={`url(#${dotId})`}
      />
      <circle cx={last.x} cy={last.y} r="2.2" fill="#ffffff" />
    </svg>
  );
}

export function PulseBox({
  row: r,
  onNetwork,
  onAbort,
}: {
  row: Item;
  onNetwork: () => void;
  onAbort: () => void;
}) {
  const { id, phase, started } = r;
  const [seconds, setSeconds] = useState(0);
  const [abortConfirm, setAbortConfirm] = useState(false);

  useEffect(() => {
    if (!started) {
      setSeconds(0);
      setAbortConfirm(false);
      return;
    }
    const tick = () => setSeconds(Math.floor((Date.now() - started) / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [started]);

  useEffect(() => {
    if (!abortConfirm) return;
    const t = setTimeout(() => setAbortConfirm(false), 6000);
    return () => clearTimeout(t);
  }, [abortConfirm]);

  useEffect(() => setAbortConfirm(false), [r.taskId]);

  if (!started) return null;

  const feedbackAge = Math.max(
    0,
    seconds - Math.floor(((r.feedback || started) - started) / 1000),
  );
  const pulseLive = feedbackAge <= 30;
  const canOfferAbort = Boolean(
    phase !== "verifying" &&
      (r.cancelError || feedbackAge >= 45 || seconds >= 60),
  );

  const net = r.net && r.net.bytes > 0 ? r.net : undefined;
  const unpacking = Boolean(
    net &&
      net.bps === 0 &&
      net.bytes >= 512 * 1024 &&
      net.idleSince &&
      Date.now() - net.idleSince >= 2500,
  );
  const speedParts = net && net.bps > 0 ? fmtSpeedParts(net.bps) : null;
  const stageLabel = r.cancelling
    ? "等待退出…"
    : phase === "queued"
      ? "排队等待"
      : phase === "preparing"
        ? "准备环境"
        : phase === "verifying"
          ? "复核版本"
          : unpacking
            ? "解压安装"
            : net
              ? "下载更新包"
              : status(r);
  const stepIdx = phase === "verifying" ? 2 : phase === "updating" ? 1 : 0;
  const showWave = Boolean(
    net && phase === "updating" && net.history.length >= 1,
  );

  return (
    <div className="pulse-box">
      <div className="pulse-top">
        <div className="pulse-metrics">
          {speedParts ? (
            <span className="pulse-speed">
              {speedParts[0]}
              <small>{speedParts[1]}</small>
            </span>
          ) : (
            <span className="pulse-phase">
              {r.cancelling
                ? "已请求中止，等待退出…"
                : unpacking
                  ? "下载完成 · 正在解压安装"
                  : status(r)}
            </span>
          )}
          {net && (
            <span className="pulse-total">已下载 {fmtBytes(net.bytes)}</span>
          )}
        </div>
        <div className="pulse-stage">
          {speedParts && <span>{stageLabel}</span>}
          <span className="pulse-sec">{seconds} 秒</span>
        </div>
      </div>
      {showWave && net ? (
        <NetWave
          id={id}
          history={net.history}
          active={pulseLive && net.bps > 0}
        />
      ) : (
        <div className="pulse-rail">
          <div className={"pulse-bar" + (pulseLive ? "" : " stalled")} />
        </div>
      )}
      <div className="pulse-foot">
        <div className="pulse-steps" aria-label="操作阶段">
          <span className={stepIdx > 0 ? "done" : stepIdx === 0 ? "now" : ""}>
            {r.op === "uninstall" ? "核对" : "准备"}
          </span>
          <span className="sep">›</span>
          <span className={stepIdx > 1 ? "done" : stepIdx === 1 ? "now" : ""}>
            {r.op === "uninstall" ? "移除程序" : "下载与安装"}
          </span>
          <span className="sep">›</span>
          <span className={stepIdx === 2 ? "now" : ""}>
            {r.op === "install"
              ? "安装复核"
              : r.op === "uninstall"
                ? "状态复核"
                : "版本复核"}
          </span>
        </div>
        {(r.cancelError || !pulseLive || seconds > 25 || (canOfferAbort && !r.cancelling)) && (
          <p className="pulse-sub">
            {(() => {
              const parts: React.ReactNode[] = [];
              if (r.cancelError) {
                parts.push(<span key="err">{r.cancelError}</span>);
              }
              if (!pulseLive) {
                parts.push(<span key="idle">已 {feedbackAge} 秒无新输出</span>);
              }
              if (seconds > 25) {
                parts.push(
                  <button key="net" className="inline-link" onClick={onNetwork}>
                    检查网络
                  </button>,
                );
              }
              if (canOfferAbort && !r.cancelling) {
                parts.push(
                  abortConfirm ? (
                    <span key="abort-confirm">
                      <button
                        className="inline-link warn-link"
                        onClick={() => {
                          setAbortConfirm(false);
                          onAbort();
                        }}
                      >
                        确认中止
                      </button>
                      {" / "}
                      <button
                        className="inline-link"
                        onClick={() => setAbortConfirm(false)}
                      >
                        继续等待
                      </button>
                    </span>
                  ) : (
                    <button
                      key="abort"
                      className="inline-link warn-link"
                      onClick={() => setAbortConfirm(true)}
                    >
                      {r.cancelError ? "重试中止" : "中止更新"}
                    </button>
                  ),
                );
              }
              return parts.map((node, i) => (
                <React.Fragment key={i}>
                  {i > 0 && " · "}
                  {node}
                </React.Fragment>
              ));
            })()}
          </p>
        )}
      </div>
    </div>
  );
}
