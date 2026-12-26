## 1. 探针与夹具

- [x] 1.1 `tests/services/pdfExtraction.test.ts` 在 Node 用 pdfjs-dist legacy 实读无嵌入字形的 Type0 / Identity-H 字体。提供 FontDescriptor 和 ToUnicode 后，中文逐字一致，10pt 字宽合计 170pt，基线起点为 (72, 700)。设计第 2 节的探针结论记在此处。
- [x] 1.2 `tests/helpers/pdfFixture.ts` 按版面描述生成 PDF 字节（Helvetica、Type0、坐标、字号及含 `XYZ` 纵坐标的目录）。16 个用例共用同一套期望，分别跑文本项与真实 PDF。
- [x] 1.3 `tests/fixtures/pdf-extraction/cases.json`：spec 中引用的全部用例（`cjk-line`、`mixed-line`、`indent-paragraphs`、`cross-page`、`cross-page-closed`、`running-header`、`odd-even-header`、`repeated-body-line`、`two-column`、`single-column-with-gap`、`hyphenation`、`footnote-cross-page`、`outline-mid-page`、`numbered-list`、`heading-detect`）（另加 `figure-caption-bottom`）

## 2. 几何层

- [x] 2.1 新建 `src/services/pdf/textLayout.ts`：文本项 → 行记录（基线、字号、左右边界、页号），行内 CJK 不插空格
- [x] 2.2 双栏判定与阅读顺序
- [x] 2.3 目录目标解析出纵坐标（`XYZ` / `FitH` / `FitBH`），起始页按坐标切分

## 3. 文本层（纯函数）

- [x] 3.1 新建 `src/services/pdf/paragraphs.ts`：分段与跨页续接
- [x] 3.2 页眉页脚与页码去除（全书统计）
- [x] 3.3 断词合并；脚注外移到章末并标页码
- [x] 3.4 为每章记录段落起始页号

## 4. 接入与版本

- [x] 4.1 `pdfProcessor.ts` 改为调用两层模块；旧的空格拼接保留为版本 1 分支；`smart` 模式标题检测只看页首 3 行并结合字号
- [x] 4.2 处理元数据新增 `extractionVersion`（若 `update-extraction-fidelity` 已实现则复用）
- [x] 4.3 续跑与批量重跑按记录版本提取；`batchItem.ts` 对 `isPartial` 的书沿用旧版本
- [x] 4.4 开始处理时，对记录版本较旧的书弹出二选一确认框，默认「沿用原提取」，另一项写明「重新处理会重新计费」并显示 `estimateRun` 预估
- [x] 4.5 `tests/components/pdfCloudOpen.test.tsx` 走书库 `useBookProcessing.loadCloudCacheByFileName` 入口。无版本和版本 1 均展示已有总结，未调用 AI，WebDAV 和历史写入在测试内隔离。`tests/extractionVersion.test.ts` 验证版本 1 续跑全部命中。

## 5. 收尾

- [x] 5.1 `pnpm test` 与 `pnpm build` 通过；`uv run pytest -q` 通过
- [x] 5.2 `node tests/tour/pdfTextLayer/run.mjs` 在 390px 实测版本确认框 `scrollWidth === clientWidth`，保留 `grid-cols-1` 且子项不越过视口右边缘。
- [ ] 5.3 用本机自有 PDF（不入库）抽查 3 本：中文单栏、英文论文双栏、带脚注的学术书，记录误判并调整阈值（需用户本机 PDF）
- [x] 5.4 更新项目 `AGENTS.md`：PDF 两层提取结构、提取版本规则
