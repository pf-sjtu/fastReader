# Change: 一次运行从头到尾用同一份配置

## Why

批量队列逐本读取当前模型：排队时选了便宜模型，中途为别的书切到贵模型，后面的书会跟着变。提示词则是每章临时读取，而缓存键在开始时就算好了：处理中改提示词，后半本会用新提示词生成，却存进旧提示词的缓存，之后一直被当成旧版命中。

## What Changes

- 单书开始时冻结模型、推理参数、提示词与处理选项，整轮只用这一份。
- 服务端转发前核对上游是否仍是开始时那一个，避免书稿被送往中途改掉的地址。
- 队列项在入队时记录配置摘要，开跑时不一致就暂停询问。
- 运行中改配置会提示「下次处理生效」。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 批量逐本读取当前模型与提示词 | `src/services/batchProcessingEngine.ts:43-51` |
| 每章调用时读取当前提示词 | `src/services/ai/aiService.ts:199-207` |
| 缓存键的提示词哈希在创建缓存时计算 | `src/services/pipeline/persistence.ts:126-146` |
| 入队保存的配置不含模型与提示词 | `src/stores/batchQueueState.ts:50-69` |
| 服务端每次按服务商 id 重新取当前上游 | `functions/api/ai/[[path]].js:83-102` |
| 来源记录用结束时的提示词 | `src/hooks/useProcessingRun.ts:236-244` |

推断 / 未验证：以上由代码推出，未在界面复现。已经错存的旧缓存无法识别。

## Impact

- Affected specs：`processing-v3`、`batch-ui`、`proxy-security`（均为新增需求）
- Affected code：`src/hooks/useProcessingRun.ts`、`src/services/batchProcessingEngine.ts`、`src/services/batch/processBatchItem.ts`、`src/stores/batchQueueState.ts`、`functions/api/ai/[[path]].js`
- 优先级：P1。`update-run-budget-and-estimate` 与 `add-run-recovery` 依赖本变更
- 已处理的书：缓存键算法不变，不会重新付费
- 非目标：保存历史配置版本；修正过去错存的缓存
