# Change: 选章页的关键决定始终在眼前

## Why

24 章的书，「开始处理」按钮在桌面第 1476 像素处（屏高 900），手机上在第 2185 像素处（屏高 844）。调整选章时看不到费用变化，也看不到主按钮。章越多越严重。

新用户还会遇到两个死胡同：没配置模型时，走完选章才弹出一条 3 秒就消失的提示；点开标红的模型切换器，只看到「没有已启用的模型」，没有去配置的按钮。另外，首次使用默认选中「章节思维导图」，而产品的主要功能都在「文字总结」模式里。

## What Changes

- 选章页底部常驻决策栏：已选章数、预估、主按钮。
- 章节列表限高；阅读目的与补充说明收进可折叠的「提炼偏好」。
- 选好书后，上传卡收成一行摘要。
- 缺少前提时在原地说明，并一键打开对应设置页。
- 没有保存过配置的新用户默认使用文字总结。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 主按钮位置 | 2026-12-25 实测 24 章书：桌面 y=1476，页高 1597，屏高 900；手机 y=2185，页高 2806，屏高 844 |
| 章节网格没有限高，预估与主按钮在其后 | `src/components/sections/ChapterSelectionSection.tsx:135-209` |
| 缺密钥只弹 3 秒提示 | `src/components/sections/ChapterSelectionSection.tsx:98-105` |
| 模型切换器空态没有动作 | `src/components/ModelSwitcher.tsx:120` |
| 设置弹窗不能从外部指定页签打开 | `src/components/project/ConfigDialog.tsx:38-39` |
| 默认模式为导图 | `src/stores/processing/index.ts:11`；首页实测默认选中「章节思维导图模式」 |

## Impact

- Affected specs：`config-step`（新增需求）
- Affected code：`src/components/app/ProcessConfig.tsx`、`src/components/sections/`、`src/components/ModelSwitcher.tsx`、`src/components/project/ConfigDialog.tsx`、`src/stores/processing/index.ts`
- 优先级：P1
- 相关：预估内容由 `update-run-budget-and-estimate` 定义，本变更只负责位置
- 已处理的书：不改选章默认值、提示词与缓存键
- 非目标：重做配置向导；改变预检与提取版本的规则
