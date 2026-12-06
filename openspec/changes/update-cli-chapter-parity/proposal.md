# Change: CLI 切章与网页对齐——按目录锚点切片、扁平目录还原

## Why

CLI 的 `epub-toc` 对同一 spine 文件只保留第一个目录项，不按锚点切片，也不还原扁平目录。Mobi 转出的书（一个文件塞多章、目录全是一层）在 CLI 与网页上切成不同的章：CLI 批量产出的云端总结在网页里章节对不上，`add-source-locator` 只能把它们标为「未映射」。

## What Changes

- CLI `epub-toc` **按目录锚点精确切章**：语义与网页 `sectionSlice.ts` 相同（`[本章锚点, 下一目录项锚点)`，精确匹配 id / name）。
- CLI **区间计划与网页一致**：跨文件聚合、同文件按下一锚点截断、比目标层级浅的条目只作边界、近空页与导航页跳过。
- CLI **扁平目录还原（算法部分）**：移植 `classifyLabel` / `inferOutline` / `buildOutlineTree`；LLM 兜底不镜像，算法拿不准时保持扁平并告警。
- CLI 读取导出配置里的 `epubTocRestructure` 与 `skipNonEssentialChapters`（现在被忽略）。
- 新增**两端共用的切章夹具** `tests/fixtures/epub-toc/`：两端测试都读，断言章数、标题、顺序与边界。
- **不重新付费**：已有云端产物的书照旧跳过；已有断点的书沿用旧切章直到整本完成。
- 启动校验与告警保持现有风格。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| CLI 支持 `normal` 与 `epub-toc` 两种识别模式 | `src/cli/config.py:15-16` |
| CLI `epub-toc` 同一文档内的锚点项只保留第一个，按 spine 文件聚合 | `src/cli/chapter_extractor.py:240-259`（`:246-251`） |
| CLI 目标层级取 `depth == toc_depth`，没有命中则用全部条目；浅层条目不作边界 | `src/cli/chapter_extractor.py:242` |
| CLI 用正则把 HTML 转文本，与网页 DOM 规则不同 | `src/cli/chapter_extractor.py:113-132`、`src/services/epub/sectionSlice.ts:136-168` |
| CLI 无条件按词表跳过章节；网页只在 `skipNonEssentialChapters` 为真时跳过 | `src/cli/chapter_extractor.py:208`、`src/services/epubProcessor.ts:244` |
| CLI 解析处理选项时只读 5 个字段，`skipNonEssentialChapters` 与 `epubTocRestructure` 被忽略 | `src/cli/config.py:361-372` |
| 导出样例里 `skipNonEssentialChapters: false`、`chapterDetectionMode: epub-toc` | `tests/fixtures/config/export-v2.sample.yaml:35`、`:40` |
| 网页：目标层级才输出，浅层条目与「部 / 篇」只作边界，章节 id 按输出序号 | `src/services/epubProcessor.ts:184-203`、`:237-239` |
| 网页：区间右界与同文件结束锚点 | `src/services/epubProcessor.ts:449-497` |
| 网页：提取与阅读面板共用 `planSpineParts`；近空页阈值 20 字、导航页跳过 | `src/services/epubProcessor.ts:504-528`、`:551-557` |
| 网页：锚点切片按文档顺序，精确匹配 | `src/services/epub/sectionSlice.ts:84-133` |
| 网页：扁平判定、层级推断、边界节点、建树 | `src/services/epub/tocOutline.ts:76-158`、`:181-211` |
| CLI 断点键 = 模型 / 提示词版本 / 类型 / 语言 + 「标题 + 正文」哈希，整本成功后清除 | `src/cli/checkpoint.py:1-7`、`:22-24`、`:40-42` |
| CLI「跳过已处理」只看云端缓存文件名是否存在 | `src/cli/batch_processor.py:192-198`、`:343-346` |
| `lxml` 已作为 ebooklib 的依赖锁定在 `uv.lock` 中 | `uv.lock`（`name = "lxml"`） |
| 项目 `AGENTS.md` 称「CLI 没有 epub-toc 模式」 | `AGENTS.md:142` |

推断 / 未验证：

- 两端 HTML → 文本规则不同，章节正文不会逐字相同；本变更只要求边界一致（首尾 20 字去空白后相同、字数差 ≤2%），能否达到要等夹具实测。
- ebooklib 读出的文档内容与 epubjs `render()` 的输出在锚点 id 上一致——推断（都来自同一 XHTML），夹具会验证。
- 需要 LLM 才能还原层级的书在 CLI 里占多少，未统计；`AGENTS.md` 记的 646 本样本里扁平 225 本，其中多少是 `llmCandidate` 不明。

## Impact

- Affected specs：`batch-cli`（只 ADDED）
- Affected code：`src/cli/chapter_extractor.py`（358 行，EPUB 切章移到新文件 `src/cli/epub_toc.py`，目录还原 `src/cli/toc_outline.py`）、`src/cli/config.py`、`src/cli/checkpoint.py`、`pyproject.toml`（显式声明 `lxml`）；网页端只加读取共享夹具的测试
- 优先级：P1。被依赖：`add-source-locator`（CLI 产出的书可按标题映射）
- 非目标：CLI 思维导图；CLI `normal` 模式与网页对齐（两端 `normal` 语义本就不同）；CLI PDF 切章对齐（CLI 不读 PDF 目录，另立变更）；两端章节正文逐字一致；CLI 镜像 LLM 目录层级判定；`update-extraction-fidelity` 的表格 / 图片 / 公式规则
