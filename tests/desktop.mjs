import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

assert.equal(process.platform, "win32");
mkdirSync(".tmp", { recursive: true });
const base = mkdtempSync(resolve(".tmp/desktop-")),
  prefix = join(base, "npm");
console.log(base);
const node = join(process.env.ProgramFiles, "nodejs");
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
        "src-tauri/target/release/cli-library.exe",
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
    await page.getByRole("button", { name: /^OpenCode/ }).click();
    const button = page.getByRole("button", { name: /更新至/ });
    if (mode === "offline") {
      await page.locator("article:visible").getByText("检查未完成").waitFor();
      await page
        .locator("article:visible")
        .getByText("上次查到", { exact: true })
        .waitFor();
      await page.locator("article:visible .stamp").waitFor();
      await page.locator("article:visible").getByText("重新检查").click();
      await page.locator("article:visible").getByText("检查未完成").waitFor();
      assert.equal(await button.count(), 0);
      console.log("Verified stale cache and failed retry");
      return;
    }
    if (mode === "conflict") {
      await page.getByText(/发现其他安装入口/).waitFor();
      await page.locator("article:visible").getByText("存在入口冲突").waitFor();
      assert.equal(
        await page.locator("article:visible code").first().innerText(),
        "2.6.5",
      );
      const location = page.locator("article:visible details").last();
      await location.locator("summary").click();
      assert.ok(
        (await location.innerText()).includes("opencode.cmd"),
      );
      assert.equal(await button.count(), 0);
      console.log("Verified conflict keeps readonly version and blocks update");
      return;
    }
    await button.waitFor();
    assert.equal(await page.locator("details[open]").count(), 0);
    const target = await page
      .locator("article:visible code")
      .last()
      .innerText();
    await page.screenshot({ path: join(base, "ready.png") });
    await page.locator("article:visible").getByText("跳过此版本").click();
    await page.locator("article:visible").getByText("恢复提醒").click();
    const path = page.locator("article:visible details").last();
    await path.locator("summary").click();
    assert.ok(
      (await path.locator("pre").innerText()).startsWith(prefix + "\\"),
    );
    await path.locator("summary").click();
    if (mode === "unchanged") {
      await button.click();
      await page
        .locator("article:visible section")
        .getByText(/未升至目标版本/)
        .waitFor({ timeout: 90000 });
      assert.equal(
        await page.locator("article:visible code").first().innerText(),
        "2.6.5",
      );
      assert.equal(
        await page
          .locator("article:visible")
          .getByText(/复核通过/)
          .count(),
        0,
      );
      await page.screenshot({ path: join(base, "unchanged.png") });
      await page.locator("article:visible").getByText("重新检查").click();
      await button.waitFor();
      console.log("Verified unchanged after npm dry run and fresh recheck");
      return;
    }
    for (const mode of ["manual", "auto"]) {
      await page.getByRole("button", { name: /网络设置/ }).click();
      await page.getByLabel("连接方式").selectOption(mode);
      if (mode === "manual") await page.getByLabel("本机端口").fill("1");
      await page.getByText("应用并重新检查").click();
      if (mode === "manual")
        await page.locator("article:visible").getByText("检查未完成").waitFor();
      else await button.waitFor();
    }
    console.log("Verified proxy recovery without restart");
    const notes = page.locator("article:visible summary").first();
    await notes.click();
    await page
      .locator("article:visible details")
      .first()
      .locator(".markdown")
      .waitFor();
    await page.getByRole("combobox", { name: "外观" }).selectOption("dark");
    await page.waitForSelector('html[data-theme="dark"]');
    await page.screenshot({ path: join(base, "dark.png") });
    await page.getByRole("combobox", { name: "外观" }).selectOption("light");
    const visible = page.locator("article:visible");
    assert.equal(await visible.locator(".stamp").count(), 0);
    assert.equal(
      await visible.getByText(/历史版本|官方指南|自 v.*以来/).count(),
      0,
    );
    await visible.getByRole("button", { name: /当前版 v2\.6\.5/ }).click();
    await visible.locator(".markdown").waitFor();
    await visible.getByText("官方原文", { exact: true }).click();
    await visible.locator(".releaseMeta + pre").waitFor();
    await visible.getByRole("button", { name: /最新版 v/ }).click();
    await visible.locator(".markdown").waitFor();
    await page
      .locator("nav")
      .getByRole("button", { name: /^Kimi Code/ })
      .click();
    const location = page.locator("article:visible details").last();
    await location.locator("summary").click();
    assert.ok(
      (await location.locator("pre").innerText()).startsWith(prefix + "\\"),
    );
    await page
      .locator("nav")
      .getByRole("button", { name: /^OpenCode/ })
      .click();

    await page.locator("article:visible .markdown:visible").first().waitFor();
    await notes.click();
    await page.getByRole("button", { name: /全部更新 · 2/ }).click();
    await page.locator("nav").getByText("排队中").waitFor();
    await page
      .locator("article:visible section")
      .getByText(/正在运行 npm/)
      .waitFor();
    await page.getByRole("button", { name: /Claude Code/ }).click();
    await page.getByRole("heading", { name: "Claude Code" }).waitFor();
    await visible.getByText(/查看安装指引/).waitFor();
    await page.getByRole("button", { name: /^OpenCode/ }).click();
    await page.screenshot({ path: join(base, "running.png") });
    await page
      .locator("article:visible")
      .getByText(/复核通过/)
      .waitFor({ timeout: 180000 });
    assert.equal(
      await page.locator("article:visible code").first().innerText(),
      target,
    );
    await page.screenshot({ path: join(base, "done.png") });
    const history = visible
      .locator("details details")
      .filter({ hasText: "更新历史" });
    assert.equal(await history.count(), 1);
    assert.equal(await history.isVisible(), false);
    await visible.getByText(/安装位置/).click();
    await history.locator("summary").waitFor();
    console.log("Verified", target);
    await page
      .locator("nav")
      .getByRole("button", { name: /^Kimi Code/ })
      .click();
    await page
      .locator("article:visible")
      .getByText(/复核通过/)
      .waitFor({ timeout: 180000 });
    assert.equal(
      await page.locator("article:visible code").first().innerText(),
      await page.locator("article:visible code").last().innerText(),
    );
    console.log(
      "Verified Kimi batch",
      await page.locator("article:visible code").first().innerText(),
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
