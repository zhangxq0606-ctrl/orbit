import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

assert.equal(process.platform, "win32");
mkdirSync(".tmp", { recursive: true });
const base = mkdtempSync(resolve(".tmp/desktop-")),
  prefix = join(base, "npm");
console.log(base);
const candidateNodeDirs = [
  process.env.ORBIT_NODE_DIR,
  dirname(process.execPath),
  process.env.ProgramFiles ? join(process.env.ProgramFiles, "nodejs") : "",
].filter(Boolean);
const node = candidateNodeDirs.find(
  (dir) => existsSync(join(dir, "node.exe")) && existsSync(join(dir, "node_modules/npm/bin/npm-cli.js")),
);
assert.ok(node, `Cannot locate node.exe and npm-cli.js in: ${candidateNodeDirs.join(", ")}`);
const env = { ...process.env };
for (const key in env)
  if (["path", "appdata", "localappdata"].includes(key.toLowerCase()))
    delete env[key];
Object.assign(env, {
  APPDATA: base,
  LOCALAPPDATA: base,
  npm_config_cache: join(process.env.LOCALAPPDATA, "npm-cache"),
  PATH: [
    prefix,
    node,
    process.env.SystemRoot + "\\System32",
    process.env.SystemRoot,
  ].join(";"),
  WEBVIEW2_USER_DATA_FOLDER: join(base, "profile"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1",
});
mkdirSync(prefix);
execFileSync(
  join(node, "node.exe"),
  [
    join(node, "node_modules/npm/bin/npm-cli.js"),
    "install",
    "--prefix",
    prefix,
    "--global",
    "--no-fund",
    "--no-audit",
    "--prefer-online",
    "@opencode/cli@2.6.5",
    "@moonshot-ai/kimi-code@2.10.0",
  ],
  { cwd: base, env, timeout: 120000 },
);
async function run(mode) {
  const profile = join(base, mode);
  const config = { ...env, WEBVIEW2_USER_DATA_FOLDER: profile };
  if (mode === "unchanged") config.npm_config_dry_run = "true";
  if (mode === "offline")
    Object.assign(config, {
      HTTPS_PROXY: "http://127.0.0.1:1",
      HTTP_PROXY: "http://127.0.0.1:1",
      ALL_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "",
    });
  if (mode === "conflict") {
    writeFileSync(join(base, "opencode.cmd"), "@exit /b 1");
    config.PATH = base + ";" + env.PATH;
  }
  const app = spawn(
    resolve(
      process.env.LIBRARY_TEST_EXE ||
        "src-tauri/target/release/orbit.exe",
    ),
    [],
    {
      cwd: base,
      env: config,
      windowsHide: true,
    },
  );
  let browser, page;
  try {
    for (let i = 0; i < 100; i++) {
      await delay(150);
      try {
        const port = Number(
          readFileSync(
            join(profile, "EBWebView/DevToolsActivePort"),
            "utf8",
          ).split("\n")[0],
        );
        browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
          timeout: 1500,
        });
        break;
      } catch (e) {
        if (i === 99) throw e;
      }
    }
    page = browser.contexts()[0].pages()[0];
    page.setDefaultTimeout(22000);
    page.on("pageerror", (e) => console.error(e.message));
    const activeArticle = page.locator("article:not(.is-hidden)");
    const rail = page.locator("aside nav");
    await rail.getByRole("button", { name: /^OpenCode/ }).click();
    const button = activeArticle.getByRole("button", { name: /更新至/ });
    if (mode === "offline") {
      await activeArticle.getByText("检查未完成").waitFor();
      await activeArticle.getByText("上次查到", { exact: true }).waitFor();
      await activeArticle.locator(".stamp").waitFor();
      await activeArticle.getByText("重新检查").click();
      await activeArticle.getByText("检查未完成").waitFor();
      assert.equal(await button.count(), 0);
      console.log("Verified stale cache and failed retry");
      return;
    }
    if (mode === "conflict") {
      await activeArticle.getByText(/发现其他安装入口/).waitFor();
      await activeArticle.getByText("存在入口冲突").waitFor();
      assert.equal(
        await activeArticle.locator("code").first().innerText(),
        "2.6.5",
      );
      await activeArticle
        .getByRole("button", { name: "查看冲突入口" })
        .click();
      const info = page.getByRole("dialog", { name: "安装位置与历史" });
      await info.waitFor();
      assert.ok((await info.innerText()).includes("opencode.cmd"));
      await info.getByRole("button", { name: "关闭" }).click();
      assert.equal(await button.count(), 0);
      console.log("Verified conflict keeps readonly version and blocks update");
      return;
    }
    await button.waitFor();
    assert.equal(await activeArticle.locator("details[open]").count(), 0);
    const target = await activeArticle.locator("code").last().innerText();
    await page.screenshot({ path: join(base, "ready.png") });
    await activeArticle.getByText("跳过此版本").click();
    await activeArticle.getByText("恢复提醒").click();
    await activeArticle
      .getByRole("button", { name: /安装位置与历史/ })
      .click();
    const info = page.getByRole("dialog", { name: "安装位置与历史" });
    await info.waitFor();
    assert.ok(
      (await info.locator("pre").first().innerText()).startsWith(prefix + "\\"),
    );
    await info.getByRole("button", { name: "关闭" }).click();
    if (mode === "unchanged") {
      await button.click();
      await activeArticle
        .locator("section")
        .getByText(/未升至目标版本/)
        .waitFor({ timeout: 90000 });
      assert.equal(
        await activeArticle.locator("code").first().innerText(),
        "2.6.5",
      );
      assert.equal(
        await activeArticle.getByText(/复核通过/).count(),
        0,
      );
      await page.screenshot({ path: join(base, "unchanged.png") });
      await activeArticle.getByText("重新检查").click();
      await button.waitFor();
      console.log("Verified unchanged after npm dry run and fresh recheck");
      return;
    }
    for (const [proxyMode, label] of [
      ["manual", "本地代理"],
      ["auto", "自动检测"],
    ]) {
      await page.getByRole("button", { name: /^设置$/ }).click();
      await page.getByRole("button", { name: "网络连接", exact: true }).press("Enter");
      await page.getByRole("radio", { name: label }).click();
      if (proxyMode === "manual") await page.getByLabel("本机端口").fill("1");
      await page.getByText("应用并重新检查").click();
      if (proxyMode === "manual")
        await activeArticle.getByText("检查未完成").waitFor();
      else await button.waitFor();
    }
    console.log("Verified proxy recovery without restart");
    const notesDetails = activeArticle.locator("details.fold-sec").first();
    const notes = notesDetails.locator("summary").filter({ hasText: "更新说明" });
    if ((await notesDetails.getAttribute("open")) === null) await notes.click();
    await activeArticle
      .locator(".tldr-text, .markdown")
      .first()
      .waitFor();
    await page.screenshot({ path: join(base, "notes.png") });
    assert.equal(await activeArticle.locator(".stamp").count(), 0);
    assert.equal(
      await activeArticle.getByText(/历史版本|官方指南|自 v.*以来/).count(),
      0,
    );
    await activeArticle.getByRole("button", { name: /当前版 v2\.6\.5/ }).click();
    await activeArticle.locator(".tldr-text, .markdown").first().waitFor();
    assert.equal(await activeArticle.getByText(/官方原文|排版阅读/).count(), 0);
    await activeArticle.getByRole("button", { name: /最新版 v/ }).click();
    await activeArticle.locator(".tldr-text, .markdown").first().waitFor();
    await rail.getByRole("button", { name: /^Kimi Code/ }).click();
    await activeArticle
      .getByRole("button", { name: /安装位置与历史/ })
      .click();
    await info.waitFor();
    assert.ok(
      (await info.locator("pre").first().innerText()).startsWith(prefix + "\\"),
    );
    await info.getByRole("button", { name: "关闭" }).click();
    await rail.getByRole("button", { name: /^OpenCode/ }).click();

    await activeArticle.locator(".tldr-text, .markdown").first().waitFor();
    await notes.click();
    await page.getByRole("button", { name: /全部更新 · 2/ }).click();
    await rail.getByText("排队中").waitFor();
    await activeArticle
      .locator("section .pulse-box")
      .waitFor();
    await rail.getByRole("button", { name: /Claude Code/ }).click();
    await activeArticle.getByRole("heading", { name: "Claude Code" }).waitFor();
    await activeArticle.getByText(/查看安装指引/).waitFor();
    await rail.getByRole("button", { name: /^OpenCode/ }).click();
    await page.screenshot({ path: join(base, "running.png") });
    await activeArticle
      .getByText(/复核通过/)
      .waitFor({ timeout: 180000 });
    assert.equal(
      await activeArticle.locator("code").first().innerText(),
      target,
    );
    await page.screenshot({ path: join(base, "done.png") });
    await activeArticle
      .getByRole("button", { name: /安装位置与历史/ })
      .click();
    await info.waitFor();
    assert.ok((await info.locator(".hist-row").count()) >= 1);
    await info.getByRole("button", { name: "关闭" }).click();
    console.log("Verified", target);
    await rail.getByRole("button", { name: /^Kimi Code/ }).click();
    await activeArticle
      .getByText(/复核通过/)
      .waitFor({ timeout: 180000 });
    assert.equal(
      await activeArticle.locator("code").first().innerText(),
      await activeArticle.locator("code").last().innerText(),
    );
    console.log(
      "Verified Kimi batch",
      await activeArticle.locator("code").first().innerText(),
    );
  } catch (e) {
    if (page) {
      console.error(await page.locator("body").innerText());
      await page.screenshot({ path: join(base, "error.png") });
    }
    throw e;
  } finally {
    await browser?.close();
    if (app.exitCode === null) app.kill();
  }
}
await run("conflict");
await run("unchanged");
await run("online");
await run("offline");
