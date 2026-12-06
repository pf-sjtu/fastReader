## 1. 夹具

- [x] 1.1 `tests/fixtures/epub-fidelity/cases.json`：每条用例给出章节 XHTML 片段与期望文本（`table-basic`、`table-span`、`table-layout`、`table-nested`、`figure-caption`、`img-alt`、`img-noise`、`math-tex`、`math-alttext`、`illustration-page`、`plain-only`）（另加 `table-escape`、`math-plain`；`v1` 字段是变更前代码的实际输出）
- [x] 1.2 测试里用 jszip 现场把用例组装成 EPUB、走真 epubjs（参照 `tests/services/epubProcessor.mobiAnchors.test.ts`），不入库二进制

## 2. 转换规则

- [x] 2.1 新建 `src/services/epub/tableText.ts`：表格 → 网格（展开 colspan / rowspan）→ GFM；排版表格判定；嵌套表格退化
- [x] 2.2 `fragmentToText` 增加 `version` 参数：版本 2 处理 `table`、`img` / `figure`、`math`，版本 1 保持现有行为逐字不变
- [x] 2.3 占位文字单独计数，近空页与成章阈值只看正文长度
- [x] 2.4 纯 DOM 单测：每条夹具在版本 1、2 下的输出；`plain-only` 两版本相同

## 3. 阅读面板与版本

- [x] 3.1 回归测试：`getChapterHTML` 对夹具书的输出与变更前快照逐字节相同
- [x] 3.2 处理元数据 `extractionVersion`（若 `update-pdf-extraction-quality` 已实现则复用字段与确认框）
- [x] 3.3 续跑与批量重跑按记录版本提取；对旧版本的书在开始处理时给出二选一确认框，默认沿用原提取，另一项写明「重新处理会重新计费」并显示预估
- [ ] 3.4 回归用例：打开已处理的 EPUB 不产生任何 AI 调用（未新增端到端用例；「版本 1 章节正文与缓存键不变、全部命中」已锁死在 `tests/extractionVersion.test.ts`）

## 4. 收尾

- [ ] 4.1 `pnpm test` 与 `pnpm build` 通过；`uv run pytest -q` 通过（由主代理统一跑全量）
- [ ] 4.2 确认框在 390px 下检查（需浏览器实测）
- [x] 4.3 更新项目 `AGENTS.md` 的 EPUB 段落：保真规则只作用于纯文本、提取版本规则
