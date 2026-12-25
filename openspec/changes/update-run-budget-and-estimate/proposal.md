# Change: 单书费用可设上限，预估更接近账单

## Why

批量有费用上限，单书没有：一本大书触发分段、重写和多步汇总时，只能靠用户盯着并手动取消。预估按正文总字数推算：同样 10 万字，1 章和 100 章的基础预估完全相同，没有计入每章都要重复发送的提示词；已有缓存的章又照样算钱。

另有一处已确认的缺陷：批量中部分完成的书补跑后，已花费用会被清零，上限因此失效。

## What Changes

- 批量已花费用改记在独立账目，补跑、移除、清空都不减少（含缺陷修复）。
- 单书可选费用上限，到达后停止发出新请求，保留结果。
- 预估计入每章固定提示词、分段合并与书级步骤，扣除可复用的章。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 补跑后已花费归零 | `src/stores/batchQueueStore.ts:226-242` 清空 `metadata`；`src/services/batch/costGuard.ts:38-49` 从现存队列项重新累加。脚本复现：18 元变为 0 元，拦截变为放行 |
| 移除队列项同样会丢账 | `src/stores/batchQueueStore.ts:151-176`（仅代码推断） |
| 预估按正文总字数，只有书级快照会额外计入 | `src/services/runEstimate.ts:41-50`；脚本复现：1 章与 100 章同为输入 30,000、输出 5,400 |
| 单书没有上限 | `src/hooks/useProcessingRun.ts:125-134`、`:181-193`；`add-batch-cost-guard` 把按书设限列为非目标 |
| 批量限额前不扣除缓存 | `src/services/batch/processBatchItem.ts:196-212` |
| 失败重试不经过用量上报 | `src/services/ai/baseProvider.ts:142-170` |

推断 / 未验证：改进后与真实账单的偏差未测，需要用真实用量记录校准。

## Impact

- Affected specs：`processing-v3`（1 条修改、1 条新增）、`batch-ui`（新增需求）
- Affected code：`src/services/runEstimate.ts`、`src/services/batch/costGuard.ts`、`src/stores/batchQueueStore.ts`、`src/services/ai/baseProvider.ts`、`src/hooks/useProcessingRun.ts`、`src/components/sections/RunEstimateNote.tsx`
- 优先级：P1。第 1 组任务是缺陷修复，可先行
- 依赖：第 3 组依赖 `add-failure-path-safety`（停止信号与重写、修复的例外）和 `update-run-config-snapshot`，价格与汇率也取自冻结的配置；`batch-ui` 条文在 `add-batch-cost-guard` 之后归档
- 已处理的书：不改提示词与缓存键
- 非目标：月度预算；承诺绝不超支；把服务商提示词缓存折扣计入预估；速读、自测与问书的费用（它们不属于这一轮处理，界面须说明不在上限内）
