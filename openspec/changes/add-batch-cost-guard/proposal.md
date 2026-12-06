# Change: 批量处理的费用上限——花到设定的数就停

## Why

书库有数百本书，批量处理是最大的单点费用风险，但批量路径既没有运行前预估，也不能「花到某个数就停」：单书、速读、自测都有预估，批量只在结束后累加实际费用。一次配置失误（选错了贵的模型、忘了关思考强度）可能在无人值守时花掉一大笔。

## What Changes

- 批量开始前显示**粗估总额**：按文件大小推算，明确标注「粗估」，价格未知时只给 token。
- 新增**费用上限**：用户可设定本轮批量的金额上限（默认不设）。
- 每本书在提取完成、调用模型之前做一次**逐书预估**：「已花费 + 本书预估」超过上限则不开始这本书，暂停队列并说明原因。
- 运行中按实际费用累计；累计超过上限时，在当前书完成后暂停队列，不中断正在进行的书。
- 价格未知的模型无法按金额设限，此时只能按 token 设限，并在设置处说明。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 预估函数按章节文本给出 token 与费用，价格未知时费用为 null | `src/services/runEstimate.ts:36-49` |
| 预估只在单书选章页、速读、自测、图表处调用，批量路径没有 | `src/components/sections/ChapterSelectionSection.tsx:60`、`src/components/study/StudyKitPanel.tsx:27`、`src/components/study/QuizPanel.tsx:132`、`src/components/workspace/ReaderWorkspace.tsx:304` |
| 批量只在结束后累加实际费用 | `src/services/batchProcessingEngine.ts:378-386` |
| 批量队列已有暂停能力 | `src/stores/batchQueueStore.ts:93`、`:298` |

推断 / 未验证：按文件大小推算 token 的误差可能很大（EPUB 是压缩包、PDF 含图片），所以粗估只作提示，真正的拦截依靠逐书预估与实际累计。批量里思考型模型的实际输出比例是否明显高于预估假设，没有统计。

## Impact

- Affected specs：`batch-ui`（新增需求）
- Affected code：`src/services/batchProcessingEngine.ts`、`src/services/batchQueueRunner.ts`、`src/stores/batchQueueStore.ts`、批量对话框与队列面板、`src/services/runEstimate.ts`
- 优先级：P1。无依赖；与 `add-usage-insights` 的用量记账可以共用实际费用数据
- 非目标：跨多轮批量的月度预算；命令行的费用上限（命令行另有 `--dry-run`）；按书单独设限
