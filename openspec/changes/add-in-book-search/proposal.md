# Change: 书内搜索——在一本书的原文、总结、笔记里搜索并跳到命中处

## Why

想找「书里哪里提到过某个人 / 某个词」，现在只能用浏览器的 Ctrl/Cmd+F。它有三个盲区：
- 折叠的章、对照栏里不在当前页的原文，都搜不到；
- 笔记页签之外的笔记也搜不到；
- 搜到后没有「按章汇总」的视图。

命令面板只能按章名、实体名、页签名过滤，不搜正文。

## What Changes

- 新增 capability `in-book-search`。
- 搜索范围分三类：原文、总结、笔记，可以单独勾选：
  - 原文：先用 `book-text-index` 取候选块，再在就绪的原文上逐字核对；
  - 总结：扫描剔除富内容块后的章节总结正文；
  - 笔记：扫描未删除笔记的引文与批注。
- 匹配规则：子串匹配，至少 2 个有效字符。
  - 默认忽略大小写、全半角、空白；
  - 「忽略标点」是可选开关，复用 `notes/anchor.ts` 的 `foldText`，并补上 NFKC；
  - 空格分隔的多个词按「同一块内都出现」处理。
- 结果按「范围 → 章」分组，带命中片段（命中处前后各约 30 字、命中词高亮），每章显示命中数。
- 跳转：
  - 原文命中：用 `add-source-locator` 的「跳到原文位置」；
  - 总结命中：展开该章、滚到命中处并短暂高亮；
  - 笔记命中：跳到该笔记的划线处，定位不到时打开笔记页签并定位到这一条。
- 入口：
  - 快捷键 `/`；
  - 命令面板输入后提供「在书中搜索『…』」；
  - **不劫持浏览器原生的 Ctrl/Cmd+F**。
- 原文不可用时只搜总结与笔记，并在结果顶部说明原因。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 现有快捷键：Ctrl/⌘+K、j、k、[、]、?，均在输入框与对话框里屏蔽 | `src/components/workspace/useReadingCommands.tsx:33-37`、`:60-88`、`:185-191` |
| `\` 是专注模式快捷键，单独注册 | `src/components/workspace/ReaderWorkspace.tsx:286-295` |
| 命令面板只按命令的标签、关键词过滤，分组为 chapter、entity、tab、action | `src/components/workspace/CommandPalette.tsx:20`、`src/reading/commands.ts:9` |
| `foldText` 只做小写、去空白和标点，不做全角转半角 | `src/notes/anchor.ts:48-50`、`:53`、`:85-87` |
| 笔记有 `quote`、`comment`、`deleted` 墓碑字段 | `src/notes/notes.ts:19-34` |
| 剔除富内容块的纯函数已存在 | `src/lib/richBlocks.ts:77` |
| 总结卡片的 DOM id 前缀是 `chapter-summary-` | `src/components/notes/SelectionToolbar.tsx:9` |
| 弹窗基础组件需保留 `grid-cols-1` | 项目 `AGENTS.md`（弹窗约束段落） |

推断 / 未验证：

- 「浏览器原生查找搜不到折叠章与 Shadow DOM 原文」只是推断：折叠章不渲染正文这一点有设计文档佐证（`openspec/changes/archive/2026-12-06-add-reader-workspace/design.md:73`），Shadow DOM 内能否被原生查找搜到，各浏览器行为没有实测。
- 性能阈值是按合成夹具定的初值，任务 3.3 实测后回填。

## Impact

- Affected specs：新增 `in-book-search`
- Affected code：
  - 新增 `src/services/search/`（匹配与片段的纯函数）；
  - 新增 `src/components/workspace/BookSearchDialog.tsx`；
  - `useReadingCommands.tsx`（快捷键与命令）；
  - 复用 `src/notes/anchor.ts`、`src/lib/richBlocks.ts`。
- 优先级：P1
- 依赖：
  - `update-ask-book-grounding`：`book-text-index`，只引用；
  - `add-source-locator`：原文三态、章节映射、跳到原文位置。
- 非目标：
  - 跨书搜索（见 `add-cross-book-search`）；
  - 正则、通配符、拼音、同义词与语义搜索；
  - 替换；
  - 搜索历史落盘；
  - 书库元数据搜索（已有）；
  - 接管浏览器 Ctrl/Cmd+F

## 夹具实测

`tests/services/search/searchPerf.test.ts` 中随机 2–8 字查询中位数约 5ms，忽略标点整章扫描约 57ms。此结果仅用于本机夹具回归。
