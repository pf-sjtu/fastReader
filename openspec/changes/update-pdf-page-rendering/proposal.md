# Change: PDF 原文只渲染要看的页

## Why

打开 PDF 的一章时，系统先把整章每一页依次渲染成画布，全部完成才显示。从总结点回第 90 页的原文，要等前 89 页画完。换章后旧任务只丢弃结果，渲染仍在继续。

## What Changes

- 先渲染目标页，其余页按需渲染，最多保留前后各一页。
- 换章、关闭时取消渲染并释放画布。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 整章逐页等待 | `src/services/pdfProcessor.ts:194-208` |
| 每页都分配画布 | `src/services/pdf/pageContent.ts:78-97` |
| 阅读器等整章完成后才定位 | `src/components/PdfReader.tsx:142-172`、`:200-212` |
| 已登记为缺陷 | `docs/roadmap.md` 已知缺陷第 20 条 |

推断 / 未验证：按 600×800 的页面、1.5 倍渲染估算，100 页的原始像素约 412 MiB。这是算术结果，不是实测内存。

## Impact

- Affected specs：`source-reader`（新增需求；该能力由 `update-epub-source-navigation` 首次定义，须在其后归档）
- Affected code：`src/services/pdfProcessor.ts`、`src/services/pdf/pageContent.ts`、`src/components/PdfReader.tsx`
- 优先级：P2
- 依赖：`add-pdf-text-layer`（文本层仍只为当前页创建）
- 已处理的书：不改提取文本与章节缓存键
- 非目标：连续滚动阅读；缩略图
