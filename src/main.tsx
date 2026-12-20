import { Notes } from "./Notes";
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import {
  createLibrary,
  catalog,
  ids,
  available,
  batchable,
  caution,
  status,
  type Id,
  type Item,
} from "./library";
import "./style.css";

const library = createLibrary();
function Logo({ id }: { id: Id }) {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      {id === "opencode" ? (
        <>
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M1 1H31V31H1ZM8 8V24H24V8Z"
          />
          <path fill="#a49fa0" d="M8 14H19V24H8Z" />
        </>
      ) : id === "claude" ? (
        <g stroke="#cd653d" strokeWidth="3.3">
          {Array.from({ length: 12 }, (_, i) => (
            <path
              key={i}
              transform={"rotate(" + i * 30 + " 16 16)"}
              d={"M16 17L14 " + (i % 3 === 0 ? 1 : 3)}
            />
          ))}
        </g>
      ) : id === "agy" ? (
        <>
          <defs>
            <linearGradient id="spectrum" x2="0" y2="1">
              <stop stopColor="#fa6351" />
              <stop offset=".28" stopColor="#f3bf26" />
              <stop offset=".55" stopColor="#36b481" />
              <stop offset=".91" stopColor="#3476ed" />
            </linearGradient>
          </defs>
          <path
            d="M2 27Q6 22 11 10Q16 -2 21 10Q26 22 30 27Q25 28 21 20Q16 12 11 20Q7 28 2 27"
            fill="url(#spectrum)"
          />
        </>
      ) : id === "kimi" ? (
        <>
          <path d="M5 4H11V14L20 4H27L17 15L28 28H20L11 17V28H5Z" />
          <circle cx="27" cy="6" r="4" fill="#3480ff" />
        </>
      ) : (
        <g
          stroke="currentColor"
          fill="none"
          strokeWidth="2.4"
          strokeLinejoin="round"
        >
          {[0, 60, 120, 180, 240, 300].map((i) => (
            <path
              transform={"rotate(" + i + " 16 16)"}
              key={i}
              d="M11 19V10Q11 1 19 2Q24 3 25 8L16 13"
            />
          ))}
        </g>
      )}
    </svg>
  );
}
function Network({
  id,
  close,
  busy,
}: {
  id: Id;
  close: () => void;
  busy: boolean;
}) {
  const current = library.proxy();
  const [mode, setMode] = useState(
    current.startsWith("http") ? "manual" : current,
  );
  const [port, setPort] = useState(() =>
    current.startsWith("http://127.0.0.1:") ? current.split(":")[2] : "",
  );
  const [result, setResult] = useState(""),
    [testing, setTesting] = useState(false);
  const value = mode === "manual" ? "http://127.0.0.1:" + port : mode;
  const invalid =
    mode === "manual" &&
    (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535);
  return (
    <dialog
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={close}
    >
      <h2>网络连接</h2>
      <select
        aria-label="连接方式"
        value={mode}
        disabled={testing}
        onChange={(e) => {
          setMode(e.target.value);
          setResult("");
        }}
      >
        <option value="auto">自动检测</option>
        <option value="direct">直连</option>
        <option value="manual">本地 HTTP 代理</option>
      </select>
      {mode === "manual" && (
        <input
          aria-label="本机端口"
          value={port}
          disabled={testing}
          placeholder="HTTP 或混合端口"
          onChange={(e) => {
            setPort(e.target.value);
            setResult("");
          }}
        />
      )}
      <p>
        仅作用于本工具的请求和新启动的更新进程。外部工具仍可能使用自己的网络配置。
      </p>
      <button
        disabled={invalid || testing}
        onClick={async () => {
          setTesting(true);
          try {
            setResult(
              await invoke<string>("diagnose", { tool: id, proxy: value }),
            );
          } catch (e) {
            setResult(String(e));
          } finally {
            setTesting(false);
          }
        }}
      >
        {testing ? "连接中…" : "测试 " + catalog[id][0] + " 版本源"}
      </button>
      <p role="status">{result}</p>
      <div className="controls">
        <button onClick={close}>关闭</button>
        <button
          className="primary"
          disabled={invalid || busy || testing}
          onClick={() => {
            library.setProxy(value);
            close();
          }}
        >
          {busy ? "请等待任务结束" : "应用并重新检查"}
        </button>
      </div>
    </dialog>
  );
}
function Page({
  row: r,
  network,
  active,
  paused,
}: {
  row: Item;
  network: () => void;
  active: boolean;
  paused: boolean;
}) {
  const { id, local, remote, phase, fresh, started } = r,
    a = local?.version,
    b = remote?.version;
  const [confirm, setConfirm] = useState(""),
    [seconds, tick] = useState(0),
    [linkError, setLinkError] = useState("");
  useEffect(() => {
    if (!started) return;
    const update = () => tick(Math.floor((Date.now() - started) / 1000));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [started]);
  const skipped = available(r) && r.skip === b;
  const warning = caution(r);
  const token = a + "-" + b + "-" + remote?.checked;
  function action() {
    if (warning && confirm !== token) {
      setConfirm(token);
      return;
    }
    setConfirm("");
    void library.enqueue([id], true);
  }
  function link() {
    invoke("official_page", { tool: id }).catch((e) => setLinkError(String(e)));
  }
  return (
    <article hidden={!active}>
      <div className="intro">
        <Logo id={id} />
        <h1>{catalog[id][0]}</h1>
      </div>
      {linkError && <p className="error">{linkError}</p>}
      <section>
        <div className="versions">
          <div>
            <label>
              {!a && r.issue?.startsWith("未检测") ? "可用版本" : "当前版本"}
            </label>
            <code>
              {a || (r.issue?.startsWith("未检测") && fresh ? b : "—")}
            </code>
          </div>
          {!(fresh && (a === b || (!a && r.issue?.startsWith("未检测")))) && (
            <>
              <span>→</span>
              <div>
                <label>
                  {fresh ? "最新版本" : b ? "上次查到" : "最新版本"}
                </label>
                <code>{b || "—"}</code>
              </div>
            </>
          )}
        </div>
        {!a && r.issue?.startsWith("未检测") && (
          <p>
            {
              {
                codex: "OpenAI 的终端编程助手",
                claude: "Anthropic 的终端编程助手",
                agy: "Google 的命令行智能体",
                opencode: "支持多模型的开源编程工具",
                kimi: "月之暗面的终端编程助手",
              }[id]
            }{" "}
            · <button onClick={link}>查看安装指引 ↗</button>
          </p>
        )}
        <div className="action" aria-live="polite">
          {available(r) && !skipped ? (
            <button className="primary" disabled={paused} onClick={action}>
              {confirm === token ? "确认更新" : "更新至 " + b}
            </button>
          ) : (
            <b>
              {phase && <em />}
              {status(r)}
              {started ? " · " + seconds + " 秒" : ""}
            </b>
          )}
          {phase === "queued" && (
            <button onClick={() => library.cancel(id)}>移出队列</button>
          )}
          {available(r) &&
            (confirm === token ? (
              <button onClick={() => setConfirm("")}>取消</button>
            ) : (
              <button onClick={() => library.skip(id)}>
                {skipped ? "恢复提醒" : "跳过此版本"}
              </button>
            ))}
          {(r.failure || r.network) && !phase && (
            <>
              {r.failure && a && b && a !== b && !warning && (
                <button className="primary" onClick={() => library.retry(id)}>
                  重试更新
                </button>
              )}
              <button onClick={() => library.check([id])}>重新检查</button>
              <button onClick={network}>检查网络</button>
            </>
          )}
        </div>
        {confirm === token && available(r) && (
          <p className="error">{warning}</p>
        )}
        {started && (
          <p>
            更新期间请保持窗口开启。最近一次阶段反馈在{" "}
            {Math.max(
              0,
              seconds - Math.floor(((r.feedback || started) - started) / 1000),
            )}{" "}
            秒前。{seconds > 25 && <button onClick={network}>检查网络</button>}
          </p>
        )}
        {r.interrupted && !started && <p>{r.interrupted}</p>}
        {r.done && <p>已完成更新，版本复核通过</p>}
        {r.local?.conflict && !phase && (
          <p className="error">
            发现其他安装入口，已暂停自动更新。请保留单一入口后重新检查。
          </p>
        )}
        {[r.failure, r.issue, r.network].filter(Boolean).map((m) => (
          <p className="error" key={m}>
            {m}
          </p>
        ))}
      </section>
      {(b || a) && (
        <Notes
          key={(b || a) + library.proxy()}
          fresh={fresh}
          tool={id}
          version={(b || a)!}
          current={a}
          proxy={library.proxy()}
        />
      )}
      {(local || !!r.history?.length) && (
        <details>
          <summary>
            {local ? "安装位置" : "本机记录"}{" "}
            <small>{local && catalog[id][1]}</small>
          </summary>
          {local && <pre>{local.path}</pre>}
          {local?.conflict && (
            <>
              <small>冲突入口</small>
              <pre>{local.conflict}</pre>
            </>
          )}
          {!!r.history?.length && (
            <details>
              <summary>
                更新历史 <small>最近 {r.history.length} 次</small>
              </summary>
              {r.history.map((h) => (
                <p key={h.time}>
                  {new Date(h.time).toLocaleString()} · {h.from} → {h.target} ·{" "}
                  {h.result}
                </p>
              ))}
            </details>
          )}
        </details>
      )}
      {!!r.log?.length && (
        <details>
          <summary>执行记录</summary>
          <pre>{r.log.join("\n")}</pre>
        </details>
      )}
      {remote && !fresh && !phase && (
        <p className="stamp">
          上次成功查询 {new Date(remote.checked * 1000).toLocaleString("zh-CN")}
        </p>
      )}
    </article>
  );
}
function App() {
  const [theme, setTheme] = useState(localStorage.getItem("theme") || "auto");
  useEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === "auto" ? (dark.matches ? "dark" : "light") : theme;
    };
    apply();
    dark.addEventListener("change", apply);
    localStorage.setItem("theme", theme);
    return () => dark.removeEventListener("change", apply);
  }, [theme]);
  const rows = useSyncExternalStore(library.subscribe, library.snapshot);
  const [order, reorder] = useState<Id[]>(() => {
    const saved = localStorage.getItem("order")?.split(",") as Id[] | undefined;
    return saved?.length === ids.length && ids.every((id) => saved.includes(id))
      ? saved
      : ids;
  });
  const [message, notify] = useState("");
  const manual = React.useRef(false);
  const [active, setActive] = useState<Id>(
      () =>
        ids.find((id) => id === localStorage.getItem("current")) || order[0],
    ),
    [network, setNetwork] = useState(false);
  function select(id: Id) {
    manual.current = true;
    setActive(id);
    localStorage.setItem("current", id);
  }
  const pending = ids.filter((id) => rows[id].phase === "checking");
  const paused = ids.filter((id) => rows[id].paused);
  const hot = order.filter(
    (id) => available(rows[id]) && rows[id].skip !== rows[id].remote?.version,
  );
  const uncertain = ids.filter(
    (id) =>
      rows[id].issue ||
      rows[id].network ||
      rows[id].failure ||
      rows[id].local?.conflict,
  );
  const headline = pending.length
    ? "正在检查 · " + pending.length
    : hot.length
      ? hot.length +
        " 款可更新" +
        (uncertain.length ? " · " + uncertain.length + " 款待核对" : "")
      : uncertain.length
        ? uncertain.length + " 款待核对"
        : ids.some((id) => available(rows[id]))
          ? "已跳过可用更新"
          : "全部已是最新";
  useEffect(() => {
    if (!pending.length && !manual.current) {
      if (hot.length) setActive(hot[0]);
      manual.current = true;
    }
  }, [pending.length]);
  useEffect(() => {
    const mark = () => {
      manual.current = true;
    };
    const key = (e: KeyboardEvent) => {
      if (
        network ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      manual.current = true;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (!busy) library.check(ids);
      }
      if (
        ["ArrowUp", "ArrowDown"].includes(e.key) &&
        !(e.target as Element)?.closest("article")
      ) {
        e.preventDefault();
        select(
          order[
            (order.indexOf(active) +
              (e.key === "ArrowUp" ? -1 : 1) +
              order.length) %
              order.length
          ],
        );
      }
    };
    const close = () =>
      notify("更新尚未结束，已保留窗口。完成复核后即可关闭。");
    window.addEventListener("busy-close", close);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", mark);
    return () => {
      window.removeEventListener("busy-close", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", mark);
    };
  });
  useEffect(() => {
    if (message) {
      const t = setTimeout(() => notify(""), 5500);
      return () => clearTimeout(t);
    }
  }, [message]);
  const list = order.filter((id) => batchable(rows[id])),
    busy = ids.some((id) => rows[id].phase && !rows[id].paused);
  const jobs = ids.filter(
    (id) => rows[id].phase && rows[id].phase !== "checking",
  );
  const failed = ids.filter((id) => rows[id].failure);
  const completed = ids.filter((id) => rows[id].done);
  return (
    <main>
      {message && (
        <div className="notice" role="status">
          {message}
        </div>
      )}
      <header>
        <strong>
          <i>❯_</i>CLI Library
        </strong>
        <div className="controls">
          {!jobs.length && !failed.length && !completed.length && (
            <small className="global" aria-live="polite">
              {headline}
            </small>
          )}
          {paused.length ? (
            <button
              onClick={() => library.resume().catch((e) => notify(String(e)))}
            >
              恢复队列 · {paused.length}
            </button>
          ) : jobs.length > 0 ? (
            <button
              onClick={() =>
                select(jobs.find((id) => rows[id].started) || jobs[0])
              }
            >
              更新任务 · {jobs.length}
            </button>
          ) : (
            !busy &&
            list.length > 1 && (
              <button className="primary" onClick={() => library.enqueue(list)}>
                全部更新 · {list.length}
              </button>
            )
          )}
          {!jobs.length && completed.length > 0 && (
            <small>已更新 {completed.length} 项</small>
          )}
          {!busy &&
            failed.length > 1 &&
            failed.some((id) => !caution(rows[id]) && rows[id].local) && (
              <button
                onClick={() => {
                  void Promise.all(failed.map((id) => library.retry(id)));
                }}
              >
                仅重试失败项
              </button>
            )}
          {failed.length > 0 && (
            <button onClick={() => select(failed[0])}>
              未完成 · {failed.length}
            </button>
          )}
          <button
            className="refresh"
            disabled={busy}
            onClick={() => library.check(ids)}
          >
            <span>↻</span> 检查更新
          </button>
        </div>
      </header>
      <div className="spread">
        <aside>
          <label>我的工具库</label>
          <nav>
            {order.map((id) => {
              const r = rows[id],
                a = r.local?.version,
                b = r.remote?.version,
                hot = available(r) && r.skip !== b;
              return (
                <div
                  className="item"
                  key={id}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = e.dataTransfer.getData("text/plain") as Id;
                    if (!ids.includes(from) || from === id) return;
                    const next = order.filter((k) => k !== from);
                    next.splice(order.indexOf(id), 0, from);
                    reorder(next);
                    localStorage.setItem("order", next.join(","));
                  }}
                >
                  <button
                    aria-pressed={id === active}
                    className={"row " + (id === active ? "selected" : "")}
                    onClick={() => select(id)}
                  >
                    <Logo id={id} />
                    <div>
                      <b>{catalog[id][0]}</b>
                      <small>
                        {r.started || r.phase === "queued"
                          ? status(r)
                          : r.failure
                            ? "更新未完成"
                            : a
                              ? "v" +
                                a +
                                (r.local?.conflict
                                  ? " · 入口冲突"
                                  : hot
                                    ? " → " + b
                                    : r.network
                                      ? " · 检查失败"
                                      : "")
                              : r.phase
                                ? "检查中"
                                : r.issue?.startsWith("发现")
                                  ? "入口冲突"
                                  : "未识别"}
                      </small>
                    </div>
                  </button>
                  {hot &&
                    (batchable(r) ? (
                      <button
                        disabled={!!paused.length}
                        className="quick"
                        aria-label={"快速更新 " + catalog[id][0]}
                        title="更新"
                        onClick={() => {
                          select(id);
                          void library.enqueue([id]);
                        }}
                      >
                        ↑
                      </button>
                    ) : (
                      <small className="risk" title="需单独确认">
                        !
                      </small>
                    ))}
                </div>
              );
            })}
          </nav>
          <footer>
            <button onClick={() => setNetwork(true)}>
              网络设置 <span>›</span>
            </button>
            <select
              value={theme}
              aria-label="外观"
              onChange={(e) => setTheme(e.target.value)}
            >
              <option value="auto">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </footer>
        </aside>
        {ids.map((id) => (
          <Page
            key={id}
            row={rows[id]}
            network={() => setNetwork(true)}
            active={active === id}
            paused={!!paused.length}
          />
        ))}
      </div>
      {network && (
        <Network id={active} busy={busy} close={() => setNetwork(false)} />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
void library.start();
