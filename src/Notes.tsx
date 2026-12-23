import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronIcon } from "./Icons";
import { type Id } from "./library";

import { isFresh, noteKey, requestScope, retryDelay, summaryKey } from "./notesCache";

type Note = { version: string; date: string; body: string };
type ChangeKind = "feat" | "fix" | "perf" | "breaking" | "change";
type ChangeEntry = { kind: ChangeKind; text: string };
type Summary = {
  checkedAt?: number;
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

function measureLeadWidth(raw: string): number {
  let width = 0;
  for (const ch of raw) {
    width += ch.charCodeAt(0) > 127 ? 1 : 0.56;
  }
  return width;
}

function splitLead(text: string): { head: string; body: string } | null {
  const m = text.match(/^\*\*([^*\n]+)\*\*\s+([\s\S]+)$/);
  if (!m) return null;
  const head = m[1].trim();
  const body = m[2].trim();
  if (!head || !body || measureLeadWidth(head) > 7.5) return null;
  return { head, body };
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
  const parts = entries.map((e) => splitLead(e.text));
  const useColumns = entries.length > 0 && parts.every((p) => p !== null);

  return (
    <div
      className={
        "orbital-track" +
        (useColumns ? " is-columns" : "") +
        (hotIdx !== null ? " is-hovering" : "")
      }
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
            const split = useColumns ? parts[idx] : null;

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
                {split ? (
                  <p className="orbital-copy is-split">
                    <strong className="orbital-lead">{split.head}</strong>
                    <span className="orbital-body">{inline(split.body)}</span>
                  </p>
                ) : (
                  <p className="orbital-copy">{inline(item.text)}</p>
                )}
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

// Keep summary dedup and failure cooldown across Page unmounts when switching tools rapidly.
const sharedRetryAt = new Map<string, number>();
const sharedInflight = new Map<string, Promise<Summary | null>>();

export function Notes({
  tool,
  version,
  current,
  proxy,
  fresh,
  cacheGen = 0,
  initialOpen = false,
  onToggleOpen,
}: {
  tool: Id;
  version: string;
  current?: string;
  proxy: string;
  fresh: boolean;
  cacheGen?: number;
  initialOpen?: boolean;
  onToggleOpen?: (open: boolean) => void;
}) {
  const [notes, setNotes] = useState(() => readNotes(tool));
  const [summaries, setSummaries] = useState(() => readSummaries(tool));
  const [selected, setSelected] = useState(version);
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const scope = useRef(requestScope());
  const summaryRows = useRef(summaries);
  const noteRows = useRef(notes);

  const active = current === selected ? current : version;
  const note = notes.find((n) => n.version === active);
  const summary = summaries.find((s) => s.version === active);

  useLayoutEffect(() => {
    const lifetime = requestScope();
    scope.current = lifetime;
    return lifetime.close;
  }, []);

  useEffect(() => {
    if (cacheGen > 0) {
      for (const key of sharedRetryAt.keys()) {
        if (key.startsWith(`${tool}:`)) sharedRetryAt.delete(key);
      }
    }
  }, [cacheGen, tool]);

  async function fetchSummary(v: string): Promise<Summary | null> {
    const cached = summaryRows.current.find((s) => s.version === v);
    if (cached && isFresh(cached.checkedAt)) return cached;
    const reqKey = `${tool}:${v}:${proxy}`;
    const existing = sharedInflight.get(reqKey);
    if (existing) {
      const found = await existing;
      if (found && scope.current.valid()) {
        const next = [
          found,
          ...summaryRows.current.filter(
            (s) => s.version !== v && (s.version === current || s.version === version),
          ),
        ];
        summaryRows.current = next;
        setSummaries(next);
      }
      return found;
    }
    if ((sharedRetryAt.get(reqKey) ?? 0) > Date.now()) return cached ?? null;
    const owner = scope.current;
    const req = (async () => {
      try {
        const found = await invoke<Summary | null>("summary", { tool, version: v, proxy });
        if (found && found.version === v && found.tool === tool) {
          const updated = { ...found, checkedAt: Date.now() };
          if (owner.valid()) {
            const next = [
              updated,
              ...summaryRows.current.filter(
                (s) => s.version !== v && (s.version === current || s.version === version),
              ),
            ];
            summaryRows.current = next;
            setSummaries(next);
            if (!owner.save(summaryKey(tool), next)) setError("仅本次保留，无法写入缓存");
          }
          return updated;
        }
      } catch {
        // Offline: retain the last good summary or fall back to official notes.
      }
      sharedRetryAt.set(reqKey, Date.now() + retryDelay);
      return cached ?? null;
    })();
    sharedInflight.set(reqKey, req);
    try {
      return await req;
    } finally {
      if (sharedInflight.get(reqKey) === req) sharedInflight.delete(reqKey);
    }
  }

  useEffect(() => {
    if (!cacheGen) void fetchSummary(version);
  }, [tool, version, proxy, cacheGen, fresh]);

  async function loadNote(v: string) {
    if (noteRows.current.some((n) => n.version === v)) return;
    const owner = scope.current;
    setBusy(true);
    setError("");
    try {
      const record = await invoke<Note>("notes", { tool, version: v, proxy });
      if (!owner.valid()) return;
      const result = [
        record,
        ...noteRows.current.filter((n) =>
          n.version !== v && (n.version === current || n.version === version)),
      ];
      noteRows.current = result;
      setNotes(result);
      if (!owner.save(noteKey(tool), result)) setError("仅本次保留，无法写入缓存");
    } catch (e) {
      if (!owner.valid()) return;
      setError(String(e));
    } finally {
      if (owner.valid()) setBusy(false);
    }
  }

  async function load(v: string) {
    if (busy || probing) return;
    const owner = scope.current;
    setSelected(v);
    setError("");
    if (summaryRows.current.some((s) => s.version === v) ||
        noteRows.current.some((n) => n.version === v)) {
      void fetchSummary(v);
      return;
    }
    setProbing(true);
    const found = await fetchSummary(v);
    if (!owner.valid()) return;
    setProbing(false);
    if (!found) await loadNote(v);
  }

  async function retry(v: string) {
    sharedRetryAt.delete(`${tool}:${v}:${proxy}`);
    await load(v);
  }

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
      官方发布页 ↗
    </button>
  );

  useEffect(() => {
    if (initialOpen) void load(active);
  }, []);

  return (
    <details
      className="fold-sec"
      open={isOpen}
      onToggle={(e) => {
        const nextOpen = e.currentTarget.open;
        if (nextOpen === isOpen) return;
        setIsOpen(nextOpen);
        onToggleOpen?.(nextOpen);
        if (nextOpen) void load(active);
      }}
    >
      <summary>
        <span>更新说明</span>
        <span className="fold-meta">
          <span className="fold-closed-hint">{closedHint}</span>
          {current && current !== version ? (
            <span
              className="ver-switch-inline in-summary"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <button
                type="button"
                disabled={busy || probing}
                className={active === version ? "on" : ""}
                aria-pressed={active === version}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void load(version);
                }}
              >
                {fresh ? "最新版" : "上次查到"} v{version}
              </button>
              <span className="slash">/</span>
              <button
                type="button"
                disabled={busy || probing}
                className={active === current ? "on" : ""}
                aria-pressed={active === current}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void load(current);
                }}
              >
                当前版 v{current}
              </button>
            </span>
          ) : (
            pubDate && <span className="fold-open-date">{pubDate}</span>
          )}
          <ChevronIcon />
        </span>
      </summary>
      <div className="fold-body">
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
                onClick={() => void retry(active)}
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
        {!probing && !busy && !summary && !note && (
          <div className="notes-foot">{extButton}</div>
        )}
      </div>
    </details>
  );
}
