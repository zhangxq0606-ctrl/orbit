import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type Id } from "./library";

type Note = { version: string; date: string; body: string };
type ChangeKind = "feat" | "fix" | "perf" | "breaking" | "change";
type Summary = {
  schema: number;
  tool: Id;
  version: string;
  sourceUrl: string;
  sourcePublishedAt: string;
  tldr: string;
  changes: Array<{ kind: ChangeKind; text: string }>;
  riskNote: string;
  generatedAt: string;
};
type ViewMode = "summary" | "markdown";

const kindLabel: Record<ChangeKind, string> = {
  feat: "新增",
  fix: "修复",
  perf: "性能",
  breaking: "变更",
  change: "调整",
};
const noteKey = (tool: Id) => "notes:" + tool;
const summaryKey = (tool: Id) => "summaries:" + tool;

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

export function Notes({
  tool,
  version,
  current,
  proxy,
  fresh,
}: {
  tool: Id;
  version: string;
  current?: string;
  proxy: string;
  fresh: boolean;
}) {
  const [notes, setNotes] = useState(() => readNotes(tool));
  const [summaries, setSummaries] = useState(() => readSummaries(tool));
  const [selected, setSelected] = useState(version);
  const [mode, setMode] = useState<ViewMode>("summary");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const active = current === selected ? current : version;
  const note = notes.find((n) => n.version === active);
  const summary = summaries.find((s) => s.version === active);
  const external = tool === "agy";
  const view: ViewMode = mode === "summary" && summary ? "summary" : "markdown";

  async function loadNote(v: string) {
    if (external || notes.some((n) => n.version === v)) return;
    setBusy(true);
    setError("");
    try {
      const record = await invoke<Note>("notes", { tool, version: v, proxy });
      const result = [
        record,
        ...notes.filter(
          (n) =>
            n.version !== v && (n.version === current || n.version === version),
        ),
      ];
      setNotes(result);
      try {
        localStorage.setItem(noteKey(tool), JSON.stringify(result));
      } catch {
        setError("仅本次保留，无法写入缓存");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function load(v: string) {
    if (busy) return;
    setSelected(v);
    setError("");
    if (external) return;
    const cachedSummary = summaries.find((s) => s.version === v);
    if (cachedSummary) {
      setMode("summary");
      return;
    }
    const cachedNote = notes.find((n) => n.version === v);
    setBusy(true);
    let found: Summary | null = null;
    try {
      found = await invoke<Summary | null>("summary", {
        tool,
        version: v,
        proxy,
      });
    } catch {
      found = null;
    }
    if (found) {
      const result = [
        found,
        ...summaries.filter(
          (s) =>
            s.version !== v && (s.version === current || s.version === version),
        ),
      ];
      setSummaries(result);
      try {
        localStorage.setItem(summaryKey(tool), JSON.stringify(result));
      } catch {
        /* 仅本次保留 */
      }
      setMode("summary");
      setBusy(false);
      return;
    }
    setBusy(false);
    setMode("markdown");
    if (!cachedNote) await loadNote(v);
  }

  function switchView(next: ViewMode) {
    setMode(next);
    setError("");
    if (next !== "summary" && !note) void loadNote(active);
  }

  const label = external
    ? "官方日志"
    : (summary ? "中文摘要" : note?.date.slice(0, 10) || "官方日志") +
      " · v" +
      active;

  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !summary && !note) void load(active);
      }}
    >
      <summary>
        更新说明 <small>{label}</small>
      </summary>
      {!external && current && current !== version && (
        <div className="reading">
          <button
            disabled={busy}
            aria-pressed={active === version}
            onClick={() => load(version)}
          >
            {fresh ? "最新版" : "上次查到"} v{version}
          </button>
          <button
            disabled={busy}
            aria-pressed={active === current}
            onClick={() => load(current)}
          >
            当前版 v{current}
          </button>
        </div>
      )}
      <div className="releaseMeta">
        {summary && (
          <div className="viewTabs">
            <button
              aria-pressed={view === "summary"}
              onClick={() => switchView("summary")}
            >
              中文摘要
            </button>
            <button
              disabled={busy}
              aria-pressed={view === "markdown"}
              onClick={() => switchView("markdown")}
            >
              官方日志
            </button>
          </div>
        )}
        <button
          onClick={() =>
            invoke("release_page", { tool, version: active }).catch((e) =>
              setError(String(e)),
            )
          }
        >
          {external ? "查看 Google 官方日志" : "官方发布页"} ↗
        </button>
      </div>
      {busy && <p>读取发布说明…</p>}
      {error && (
        <p className="error">
          {error}{" "}
          {!note && !external && (
            <button onClick={() => loadNote(active)}>重试</button>
          )}
        </p>
      )}
      {view === "summary" && summary && (
        <div className="summaryCard">
          <p className="tldr">{summary.tldr}</p>
          {summary.changes.length > 0 && (
            <ul className="changeList">
              {summary.changes.map((item, idx) => (
                <li key={idx}>
                  <span className={"changeTag " + item.kind}>
                    {kindLabel[item.kind]}
                  </span>
                  <span>{item.text}</span>
                </li>
              ))}
            </ul>
          )}
          {summary.riskNote && <p className="riskNote">{summary.riskNote}</p>}
        </div>
      )}
      {view === "markdown" && note && <Markdown body={note.body} />}
    </details>
  );
}
