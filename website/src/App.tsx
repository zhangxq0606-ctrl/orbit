import React, { useEffect, useRef, useState } from "react";
import { BlackHole } from "@orbit/BlackHole";
import { Horizon } from "@orbit/Horizon";
import { Logo, OrbitMark, SharedDefs } from "@orbit/Icons";
import { CELESTIAL_PALETTES, TOOL_IDS, TOOL_MAP, type ToolId } from "@orbit/tools";
import { DEMO_TOOL_IDS } from "./data";
import {
  APP_VERSION,
  DOWNLOADS,
  ISSUES_URL,
  RELEASES_URL,
  REPO_URL,
  TRUST_RULES,
} from "./data";
import { LiveStage } from "./LiveStage";
import { StarfieldCanvas } from "./StarfieldCanvas";
import { useAirScroll } from "./useAirScroll";

type OsKind = "windows" | "macos";

const SECTION_IDS = ["top", "experience", "principles", "download"] as const;

function WindowsIcon() {
  return (
    <svg className="os-ico" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M1 2.4 7.3 1.5v5.9H1V2.4Zm7.3-1 6.7-.9v6.9H8.3V1.4ZM1 8.5h6.3v5.9L1 13.5V8.5Zm7.3 0H15v6.9l-6.7-.9V8.5Z" />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg className="os-ico" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M11.6 8.4c0-1.6 1.3-2.4 1.4-2.5-.8-1.1-2-1.3-2.4-1.3-1-.1-2 .6-2.5.6-.5 0-1.3-.6-2.2-.6-1.1 0-2.2.7-2.8 1.7-1.2 2.1-.3 5.2.9 6.9.6.8 1.3 1.8 2.2 1.7.9 0 1.2-.6 2.3-.6 1.1 0 1.4.6 2.3.6.9 0 1.6-.8 2.2-1.7.7-1 1-2 1-2-.1 0-2.4-.9-2.4-2.8ZM9.9 3.6c.5-.6.8-1.4.7-2.2-.7 0-1.6.5-2.1 1.1-.4.5-.8 1.4-.7 2.1.8.1 1.6-.4 2.1-1Z" />
    </svg>
  );
}

function detectOs(): OsKind {
  if (typeof navigator === "undefined") return "windows";
  const ua = `${navigator.userAgent} ${navigator.platform || ""}`.toLowerCase();
  return ua.includes("mac") ? "macos" : "windows";
}

function CopyCmd({ cmd, label }: { cmd: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Clipboard unavailable; user can still select text directly. */
    }
  }

  return (
    <div className="cmd-box">
      {label && <span className="cmd-label">{label}</span>}
      <div className="cmd-line">
        <code>{cmd}</code>
        <button type="button" onClick={() => void handleCopy()}>
          {copied ? "已复制" : "复制"}
        </button>
      </div>
    </div>
  );
}

export function App() {
  const [os] = useState<OsKind>(() => detectOs());
  const [world, setWorld] = useState<ToolId>("agy");
  const [scrolled, setScrolled] = useState(false);
  const [openRule, setOpenRule] = useState<number>(0);
  const [guideOs, setGuideOs] = useState<OsKind>(() => detectOs());
  const [guideOpen, setGuideOpen] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [stageTrigger, setStageTrigger] = useState<{
    kind: "update" | "context" | "notes" | "chart" | "trails";
    seq: number;
  } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(Boolean(mq?.matches));
    sync();
    mq?.addEventListener?.("change", sync);
    return () => mq?.removeEventListener?.("change", sync);
  }, []);

  const { scrollToSection, animateToY } = useAirScroll(SECTION_IDS, reduced);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 44);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const palette = CELESTIAL_PALETTES[world];

  const guideScrollRaf = useRef<number>(0);

  useEffect(() => {
    return () => {
      if (guideScrollRaf.current) cancelAnimationFrame(guideScrollRaf.current);
    };
  }, []);

  function jump(id: string) {
    scrollToSection(id);
  }

  function handleHeroDownload(
    targetOs: OsKind,
    e: React.MouseEvent<HTMLAnchorElement>,
  ) {
    // Preserve native new-tab/modifier behavior and never block the real download.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    setGuideOs(targetOs);
    setGuideOpen(true);
    if (guideScrollRaf.current) cancelAnimationFrame(guideScrollRaf.current);
    // Let React commit the expanded OS guide before measuring #download bounds.
    guideScrollRaf.current = requestAnimationFrame(() => {
      guideScrollRaf.current = 0;
      scrollToSection("download");
    });
  }

  function triggerStage(kind: "update" | "context" | "notes" | "chart" | "trails") {
    setStageTrigger((prev) => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
    jump("experience");
  }

  return (
    <div
      className={"site-root" + (reduced ? " is-reduced-motion" : "")}
      style={
        {
          "--tool-rgb": palette.rgb.join(", "),
          "--tool-sec-rgb": palette.sec.join(", "),
          "--tool-hex": palette.hex,
          "--accent": palette.hex,
        } as React.CSSProperties
      }
    >
      <SharedDefs />
      <div className="site-sky" aria-hidden="true" />
      <StarfieldCanvas world={world} reduced={reduced} />

      <header className={"site-nav" + (scrolled ? " is-pill" : "")}>
        <a
          href="#top"
          className="nav-brand"
          onClick={(e) => {
            e.preventDefault();
            animateToY(0);
          }}
        >
          <OrbitMark />
          <span>Orbit</span>
        </a>

        <nav className="nav-links" aria-label="页内导航">
          <button type="button" onClick={() => jump("experience")}>
            实景体验
          </button>
          <button type="button" onClick={() => jump("principles")}>
            设计底线
          </button>
          <button type="button" onClick={() => jump("download")}>
            下载
          </button>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        </nav>
      </header>

      {/* 第一幕 · 入轨 */}
      <section id="top" className="act-hero">
        <div className="hero-optics" aria-hidden="true">
          <Horizon active={world} still={reduced} />
          <BlackHole
            active={world}
            scene="ready"
            conflict={false}
            scan={0}
            paused={scrolled}
            hidden={false}
            docHidden={false}
            still={reduced}
          />
          <div className="hero-vignette" />
        </div>

        <div className="hero-inner">
          <div className="hero-copy">
            <h1>
              让你的 AI CLI，
              <br />
              始终在轨。
            </h1>

            <p className="hero-sub">
              免费开源的本地桌面管理器。恒星管已装 CLI，星座探索安装 13 款主流工具，星轨只读看 Token 用量。
            </p>

            <div className="hero-actions">
              <a
                className={"btn-crystal" + (os === "windows" ? " is-active-os" : "")}
                href={DOWNLOADS.windows.url}
                data-ev="dl_hero_win"
                onClick={(e) => handleHeroDownload("windows", e)}
              >
                <WindowsIcon />
                <span>Windows</span>
                <small>x64</small>
              </a>
              <a
                className={"btn-crystal" + (os === "macos" ? " is-active-os" : "")}
                href={DOWNLOADS.macos.url}
                data-ev="dl_hero_mac"
                onClick={(e) => handleHeroDownload("macos", e)}
              >
                <AppleIcon />
                <span>macOS</span>
                <small>Apple Silicon</small>
              </a>
            </div>
          </div>

          <div className="hero-worlds" role="group" aria-label="切换首屏星球视界">
            <span className="worlds-label">
              已收录 {TOOL_IDS.length} 款主流 AI CLI
            </span>
            <div className="worlds-strip">
              {DEMO_TOOL_IDS.map((id) => {
                const active = world === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={"world-chip" + (active ? " on" : "")}
                    style={
                      {
                        "--chip-col": CELESTIAL_PALETTES[id].hex,
                      } as React.CSSProperties
                    }
                    aria-pressed={active}
                    onMouseEnter={() => setWorld(id)}
                    onClick={() => setWorld(id)}
                  >
                    <Logo id={id} />
                    <span>{TOOL_MAP[id].name}</span>
                  </button>
                );
              })}
              <span className="worlds-more">悬停切换星球，更多可在下方星座安装</span>
            </div>
          </div>
        </div>
      </section>

      {/* 第二幕 · 三视图实景演示区 */}
      <section id="experience" className="act-stage">
        <div className="section-wrap">
          <div className="stage-intro is-compact">
            <div className="stage-cues">
              <button type="button" onClick={() => triggerStage("chart")}>
                去星座装款新工具
              </button>
              <button type="button" onClick={() => triggerStage("trails")}>
                看看 Token 用量
              </button>
              <button type="button" onClick={() => triggerStage("update")}>
                试一次测速更新
              </button>
              <button type="button" onClick={() => triggerStage("context")}>
                调一档无损上下文
              </button>
            </div>
          </div>

          <LiveStage
            activeTool={world}
            onSelectTool={setWorld}
            reduced={reduced}
            externalTrigger={stageTrigger}
          />
        </div>
      </section>

      {/* 第三幕 · 克制底线 */}
      <section id="principles" className="act-trust">
        <div className="section-wrap trust-grid">
          <div className="trust-left">
            <div className="trust-thesis">
              <div className="sec-kicker">工程底线</div>
              <h2>
                克制，
                <br />
                是工具的最高礼貌。
              </h2>
              <p className="trust-note">
                面对开发者的终端与配置，不添乱比堆功能更难。
              </p>
            </div>

            <div className="trust-readout" aria-live="polite">
              {TRUST_RULES.map((rule, idx) => {
                const isOpen = openRule === idx;
                return (
                  <div
                    key={rule.title}
                    className={"trust-readout-pane" + (isOpen ? " is-active" : "")}
                    aria-hidden={!isOpen}
                  >
                    <div className="trust-readout-tag">{rule.title}</div>
                    <p className="trust-readout-text">{rule.detail}</p>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="trust-list">
            {TRUST_RULES.map((rule, idx) => {
              const isOpen = openRule === idx;
              return (
                <div
                  key={rule.title}
                  className={"trust-item" + (isOpen ? " is-open" : "")}
                  onMouseEnter={() => setOpenRule(idx)}
                >
                  <button
                    type="button"
                    className="trust-trigger"
                    aria-expanded={isOpen}
                    onFocus={() => setOpenRule(idx)}
                    onClick={() => setOpenRule(idx)}
                  >
                    <div className="trust-head">
                      <strong>{rule.title}</strong>
                      <span className="trust-lead">{rule.lead}</span>
                    </div>
                  </button>
                  <div className="trust-detail-wrap">
                    <div className="trust-detail-inner">
                      <p className="trust-detail">{rule.detail}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 第四幕 · 落轨下载与系统放行指引 */}
      <section id="download" className="act-download">
        <div className="section-wrap download-inner">
          <div className="dl-core">
            <div className="dl-emblem">
              <span className="dl-corona" aria-hidden="true" />
              <OrbitMark />
            </div>

            <div className="sec-kicker">免费开源 · v{APP_VERSION}</div>
            <h2 className="dl-title">让你的 AI CLI，始终在轨。</h2>

          <div className="dl-grid">
            {(["windows", "macos"] as const).map((k) => {
              const item = DOWNLOADS[k];
              return (
                <a
                  key={k}
                  href={item.url}
                  data-ev={k === "windows" ? "dl_footer_win" : "dl_footer_mac"}
                  className={"dl-slab" + (os === k ? " is-active-os" : "")}
                  onClick={(e) => {
                    if (
                      e.metaKey ||
                      e.ctrlKey ||
                      e.shiftKey ||
                      e.altKey ||
                      e.button !== 0
                    ) {
                      return;
                    }
                    setGuideOs(k);
                    setGuideOpen(true);
                  }}
                >
                  <span className="dl-slab-ico" aria-hidden="true">
                    {k === "windows" ? <WindowsIcon /> : <AppleIcon />}
                  </span>
                  <span className="dl-slab-info">
                    <strong>
                      {item.short}
                      <small>{item.arch}</small>
                    </strong>
                    <span className="dl-slab-note">{item.note}</span>
                  </span>
                  <span className="dl-slab-cta" aria-hidden="true">
                    ↓
                  </span>
                </a>
              );
            })}
          </div>

          <div className="dl-meta-links">
            <a href={RELEASES_URL} target="_blank" rel="noreferrer" data-ev="dl_github">
              GitHub Releases ↗
            </a>
            <span>·</span>
            <button
              type="button"
              className="dl-guide-toggle"
              aria-expanded={guideOpen}
              data-ev={guideOs === "macos" ? "guide_gatekeeper" : "guide_smartscreen"}
              onClick={() => setGuideOpen((v) => !v)}
            >
              {guideOpen ? "收起首次放行说明" : "首次打开放行说明"}
            </button>
          </div>

          {guideOpen && (
            <div className="os-guide">
              <div className="os-guide-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={guideOs === "windows"}
                  className={guideOs === "windows" ? "on" : ""}
                  onClick={() => setGuideOs("windows")}
                >
                  Windows 首次放行
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={guideOs === "macos"}
                  className={guideOs === "macos" ? "on" : ""}
                  onClick={() => setGuideOs("macos")}
                >
                  macOS 首次放行
                </button>
              </div>

              {guideOs === "windows" ? (
                <div className="os-guide-body">
                  <div className="os-steps">
                    <span>1. 双击安装包</span>
                    <span>→</span>
                    <span>2. 遇蓝色保护提示点「更多信息」</span>
                    <span>→</span>
                    <span>3. 点击「仍要运行」</span>
                  </div>
                </div>
              ) : (
                <div className="os-guide-body">
                  <div className="os-steps">
                    <span>1. 打开 DMG 将 Orbit.app 拖入「应用程序」</span>
                    <span>→</span>
                    <span>2. 若提示无法打开，在终端执行下方命令</span>
                  </div>
                  <CopyCmd
                    label="移除 macOS 隔离属性"
                    cmd="xattr -dr com.apple.quarantine /Applications/Orbit.app"
                  />
                </div>
              )}
            </div>
          )}
          </div>

          <footer className="site-footer">
            <div className="footer-brand">
              <OrbitMark />
              <span>Orbit</span>
              <code>v{APP_VERSION}</code>
            </div>
            <div className="footer-links">
              <a href={REPO_URL} target="_blank" rel="noreferrer">
                GitHub 仓库
              </a>
              <a href={RELEASES_URL} target="_blank" rel="noreferrer">
                历史版本
              </a>
              <a href={ISSUES_URL} target="_blank" rel="noreferrer">
                问题反馈
              </a>
            </div>
            <p className="footer-colophon">MIT 开源许可 · by 比特海盗</p>
          </footer>
        </div>
      </section>
    </div>
  );
}
