# Change: PDF 文本提取质量——重建行与段落，去页眉页脚，理顺双栏与断行

## Why

PDF 是提炼质量最差的输入：文本项一律用空格拼接，中文字之间被插进空格，行与段落边界全部丢失，页眉、页码、脚注混在正文里，双栏按 pdf.js 的输出顺序交错。模型拿到的是一长串没有结构的文字，溯源与原文查阅也只能精确到「页」。

## What Changes

- 新增**行与段落重建**：用 pdf.js 文本项的坐标、字号与 `hasEOL` 先拼行、再分段；CJK 字符之间不插空格。
- 新增**页眉页脚与页码去重**：页面上下边带里跨页重复的行、单独的页码行不进正文。
- 新增**双栏阅读顺序**：检测到栏间空白时先左栏后右栏。
- 新增**断行合并**：行尾连字符与跨行 / 跨页的段落续接。
- 新增**脚注外移**：页底小字号的脚注从正文流里移出，集中附在章末并加标记（不丢弃，见 design）。
- 新增**有目录时的页内切分**：目录目标带纵坐标时，章节从该页的对应位置起算，而不是整页归属下一章。
- 改进**无目录时的标题检测**（仅 `smart` 模式）：只看页首若干行并结合字号，不再把页内任意编号行当章首；`normal` 模式的 10 页分组不变。
- 新增**提取版本记录**：已有结果的书续跑时沿用旧提取，只有用户明确选择「按新规则重新处理」才换新提取，并提示会重新计费。
- 段落边界重建后，`add-source-locator` 的 PDF 块可从「章内页」细化到「段落」（只引用，不改其需求）。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 文本项按 `str` 取出后用空格拼接，不看坐标与 `hasEOL` | `src/services/pdfProcessor.ts:97-107` |
| 有目录时章节按整页划分：起始页 = 目标页，结束页 = 下一章目标页的前一页 | `src/services/pdfProcessor.ts:292-295` |
| 目录目标只取页引用，不取纵坐标 | `src/services/pdfProcessor.ts:455-478` |
| 无目录时：`smart` 模式才做标题检测，否则按每 10 页一组切分 | `src/services/pdfProcessor.ts:351-378`、`:14` |
| 标题检测的正则带 `m` 标志、作用于整页文本；标题取页首前 100 字 | `src/services/pdfProcessor.ts:498-504`、`:521-525` |
| 读取失败页与无文本时的报错（扫描件提示 OCR） | `src/services/pdfProcessor.ts:400-407` |
| 阅读面板的 `getPageContent` 也调用同一个拼接函数 | `src/services/pdfProcessor.ts:586-592` |
| pdf.js 文本项带 `transform`、`width`、`height`、`hasEOL` | `node_modules/pdfjs-dist/types/src/display/api.d.ts:334-364`（pdfjs-dist 5.4.530） |
| 章节缓存键含「标题 + 正文」哈希 | `src/services/pipeline/persistence.ts:88-92` |
| 批量里 `isPartial` 的书会被再次处理 | `src/services/pipeline/batchItem.ts:82` |
| 处理元数据解析忽略不认识的键，可向后兼容地加字段 | `src/services/metadataFormatter.ts:328-346` |
| 现有 PDF 单测全部 mock 了 pdfjs-dist | `tests/services/pdfProcessor.test.ts:14-17` |
| CLI 的 PDF 用 pypdf 提取、不读目录，已有只支持 ASCII 的造 PDF 辅助函数 | `src/cli/chapter_extractor.py:262-333`、`tests/python/conftest.py:63-89` |

推断 / 未验证：

- 真实 pdf.js（legacy 构建）能在 vitest 的 Node 环境里跑通 `getTextContent`——未实测，任务 1.1 先做探针。
- 不嵌入字形、只带 `ToUnicode` 的 Type0 字体足以让 pdf.js 提取出正确的中文与宽度——未实测，同在 1.1 验证；不行则退到只测纯函数层。
- 页眉页脚、段落、双栏的阈值（见 spec）取自常见版式经验，未在真书上量过；任务 5.3 用用户自有 PDF 本机抽查后回填，不入库。

## Impact

- Affected specs：新增 `pdf-extraction`
- Affected code：`src/services/pdfProcessor.ts`（已 636 行，重建逻辑拆到新文件 `src/services/pdf/textLayout.ts`，不再加长主文件）、`src/services/metadataFormatter.ts`、`src/services/pipeline/batchItem.ts`、单书处理入口的确认框
- 优先级：P1。被依赖：`add-scanned-pdf-ocr`（复用段落重建）、`add-source-locator` 的 PDF 段落级块、`add-summary-traceback` 的 PDF 段落级溯源
- 非目标：OCR（见 `add-scanned-pdf-ocr`）；CLI 的 PDF 提取镜像（CLI 用 pypdf、不读目录，与网页本就切法不同，另立变更）；表格结构识别；PDF 阅读面板的文本层（见 `add-pdf-text-layer`）；分页 / 双栏阅读视图
