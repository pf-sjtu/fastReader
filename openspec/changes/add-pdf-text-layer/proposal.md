# Change: PDF 原文叠加文本层——可选字、可复制、可在页内高亮

## Why

PDF 原文目前只是画布图片：不能选字、不能复制一句话去核对，`add-source-locator` 的定位与书内搜索的命中只能翻到「那一页」，无法指出页上的哪几行。查阅原文的基本动作在 PDF 上缺一半。

## What Changes

- 向 `source-reader` 追加 PDF 需求：在当前显示页的画布上叠加 pdf.js 文本层，文字可选、可复制。
- 文本层**只为当前显示页**渲染，翻页即销毁上一页的文本层；不改「一次显示一页」的现有翻页方式。
- 面板宽度变化、窗口缩放后文本层与画布重新对齐。
- 页内高亮：`add-source-locator` 的定位符与 `add-in-book-search` 的命中落在某页时，在文本层上高亮对应文字；找不到对应文字时只翻到该页，不画错位置。
- 没有文字的页（图片页、夹在文字 PDF 里的扫描页）明确标注「本页没有文字层」，不提供选字与高亮。

文本层直接用 pdf.js 的页面文本，**不依赖**提取质量；不改提取、不改章节缓存键，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| PDF 原文一次显示一页画布，靠上一页 / 下一页按钮翻页，没有文本层 | `src/components/PdfReader.tsx:164-200`、`:253-258` |
| 画布按 `scale: 1.5` 渲染，显示时用 CSS `max-width: 100%; height: auto` 缩放 | `src/services/pdfProcessor.ts:595-600`、`src/components/PdfReader.tsx:177-178` |
| 打开一章时先把该章**全部页**依次渲染成画布再显示 | `src/services/pdfProcessor.ts:622-635`、`src/components/PdfReader.tsx:142` |
| 每页已调用 `getTextContent()`，但只拼成纯文本字符串、丢掉位置信息 | `src/services/pdfProcessor.ts:591-592`、`:96-106` |
| worker 以 `?url` 资源方式配置；CSP 允许 `worker-src 'self' blob:` 与内联样式 | `src/services/pdfProcessor.ts:1-3`、`:8-10`、`public/_headers:4` |
| 项目使用的 pdfjs-dist 5.4.530 导出 `TextLayer`（`textContentSource / container / viewport`，有 `update` 与 `textDivs`） | `package.json:54`、`node_modules/pdfjs-dist/types/src/display/text_layer.d.ts:33`、`:55`、`:66`、`:77` |
| pdf.js 文本层样式在 `web/pdf_viewer.css` 的 `.textLayer`，依赖 `--total-scale-factor` 等 CSS 变量 | `node_modules/pdfjs-dist/web/pdf_viewer.css:885-905` |
| 整本都没有文字的 PDF 在提取阶段就报错，进不了原文面板 | `src/services/pdfProcessor.ts:405-406` |
| PDF 的块是「章内页序号」（`add-source-locator` 的定义） | `openspec/changes/add-source-locator/design.md:34` |
| 现有 PDF 单测全部 mock 掉 pdfjs-dist；真实浏览器验收可参照 `tests/tour/richDemo/` | `tests/services/pdfProcessor.test.ts:14-17` |

推断 / 未验证：

- 「没有文字层」在本应用里只会出现在**部分页**是图片的 PDF 上（整本扫描件进不来），推断自 `:405-406`，未用真书验证。
- `--total-scale-factor` 等变量名以 5.4.530 为准；升级 pdfjs-dist 时可能变化，任务 2.3 用对齐验收守住。
- 文本层在 CJK 竖排、旋转页上的对齐未验证，本变更只承诺横排、未旋转页。
- 「全部页先渲染」对大章节的内存与首屏时间影响未量化；本变更不改它，记为发现交主代理决定。

## Impact

- Affected specs：`source-reader`（ADDED，capability 由 `update-epub-source-navigation` 新建）
- Affected code：`src/components/PdfReader.tsx`、`src/services/pdfProcessor.ts`（`getPageContent` 保留页面对象 / 文本内容供文本层用）、新增 `src/components/pdf/PdfTextLayer.tsx`、`src/index.css`（只引入 `.textLayer` 必要规则）
- 优先级：P2
- 依赖：`update-epub-source-navigation`（`source-reader` capability）、`add-source-locator`（PDF 定位符、跳到原文位置、原文三态）。引用：`add-in-book-search` 的命中。被依赖：`add-source-highlights`（PDF 原文划线）
- 与 `update-pdf-extraction-quality` 的关系：文本层只管显示与选区，不读提取结果，两者互不依赖；但段落级定位要等那边重建段落边界，在此之前页内高亮靠引文匹配、块仍是「页」
- 非目标：OCR（见 `add-scanned-pdf-ocr`）、PDF 注释层与内链、连续滚动 / 双页、缩放控件、改动「全部页先渲染」的加载方式
