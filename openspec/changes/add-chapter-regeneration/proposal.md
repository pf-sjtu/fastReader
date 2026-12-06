# Change: 单章重新生成——只为想改的那一章付费

## Why

某一章写得不好、失败了，或者想让它「更详细」，现在唯一的办法是清掉该章缓存后重跑整本书，靠其它章命中本机缓存来省钱；换一台设备或缓存被淘汰后，这等于整书重新付费。单章换了模型之后，云端元数据仍只记一个模型，来源信息失真；两台设备先后写回整份摘要还会互相覆盖。

## What Changes

- 新增**单章重新生成**：只调用这一章，前提是原文就绪且该章已映射（三态与映射由 `add-source-locator` 定义）。
- 新增**带一句指示的重写**（如「更详细」「侧重论证」）：走既有的重写附言通道，不改默认模板；指示只在非空时进入该章缓存键。
- 每次调用前显示**费用预估并确认**。
- **保留上一版**（每章至少一版），可对比、可回退；本机保存并以产物信封上云。
- **逐章来源**：模型、提示词指纹、时间、指示写进云端章节旁路，向后兼容。
- 新增**只补跑失败章**：不重置已有结果，不依赖本机缓存是否还在。
- 补齐书级步骤的缺口：关联分析 / 全书总结在「已有但过期」时也可单步重新生成，并带预估确认。
- **下游过期标记**：章节变更后综述、关联、图表、速读、自测标为「基于旧版章节」，不自动重跑。
- 云端写回改为**按章合并 + 条件写入**，两台设备同时重新生成不互相覆盖。
- 重新生成后，该章划线重新定位，失去定位的笔记可见且保留。

未被选中的章**不会被重跑**；本变更上线前的缓存与结果全部照常命中。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 章节缓存键 = 标题 + 正文哈希、模型、提示词哈希、语言、书籍类型 | `src/services/pipeline/persistence.ts:84-92` |
| 「清除单章缓存」只删缓存并清空该章结果，没有「只跑这一章」 | `src/hooks/useBookProcessing.ts:348-355`、`src/utils/chapterResults.ts:88-102` |
| 没有本地文件时 `getBookId` 返回 null，清缓存对云端打开的书是空操作 | `src/hooks/useBookFile.ts:89-91` |
| 整书处理从选中的提取章开始，先把结果章节清空再逐章写入；缓存只在本机 IndexedDB | `src/hooks/useProcessingRun.ts:118-133`、`:136-137` |
| 已有「重写附言」通道：在提示词末尾追加说明，不改模板 | `src/services/ai/aiService.ts:343`、`src/services/pipeline/bookPipeline.ts:175` |
| 书级单步重试只有 `connections` / `overall`，且只在结果缺失或失败时露出入口、无预估 | `src/hooks/useBookSteps.ts:19`、`:33-70`、`src/components/sections/StepRetryNote.tsx:19` |
| 图表、速读、自测已有手动重新生成 | `src/hooks/useKeyCharts.ts:175`、`src/components/study/StudyKitPanel.tsx:47`、`src/components/study/QuizPanel.tsx:183` |
| 云端 MD 头部的模型取同步时的当前配置，不是生成该内容的模型 | `src/services/autoSyncService.ts:303-309` |
| 云端 MD 与旁路都是无条件整文件覆盖 | `src/services/autoSyncService.ts:98`、`src/services/cloudCacheService.ts:151`、`:308` |
| WebDAV 层已支持带 ETag 读取与 `If-Match` 条件写（仅代理模式），产物信封已在用 | `src/services/webdav/transfer.ts:47`、`:163`、`:182`、`src/services/artifacts/io.ts:185-187` |
| 旁路版本号严格、条目宽容，未知字段被忽略 | `src/services/pipeline/metaSidecar.ts:13-25`、`:40-49` |
| 速读 / 自测的上游指纹只取各章 id 与总结**长度** | `src/study/persistence.ts:55-60` |
| 笔记找不到引文时标「已失去定位」且不删 | `src/notes/anchor.ts:386`、`src/components/notes/NotesPanel.tsx:29-30` |

推断 / 未验证：

- 云端打开的书在后台补到原文后是否会设置本地 `file` 从而拿到指纹 `bookId`，未逐行确认；设计按「拿不到就以云端文件名分组」处理。
- 速读 / 自测指纹只看长度，重新生成后字数恰好不变时不会被判过时；同时 `history-N` 与 `chapter-N` 两种 id 下指纹不同，可能误判过时。任务 5.2 写用例确认。
- 部分 WebDAV 服务（或非代理模式）不返回 ETag；按设计此时不写回云端，影响面未统计。

## Impact

- Affected specs：新增 `chapter-regeneration`（引用 `source-locator`、`artifact-store`、`processing-v3`，不修改它们）
- Affected code：`src/services/pipeline/persistence.ts`、`bookPipeline.ts`、`metaSidecar.ts`；`src/hooks/useBookProcessing.ts`、`useBookSteps.ts`、`useProcessingRun.ts`；`src/services/autoSyncService.ts`、`cloudCacheService.ts`；`src/study/persistence.ts`；新增 `src/services/regeneration/`；章节卡与工作台界面
- 优先级：P0。依赖 `add-source-locator`（映射与三态）；验收可用 `add-extraction-eval` 的确定性指标
- 非目标：提炼结果的自由编辑；批量队列中的单章重生成；CLI 单章重生成；整书换模型；自动重跑下游步骤；多于一版的历史浏览
