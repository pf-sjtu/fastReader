# Change: EPUB 提取保真——表格、图片说明与公式不再丢失

## Why

EPUB 正文转纯文本时，表格被拆成每格一行、行列关系全部丢失；图片连替代文本与图题都不留，正文里「如图 3 所示」指向空处；MathML 公式只剩零散的符号。模型拿到的是缺结构的文本，对数据密集或理工类书籍的总结因此失真。

## What Changes

- 新增**表格转 Markdown 表格**：数据表输出为 GFM 表格，合并单元格、嵌套表格、排版用表格各有明确的退化规则。
- 新增**图片文字占位**：保留 `alt` 与 `figcaption`，以 `[图：…]` 形式留在原位；装饰图与文件名式的 `alt` 不输出。
- 新增**公式文本表示**：MathML 优先取 TeX 注解，其次 `alttext`，最后才是逐字文本。
- 明确**只影响送给模型的文本**：阅读面板的 HTML 不变；占位文字不计入「近空页 / 过短章」的长度判断。
- 新增**提取版本与不重新付费**：已有结果的 EPUB 续跑沿用旧规则，只有用户明确选择才换新规则，并提示会重新计费。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| `td` / `th` / `tr` 都在块级元素集合里，每格前后断行 | `src/services/epub/sectionSlice.ts:14-19`、`:155-158` |
| 转文本时只处理文本节点、`br`、块级断行与 `pre`；`img`、`math` 没有特殊处理（`img` 无子节点，什么也不输出） | `src/services/epub/sectionSlice.ts:136-168` |
| 所有 EPUB 章节文本都经 `sectionText` → `fragmentToText` | `src/services/epubProcessor.ts:610-616`、`:619-628` |
| 提取（文本）与阅读面板（HTML）共用区间计划 `planSpineParts` | `src/services/epubProcessor.ts:504-528`、`:544`、`:746` |
| 阅读面板用 `fragmentToHtml` 出 HTML，`fragmentToText` 只用来判断近空页（≥20 字或含图片才保留） | `src/services/epubProcessor.ts:754-761` |
| 提取侧近空页阈值 20 字、成章阈值 100 字 | `src/services/epubProcessor.ts:551`、`:270` |
| 章节缓存键含「标题 + 正文」哈希 | `src/services/pipeline/persistence.ts:88-92` |
| 批量里 `isPartial` 的书会被再次处理 | `src/services/pipeline/batchItem.ts:82` |
| 用 jszip 现场造 EPUB、真 epubjs 的回归测试 | `tests/services/epubProcessor.mobiAnchors.test.ts:1-60` |
| `epub/textExtractor.ts`、`anchorExtractor.ts` 不在主流程上（只被 `epub/index.ts` 再导出） | `src/services/epub/index.ts:24-27`、`src/services/epubProcessor.ts:6-25` |

推断 / 未验证：

- 「表格 / 公式丢结构会让总结失真」只是从文本形态推断，没有评测数据；`add-extraction-eval` 若有理工类样本可量化。
- 中文 EPUB 中带 TeX 注解的 MathML 比例未知，可能多数只有 `alttext` 或图片公式。
- Markdown 表格对模型是否比「每行一行、单元格用 ` | ` 分隔」更好，没有对比；选 GFM 是因为与总结输出格式一致、模型普遍熟悉。

## Impact

- Affected specs：`epub-processing`（只 ADDED）
- Affected code：`src/services/epub/sectionSlice.ts`（190 行，表格转换另建 `src/services/epub/tableText.ts`）、`src/services/epubProcessor.ts`（近空页阈值改为不计占位）、`src/services/metadataFormatter.ts`（与 `update-pdf-extraction-quality` 共用 `extractionVersion`）
- 优先级：P1。无硬依赖；与 `update-pdf-extraction-quality` 共用提取版本字段与确认框
- 非目标：把图片内容送给视觉模型；阅读面板的表格 / 公式渲染改动；CLI 镜像（CLI 用正则转文本，见 `update-cli-chapter-parity` 的说明）；纯文本与 PDF 的表格
