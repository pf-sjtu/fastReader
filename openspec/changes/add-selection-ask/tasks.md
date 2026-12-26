## 1. 选区读取

- [ ] 1.1 在 Chrome、Firefox、Safari 上实测 EPUB 原文（开放的 Shadow DOM）中的选区读取：`getComposedRanges`、`shadowRoot.getSelection`、`document.getSelection` 各自的结果，确定兼容写法并记入 `proposal.md`
- [x] 1.2 抽出「读选区 → 文本、所在章、来源（总结 / 原文）、屏幕位置」的函数，总结卡片与原文页签共用
- [x] 1.3 原文页签在影子树宿主上监听选区事件，用 `source-locator` 的块定义求出选区所在块（监听复用 `SourceSelectionToolbar`；所在块在发送时由 `selectionAsk.resolveSelectionMaterial` 经 `makeLocator`/`splitBlocks` 求出）

## 2. 工具条

- [x] 2.1 `SelectionToolbar` 增加「问 AI」「解释」；在原文页签里只显示这两个按钮（原文页签已经有 add-source-highlights 的划线 / 批注，现在是四个按钮共用一条工具条）
- [x] 2.2 按按钮数调整工具条宽度，并在 390px 下检查（总结、原文两处）
- [x] 2.3 i18n：zh、en 同步补文案

## 3. 问书接入

- [x] 3.1 `studyStore.ask` 增加可选的选区上下文；材料强制包含所在章，并计入问书预算
- [x] 3.2 选区截断函数与夹具 `tests/fixtures/selection-ask/truncate-cases.json`：含句末标点、无标点、中英混排、恰好 1000 字
- [x] 3.3 `AskPanel` 的附带区（可移除）、「解释」预填、提问气泡显示选区；发送前预估包含选区
- [x] 3.4 原文章未映射、PDF 无文本层的退化用例

## 4. 收尾

- [x] 4.1 `pnpm test` 与 `pnpm build` 通过
- [x] 4.2 在 390px 下检查工具条与问书附带区
- [x] 4.3 更新项目 `AGENTS.md` 的选区工具条说明（新增的动作、原文页签的选区读取方式）
