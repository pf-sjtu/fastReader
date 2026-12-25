# Change: 重做综述或图表时可以换个模型

## Why

章节总结调用次数最多，适合便宜的模型；关联与综述只有几次，更看重综合能力。现在要换更强的模型重做综述，得先切换全局模型，做完再切回来；忘了切回，下次处理就会用错模型。

## What Changes

- 关联、综述与关键图表的重新生成确认框里可以选择模型，只对这一次有效。
- 来源与用量按实际使用的模型记录。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 单步重做读取当前全局模型 | `src/hooks/useBookSteps.ts:54-65` |
| 整本书只用一个 AI 实例 | `src/hooks/useProcessingRun.ts:127-134` |
| 单步重做已有费用确认 | `add-chapter-regeneration`「过期书级步骤的单步重新生成」 |
| 分步模型列为待拍板 | `docs/roadmap.md`「待你拍板」 |

推断 / 未验证：更强的模型写综述是否明显更好，没有评测数据。

## Impact

- Affected specs：`chapter-regeneration`（新增需求；该能力由 `add-chapter-regeneration` 定义，须在其后归档）
- Affected code：`src/hooks/useBookSteps.ts`、`src/hooks/useKeyCharts.ts`、`src/components/regeneration/RegenerationDialogs.tsx`
- 优先级：P2，**待拍板**
- 已处理的书：不改任何缓存键，不影响章节
- 非目标：在设置里常驻「书级模型」。它要改缓存键、预估、队列与来源，而收益只是省下一次便宜模型的综述。若你每本书都会这样重做，再立项
