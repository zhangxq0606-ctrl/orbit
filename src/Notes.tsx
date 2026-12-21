import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronIcon } from "./Icons";
import { type Id } from "./library";

type Note = { version: string; date: string; body: string };
type ChangeKind = "feat" | "fix" | "perf" | "breaking" | "change";
type ChangeEntry = { kind: ChangeKind; text: string };
type Summary = {
  schema: number;
  tool: Id;
  version: string;
  sourceUrl: string;
  sourcePublishedAt: string;
  tldr: string;
  changes: ChangeEntry[];
  riskNote: string;
  generatedAt: string;
};

const noteKey = (tool: Id) => "notes:" + tool;
const summaryKey = (tool: Id) => "summaries:" + tool;

export function clearNotesCache(toolIds: readonly Id[]): number {
  let removed = 0;
  for (const id of toolIds) {
    for (const key of [noteKey(id), summaryKey(id)]) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          removed += Array.isArray(parsed) ? parsed.length : 1;
          localStorage.removeItem(key);
        }
      } catch {
        try {
          localStorage.removeItem(key);
        } catch {
          /* ignore */
        }
      }
    }
  }
  return removed;
}

export function countNotesCache(toolIds: readonly Id[]): number {
  let count = 0;
  for (const id of toolIds) {
    for (const key of [noteKey(id), summaryKey(id)]) {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "[]");
        if (Array.isArray(parsed)) count += parsed.length;
      } catch {
        /* ignore */
      }
    }
  }
  return count;
}

function readNotes(tool: Id): Note[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(noteKey(tool)) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter(
          (n) =>
            typeof n?.body === "string" &&
            typeof n.date === "string" &&
            /^\d+\.\d+\.\d+$/.test(n.version),
        )
      : [];
  } catch {
    return [];
  }
}

function readSummaries(tool: Id): Summary[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(summaryKey(tool)) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter(
          (s) =>
            s?.schema === 1 &&
            s.tool === tool &&
            typeof s.tldr === "string" &&
            /^\d+\.\d+\.\d+$/.test(s.version) &&
            Array.isArray(s.changes),
        )
      : [];
  } catch {
    return [];
  }
}

function formatDate(raw?: string): string {
  if (!raw) return "";
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : "";
}

function kindBucket(kind: ChangeKind): 0 | 1 | 2 {
  if (kind === "breaking") return 0;
  if (kind === "fix" || kind === "change") return 2;
  return 1;
}

function normalizeTrackEntries(summary: Summary): ChangeEntry[] {
  const list = [...summary.changes];
  const hasBreaking = list.some((c) => c.kind === "breaking");
  const risk = summary.riskNote?.trim();
  if (risk && !hasBreaking) {
    list.unshift({
      kind: "breaking",
      text: risk.startsWith("**") ? risk : `**升级注意** ${risk}`,
    });
  }
  return list
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const diff = kindBucket(a.item.kind) - kindBucket(b.item.kind);
      return diff !== 0 ? diff : a.index - b.index;
    })
    .map((entry) => entry.item);
}

function inline(s: string) {
  return s
    .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https:\/\/[^)\n]+\))/g)
    .map((v, i) => {
      if (i % 2 === 0) return v;
      if (v.startsWith("**")) return <strong key={i}>{v.slice(2, -2)}</strong>;
      if (v.startsWith("`")) return <kbd key={i}>{v.slice(1, -1)}</kbd>;
      const split = v.indexOf("]("),
        url = v.slice(split + 2, -1);
      return (
        <span key={i} className="ref" title={url}>
          {v.slice(1, split)}
        </span>
      );
    });
}

function Markdown({ body }: { body: string }) {
  const lines = body.split(/\r?\n/),
    parts: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("```")) {
      const block = [];
      while (++i < lines.length && !lines[i].startsWith("```"))
        block.push(lines[i]);
      parts.push(<pre key={i}>{block.join("\n")}</pre>);
    } else if (/^#{1,6} /.test(line))
      parts.push(<h4 key={i}>{inline(line.replace(/^#+ /, ""))}</h4>);
    else if (/^[-*+] /.test(line)) {
      const items = [];
      do {
        items.push(<li key={i}>{inline(lines[i].trim().slice(2))}</li>);
      } while (
        i + 1 < lines.length &&
        /^[-*+] /.test(lines[i + 1].trim()) &&
        ++i
      );
      parts.push(<ul key={i}>{items}</ul>);
    } else if (line.startsWith("> "))
      parts.push(<blockquote key={i}>{inline(line.slice(2))}</blockquote>);
    else if (line) parts.push(<p key={i}>{inline(line)}</p>);
  }
  return <div className="markdown">{parts}</div>;
}

export function OrbitalTrack({
  lead,
  entries,
  footer,
  showLegend = true,
}: {
  lead: string;
  entries: ChangeEntry[];
  footer?: React.ReactNode;
  showLegend?: boolean;
}) {
  const [hotIdx, setHotIdx] = useState<number | null>(null);
  const [beamHeight, setBeamHeight] = useState(0);

  const hasBreak = entries.some((e) => e.kind === "breaking");
  const hasFeat = entries.some((e) => e.kind === "feat" || e.kind === "perf");
  const hasFix = entries.some((e) => e.kind === "fix" || e.kind === "change");

  return (
    <div
      className={"orbital-track" + (hotIdx !== null ? " is-hovering" : "")}
      onMouseLeave={() => {
        setHotIdx(null);
        setBeamHeight(0);
      }}
    >
      <div className="track-rail" aria-hidden="true" />
      <div
        className="track-beam"
        style={{ height: `${beamHeight}px` }}
        aria-hidden="true"
      />

      <div className="lead-node">
        <p className="lead-copy tldr-text">{inline(lead)}</p>
      </div>

      {entries.length > 0 && (
        <div className="orbital-entries">
          {entries.map((item, idx) => {
            const prev = entries[idx - 1];
            const bucket = kindBucket(item.kind);
            const prevBucket = prev ? kindBucket(prev.kind) : bucket;
            const gap = Boolean(prev && prevBucket !== 2 && bucket === 2);
            const kindCls =
              bucket === 0 ? "k-break" : bucket === 2 ? "k-fix" : "k-feat";

            return (
              <div
                key={idx}
                className={
                  "orbital-row " +
                  kindCls +
                  (gap ? " sec-gap" : "") +
                  (hotIdx === idx ? " is-hot" : "")
                }
                onMouseEnter={(e) => {
                  setHotIdx(idx);
                  const top = e.currentTarget.offsetTop + 14;
                  setBeamHeight(Math.max(0, top - 11));
                }}
              >
                <span className="orbital-glyph" aria-hidden="true" />
                <p className="orbital-copy">{inline(item.text)}</p>
              </div>
            );
          })}
        </div>
      )}

      {(footer || showLegend) && (
        <div className={"track-foot" + (footer ? "" : " no-left")}>
          <div className="track-foot-left">{footer}</div>
          {showLegend && entries.length > 0 && (
            <span className="track-legend" aria-hidden="true">
              {hasBreak && (
                <span>
                  <i className="lg-d" />
                  注意
                </span>
              )}
              {hasFeat && (
                <span>
                  <i className="lg-f" />
                  新增
                </span>
              )}
              {hasFix && (
                <span>
                  <i className="lg-x" />
                  修复
                </span>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function Notes({
  tool,
  version,
  current,
  proxy,
  fresh,
  cacheGen = 0,
}: {
  tool: Id;
  version: string;
  current?: string;
  proxy: string;
  fresh: boolean;
  cacheGen?: number;
}) {
  const [notes, setNotes] = useState(() => readNotes(tool));
  const [summaries, setSummaries] = useState(() => readSummaries(tool));
  const [selected, setSelected] = useState(version);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [latestSummary, setLatestSummary] = useState<Summary | null>(null);
  const [latestNote, setLatestNote] = useState<Note | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const tried = useRef<Set<string>>(new Set());
  const inflight = useRef<Map<string, Promise<Summary | null>>>(new Map());
  const lastGen = useRef(cacheGen);

  const active = current === selected ? current : version;
  const note = notes.find((n) => n.version === active);
  const summary = summaries.find((s) => s.version === active);

  useEffect(() => {
    if (cacheGen === lastGen.current) return;
    lastGen.current = cacheGen;
    setNotes(readNotes(tool));
    setSummaries(readSummaries(tool));
    setLatestSummary(null);
    setLatestNote(null);
    setShowLatest(false);
    tried.current.clear();
    inflight.current.clear();
    setError("");
  }, [cacheGen, tool]);

  async function fetchSummary(v: string): Promise<Summary | null> {
    const cached = summaries.find((s) => s.version === v);
    if (cached) return cached;
    const existing = inflight.current.get(v);
    if (existing) return existing;
    tried.current.add(v);
    const req = (async () => {
      try {
        const found = await invoke<Summary | null>("summary", {
          tool,
          version: v,
          proxy,
        });
        if (found) {
          setSummaries((prev) => {
            const next = [
              found,
              ...prev.filter(
                (s) =>
                  s.version !== v &&
                  (s.version === current || s.version === version),
              ),
            ];
            try {
              localStorage.setItem(summaryKey(tool), JSON.stringify(next));
            } catch {
              /* 仅本次保留 */
            }
            return next;
          });
        }
        return found;
      } catch {
        return null;
      } finally {
        inflight.current.delete(v);
      }
    })();
    inflight.current.set(v, req);
    return req;
  }

  /* 静默预热默认版本中文摘要，避免展开时先闪英文再硬切中文 */
  useEffect(() => {
    if (summaries.some((s) => s.version === version)) return;
    if (tried.current.has(version)) return;
    void fetchSummary(version);
  }, [tool, version, proxy, cacheGen]);

  async function probeAgyLatest() {
    if (tool !== "agy") return;
    const foundSum = await invoke<Summary | null>("summary_latest", {
      tool,
      proxy,
    }).catch(() => null);
    if (foundSum) {
      setLatestSummary(foundSum);
      return;
    }
    const foundNote = await invoke<Note | null>("notes_latest", {
      tool,
      proxy,
    }).catch(() => null);
    if (foundNote) {
      setLatestNote(foundNote);
    }
  }

  async function loadNote(v: string) {
    if (notes.some((n) => n.version === v)) return;
    setBusy(true);
    setError("");
    try {
      const record = await invoke<Note>("notes", { tool, version: v, proxy });
      setNotes((prev) => {
        const result = [
          record,
          ...prev.filter(
            (n) =>
              n.version !== v &&
              (n.version === current || n.version === version),
          ),
        ];
        try {
          localStorage.setItem(noteKey(tool), JSON.stringify(result));
        } catch {
          setError("仅本次保留，无法写入缓存");
        }
        return result;
      });
    } catch (e) {
      const msg = String(e);
      if (tool === "agy" && msg.includes("尚未收录")) {
        await probeAgyLatest();
        setError("");
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  async function load(v: string) {
    if (busy || probing) return;
    setSelected(v);
    setError("");
    setShowLatest(false);
    if (summaries.some((s) => s.version === v)) return;
    const cachedNote = notes.find((n) => n.version === v);
    if (!tried.current.has(v) || inflight.current.has(v)) {
      setProbing(true);
      const found = await fetchSummary(v);
      setProbing(false);
      if (found) return;
    }
    if (!cachedNote) await loadNote(v);
  }

  const latestFallbackVer = latestSummary?.version || latestNote?.version;
  const pubDate = formatDate(summary?.sourcePublishedAt || note?.date);
  const closedHint =
    (summary ? "中文摘要 · " : "") + "v" + active;

  const extButton = (
    <button
      type="button"
      className="ext-link"
      onClick={() =>
        invoke("release_page", { tool, version: active }).catch((e) =>
          setError(String(e)),
        )
      }
    >
      {tool === "agy" ? "打开 Google 官方日志" : "官方发布页"} ↗
    </button>
  );

  return (
    <details
      className="fold-sec"
      onToggle={(e) => {
        if (!e.currentTarget.open) return;
        if (
          !summary &&
          (!note || !tried.current.has(active) || inflight.current.has(active))
        ) {
          void load(active);
        }
      }}
    >
      <summary>
        <span>更新说明</span>
        <span className="fold-meta">
          <span className="fold-closed-hint">{closedHint}</span>
          {pubDate && <span className="fold-open-date">{pubDate}</span>}
          <ChevronIcon />
        </span>
      </summary>
      <div className="fold-body">
        {current && current !== version && (
          <div className="ver-switch-inline">
            <button
              type="button"
              disabled={busy || probing}
              className={active === version ? "on" : ""}
              aria-pressed={active === version}
              onClick={() => load(version)}
            >
              {fresh ? "最新版" : "上次查到"} v{version}
            </button>
            <span className="slash">/</span>
            <button
              type="button"
              disabled={busy || probing}
              className={active === current ? "on" : ""}
              aria-pressed={active === current}
              onClick={() => load(current)}
            >
              当前版 v{current}
            </button>
          </div>
        )}
        {(busy || probing) && (
          <p className="notes-loading">正在读取更新说明…</p>
        )}
        {error && (
          <p className="status-line err">
            {error}{" "}
            {!note && (
              <button
                type="button"
                className="inline-link"
                onClick={() => loadNote(active)}
              >
                重试
              </button>
            )}
          </p>
        )}
        {!probing && summary && (
          <OrbitalTrack
            lead={summary.tldr}
            entries={normalizeTrackEntries(summary)}
            footer={extButton}
          />
        )}
        {!probing && !summary && note && (
          <>
            <Markdown body={note.body} />
            <div className="notes-foot">{extButton}</div>
          </>
        )}
        {!probing && !busy && !summary && !note && latestFallbackVer && (
          <div className="lag-box">
            <div className="lag-notice">
              <span>
                Google 官方日志暂更新至 v{latestFallbackVer}，当前版 v{active}{" "}
                尚未收录。
              </span>
              <button
                type="button"
                className="inline-link"
                onClick={() => setShowLatest((v) => !v)}
              >
                {showLatest
                  ? `收起 v${latestFallbackVer}`
                  : `查看 v${latestFallbackVer} ${latestSummary ? "中文摘要" : "官方日志"}`}
              </button>
            </div>
            {showLatest && latestSummary && (
              <div className="lag-body">
                <div className="lag-ver-tag">
                  已收录最近版 · v{latestSummary.version}
                  {formatDate(latestSummary.sourcePublishedAt)
                    ? ` · ${formatDate(latestSummary.sourcePublishedAt)}`
                    : ""}
                </div>
                <OrbitalTrack
                  lead={latestSummary.tldr}
                  entries={normalizeTrackEntries(latestSummary)}
                  footer={extButton}
                />
              </div>
            )}
            {showLatest && !latestSummary && latestNote && (
              <div className="lag-body">
                <div className="lag-ver-tag">
                  已收录最近版 · v{latestNote.version}
                  {formatDate(latestNote.date)
                    ? ` · ${formatDate(latestNote.date)}`
                    : ""}
                </div>
                <Markdown body={latestNote.body} />
                <div className="notes-foot">{extButton}</div>
              </div>
            )}
            {!showLatest && <div className="notes-foot">{extButton}</div>}
          </div>
        )}
        {!probing && !summary && !note && !latestFallbackVer && (
          <div className="notes-foot">{extButton}</div>
        )}
      </div>
    </details>
  );
}
