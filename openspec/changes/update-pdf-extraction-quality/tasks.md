## 1. 探针与夹具

- [ ] 1.1 探针：在 vitest（Node）里用 pdfjs-dist legacy 构建对一份现场生成的 PDF 调用 `getTextContent`，确认中文（Type0 / Identity-H + `ToUnicode`，不嵌入字形）的文本与宽度正确；结论回填 design 第 2 节（未做：夹具改为直接构造 pdf.js 的 textContent 项，真 pdf.js 能否吐出同样的项仍未验证，由 5.3 真书抽查兜底）
- [ ] 1.2 `tests/helpers/pdfFixture.ts`：按版面描述生成 PDF 字节（拉丁文 Helvetica、中文 Type0），支持坐标、字号、目录项（含 `XYZ` 纵坐标）（只做一半：按版面描述生成 textContent 项与伪造的 PDFDocumentProxy，支持坐标、字号、拆项、目录 `XYZ`；不生成 PDF 字节）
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
- [ ] 4.5 回归用例：打开已处理的 PDF 不产生任何 AI 调用；版本 1 续跑时章节缓存全部命中（只做一半：「版本 1 续跑缓存全部命中」已锁死在 `tests/extractionVersion.test.ts`；「打开不调 AI」沿用既有云端加载路径，未新增端到端用例）

## 5. 收尾

- [ ] 5.1 `pnpm test` 与 `pnpm build` 通过；`uv run pytest -q` 通过（CLI 未改，确认无回归）（由主代理统一跑全量）
- [ ] 5.2 确认框在 390px 下检查：`scrollWidth === clientWidth`，保留 `grid-cols-1`（需浏览器实测；组件用 `AlertDialogContent` 基类，未覆盖 `grid-cols-1`）
- [ ] 5.3 用本机自有 PDF（不入库）抽查 3 本：中文单栏、英文论文双栏、带脚注的学术书，记录误判并调整阈值（需用户本机 PDF）
- [x] 5.4 更新项目 `AGENTS.md`：PDF 两层提取结构、提取版本规则
