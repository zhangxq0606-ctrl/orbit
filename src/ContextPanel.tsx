import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronIcon } from "./Icons";
import { type Id } from "./library";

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

function matchOcPreset(limit?: number | null): number | null {
  if (!limit) return null;
  for (const preset of [131072, 262144, 524288]) {
    if (Math.abs(limit - preset) / preset < 0.04) return preset;
  }
  return null;
}

function buildCodexAgentPrompt(st: CodexContextState): string {
  const steps: string[] = [];
  if (!st.mounted) {
    steps.push(
      `1. 在文件顶层（任何 [section] 标题之前）设置或更新：\n   model_catalog_json = '${st.catalogPath}'`,
    );
  }
  if (st.globalOverrides.length > 0) {
    steps.push(
      `${steps.length + 1}. 移除顶层的 ${st.globalOverrides.join("、")}，避免全局上限覆盖按模型独立设置的上下文窗口。`,
    );
  }
  steps.push(
    `${steps.length + 1}. 保留其余全部配置、注释、MCP 与插件项原样不动；修改完成后检查 TOML 语法无误并告知我。`,
  );

  return [
    "请帮我修改本机 Codex 配置文件，挂载 Orbit 生成的独立模型目录：",
    `配置文件：${st.configPath}`,
    `模型目录：${st.catalogPath}`,
    "",
    "请只执行以下改动：",
    ...steps,
  ].join("\n");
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
  const [showAll, setShowAll] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [err, setErr] = useState("");

  const state = tool === "codex" ? codex : tool === "opencode" ? opencode : kimi;
  const revision = state?.undoRevision;
  const [confirmRevision, setConfirmRevision] = useState<string | null>(null);
  const confirming = !!revision && confirmRevision === revision;
  useEffect(() => setConfirmRevision(null), [active, tool, revision]);

  const refresh = useCallback(async () => {
    if (!supported) return;
    try {
      if (tool === "codex") {
        setCodex(await invoke<CodexContextState>("codex_context_get"));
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
    const t = setTimeout(() => setFeedback(""), 5000);
    return () => clearTimeout(t);
  }, [feedback]);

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
      closedMeta = "待挂载目录";
      metaTone = "warn";
    } else if (codex.globalOverrides.length > 0) {
      closedMeta = "存在全局覆盖";
      metaTone = "warn";
    } else if (codex.models.length > 0) {
      const m0 = codex.models[0];
      closedMeta = `${m0.slug} · ${fmtK(m0.currentWindow)}`;
      metaTone = "accent";
    } else {
      closedMeta = "已挂载";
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

  async function restore() {
    if (!revision || busy) return;
    if (!confirming) {
      setConfirmRevision(revision);
      return;
    }
    setBusy(true);
    setFeedback("");
    try {
      await invoke("restore_context", { tool, revision });
      await refresh();
      setFeedback("已恢复上一版，仍可撤回这次恢复");
    } catch (e) {
      await refresh();
      setErr(String(e));
    } finally {
      setConfirmRevision(null);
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
      setFeedback(
        "已复制配置提示词，直接发给 Codex 或任意 Agent 执行后点「重新检测」即可",
      );
    } catch (e) {
      setErr(created ? "清单已生成，复制失败，请重试复制" : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function setCodexPreset(slug: string, preset: "256" | "512" | "default") {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<CodexContextState>("codex_context_set", {
        slug,
        preset,
      });
      setCodex(next);
      setFeedback(
        preset === "default"
          ? `${slug} 已恢复缓存默认窗口，新开 Codex 会话生效`
          : `${slug} 已原子写入为 ${preset}k，新开 Codex 会话生效`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function syncCodexCatalog() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<CodexContextState>("codex_context_sync");
      setCodex(next);
      setFeedback(
        `已补齐缓存中的缺失项，当前可见 ${next.models.length} 款模型，保留本地档位`,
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
      const file = next.configPath.split(/[\\/]/).pop();
      setFeedback(
        auto !== undefined
          ? `已写入 ${file}：自动压缩${auto ? "开启" : "关闭"}`
          : buffer !== undefined
            ? `已写入 ${file}：触发压缩预留缓冲 ${buffer}`
            : `已写入 ${file}：压缩保留近期 ${fmtK(keepTokens)}`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateOpencodeModel(
    m: OpenCodeModelItem,
    contextLimit: number,
  ) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<OpenCodeContextState>("opencode_context_model", {
        providerId: m.providerId,
        modelId: m.modelId,
        contextLimit,
      });
      setOpencode(next);
      setFeedback(
        `${m.displayName} 上下文上限已更新为 ${fmtK(contextLimit)}`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateKimi(ratio?: number, reserved?: number) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const next = await invoke<KimiContextState>("kimi_context_set", {
        ratio: ratio ?? null,
        reserved: reserved ?? null,
      });
      setKimi(next);
      setFeedback(
        ratio !== undefined
          ? `已写入 config.toml：触发比例 ${Math.round(ratio * 100)}%（现有钩子未改动）`
          : `已写入 config.toml：预留输出空间 ${fmtK(reserved)}`,
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  const codexVisible = codex
    ? showAll
      ? codex.models
      : codex.models.slice(0, 4)
    : [];
  const ocVisible = opencode
    ? showAll
      ? opencode.models
      : opencode.models.slice(0, 4)
    : [];

  return (
    <details
      className="fold-sec ctx-fold"
      onToggle={(e) => {
        setConfirmRevision(null);
        if (e.currentTarget.open) void refresh();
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
                  <div className="ctx-agent-bar">
                    <div className="ctx-agent-copy">
                      <span className="ctx-agent-title">
                        {!codex.mounted
                          ? codex.mountedOther
                            ? "Codex 当前指向其他模型目录"
                            : "首次启用需挂载模型目录"
                          : "检测到全局窗口覆盖项"}
                      </span>
                      <span className="ctx-agent-sub">
                        {!codex.mounted
                          ? "Orbit 只写独立清单、不直改 config.toml；复制提示发给你的 Agent 即可一次配好。"
                          : `config.toml 顶层存在 ${codex.globalOverrides.join("、")}，会覆盖下方单模型设置。`}
                      </span>
                    </div>
                    <div className="ctx-agent-actions">
                      <button
                        type="button"
                        className="btn-agent"
                        disabled={busy}
                        onClick={copyCodexAgentPrompt}
                      >
                        {codex.catalogExists ? "复制给 Agent 配置" : "生成清单并复制提示"}
                      </button>
                      <button
                        type="button"
                        className="ctx-link-btn"
                        disabled={busy}
                        onClick={() => void refresh()}
                      >
                        重新检测
                      </button>
                    </div>
                  </div>
                )}

                <div className="ctx-rows">
                  {codexVisible.map((m) => {
                    const over256 = m.maxWindow > 0 && 256_000 > m.maxWindow;
                    const over512 = m.maxWindow > 0 && 512_000 > m.maxWindow;
                    const subDesc = m.compactLimit
                      ? `窗口 ${fmtK(m.currentWindow)} · 压缩阈值 ${fmtK(m.compactLimit)}`
                      : m.hasDefault && m.preset === "default" ? `缓存默认 ${fmtK(m.defaultWindow)}` : `窗口 ${fmtK(m.currentWindow)}${m.hasDefault ? "" : " · 无缓存默认值"}`;
                    return (
                      <div className="ctx-row" key={m.slug}>
                        <div className="ctx-info">
                          <span className="ctx-name">
                            {m.slug}
                            {m.current && (
                              <span className="cur-pill">当前主模型</span>
                            )}
                          </span>
                          <span className="ctx-sub">
                            {subDesc}
                            {m.maxWindow > 0
                              ? ` · 上限 ${fmtK(m.maxWindow)}`
                              : ""}
                          </span>
                        </div>
                        <div className="ctx-seg">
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
                              disabled={busy || dis}
                              className={m.preset === val ? "on" : ""}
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

                {codex.models.length > 4 && (
                  <button
                    type="button"
                    className="ctx-more-btn"
                    onClick={() => setShowAll((v) => !v)}
                  >
                    {showAll
                      ? "收起其余模型"
                      : `展开全部 ${codex.models.length} 款模型`}
                  </button>
                )}

                <div className="ctx-foot">
                  <div className="ctx-health">
                    <span
                      className={
                        "h-dot " + (codex.mounted ? "h-ok" : "h-warn")
                      }
                    >
                      <i aria-hidden="true" />
                      {codex.mounted ? "模型目录已挂载" : "待挂载目录"}
                    </span>
                    <span
                      className={
                        "h-dot " +
                        (codex.globalOverrides.length === 0 ? "h-ok" : "h-warn")
                      }
                    >
                      <i aria-hidden="true" />
                      {codex.globalOverrides.length === 0
                        ? "无全局窗口覆盖"
                        : "存在全局覆盖"}
                    </span>
                  </div>
                  <div className="ctx-foot-actions">
                    <button
                      type="button"
                      className="ctx-link-btn"
                      disabled={busy || !codex.cacheExists}
                      onClick={() => void syncCodexCatalog()}
                    >
                      从缓存同步模型
                      {codex.staleCount > 0 ? `（+${codex.staleCount}）` : ""}
                    </button>
                  </div>
                </div>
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
                  <span className="ctx-sub">
                    接近上下文上限时自动摘要早期对话 · 写入 {opencode.configPath.split(/[\\/]/).pop()}
                  </span>
                </div>
                <div className="ctx-seg">
                  <button
                    type="button"
                    disabled={busy}
                    className={opencode.compactionAuto ? "on" : ""}
                    onClick={() => void updateOpencodeCompaction(true)}
                  >
                    开启
                  </button>
                  <button
                    type="button"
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
                  <span className="ctx-name">触发压缩预留缓冲</span>
                  <span className="ctx-sub">
                    当前{" "}
                    {opencode.compactionBuffer
                      ? opencode.compactionBuffer
                      : "默认（由 OpenCode 按模型窗口自动预留）"}
                    {opencode.currentModel ? ` · 主模型 ${opencode.currentModel}` : ""}
                  </span>
                </div>
                <div className="ctx-seg">
                  {(["10%", "15%", "20%", "30%"] as const).map((pct) => (
                    <button
                      key={pct}
                      type="button"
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
                  <span className="ctx-name">压缩保留近期对话</span>
                  <span className="ctx-sub">
                    当前{" "}
                    {opencode.keepTokens
                      ? fmtK(opencode.keepTokens)
                      : "未指定（默认 15k）"}
                  </span>
                </div>
                <div className="ctx-seg">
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
                              <span className="cur-pill">当前主模型</span>
                            )}
                          </span>
                          <span className="ctx-sub">
                            {m.fullId} · 当前 {fmtK(m.contextLimit)}
                            {m.outputLimit ? ` / 输出 ${fmtK(m.outputLimit)}` : ""}
                          </span>
                        </div>
                        <div className="ctx-seg">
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
                    onClick={() => setShowAll((v) => !v)}
                  >
                    {showAll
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
                <span className="ctx-name">自动压缩触发比例</span>
                <span className="ctx-sub">
                  写入 ~/.kimi-code/config.toml 的 [loop_control]，保留全部现有钩子
                </span>
              </div>
              <div className="ctx-seg">
                {(
                  [
                    [0.75, "75%"],
                    [0.85, "85%"],
                    [0.92, "92%"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    disabled={busy}
                    className={
                      kimi.compactionTriggerRatio !== null &&
                      kimi.compactionTriggerRatio !== undefined &&
                      Math.abs(kimi.compactionTriggerRatio - val) < 0.005
                        ? "on"
                        : ""
                    }
                    onClick={() => void updateKimi(val, undefined)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="ctx-row">
              <div className="ctx-info">
                <span className="ctx-name">预留输出空间</span>
                <span className="ctx-sub">
                  触发压缩时为模型回复与工具调用留出的安全余量
                </span>
              </div>
              <div className="ctx-seg">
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

        {state && (
          <div className="ctx-foot">
            <span className="ctx-sub">
              {confirming
                ? "将恢复整个文件，当前版本会保留为备份。"
                : ("catalogExists" in state ? state.catalogExists : state.exists)
                  ? "修改时在同目录保留一份明文备份，可能包含密钥。"
                  : "首次创建没有旧版可恢复。"}
            </span>
            {revision && (
              <div className="ctx-foot-actions">
                {confirming && <button type="button" className="ctx-link-btn" disabled={busy} onClick={() => setConfirmRevision(null)}>取消</button>}
                <button type="button" className="ctx-link-btn" disabled={busy} onClick={restore}>
                  {confirming ? "确认恢复" : "恢复上一版"}
                </button>
              </div>
            )}
          </div>
        )}
        {feedback && <p className="ctx-feedback">✓ {feedback}</p>}
        {err && <p className="status-line err">{err}</p>}
      </div>
    </details>
  );
}
