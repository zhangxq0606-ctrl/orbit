# orbit-summary-scheduler

免费的 Cloudflare Worker 定时触发器，用来彻底替代 GitHub Actions 容易被吞调度（延迟 4～8 小时）的 `schedule` cron。

## 工作原理

- 每 15 分钟运行一次（一天 96 次，占 Cloudflare Workers 免费额度 10 万次/天不到 0.1%）。
- 通过免限流渠道（`HEAD /releases/latest` 跳转头；`kimi` 与 `qwen` 走 `releases.atom`）核对全部 13 款 CLI 最新稳定版。
- 对 `https://orbit-data.captainxq.me/<tool>/<version>.json` 发 `HEAD` 探测：
  - **全部 `200`**：直接结束，不消耗 GitHub Actions 分钟数。
  - **任意缺失（如刚发新版或上轮失败）**：确认当前无运行中任务后，通过 `workflow_dispatch` 秒级唤醒 `generate-summaries.yml`。

## 首次部署（一次性）

1. 在 GitHub 创建一个最小权限 Fine-grained Personal Access Token：
   - Repository access：仅选择 `zhangxq0606-ctrl/orbit`
   - Repository permissions：仅 `Actions: Read and write`
2. 在本目录部署 Worker 并写入密钥（密钥绝不进仓库、不贴进聊天）：

   ```powershell
   cd workers/summary-scheduler
   npx wrangler deploy
   npx wrangler secret put GITHUB_DISPATCH_TOKEN
   ```

3. 停用或撤回：在 Cloudflare Dashboard 删除 `orbit-summary-scheduler` Worker 即可，完全不影响现有 `generate-summaries.yml` 流水线。
