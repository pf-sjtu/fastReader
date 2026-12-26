## 1. 夹具

- [x] 1.1 写脚本 `tests/fixtures/source-reader/make-pdf.mjs`，运行时生成（不入库二进制）最小 PDF：第 1 页若干行 ASCII 文字（标准 Helvetica 字体，含跨行句子）、第 2 页只有图形无文本项、第 3 页约 5000 个文本项（`tests/services/pdfFixture.test.ts` 用真 pdf.js 核对三页结构）
- [x] 1.2 `node tests/tour/pdfTextLayer/run.mjs` 用 Vite 在内存构建，Playwright Chromium 按 `public/_headers` 应用生产 CSP，加载合成 PDF、真实 worker、`PreviewPanel` 与 `PdfReader`。

## 2. 文本层

- [x] 2.1 `pdfProcessor` 为当前页提供 pdf.js 页面对象 / 文本内容与 viewport，不再只给纯文本字符串（`getPageContent` 另返回 `pdfPage / pdfText / viewport`，提取正文字符串不变）
- [x] 2.2 新增 `src/components/pdf/PdfTextLayer.tsx`：用 pdf.js `TextLayer` 渲染当前页，翻页时 `cancel` 并移除旧层
- [x] 2.3 用 `ResizeObserver` 跟随画布显示尺寸更新缩放变量（以 5.4.530 的 `--total-scale-factor` 等为准），主题切换不重建（对齐偏差 ≤ 1px 的实测见 4.2）
- [x] 2.4 `src/index.css` 只引入 `.textLayer` 必要规则，选区色用语义 token；`designSystem` 守卫如需例外登记理由（无需例外）
- [x] 2.5 没有文本项的页显示「本页没有文字层，无法选字」

## 3. 页内高亮

- [x] 3.1 把文本层各文本项拼成页文本并记录偏移，复用 `createNoteResolver` 做三级匹配，结果映射回文本项区间
- [x] 3.2 页定位符使用章内页序号，搜索按新版提取的段落起始页换算。`searchBook → locatorOfHit → useSourceReader.jumpToSource` 实测跳到第 10 页并高亮「10」，落空时提示「只定位到页」且清除旧高亮。

## 4. 验收

- [x] 4.1 单测：文本层数量上限（快速翻页后为 1）、页文本偏移映射、找不到引文时不高亮
- [x] 4.2 `node tests/tour/pdfTextLayer/run.mjs`（Edge 加 `--edge`）实测拖选及剪贴板得到 `quick brown fox`，600px 和 390px 最大偏差均为 1px，跨行两段高亮正确。大页保留 5000 个非空文本项，4900 个零高度间隔空格还原到词尾。画布显示后可选字单次实测为 Chromium 148 的 399.2ms、Edge 159 的 235.2ms（优化前分别为 848.9ms、706.6ms）。快速翻页至第 50 页，文本层峰值为 1。

## 5. 收尾

- [x] 5.1 `pnpm test` 与 `pnpm build` 通过
- [x] 5.2 Chromium 在 390px 下实测原文面板及滚动区 `scrollWidth === clientWidth`，无文本页的标注在画布下方。
- [x] 5.3 更新项目 `AGENTS.md`：PDF 文本层只为当前页渲染、对齐靠缩放变量、页内高亮复用引文三级定位
