# Change: 用量洞察——按书、按模型、按天查看 token 与费用

## Why

用户在意花了多少钱，但现在只能在模型切换器旁看到一个 token 总数。更要紧的是，现有记录本身不足以回答「这本书花了多少」：所有调用点只上报 token 总数，不带模型、不带输入 / 输出分项、不带书，费用与按模型字段在共享分区里形同虚设；单书处理写进云端摘要头部的 token 是 0，批量则是按 7:3 拆分的猜测值。本变更先把每次调用的真实分项记对，再在其上提供面板。

## What Changes

- **记对数据**：各服务商把响应里已有的输入 / 输出 token 分项连同模型与所属书一起上报；费用在记录时按当时的价格计算，查不到价格的只记 token、计入「未计价」，不估算。
- **`usage` 分区向后兼容地扩展**：在原有 `tokenUsage / totalCostUSD / byModel` 之外新增按天、按书两个维度与「开始分维度记录的时间」；首次写入新维度时，服务端把此前的累计值冻结为「上线前用量」，旧客户端的写入照常合并。
- **用量面板**：按书、按模型、按天三个视图，显示输入 / 输出 token 与费用；未计价部分单独列出；上线前的用量只显示 token 并注明「未按书 / 按天记录，费用未知」。
- **运行前估算与实际对比**：处理开始时记下估算，结束时写入实际值，在该书条目上并列显示并标出命中缓存的章数。
- **写入节流**：合并提交间隔放宽到 120 秒，另在一本书处理结束与页面隐藏时各提交一次；单次调用绝不单独写存储。
- 不新增任何对外上报：数据只写本部署自己的共享状态。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| `usage` 分区只有总 token、总费用与按模型三项，没有按书、按天 | `src/stores/usage/index.ts:13-17`；服务端合并 `functions/api/state/[[section]].js:27-45` |
| 所有调用点只传 token 数，不传费用与模型 | `src/hooks/useProcessingRun.ts:115`、`src/hooks/useBookSteps.ts:56`、`src/hooks/useKeyCharts.ts:99`、`src/study/studyStore.ts:60`；透传 `src/stores/configStore.ts:148-149` |
| 服务商只上报总数，而流式解析已拿到输入 / 输出分项 | `src/services/ai/baseProvider.ts:205-209`、`openaiProvider.ts:186`、`:199`、`anthropicProvider.ts:129`、`:140`、`geminiProvider.ts:124-125`、`ollamaProvider.ts:128-129`；`src/services/ai/streamParse.ts:112-117`、`:147-158` |
| 本地累加、30 秒定时合并提交；注释说「一本书处理结束」也提交，但 `flushUsage` 在 store 外没有调用方 | `src/stores/usage/index.ts:2-5`、`:11`、`:72-78`；对 `src/` 检索 `flushUsage` 只命中 store 自身 |
| append 带 `operationId` 去重，重复投递只记一次 | `functions/api/state/[[section]].js:188`、`functions/_lib/kv.js:110-113` |
| 共享状态绑定 D1 时写 D1，否则回退 KV；本仓库部署绑定了 D1 | `functions/_lib/kv.js:13-15`、`:103-129`；`wrangler.toml:22-23` |
| 单次写入体积上限 2 MiB | `functions/api/state/[[section]].js:8` |
| 唯一的展示是状态栏里模型切换器旁的 token 数，每次开始处理时本地清零 | `src/components/UnifiedStatusBar.tsx:284`、`:311`；`src/hooks/useProcessingRun.ts:110` |
| 价格未知时 `pricingKnown:false`、不给金额；价格来自模型目录元数据 | `src/services/metadataFormatter.ts:110-133`；`src/services/pricingBridge.ts:13-22` |
| 单书处理写云端元数据时不传 token 分项（头部 token 为 0）；批量按总数 7:3 拆分 | `src/services/autoSyncService.ts:306-318`；`src/services/pipeline/batchItem.ts:132-160` |
| 运行前估算已有，价格未知时金额为 null | `src/services/runEstimate.ts:36-47`；使用处 `src/components/sections/ChapterSelectionSection.tsx:60` |
| 处理历史只记书名、文件名、模式、模型、章数，没有 token 与费用 | `src/stores/processingHistory/index.ts:8-15` |
| 稳定书身份 `书名|作者` 已有现成函数 | `src/services/artifacts/envelope.ts:60` |
| CLI 不写 `usage` 分区，只读写 `modelQuirks` | `src/cli/model_quirks.py:90`、`:113` |

推断 / 未验证：所有服务商的非流式回退路径都能拿到分项（Gemini 非流式当前只读 `totalTokenCount`，需核实 `promptTokenCount` / `candidatesTokenCount` 是否总在）；书级流水线能给出「命中缓存的章数」（任务 4.2 核实）；按 120 秒间隔，连续处理 8 小时约 240 次写入——绑定 D1 时远低于免费额度，回退 KV 时仍在每天 1000 次以内但余量有限。

## Impact

- Affected specs：新增 `usage-insights`
- Affected code：`src/stores/usage/index.ts`、`functions/api/state/[[section]].js`（`usage` 合并规则）、`src/services/ai/baseProvider.ts` 与四个服务商、`src/stores/configStore.ts`、四个调用点、`src/services/runEstimate.ts`；新增 `src/components/usage/` 面板；`src/components/UnifiedStatusBar.tsx`（入口）
- 优先级：P2。无前置依赖
- 非目标：预算告警、配额、多用户分账；CLI 用量上报；从云端摘要头部回填历史费用（那些数字是 0 或 7:3 猜测，不可信）；修正云端摘要头部的元数据（另立变更）；任何外部统计或遥测
