# Design: 用量洞察

## Context

`usage` 是追加型共享分区：客户端本地累加，定时把增量 POST 到 `/api/state/usage/append`，服务端在一次条件写入里合并。合并规则在服务端、客户端两边各有一份认知。现有数据只有可信的 token 总数；费用与按模型字段从未被填充过。存储绑定 D1 时写入额度宽裕，回退 KV 时每天约 1000 次写入。

## Goals / Non-Goals

- Goals：每次调用的输入 / 输出 token、模型、所属书、日期被记对；费用不估算；旧数据不丢、不被误读为「花费 0 元」；写入次数与调用次数脱钩。
- Non-Goals：精确对账（以服务商账单为准）；预算与告警；历史回填。

## Decisions

### 1. 数据形状：在原对象上加字段，不升版本、不换分区

```
{
  tokenUsage, totalCostUSD, byModel,            // 原有，继续累加
  since: ISO,                                    // 开始分维度记录的时间
  legacy: { tokenUsage },                        // 上线前累计 token，首次写新维度时由服务端冻结
  trackedTokens,                                 // 带新维度的补丁累计 token（不受 byDay / byBook 淘汰影响）
  byDay:  { "YYYY-MM-DD": { [model]: Cell } },   // 最多保留 400 天
  byBook: { [bookKey]: { title, lastAt, models: { [model]: Cell }, lastRun? } },  // 最多 500 本，按 lastAt 淘汰
}
Cell = { input, output, costUSD, unpricedTokens, calls }
```

- 为什么不另起分区：分区列表与 append 白名单在服务端写死，新分区要改两处并影响「是否已初始化」判断；放在原对象里旧客户端完全无感。
- 旧客户端（只发 `tokenUsage`）的补丁照常累加到总数，不进新维度；面板把 `tokenUsage − legacy.tokenUsage − trackedTokens` 显示为「旧版本客户端记录、未分维度」，不丢。
- `legacy` 由服务端在当前数据没有 `since` 时一次性写入，与本次合并同一条件写入，避免两台客户端各冻结一次。
- 体积：500 本 × 数个模型 × 约 100 字节，加 400 天，远低于 2 MiB 上限。

### 2. 费用在记录时计算，未知就记 token

调用完成时用当时的价格算 `costUSD`；`pricingKnown:false` 时只把 token 加到 `unpricedTokens`。不在展示时重算：价格目录会变，重算会让历史数字漂移。服务商只给总数、不给分项时，整笔记为未计价。

### 3. 归属：书身份 + 本地日期

`bookKey` 用 `bookKeyOf({title, author})`，与笔记、速读存档同一身份；没有书上下文的调用（如目录元数据同步）记到 `bookKey = null` → 面板「未归属到书」。日期用浏览器本地时区的 `YYYY-MM-DD`；不同时区的设备会把跨午夜的调用记到不同日期，接受并在面板注明。

### 4. 估算与实际

开始处理时把 `estimateRun` 的结果放进本地「当前运行」，过程中累加实际分项，结束时以 `lastRun = { at, estimate, actual, cachedChapters, totalChapters }` 一并提交；服务端按 `at` 取较新者，不累加。

### 5. 节流

定时合并间隔从 30 秒改为 120 秒；另在一本书处理结束（补上现在缺失的调用）与 `pagehide`（`keepalive` 请求）时提交。仍沿用 `operationId` 去重，重复投递只记一次。

## Risks / Trade-offs

- 页面在两次提交之间被强杀会丢最多 120 秒的用量。接受：`pagehide` 覆盖了正常关闭。
- `byBook` 淘汰后，最老的书只剩按天与按模型的数字。接受。

## Migration Plan

无破坏性迁移。上线后第一次新格式写入触发 `since` 与 `legacy` 冻结；回滚到旧版本时，旧代码的合并规则只认三个原字段，新字段在下次写入时被丢弃——回滚前需知悉这一点。
