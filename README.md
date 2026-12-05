# AI Reset Monitor Scheduled Task

每 30 分钟通过 GitHub Actions 自动拉取 `aihot.news` 的 Codex 与 Antigravity 额度重置监控数据，并推送到卡片独立 JSON 接口。

## GitHub 配置

在仓库 **Settings → Secrets and variables → Actions → Secrets** 中新增以下 3 个 Secret（日志自动脱敏）：

- `CARD_AI_RESET_TOKEN`：该卡片的专属 Data Token（`wcd_...`）
- `CARD_ID`：目标卡片 ID
- `CARD_API_BASE`：服务端基础地址（如 `https://your-domain.example`）

## 本地手动运行

```bash
CARD_AI_RESET_TOKEN="wcd_你的密钥" CARD_ID="你的卡片ID" CARD_API_BASE="https://your-domain.example" node push-resets.mjs
```
