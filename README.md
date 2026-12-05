# 卡片定时数据同步任务仓库

通过 GitHub Actions 定时拉取外部数据并推送到各卡片的独立 JSON 接口，实现**多张数据驱动卡片的集中托管与隔离授权**。

## 目录结构

```text
.github/workflows/
  ai-reset-monitor.yml        # 每个任务对应一个独立 workflow
tasks/
  ai-reset-monitor/
    push-resets.mjs           # AI 额度重置监控（Codex & Antigravity）
```

## 环境变量分类规范（GitHub Actions Secrets）

在仓库 **Settings → Secrets and variables → Actions → Secrets** 中按两层分类配置：

### 1. 全局共享（所有卡片任务共用，只配一次）

| Secret 名称 | 必填 | 说明 |
| --- | --- | --- |
| `CARD_API_BASE` | 是 | 默认服务端域名（测试环境或正式环境） |

### 2. 单任务专属（按 `CARD_<TASK>_*` 命名，彼此隔离）

#### 任务：`AI_RESET`（AI 额度重置监控，每 30 分钟同步）

| Secret 名称 | 必填 | 说明 |
| --- | --- | --- |
| `CARD_AI_RESET_ID` | 是 | 该卡片的 Card ID |
| `CARD_AI_RESET_TOKEN` | 是 | 该卡片的专属 Data Token（`wcd_...`） |
| `CARD_AI_RESET_API_BASE` | 否 | 仅当本任务需要指向与全局不同的环境域名时配置 |

> 后续新增其他卡片任务（如 `WEATHER`、`MENU`）时，沿用同一规范：目录放 `tasks/<slug>/`，Secrets 配 `CARD_<TASK>_ID`、`CARD_<TASK>_TOKEN`（可选 `CARD_<TASK>_API_BASE`），直接复用全局 `CARD_API_BASE`。

## 本地手动运行示例

```bash
CARD_API_BASE="https://your-domain.example" \
CARD_AI_RESET_ID="你的卡片ID" \
CARD_AI_RESET_TOKEN="wcd_你的密钥" \
node tasks/ai-reset-monitor/push-resets.mjs
```
