# Change: 回填 EPUB 切章的规格基线

## Why

已归档的 `2026-02-08-update-epub-toc-target-level-only` 对 capability `epub-processing` 写了 MODIFIED，但 `openspec/specs/` 里从来没有这个 capability——那份增量当时没有落进任何规格。之后 EPUB 切章又经历了按锚点精确切片、扁平目录还原层级两轮大改，全都没有规格。后续要改提取保真度的变更需要一个可引用的基线。

## What Changes

- 新增 capability `epub-processing`，**只描述已经实现的行为**，不引入任何代码改动：
  - 目录模式下按层级精确输出章节，更浅的条目只作区间边界
  - 按目录锚点切出章节区间，提取与阅读面板共用同一份区间计划
  - 扁平目录还原层级（算法优先，没把握时才问模型，模型只给层级）
  - 「部 / 篇」作为边界节点
  - 章节文档解析的容错

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 目标层级之外更浅的条目保留为边界、不输出；目标层级为空时输出全部非边界条目 | `src/services/epubProcessor.ts:193-204` |
| 章节 id 按输出序号编号 | `src/services/epubProcessor.ts:239`、`:272` |
| 区间计划由提取与阅读面板共用 | `src/services/epubProcessor.ts:504`、`:544`、`:746` |
| 切片精确匹配锚点、只切到下一个锚点 | `tests/services/sectionSlice.test.ts:60-109` |
| 一个文件多章时每章只含自己的正文，阅读面板渲染同一区间 | `tests/services/epubProcessor.mobiAnchors.test.ts:92-138` |
| 扁平目录判定与层级推断 | `src/services/epub/tocOutline.ts:76`、`:127-149`；`src/services/epubProcessor.ts:65-72` |
| 边界节点不成章但截断上一章；还原出的章数不足时放弃还原 | `src/services/epub/tocOutline.ts:181-210` |
| 还原后第 1 级为章、第 2 级为节，末节不吞下一章与下一部 | `tests/services/epubProcessor.flatToc.test.ts:84-113` |
| 重复 `xmlns` 不致整体失败，不合法的 XML 退到宽松解析 | `tests/services/sectionSlice.test.ts:26-39` |

未逐条核实：模型判层级的采信阈值（覆盖率与一级条目数）取自项目 `AGENTS.md` 的描述，没有逐行对照 `src/services/epub/tocLevelResolver.ts`；规格里只写「达不到采信条件则不采用」，不写具体数字。

## Impact

- Affected specs：新增 `epub-processing`
- Affected code：无
- 被依赖：`update-extraction-fidelity`
