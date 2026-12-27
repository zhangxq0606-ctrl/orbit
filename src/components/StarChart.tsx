import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Logo } from "../Icons";
import {
  available,
  batchable,
  isOnOrbit,
  status,
  type Id,
  type InstallPlan,
  type Library,
} from "../library";
import { TOOL_IDS, TOOL_MAP, TOOL_REGISTRY, type ToolGroup } from "../tools";

type SummaryPreview = {
  version: string;
  tldr: string;
  changes: { kind: string; text: string }[];
};

const planCache = new Map<Id, InstallPlan>();
const summaryPreviewCache = new Map<string, SummaryPreview | null>();

// 13 款 CLI 在三大星团中的错落永久坐标（上排微下沉留出天顶呼吸，组内紧聚、组间留深空河道）
const STAR_COORDS: Record<Id, { x: number; y: number }> = {
  // 西星团 · 海外大厂
  codex: { x: 12, y: 31 },
  agy: { x: 25, y: 28 },
  copilot: { x: 20, y: 50 },
  claude: { x: 12, y: 63 },
  gemini: { x: 27, y: 64 },
  // 中星团 · 国产主力
  qwen: { x: 42, y: 37 },
  kimi: { x: 54, y: 28 },
  qoder: { x: 58, y: 49 },
  minimax: { x: 47, y: 62 },
  // 东星团 · 开源与智能体
  opencode: { x: 72, y: 30 },
  pi: { x: 83, y: 36 },
  openclaw: { x: 88, y: 56 },
  hermes: { x: 75, y: 62 },
};

const SECTORS: readonly {
  id: ToolGroup;
  label: string;
  x: number;
  y: number;
}[] = [
  { id: "global", label: "海外大厂", x: 19, y: 12 },
  { id: "china", label: "国产主力", x: 50, y: 12 },
  { id: "agent", label: "开源与智能体", x: 81, y: 12 },
];

// 按星野横坐标排序，供 ← / → 键盘巡星自然穿行
const ORDERED_BY_X: readonly Id[] = [...TOOL_IDS].sort(
  (a, b) => STAR_COORDS[a].x - STAR_COORDS[b].x,
);

export function StarChart({
  rows,
  proxy,
  busy,
  paused,
  onOpenOrbit,
  onPreview,
  onInstall,
  onUpdate,
  onOfficial,
  planOverrides,
  summaryOverrides,
  keyboardEnabled = true,
}: {
  rows: Library;
  proxy: string;
  busy: boolean;
  paused: boolean;
  onOpenOrbit: (id: Id) => void;
  onPreview: (id: Id) => void;
  onInstall: (id: Id) => void;
  onUpdate: (id: Id) => void;
  onOfficial: (id: Id) => void;
  planOverrides?: Partial<Record<Id, InstallPlan>>;
  summaryOverrides?: Record<string, SummaryPreview | null>;
  keyboardEnabled?: boolean;
}) {
  const stageRef = useRef<HTMLElement | null>(null);
  const bgRef = useRef<HTMLDivElement | null>(null);
  const farRef = useRef<HTMLDivElement | null>(null);
  const nearRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [stageSize, setStageSize] = useState({ w: 1000, h: 560 });
  const [group, setGroup] = useState<"all" | ToolGroup>("all");
  const [showAllStars, setShowAllStars] = useState(false);
  const [query, setQuery] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const [plans, setPlans] = useState<Partial<Record<Id, InstallPlan>>>(() =>
    Object.fromEntries(planCache.entries()),
  );
  const [summaryMap, setSummaryMap] = useState<
    Record<string, SummaryPreview | null>
  >(() => Object.fromEntries(summaryPreviewCache.entries()));

  // 仅用于给单层 GPU 聚焦柔光算精确像素位移，不触发布局重排
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) setStageSize({ w, h });
    };
    sync();
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // 3 层深空光学微视差（纯 GPU translate3d + 阻尼插值，自动尊重减弱动效偏好）
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let rafId = 0;

    const reducedMotion = () =>
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      Boolean(stage.closest(".is-reduced-motion"));

    const apply = () => {
      if (bgRef.current) {
        bgRef.current.style.transform = `translate3d(${(-curX * 5).toFixed(2)}px, ${(-curY * 4).toFixed(2)}px, 0)`;
      }
      if (farRef.current) {
        farRef.current.style.transform = `translate3d(${(-curX * 7).toFixed(2)}px, ${(-curY * 5).toFixed(2)}px, 0)`;
      }
      if (nearRef.current) {
        nearRef.current.style.transform = `translate3d(${(-curX * 13).toFixed(2)}px, ${(-curY * 9).toFixed(2)}px, 0)`;
      }
    };

    const tick = () => {
      curX += (targetX - curX) * 0.085;
      curY += (targetY - curY) * 0.085;
      apply();
      if (
        Math.abs(targetX - curX) > 0.002 ||
        Math.abs(targetY - curY) > 0.002
      ) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const onMove = (e: PointerEvent) => {
      if (reducedMotion()) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      targetX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      targetY = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      if (!rafId) rafId = requestAnimationFrame(tick);
    };

    const onLeave = () => {
      targetX = 0;
      targetY = 0;
      if (!rafId && !reducedMotion()) rafId = requestAnimationFrame(tick);
    };

    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerleave", onLeave);
    return () => {
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerleave", onLeave);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const uninstalledIds = useMemo(
    () => TOOL_IDS.filter((id) => !isOnOrbit(rows[id])),
    [rows],
  );
  const onOrbitIds = useMemo(
    () => TOOL_IDS.filter((id) => isOnOrbit(rows[id])),
    [rows],
  );
  const allInstalled = uninstalledIds.length === 0;
  const fullGalaxyMode = showAllStars || allInstalled;

  const userPickedRef = useRef(false);
  const [focusId, setFocusId] = useState<Id>(
    () => uninstalledIds[0] || TOOL_IDS[0],
  );

  const pickStar = (id: Id) => {
    userPickedRef.current = true;
    setCopiedCmd(false);
    setFocusId(id);
  };

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const copyCommand = (cmd: string) => {
    navigator.clipboard
      ?.writeText(cmd)
      .then(() => {
        setCopiedCmd(true);
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedCmd(false), 1400);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (planOverrides) {
      setPlans(planOverrides);
      return;
    }
    let alive = true;
    const missing = TOOL_IDS.filter((id) => !planCache.has(id));
    if (!missing.length) return;
    void Promise.all(
      missing.map(async (id) => {
        try {
          const plan = await invoke<InstallPlan>("install_plan", { tool: id });
          planCache.set(id, plan);
          if (alive) {
            setPlans((prev) => ({ ...prev, [id]: plan }));
          }
        } catch {
          /* ignore unavailable plan probe */
        }
      }),
    );
    return () => {
      alive = false;
    };
  }, [planOverrides]);

  const primaryPool = useMemo(
    () => (fullGalaxyMode ? TOOL_IDS : uninstalledIds),
    [fullGalaxyMode, uninstalledIds],
  );
  const primarySet = useMemo(() => new Set<Id>(primaryPool), [primaryPool]);

  const counts = useMemo(() => {
    const out: Record<ToolGroup, number> = {
      global: 0,
      china: 0,
      agent: 0,
    };
    for (const id of primaryPool) {
      out[TOOL_MAP[id].group]++;
    }
    return out;
  }, [primaryPool]);

  const matchIds = useMemo(() => {
    const q = query.trim().toLowerCase();
    const set = new Set<Id>();
    for (const meta of TOOL_REGISTRY) {
      if (group !== "all" && meta.group !== group) continue;
      if (q) {
        const hay =
          `${meta.name} ${meta.id} ${meta.command} ${meta.vendor} ${meta.desc}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      set.add(meta.id);
    }
    return set;
  }, [group, query]);

  const matchingPrimary = useMemo(
    () => ORDERED_BY_X.filter((id) => primarySet.has(id) && matchIds.has(id)),
    [primarySet, matchIds],
  );

  const navigableIds = useMemo(() => {
    if (matchingPrimary.length > 0) return matchingPrimary;
    return ORDERED_BY_X.filter((id) => matchIds.has(id));
  }, [matchingPrimary, matchIds]);

  useEffect(() => {
    if (query.trim() || group !== "all") {
      if (!matchIds.has(focusId)) {
        const next = navigableIds[0];
        if (next) setFocusId(next);
      }
    } else if (
      !userPickedRef.current &&
      !fullGalaxyMode &&
      isOnOrbit(rows[focusId]) &&
      uninstalledIds.length > 0
    ) {
      setFocusId(uninstalledIds[0]);
    }
  }, [
    group,
    query,
    matchIds,
    navigableIds,
    focusId,
    fullGalaxyMode,
    rows,
    uninstalledIds,
  ]);

  // 键盘快捷键：/ 聚焦搜索、Esc 清空筛选、← / → 沿星野巡星（模态框打开时不穿透）
  useEffect(() => {
    if (!keyboardEnabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable),
      );
      if (e.key === "Escape") {
        if (query || group !== "all") {
          e.preventDefault();
          setQuery("");
          setGroup("all");
          if (inInput) searchInputRef.current?.blur();
        } else if (inInput && target === searchInputRef.current) {
          searchInputRef.current?.blur();
        }
        return;
      }
      if (inInput) return;
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (
        (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        navigableIds.length > 1
      ) {
        e.preventDefault();
        const curIdx = navigableIds.indexOf(focusId);
        const delta = e.key === "ArrowRight" ? 1 : -1;
        const nextIdx =
          curIdx === -1
            ? 0
            : (curIdx + delta + navigableIds.length) % navigableIds.length;
        userPickedRef.current = true;
        setFocusId(navigableIds[nextIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [query, group, navigableIds, focusId, keyboardEnabled]);

  const activeId: Id = focusId;
  const activeMeta = TOOL_MAP[activeId];
  const activeRow = rows[activeId];
  const activePlan = plans[activeId];
  const activeCoord = STAR_COORDS[activeId];
  const activeVersion =
    activeRow.remote?.version || activeRow.local?.version || "";
  const activeSummaryKey = activeVersion
    ? `${activeId}@${activeVersion}@${proxy}`
    : "";

  useEffect(() => {
    if (summaryOverrides) {
      setSummaryMap(summaryOverrides);
      return;
    }
    if (!activeVersion || !activeSummaryKey) return;
    if (summaryPreviewCache.has(activeSummaryKey)) return;
    let alive = true;
    invoke<SummaryPreview | null>("summary", {
      tool: activeId,
      proxy,
      version: activeVersion,
    })
      .then((res) => {
        summaryPreviewCache.set(activeSummaryKey, res || null);
        if (alive) {
          setSummaryMap((prev) => ({
            ...prev,
            [activeSummaryKey]: res || null,
          }));
        }
      })
      .catch(() => {
        summaryPreviewCache.set(activeSummaryKey, null);
      });
    return () => {
      alive = false;
    };
  }, [activeId, activeVersion, activeSummaryKey, proxy, summaryOverrides]);

  const activeSummary = activeSummaryKey
    ? summaryMap[activeSummaryKey] ?? null
    : null;
  const activeOnOrbit = isOnOrbit(activeRow);
  const activeHot =
    available(activeRow) && activeRow.skip !== activeRow.remote?.version;
  const activeWorking = Boolean(
    activeRow.phase && activeRow.phase !== "checking",
  );
  const activeCanInstall =
    !activeOnOrbit && !activeWorking && Boolean(activePlan?.supported);
  const nodeGuardHint =
    !activeOnOrbit &&
    !activePlan?.supported &&
    activePlan?.reason?.includes("Node.js")
      ? activePlan.reason
      : "";

  const handleSkyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (
      (t === e.currentTarget ||
        t === farRef.current ||
        t === nearRef.current) &&
      group !== "all"
    ) {
      setGroup("all");
    }
  };

  const toggleSector = (id: ToolGroup) => {
    setGroup((prev) => (prev === id ? "all" : id));
  };

  const channelLabel = activePlan?.supported
    ? activePlan.label.split(" (")[0]
    : activeMeta.defaultChannel;

  // 聚焦环境柔光的纯 GPU 像素位移
  const glowX = ((activeCoord.x / 100) * stageSize.w).toFixed(1);
  const glowY = ((activeCoord.y / 100) * stageSize.h).toFixed(1);

  // 分离已入轨暗星（远景视差层）与主星（前景视差层）
  const farStars: typeof TOOL_REGISTRY[number][] = [];
  const nearStars: { meta: typeof TOOL_REGISTRY[number]; idx: number }[] = [];
  TOOL_REGISTRY.forEach((meta, idx) => {
    const onOrbit = isOnOrbit(rows[meta.id]);
    const isSubduedBg = onOrbit && !fullGalaxyMode && meta.id !== activeId;
    if (isSubduedBg) {
      farStars.push(meta);
    } else {
      nearStars.push({ meta, idx });
    }
  });

  return (
    <section
      ref={stageRef}
      className="constellation"
      aria-label="星座工具探索"
      style={
        {
          "--star-hex": activeMeta.palette.hex,
          "--star-rgb": activeMeta.palette.rgb.join(", "),
        } as React.CSSProperties
      }
    >
      {/* 视差层 0：深空星幕背景 + 远景偶发微流星 */}
      <div className="const-sky-backdrop" ref={bgRef} aria-hidden="true" />
      <div className="const-meteors" aria-hidden="true">
        <i className="const-meteor is-a" />
        <i className="const-meteor is-b" />
      </div>

      {/* 单层轻量 GPU 聚焦环境柔光（仅随点击切换平移，绝不随悬停重绘） */}
      <div
        className="const-focus-glow"
        aria-hidden="true"
        style={{ transform: `translate3d(${glowX}px, ${glowY}px, 0)` }}
      />

      {/* 右上角轻量视野工具 */}
      <div className="const-corner-tools">
        <label className={"const-search" + (query ? " has-val" : "")}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            placeholder="定位星体或命令…"
            aria-label="搜索星座工具"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button
              type="button"
              className="const-search-clear"
              aria-label="清空搜索"
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
            >
              ×
            </button>
          ) : (
            <kbd className="const-search-kbd" aria-hidden="true">
              /
            </kbd>
          )}
        </label>

        {!allInstalled ? (
          <button
            type="button"
            aria-pressed={showAllStars}
            className={"const-mode-pill" + (showAllStars ? " active" : "")}
            title={
              showAllStars
                ? "收起已入轨星体，仅高亮未装主星"
                : "展开全部 13 颗星体查看完整星座版图"
            }
            onClick={() => setShowAllStars((v) => !v)}
          >
            <span className="const-mode-dot" aria-hidden="true" />
            <span>
              {showAllStars
                ? `全部 ${TOOL_IDS.length} 星 · 仅看未装`
                : `已入轨 ${onOrbitIds.length} · 展开全星`}
            </span>
          </button>
        ) : (
          <span className="const-all-done">全部 {TOOL_IDS.length} 星均已入轨</span>
        )}
      </div>

      {/* 全屏深空星野（三层光学微视差 + 大尺度 3D 真立体星球） */}
      <div className="const-sky" onClick={handleSkyClick}>
        {/* 三大星团纯中文交互标题 */}
        {SECTORS.map((sec) => {
          const isSelected = group === sec.id;
          const isFocusSector = group === "all" && activeMeta.group === sec.id;
          return (
            <button
              key={sec.id}
              type="button"
              aria-pressed={isSelected}
              className={
                "const-sector-btn" +
                (isSelected ? " is-active" : "") +
                (isFocusSector ? " is-focus" : "")
              }
              style={{ left: `${sec.x}%`, top: `${sec.y}%` }}
              title={
                isSelected
                  ? `已聚光「${sec.label}」，再次点击或点星野空白处恢复全图`
                  : `点击聚光「${sec.label}」星团`
              }
              onClick={() => toggleSector(sec.id)}
            >
              <span className="const-sector-lbl">{sec.label}</span>
              <span className="const-sector-cnt">{counts[sec.id]}</span>
              {isSelected && (
                <span className="const-sector-reset" aria-hidden="true">
                  ×
                </span>
              )}
            </button>
          );
        })}

        {/* 视差层 1：已入轨远景实心星珠 */}
        <div className="const-parallax-far" ref={farRef}>
          {farStars.map((meta) => {
            const r = rows[meta.id];
            const coord = STAR_COORDS[meta.id];
            const isMatched = matchIds.has(meta.id);
            const isHot = available(r) && r.skip !== r.remote?.version;
            const bgHint =
              isHot && r.remote?.version
                ? `可更 v${r.remote.version}`
                : r.local?.version
                  ? `v${r.local.version}`
                  : "已入轨";
            return (
              <button
                key={meta.id}
                type="button"
                className={
                  "const-bg-star" +
                  (!isMatched ? " is-dim" : "") +
                  (isHot ? " is-hot" : "")
                }
                style={
                  {
                    left: `${coord.x}%`,
                    top: `${coord.y}%`,
                    "--c": meta.palette.hex,
                    "--c-rgb": meta.palette.rgb.join(", "),
                  } as React.CSSProperties
                }
                title={`${meta.name}${r.local ? ` v${r.local.version}` : ""}（已入轨 · 单击查看，双击前往恒星管理）`}
                onClick={() => pickStar(meta.id)}
                onDoubleClick={() => onOpenOrbit(meta.id)}
              >
                <span className="bg-star-bead" aria-hidden="true" />
                <span className="bg-star-cap">
                  <span className="bg-star-name">{meta.name}</span>
                  <span className="bg-star-ver">{bgHint}</span>
                </span>
              </button>
            );
          })}
        </div>

        {/* 视差层 2：大尺度 3D 真立体受光星球（含真实地貌贴图 + 三档星等景深 + 悬停定位预览） */}
        <div className="const-parallax-near" ref={nearRef}>
          {nearStars.map(({ meta, idx }) => {
            const r = rows[meta.id];
            const onOrbit = isOnOrbit(r);
            const coord = STAR_COORDS[meta.id];
            const isActive = meta.id === activeId;
            const isMatched = matchIds.has(meta.id);
            const isWorking = Boolean(r.phase && r.phase !== "checking");
            const ver = r.remote?.version || r.local?.version;
            const depthCls = !isMatched
              ? " is-dim"
              : isActive
                ? " is-active"
                : meta.group === activeMeta.group
                  ? " is-near"
                  : " is-far";
            const dur = `${(7.2 + (idx % 5) * 0.95).toFixed(2)}s`;
            const delay = `${(-((idx * 1.7) % 8)).toFixed(2)}s`;

            return (
              <button
                key={meta.id}
                type="button"
                aria-pressed={isActive}
                className={
                  "const-star" +
                  depthCls +
                  (onOrbit ? " is-on-orbit" : "") +
                  (isWorking ? " is-working" : "")
                }
                style={
                  {
                    left: `${coord.x}%`,
                    top: `${coord.y}%`,
                    "--c": meta.palette.hex,
                    "--c-rgb": meta.palette.rgb.join(", "),
                    "--hue": `${meta.hue ?? 0}deg`,
                    "--dur": dur,
                    "--delay": delay,
                  } as React.CSSProperties
                }
                onClick={() => pickStar(meta.id)}
                onDoubleClick={() =>
                  onOrbit ? onOpenOrbit(meta.id) : onPreview(meta.id)
                }
              >
                <span className="orb-drift">
                  <span className="orb-scale">
                    {isActive && <span className="orb-moon" aria-hidden="true" />}
                    <span className="orb-sphere">
                      <span
                        className="orb-tex"
                        data-surface={meta.surface}
                        aria-hidden="true"
                      />
                      <span className="orb-shade" aria-hidden="true" />
                      <span className="orb-logo">
                        <Logo id={meta.id} />
                      </span>
                    </span>
                  </span>
                </span>
                <span className="star-caption">
                  <strong className="star-caption-name">
                    {meta.name}
                    {onOrbit && <span className="star-orbit-mark">恒星</span>}
                  </strong>
                  <span className="star-caption-sub">
                    {isWorking ? (
                      status(r)
                    ) : r.phase === "checking" && !ver ? (
                      "查版中…"
                    ) : ver ? (
                      <code>v{ver}</code>
                    ) : (
                      meta.command
                    )}
                  </span>
                  <span className="star-caption-peek">{meta.desc}</span>
                </span>
              </button>
            );
          })}
        </div>

        {query.trim() && matchIds.size === 0 && (
          <div className="const-empty-hint" role="status">
            <span>未找到匹配「{query.trim()}」的星体</span>
            <button
              type="button"
              className="inline-link"
              onClick={() => {
                setQuery("");
                setGroup("all");
              }}
            >
              重置筛选
            </button>
          </div>
        )}
      </div>

      {/* 无框融底深空地平线信息带（自然羽化消融进宇宙，彻底零盒子割裂感） */}
      <footer className="const-horizon-dock" aria-live="polite">
        <div key={activeId} className="hd-inner">
          <div className="fd-id">
            <span className="fd-logo">
              <Logo id={activeId} />
            </span>
            <div className="fd-text">
              <div className="fd-top">
                <h2>{activeMeta.name}</h2>
                <button
                  type="button"
                  className={"fd-cmd-btn" + (copiedCmd ? " is-copied" : "")}
                  title={`点击复制终端命令 ${activeMeta.command}`}
                  onClick={() => copyCommand(activeMeta.command)}
                >
                  <code>{activeMeta.command}</code>
                  <span className="fd-cmd-tip" aria-live="polite">
                    {copiedCmd ? "已复制 ✓" : "复制"}
                  </span>
                </button>
                {activeOnOrbit && (
                  <span
                    className={
                      "fd-badge" + (activeRow.local?.conflict ? " is-warn" : "")
                    }
                  >
                    {activeRow.local?.conflict
                      ? "入口冲突"
                      : activeRow.local
                        ? `恒星 v${activeRow.local.version}`
                        : "已入轨"}
                  </span>
                )}
              </div>
              {nodeGuardHint ? (
                <p className="fd-desc is-warn" title={nodeGuardHint}>
                  {nodeGuardHint}
                </p>
              ) : (
                <p className="fd-desc" title={activeMeta.desc}>
                  {activeMeta.desc}
                </p>
              )}
            </div>
          </div>

          <div className="fd-meta">
            {activeOnOrbit &&
            activeHot &&
            activeRow.local?.version &&
            activeRow.remote?.version ? (
              <code className="fd-ver is-upgrade">
                <span className="fd-ver-old">v{activeRow.local.version}</span>
                <span className="fd-ver-arrow">→</span>
                <span>v{activeRow.remote.version}</span>
              </code>
            ) : (
              <code className="fd-ver">
                {activeRow.phase === "checking" && !activeVersion
                  ? "…"
                  : activeVersion
                    ? `v${activeVersion}`
                    : "—"}
              </code>
            )}
            <span className="fd-ch">{channelLabel}</span>
          </div>

          <div className="fd-actions">
            {!activeOnOrbit && !activeWorking && (
              <button
                type="button"
                className="fd-more"
                title={
                  activeSummary
                    ? `v${activeSummary.version} 亮点：${activeSummary.tldr}`
                    : undefined
                }
                onClick={() => onPreview(activeId)}
              >
                <span>详情与日志</span>
                <span className="fd-more-arr" aria-hidden="true">→</span>
              </button>
            )}
            {activeWorking ? (
              <button
                type="button"
                className="fd-btn is-solid is-working-cta"
                onClick={() =>
                  activeOnOrbit ? onOpenOrbit(activeId) : onPreview(activeId)
                }
              >
                <span className="fd-btn-sheen" aria-hidden="true" />
                <span className="fd-btn-dot" aria-hidden="true" />
                <span>
                  {!activeOnOrbit && activeRow.op === "install"
                    ? "正在入轨…"
                    : `${status(activeRow)} · 查看`}
                </span>
              </button>
            ) : activeOnOrbit ? (
              <>
                {activeHot && batchable(activeRow) && (
                  <button
                    type="button"
                    className="fd-btn is-solid"
                    disabled={busy || paused}
                    onClick={() => onUpdate(activeId)}
                  >
                    <span className="fd-btn-sheen" aria-hidden="true" />
                    <span>更新至 v{activeRow.remote?.version}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="fd-btn is-guide"
                  onClick={() => onOpenOrbit(activeId)}
                >
                  {activeHot && batchable(activeRow) ? "恒星 →" : "前往恒星 →"}
                </button>
              </>
            ) : activeCanInstall ? (
              <button
                type="button"
                className="fd-btn is-solid"
                disabled={busy || paused || activeRow.phase === "checking"}
                onClick={() => onInstall(activeId)}
              >
                <span className="fd-btn-sheen" aria-hidden="true" />
                <svg
                  className="fd-btn-ico"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M3.2 10.6C2.4 7.7 4.7 4.2 8.4 3.4c1.7-.35 3.3.05 4.4.95"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                  <path
                    d="M12.8 5.4c.8 2.9-1.5 6.4-5.2 7.2-1.7.35-3.3-.05-4.4-.95"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    opacity="0.58"
                  />
                  <circle cx="8" cy="8" r="2.1" fill="currentColor" />
                </svg>
                <span>
                  {activeRow.phase === "checking" && !activeRow.remote?.version
                    ? "查版中…"
                    : activePlan?.pinVersion && activeRow.remote?.version
                      ? "一键安装"
                      : "安装最新版"}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="fd-btn is-guide"
                onClick={() => onOfficial(activeId)}
              >
                官方指引 ↗
              </button>
            )}
          </div>
        </div>
      </footer>
    </section>
  );
}
