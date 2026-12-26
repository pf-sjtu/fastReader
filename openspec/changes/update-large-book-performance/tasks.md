## 1. 基线与实现

- [x] 1.1 制作 50MB 千章 Markdown、长 EPUB、百页 PDF、650 本书架与多图表摘要的离线基准。
- [x] 1.2 实现浏览器性能基准，补充边界回归并验证「基线显示某阶段单次主线程阻塞超 200ms 或书架连续滚动掉帧」。
- [x] 1.3 实现可取消与语义等价，补充边界回归并验证「解析中切书、禁用 Worker 或滚动到未渲染的搜索命中」。

## 2. 验收

- [x] 2.1 在 plainText、PDF 与 EPUB 解析、LibraryView、MarkdownCard 和图表相关路径逐项验证场景，记录输入、操作、实际结果与未测范围。涉及交互时覆盖桌面、390px 和键盘操作。
- [x] 2.2 运行 `pnpm test`、`pnpm build` 和 `openspec validate update-large-book-performance --strict`，同步使用说明及验收证据。

基准复跑、数据与边界见 [大书浏览器基准](../../../tests/tour/largeBook/README.md)。单 worker 定向 Vitest 133 项、CLI 共享夹具 86 项、定向 ESLint 与本项 OpenSpec 严格校验已通过。全量测试和生产构建由集成主线统一验收。

全量测试、生产构建和严格校验已通过，见[集成验收与限制](../../../docs/wave7.md#验证边界)。
