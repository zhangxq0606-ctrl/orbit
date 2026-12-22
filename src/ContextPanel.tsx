import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronIcon } from "./Icons";
import { type Id } from "./library";
import { buildCodexAgentPrompt } from "./codexPrompt";

type CodexModelItem = {
  slug: string;
  displayName: string;
  current: boolean;
  currentWindow: number;
  compactLimit?: number | null;
  defaultWindow: number;
  hasDefault: boolean;
  maxWindow: number;
  preset: string;
};

type CodexContextState = {
  undoRevision: string | null;
  cacheExists: boolean;
  catalogExists: boolean;
  configExists: boolean;
  catalogPath: string;
  configPath: string;
  mounted: boolean;
  mountedOther?: string | null;
  globalOverrides: string[];
  currentModel?: string | null;
  models: CodexModelItem[];
  staleCount: number;
};

type OpenCodeModelItem = {
  providerId: string;
  modelId: string;
  fullId: string;
  displayName: string;
  current: boolean;
  contextLimit?: number | null;
  outputLimit?: number | null;
};

type OpenCodeContextState = {
  undoRevision: string | null;
  exists: boolean;
  configPath: string;
  compactionAuto: boolean;
  keepTokens?: number | null;
  compactionBuffer?: string | null;
  currentModel?: string | null;
  models: OpenCodeModelItem[];
};

type KimiContextState = {
  undoRevision: string | null;
  exists: boolean;
  configPath: string;
  compactionTriggerRatio?: number | null;
  reservedContextSize?: number | null;
};

function fmtK(tokens?: number | null): string {
  if (!tokens) return "默认";
  if (tokens % 1024 === 0 && tokens % 1000 !== 0) return `${tokens / 1024}k`;
  return `${Math.round(tokens / 1000)}k`;
}

function ratioPct(current: number, max: number): number {
  if (max <= 0 || current <= 0) return 0;
  return Math.max(4, Math.min(100, (current / max) * 100));
}

function matchOcPreset(limit?: number | null): number | null {
  if (!limit) return null;
  for (const preset of [131072, 262144, 524288]) {
    if (Math.abs(limit - preset) / preset < 0.04) return preset;
  }
  return null;
}

export function ContextPanel({
  tool,
  active,
}: {
  tool: Id;
  active: boolean;
}) {
  const supported = tool === "codex" || tool === "opencode" || tool === "kimi";

  const [codex, setCodex] = useState<CodexContextState | null>(null);
  const [opencode, setOpencode] = useState<OpenCodeContextState | null>(null);
  const [kimi, setKimi] = useState<KimiContextState | null>(null);
  const [busy, setBusy] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const [showAllOc, setShowAllOc] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [undoable, setUndoable] = useState(false);
  const [err, setErr] = useState("");
  const autoSyncedSig = useRef<string>("");

  const state = tool === "codex" ? codex : tool === "opencode" ? opencode : kimi;
  const revision = state?.undoRevision;

  useEffect(() => {
    setFeedback("");
    setUndoable(false);
    setErr("");
    autoSyncedSig.current = "";
  }, [active, tool]);

  const refresh = useCallback(async () => {
    if (!supported) return;
    try {
      if (tool === "codex") {
        let next = await invoke<CodexContextState>("codex_context_get");
        const sig = `${next.staleCount}:${next.models.length}`;
        if (
          next.mounted &&
          next.catalogExists &&
          next.cacheExists &&
          next.staleCount > 0 &&
          autoSyncedSig.current !== sig
        ) {
          autoSyncedSig.current = sig;
          try {
            next = await invoke<CodexContextState>("codex_context_sync");
          } catch {
            // Silent background sync failure should never block reading current state.
          }
        }
        setCodex(next);
      } else if (tool === "opencode") {
        setOpencode(await invoke<OpenCodeContextState>("opencode_context_get"));
      } else if (tool === "kimi") {
        setKimi(await invoke<KimiContextState>("kimi_context_get"));
      }
      setErr("");
    } catch (e) {
      setErr(String(e));
    }
  }, [supported, tool]);

  useEffect(() => {
    if (!supported || !active) return;
    void refresh();
  }, [supported, active, refresh]);

  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(
      () => {
        setFeedback("");
        setUndoable(false);
      },
      undoable ? 8500 : 5000,
    );
    return () => clearTimeout(t);
  }, [feedback, undoable]);

  if (!supported) return null;

  const title =
    tool === "codex"
      ? "上下文窗口"
      : tool === "opencode"
        ? "上下文与压缩"
        : "自动压缩策略";

  let closedMeta = "加载中";
  let metaTone: "" | "warn" | "accent" = "";

  if (tool === "codex" && codex) {
    if (!codex.cacheExists && !codex.catalogExists) {
      closedMeta = "未检测到模型缓存";
    } else if (!codex.mounted) {
      closedMeta = "待关联清单";
      metaTone = "warn";
    } else if (codex.globalOverrides.length > 0) {
      closedMeta = "存在全局覆盖";
      metaTone = "warn";
    } else if (codex.models.length > 0) {
      const m0 = codex.models.find((m) => m.current) ?? codex.models[0];
      closedMeta = `${m0.slug} · ${fmtK(m0.currentWindow)}`;
      metaTone = "accent";
    } else {
      closedMeta = "已关联清单";
      metaTone = "accent";
    }
  } else if (tool === "opencode" && opencode) {
    if (!opencode.exists) {
      closedMeta = "默认策略（未建配置）";
    } else {
      const buf = opencode.compactionBuffer ? ` · 缓冲 ${opencode.compactionBuffer}` : "";
      closedMeta = `${opencode.compactionAuto ? "自动压缩开" : "自动压缩关"}${buf} · 保留 ${fmtK(opencode.keepTokens ?? 15000)}`;
      metaTone = "accent";
    }
  } else if (tool === "kimi" && kimi) {
    const r = kimi.compactionTriggerRatio
      ? `${Math.round(kimi.compactionTriggerRatio * 100)}%`
      : "默认";
    const res = kimi.reservedContextSize ? fmtK(kimi.reservedContextSize) : "默认";
    closedMeta = `触发 ${r} · 预留 ${res}`;
    metaTone =
      kimi.compactionTriggerRatio || kimi.reservedContextSize ? "accent" : "";
  }

  async function undoLastEdit() {
    if (!revision || busy) return;
    setBusy(true);
    setErr("");
    try {
      await invoke("restore_context", { tool, revision });
      await refresh();
      setUndoable(false);
      setFeedback("已撤回本次修改");
    } catch (e) {
      await refresh();
      setUndoable(false);
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copyCodexAgentPrompt() {
    if (!codex || busy) return;
    setBusy(true);
    setErr("");
    let created = false;
    try {
      let latest = codex;
      if (!latest.catalogExists && latest.cacheExists) {
        latest = await invoke<CodexContextState>("codex_context_sync");
        created = true;
        setCodex(latest);
      }
      const prompt = buildCodexAgentPrompt(latest);
      await navigator.clipboard.writeText(prompt);
      setUndoable(false);
      setFeedback(
        "已复制配置指引，直接发给 Codex 或任意 Agent 执行后点「重新检测」即可",
      );
    } catch (e) {
      setErr(created ? "清单已生成，复制失败，请重试复制" : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function setCodexPreset(slug: string, preset: "256" | "512" | "default") {
    if (busy) return;
    const prevRev = codex?.undoRevision ?? null;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<CodexContextState>("codex_context_set", {
        slug,
        preset,
      });
      setCodex(next);
      setUndoable(Boolean(next.undoRevision && next.undoRevision !== prevRev));
      setFeedback(
        preset === "default"
          ? `${slug} 已恢复默认窗口，新开 Codex 会话生效`
          : `${slug} 已写入为 ${preset}k，新开 Codex 会话生效`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateOpencodeCompaction(
    auto?: boolean,
    keepTokens?: number,
    buffer?: string,
  ) {
    if (busy) return;
    const prevRev = opencode?.undoRevision ?? null;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<OpenCodeContextState>(
        "opencode_context_compaction",
        {
          auto: auto ?? null,
          keepTokens: keepTokens ?? null,
          buffer: buffer ?? null,
        },
      );
      setOpencode(next);
      setUndoable(Boolean(next.undoRevision && next.undoRevision !== prevRev));
      setFeedback(
        buffer === ""
          ? "触发缓冲已恢复默认，原有注释与字段未改动"
          : "已无损更新 opencode.jsonc，原有注释与字段未改动",
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateOpencodeModel(m: OpenCodeModelItem, contextLimit: number) {
    if (busy) return;
    const prevRev = opencode?.undoRevision ?? null;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<OpenCodeContextState>("opencode_context_model", {
        providerId: m.providerId,
        modelId: m.modelId,
        contextLimit,
      });
      setOpencode(next);
      setUndoable(Boolean(next.undoRevision && next.undoRevision !== prevRev));
      setFeedback(
        `${m.displayName} 上下文上限已更新为 ${fmtK(contextLimit)}`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateKimi(
    ratio?: number,
    reserved?: number,
    clearRatio = false,
    clearReserved = false,
  ) {
    if (busy) return;
    const prevRev = kimi?.undoRevision ?? null;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<KimiContextState>("kimi_context_set", {
        ratio: ratio ?? null,
        reserved: reserved ?? null,
        clearRatio,
        clearReserved,
      });
      setKimi(next);
      setUndoable(Boolean(next.undoRevision && next.undoRevision !== prevRev));
      setFeedback(
        clearRatio
          ? "触发比例已恢复默认，现有钩子未改动"
          : clearReserved
            ? "预留输出已恢复默认，现有钩子未改动"
            : ratio !== undefined
              ? `已写入 config.toml：触发比例 ${Math.round(ratio * 100)}%`
              : `已写入 config.toml：预留输出 ${fmtK(reserved)}`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  const codexHero =
    codex && codex.models.length > 0
      ? (codex.models.find((m) => m.current) ?? codex.models[0])
      : null;
  const codexOthers =
    codex && codexHero
      ? codex.models.filter((m) => m.slug !== codexHero.slug)
      : [];
  const codexCustomCount = codexOthers.filter((m) => m.preset !== "default").length;

  const ocVisible = opencode
    ? showAllOc
      ? opencode.models
      : opencode.models.slice(0, 4)
    : [];

  return (
    <details
      className="fold-sec ctx-fold"
      onToggle={(e) => {
        if (e.currentTarget.open) {
          void refresh();
        } else {
          setFeedback("");
          setUndoable(false);
        }
      }}
    >
      <summary>
        <span>{title}</span>
        <span className={"fold-meta" + (metaTone ? " " + metaTone : "")}>
          <span className="fold-closed-hint">{closedMeta}</span>
          <ChevronIcon />
        </span>
      </summary>
      <div className="fold-body">
        {tool === "codex" && codex && (
          <>
            {!codex.cacheExists && !codex.catalogExists ? (
              <p className="ctx-empty">
                缺少可用的 Codex 模型缓存（models_cache.json），请先在终端运行一次 Codex 后重新检测。
              </p>
            ) : (
              <>
                {(!codex.mounted || codex.globalOverrides.length > 0) && (
                  <div className="ctx-dock-guide">
                    <div className="ctx-dock-copy">
                      <span className="ctx-dock-title">
                        {!codex.mounted
                          ? codex.mountedOther
                            ? "Codex 当前指向其他模型清单"
                            : "首次使用需关联独立模型清单"
                          : "检测到全局窗口覆盖项"}
                      </span>
                      <span className="ctx-dock-sub">
                        {!codex.mounted
                          ? "不改主配置里的 MCP 与插件；复制指引发给 Codex 即可一次接通。"
                          : `config.toml 顶层存在 ${codex.globalOverrides.join("、")}，会覆盖下方单模型设置。`}
                      </span>
                    </div>
                    <div className="ctx-dock-actions">
                      <button
                        type="button"
                        className="ctx-link-luminous"
                        disabled={busy}
                        onClick={copyCodexAgentPrompt}
                      >
                        {codex.catalogExists ? "复制给 Agent 配置 ↗" : "生成清单并复制指引 ↗"}
                      </button>
                      <button
                        type="button"
                        className="ctx-link-mute"
                        disabled={busy}
                        onClick={() => void refresh()}
                      >
                        重新检测
                      </button>
                    </div>
                  </div>
                )}

                {codex.mounted && codexHero && (() => {
                  const m = codexHero;
                  const over256 = m.maxWindow > 0 && 256_000 > m.maxWindow;
                  const over512 = m.maxWindow > 0 && 512_000 > m.maxWindow;
                  const fillPct = ratioPct(m.currentWindow, m.maxWindow);
                  const tick256 = m.maxWindow > 0 ? ratioPct(256_000, m.maxWindow) : 0;
                  const tick512 = m.maxWindow > 0 ? ratioPct(512_000, m.maxWindow) : 0;

                  return (
                    <div className="ctx-hero-meter">
                      <div className="ctx-hero-top">
                        <div className="ctx-hero-id">
                          <span className="ctx-hero-name">{m.slug}</span>
                          {m.current && <span className="ctx-hero-role">主模型</span>}
                        </div>
                        <div className="ctx-hero-readout">
                          <span className="ctx-hero-num">{fmtK(m.currentWindow)}</span>
                          {m.maxWindow > 0 && (
                            <span className="ctx-hero-cap">/ {fmtK(m.maxWindow)}</span>
                          )}
                        </div>
                      </div>

                      {m.maxWindow > 0 && (
                        <div className="ctx-gauge-track" aria-hidden="true">
                          {!over256 && (
                            <span className="ctx-gauge-tick" style={{ left: `${tick256}%` }} />
                          )}
                          {!over512 && (
                            <span className="ctx-gauge-tick" style={{ left: `${tick512}%` }} />
                          )}
                          <div className="ctx-gauge-fill" style={{ width: `${fillPct}%` }} />
                        </div>
                      )}

                      <div className="ctx-hero-controls">
                        <div
                          className="blade-tabs"
                          role="radiogroup"
                          aria-label={`${m.slug} 上下文窗口`}
                        >
                          {(
                            [
                              ["256", "256k", over256],
                              ["512", "512k", over512],
                              [
                                "default",
                                m.hasDefault ? `默认 ${fmtK(m.defaultWindow)}` : "默认",
                                !m.hasDefault,
                              ],
                            ] as const
                          ).map(([val, lbl, dis]) => (
                            <button
                              key={val}
                              type="button"
                              role="radio"
                              aria-checked={m.preset === val}
                              disabled={busy || dis}
                              className={m.preset === val ? "on" : ""}
                              onClick={() => void setCodexPreset(m.slug, val)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        {m.compactLimit && (
                          <span className="ctx-hero-note">压缩 {fmtK(m.compactLimit)}</span>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {codex.mounted && codexOthers.length > 0 && (
                  <div className="ctx-toolbar">
                    <button
                      type="button"
                      className={"ctx-catalog-toggle" + (showOthers ? " open" : "")}
                      onClick={() => setShowOthers((v) => !v)}
                    >
                      <span>其余 {codexOthers.length} 款模型</span>
                      {codexCustomCount > 0 && (
                        <span className="ctx-accent-num">· {codexCustomCount} 项已调</span>
                      )}
                      <ChevronIcon />
                    </button>
                  </div>
                )}

                {codex.mounted && showOthers && codexOthers.length > 0 && (
                  <div className="ctx-star-table">
                    {codexOthers.map((m) => {
                      const over256 = m.maxWindow > 0 && 256_000 > m.maxWindow;
                      const over512 = m.maxWindow > 0 && 512_000 > m.maxWindow;
                      const isCustom = m.preset !== "default";
                      const pct = m.maxWindow > 0 ? ratioPct(m.currentWindow, m.maxWindow) : 0;
                      return (
                        <div className="ctx-star-row" key={m.slug}>
                          <span className="ctx-star-name">{m.slug}</span>
                          <span className={"ctx-mini-gauge" + (isCustom ? " custom" : "")}>
                            {m.maxWindow > 0 && (
                              <span className="ctx-mini-bar" aria-hidden="true">
                                <i style={{ width: `${pct}%` }} />
                              </span>
                            )}
                            <span>{fmtK(m.currentWindow)}</span>
                          </span>
                          <div
                            className="blade-tabs mini"
                            role="radiogroup"
                            aria-label={`${m.slug} 上下文窗口`}
                          >
                            {(
                              [
                                ["256", "256k", over256],
                                ["512", "512k", over512],
                                ["default", "默认", !m.hasDefault],
                              ] as const
                            ).map(([val, lbl, dis]) => (
                              <button
                                key={val}
                                type="button"
                                role="radio"
                                aria-checked={m.preset === val}
                                disabled={busy || dis}
                                className={
                                  m.preset === val
                                    ? val === "default"
                                      ? "on is-def"
                                      : "on"
                                    : ""
                                }
                                onClick={() => void setCodexPreset(m.slug, val)}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tool === "opencode" && opencode && (
          <>
            <div className="ctx-rows">
              <div className="ctx-row">
                <div className="ctx-info">
                  <span className="ctx-name">自动压缩</span>
                </div>
                <div className="blade-tabs is-sans" role="radiogroup" aria-label="自动压缩">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={opencode.compactionAuto}
                    disabled={busy}
                    className={opencode.compactionAuto ? "on" : ""}
                    onClick={() => void updateOpencodeCompaction(true)}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!opencode.compactionAuto}
                    disabled={busy}
                    className={!opencode.compactionAuto ? "on" : ""}
                    onClick={() => void updateOpencodeCompaction(false)}
                  >
                    关闭
                  </button>
                </div>
              </div>

              <div className="ctx-row">
                <div className="ctx-info">
                  <span className="ctx-name">触发缓冲</span>
                </div>
                <div className="blade-tabs" role="radiogroup" aria-label="触发缓冲">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!opencode.compactionBuffer}
                    disabled={busy}
                    className={!opencode.compactionBuffer ? "on is-def" : ""}
                    onClick={() => {
                      if (opencode.compactionBuffer) {
                        void updateOpencodeCompaction(undefined, undefined, "");
                      }
                    }}
                  >
                    默认
                  </button>
                  {(["10%", "15%", "20%", "30%"] as const).map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      role="radio"
                      aria-checked={opencode.compactionBuffer === pct}
                      disabled={busy}
                      className={opencode.compactionBuffer === pct ? "on" : ""}
                      onClick={() =>
                        void updateOpencodeCompaction(undefined, undefined, pct)
                      }
                    >
                      {pct}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ctx-row">
                <div className="ctx-info">
                  <span className="ctx-name">保留对话</span>
                </div>
                <div className="blade-tabs" role="radiogroup" aria-label="保留对话">
                  {(
                    [
                      [10000, "10k"],
                      [15000, "15k"],
                      [30000, "30k"],
                      [50000, "50k"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      role="radio"
                      aria-checked={(opencode.keepTokens ?? 15000) === val}
                      disabled={busy}
                      className={
                        (opencode.keepTokens ?? 15000) === val ? "on" : ""
                      }
                      onClick={() =>
                        void updateOpencodeCompaction(undefined, val)
                      }
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {opencode.models.length > 0 && (
              <details className="ctx-custom-fold">
                <summary>
                  <span>自定义 / 反代模型窗口覆盖</span>
                  <span className="ctx-custom-count">
                    {opencode.models.length} 项
                  </span>
                </summary>
                <div className="ctx-rows">
                  {ocVisible.map((m) => {
                    const matched = matchOcPreset(m.contextLimit);
                    return (
                      <div className="ctx-row" key={m.fullId}>
                        <div className="ctx-info">
                          <span className="ctx-name">
                            {m.displayName}
                            {m.current && (
                              <span className="ctx-hero-role">当前主模型</span>
                            )}
                          </span>
                          <span className="ctx-sub">
                            {m.fullId} · 当前 {fmtK(m.contextLimit)}
                            {m.outputLimit ? ` / 输出 ${fmtK(m.outputLimit)}` : ""}
                          </span>
                        </div>
                        <div className="blade-tabs mini" role="radiogroup" aria-label={`${m.displayName} 上下文上限`}>
                          {(
                            [
                              [131072, "128k"],
                              [262144, "256k"],
                              [524288, "512k"],
                            ] as const
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              role="radio"
                              aria-checked={matched === val}
                              disabled={busy}
                              className={matched === val ? "on" : ""}
                              onClick={() => void updateOpencodeModel(m, val)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {opencode.models.length > 4 && (
                  <button
                    type="button"
                    className="ctx-more-btn"
                    onClick={() => setShowAllOc((v) => !v)}
                  >
                    {showAllOc
                      ? "收起其余模型"
                      : `展开全部 ${opencode.models.length} 款自定义模型`}
                  </button>
                )}
              </details>
            )}
          </>
        )}

        {tool === "kimi" && kimi && (
          <div className="ctx-rows">
            <div className="ctx-row">
              <div className="ctx-info">
                <span className="ctx-name">触发比例</span>
              </div>
              <div className="blade-tabs" role="radiogroup" aria-label="触发比例">
                <button
                  type="button"
                  role="radio"
                  aria-checked={kimi.compactionTriggerRatio == null}
                  disabled={busy}
                  className={kimi.compactionTriggerRatio == null ? "on is-def" : ""}
                  onClick={() => {
                    if (kimi.compactionTriggerRatio != null) {
                      void updateKimi(undefined, undefined, true, false);
                    }
                  }}
                >
                  默认
                </button>
                {(
                  [
                    [0.75, "75%"],
                    [0.85, "85%"],
                    [0.92, "92%"],
                  ] as const
                ).map(([val, lbl]) => {
                  const on =
                    kimi.compactionTriggerRatio !== null &&
                    kimi.compactionTriggerRatio !== undefined &&
                    Math.abs(kimi.compactionTriggerRatio - val) < 0.005;
                  return (
                    <button
                      key={val}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={busy}
                      className={on ? "on" : ""}
                      onClick={() => void updateKimi(val, undefined)}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ctx-row">
              <div className="ctx-info">
                <span className="ctx-name">预留输出</span>
              </div>
              <div className="blade-tabs" role="radiogroup" aria-label="预留输出">
                <button
                  type="button"
                  role="radio"
                  aria-checked={kimi.reservedContextSize == null}
                  disabled={busy}
                  className={kimi.reservedContextSize == null ? "on is-def" : ""}
                  onClick={() => {
                    if (kimi.reservedContextSize != null) {
                      void updateKimi(undefined, undefined, false, true);
                    }
                  }}
                >
                  默认
                </button>
                {(
                  [
                    [32000, "32k"],
                    [50000, "50k"],
                    [64000, "64k"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={kimi.reservedContextSize === val}
                    disabled={busy}
                    className={kimi.reservedContextSize === val ? "on" : ""}
                    onClick={() => void updateKimi(undefined, val)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {feedback && (
          <div className="ctx-feedback" role="status">
            <span>✓ {feedback}</span>
            {undoable && revision && (
              <button
                type="button"
                className="ctx-undo-btn"
                disabled={busy}
                onClick={() => void undoLastEdit()}
              >
                撤回
              </button>
            )}
          </div>
        )}
        {err && <p className="status-line err">{err}</p>}
      </div>
    </details>
  );
}
