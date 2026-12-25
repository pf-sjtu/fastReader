# Change: 手机上点得到、点了有反应

## Why

在 390px 手机上选中总结文字后点「批注」或「问 AI」，工具条消失，但没有任何面板打开。书内搜索和命令面板只能用键盘打开，触屏用户完全用不到。设计规格要求触控设备上按钮不低于 40px，实测选区工具条按钮只有 28px 高，也没有守卫。

## What Changes

- 所有「打开对照栏某页签」的动作在紧凑布局下都会打开对照抽屉。
- 工作台增加可见的搜索入口，并能用指针打开命令面板与快捷键帮助。
- 触控设备上按钮的实际尺寸达到既有规格的 40px，加入自动检查。
- 提示条与虚拟键盘不遮挡正在使用的操作区。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 手机上点「批注」「问 AI」后没有面板打开 | 2026-12-25 在 390×844 触屏模拟视口实测（脚本构造选区后点击），两者点击后 `role=dialog` 数量均为 0；未在真机上用系统选词验证 |
| 原因是条件只写了 `narrow`，而 `narrow` 排除手机 | `src/components/workspace/ReaderWorkspace.tsx:122-123`、`:231`、`:237`、`:261` |
| 图谱、时间线、事件的跳转只改 store | `src/components/workspace/useArtifactNavigation.ts:171-190`；抽屉开关是另一份局部状态，见 `src/components/workspace/ReaderWorkspace.tsx:162` |
| 搜索与命令面板没有按钮 | `src/components/workspace/useReadingCommands.tsx:90-94`、`:192`、`:206`；`:228` 返回的 `openPalette` 无人使用 |
| 选区工具条按钮实测 58×28、62×28 | 同上走查 |
| 规格已要求触控 ≥ 40px | `openspec/specs/design-system/spec.md:34`；`src/components/ui/button.tsx` 与 `src/index.css` 中没有 `pointer: coarse` |
| 弹窗与抽屉的关闭按钮只有 16px 图标 | `src/components/ui/dialog.tsx:64-65`、`src/components/ui/sheet.tsx:73-74` |
| 浮层按 `window.innerHeight` 定位 | `src/components/notes/SelectionToolbar.tsx:41`、`src/components/workspace/FloatingCard.tsx:49` |

推断 / 未验证：虚拟键盘遮挡与系统复制菜单重叠需要 iOS / Android 真机确认。

## Impact

- Affected specs：`reader-workspace`、`design-system`（均为新增需求）
- Affected code：`src/components/workspace/`、`src/components/notes/SourceSelectionToolbar.tsx`、`src/components/ui/{button,dialog,sheet,sonner}.tsx`、`index.html`
- 优先级：**P0**。第 1 组任务是缺陷修复，可先行
- 已处理的书：不涉及模型调用
- 非目标：重新设计手机布局；原生应用
