# Change: 工作台看得懂、听得到当前状态

## Why

处理中的工作台只有进度条和百分比，不显示正在做什么；进入综述或图表阶段后进度长时间不动，看起来像卡死。读屏软件也得不到进度。对照栏在默认宽度下是 9 个没有文字的图标。「重新处理」、三种导出与字号混在同一个「…」菜单里。

## What Changes

- 工作台进度显示当前步骤与已用时间，并向读屏软件播报阶段变化。
- 对照栏当前页签始终带文字，页签可显示数量与状态。
- 导出合并为一个菜单，「重新处理」移到状态区。
- 减少动态效果对全站生效；图表有文字说明。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 紧凑进度不显示步骤 | `src/components/UnifiedStatusBar.tsx:105-137`；2026-12-25 实测截图只有进度条、「20%」与「中止」 |
| 进度条没有名称与数值 | 实测 `role=progressbar` 元素的 `aria-label`、`aria-valuenow`、`aria-valuetext` 属性均不存在 |
| 默认宽度下 9 个页签都没有文字 | 实测 1440px 截图；`src/stores/readingFocus.ts:22`、`src/components/workspace/dockLayout.ts:1-10` |
| 菜单混放 | `src/components/sections/ResultTopBar.tsx:23-47` |
| 旋转动画多数不遵循减少动态效果 | `src/index.css:693`、`:719`、`:755` 只处理三个自定义动画；`animate-spin` 60 余处中 4 处有处理 |
| 画布图表没有文字说明 | `src/charts/plugins/person-graph/PersonGraphChart.tsx:365`、`src/components/project/MindElixirReact.tsx:135`、`src/components/markdown/RichBlock.tsx:86` |
| axe 报告的问题（1440 与 390 两个视口，3 章书） | 结果页 `label-content-name-mismatch`：桌面 6 处，手机 2 处；配置页没有 `main` 地标 |

## Impact

- Affected specs：`reader-workspace`、`design-system`（均为新增需求）与 `chapter-navigation`（1 条修改）
- Affected code：`src/components/UnifiedStatusBar.tsx`、`src/components/workspace/CompanionDock.tsx`、`dockLayout.ts`、`src/components/sections/ResultTopBar.tsx`、`src/index.css`、图表组件
- 优先级：P2
- 相关：标签页标题进度由 `add-run-recovery` 负责
- 已处理的书：不涉及模型调用
- 非目标：预测剩余时间（`library` 规格已定不估耗时）；合并或删除页签；键盘遍历图谱节点
