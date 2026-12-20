import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type Id } from "./library";

type Note = { version: string; date: string; body: string };
const key = (tool: Id) => "notes:" + tool;
function read(tool: Id): Note[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key(tool)) || "[]");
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
  const [list, setList] = useState(() => read(tool));
  const [selected, setSelected] = useState(version);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [raw, setRaw] = useState(false);
  const active = current === selected ? current : version;
  const note = list.find((n) => n.version === active);
  const external = tool === "agy";
  async function load(v: string) {
    if (busy) return;
    setSelected(v);
    setError("");
    setRaw(false);
    if (external || list.some((n) => n.version === v)) return;
    setBusy(true);
    try {
      const record = await invoke<Note>("notes", { tool, version: v, proxy });
      const result = [
        record,
        ...list.filter(
          (n) =>
            n.version !== v && (n.version === current || n.version === version),
        ),
      ];
      setList(result);
      try {
        localStorage.setItem(key(tool), JSON.stringify(result));
      } catch {
        setError("仅本次保留，无法写入缓存");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !note) void load(active);
      }}
    >
      <summary>
        更新说明{" "}
        <small>
          {external
            ? "官方日志"
            : (note?.date.slice(0, 10) || "官方原文") + " · v" + active}
        </small>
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
        {note && (
          <button onClick={() => setRaw(!raw)}>
            {raw ? "排版阅读" : "官方原文"}
          </button>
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
      {busy && <p>读取官方发布说明…</p>}
      {error && (
        <p className="error">
          {error}{" "}
          {!note && !external && (
            <button onClick={() => load(active)}>重试</button>
          )}
        </p>
      )}
      {note && (raw ? <pre>{note.body}</pre> : <Markdown body={note.body} />)}
    </details>
  );
}
