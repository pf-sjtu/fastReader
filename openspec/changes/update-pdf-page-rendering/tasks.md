## 1. 渲染

- [x] 1.1 页码范围与渲染分离：总页数由 `startPage` / `endPage` 得出，先解析定位目标再取画布
- [x] 1.2 目标页优先，空闲时预渲染相邻页，超出范围即释放
- [x] 1.3 换章、关闭、快速翻页时取消渲染；取消不作为错误显示
- [x] 1.4 单页渲染失败只影响该页，可重试

## 2. 验证

- [x] 2.1 `makePdf()` 保留 3 页，`makePdf(100)` 的 Chromium 实测首屏前只请求 90，依次请求 90、89、91、10、9、11，渲染共 6 次，峰值 3 张，关闭后 0 张。`tests/components/pdfTextLayer.test.tsx` 强制换章及关闭后返回旧结果，验证旧画布归零、无迟到展示。`tests/services/pdfProcessor.test.ts` 验证在途任务实际收到 cancel。
- [x] 2.2 `node tests/tour/pdfTextLayer/run.mjs` 验证对齐、搜索与跨行高亮，`tests/notes/pdfSourceNotes.test.tsx` 回归原文划线。
- [x] 2.3 `pnpm test`、`pnpm build` 通过
