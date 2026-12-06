## 1. 夹具

- [x] 1.1 写脚本 `tests/fixtures/source-reader/make-pdf.mjs`，运行时生成（不入库二进制）最小 PDF：第 1 页若干行 ASCII 文字（标准 Helvetica 字体，含跨行句子）、第 2 页只有图形无文本项、第 3 页约 5000 个文本项（`tests/services/pdfFixture.test.ts` 用真 pdf.js 核对三页结构）
- [ ] 1.2 新增 `tests/tour/pdfTextLayer/`（仿 `tests/tour/richDemo/`，真实浏览器 + 生产 CSP），加载夹具 PDF 渲染 `PdfReader`（需浏览器实测）

## 2. 文本层

- [x] 2.1 `pdfProcessor` 为当前页提供 pdf.js 页面对象 / 文本内容与 viewport，不再只给纯文本字符串（`getPageContent` 另返回 `pdfPage / pdfText / viewport`，提取正文字符串不变）
- [x] 2.2 新增 `src/components/pdf/PdfTextLayer.tsx`：用 pdf.js `TextLayer` 渲染当前页，翻页时 `cancel` 并移除旧层
- [x] 2.3 用 `ResizeObserver` 跟随画布显示尺寸更新缩放变量（以 5.4.530 的 `--total-scale-factor` 等为准），主题切换不重建（对齐偏差 ≤ 1px 的实测见 4.2）
- [x] 2.4 `src/index.css` 只引入 `.textLayer` 必要规则，选区色用语义 token；`designSystem` 守卫如需例外登记理由（无需例外）
- [x] 2.5 没有文本项的页显示「本页没有文字层，无法选字」

## 3. 页内高亮

- [x] 3.1 把文本层各文本项拼成页文本并记录偏移，复用 `createNoteResolver` 做三级匹配，结果映射回文本项区间
- [ ] 3.2 接 `add-source-locator` 的「跳到原文位置」（PDF 块 = 章内页序号）与 `add-in-book-search` 的命中；找不到时提示「只定位到页」（定位符已接；书内搜索命中需 w4-search 的跳转经 `jumpTarget.locator.quote` 传入，未验证）

## 4. 验收

- [x] 4.1 单测：文本层数量上限（快速翻页后为 1）、页文本偏移映射、找不到引文时不高亮
- [ ] 4.2 tour 验收：复制结果、600px → 390px 后对齐偏差 ≤ 1px、5000 项页 500ms 内可选字、跨行高亮（需浏览器实测）

## 5. 收尾

- [ ] 5.1 `pnpm test` 与 `pnpm build` 通过（相关定向测试已过；全量由主代理跑）
- [ ] 5.2 390px 下检查原文面板无横向溢出（`scrollWidth === clientWidth`）、标注不遮挡画布（需浏览器实测）
- [x] 5.3 更新项目 `AGENTS.md`：PDF 文本层只为当前页渲染、对齐靠缩放变量、页内高亮复用引文三级定位（条目已写在 `.tmp/wave4-agents-add-pdf-text-layer.md`，待主代理合并）
