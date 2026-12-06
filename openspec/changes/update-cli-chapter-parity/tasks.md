## 1. 共享夹具

- [ ] 1.1 `tests/fixtures/epub-toc/cases.json`：`mobi-anchors`、`anchor-prefix`、`depth-boundary`、`flat-numbered`、`flat-unnumbered`、`nav-page`、`skip-ack`；期望值先由网页现有实现生成并人工核对
- [ ] 1.2 `tests/fixtures/toc-outline/cases.json`：从 `tests/services/tocOutline.test.ts` 现有用例导出标题序列与期望
- [ ] 1.3 网页测试读取两份夹具（jszip 组装、真 epubjs），确认现有实现全部通过

## 2. CLI 切片与区间

- [ ] 2.1 `pyproject.toml` 显式声明 `lxml`
- [ ] 2.2 新建 `src/cli/epub_toc.py`：文档解析、锚点精确查找、按文档顺序切片转文本（规则照搬 `fragmentToText`）、导航页判定
- [ ] 2.3 移植区间计划：区间右界、结束锚点、目标层级过滤与边界节点、输出序号、20 / 100 字阈值
- [ ] 2.4 `chapter_extractor.py` 的 `epub-toc` 改走新实现；旧 `_chapters_from_toc` 保留为旧切章分支

## 3. 目录还原与选项

- [ ] 3.1 新建 `src/cli/toc_outline.py`：`classify_label`、`infer_outline`、`build_outline_tree`；读 `toc-outline` 夹具
- [ ] 3.2 `config.py` 读取 `epubTocRestructure`、`skipNonEssentialChapters`，非布尔值时报错；`llmCandidate` 的书逐本告警

## 4. 断点

- [ ] 4.1 `checkpoint.py` 写入 `splitVersion: 2`；读到没有该字段的旧断点时让本书走旧切章并记日志
- [ ] 4.2 pytest：旧断点续跑 0 次重复调用；`skipProcessed` 下已有产物的书仍被跳过

## 5. 收尾

- [ ] 5.1 `uv run pytest -q`、`pnpm test` 与 `pnpm build` 通过
- [ ] 5.2 本机用一本自有的 Mobi 转 EPUB 书（不入库）对比两端章节列表
- [ ] 5.3 更新项目 `AGENTS.md`：删除「CLI 没有 epub-toc 模式」的说法，改为 CLI 的 `epub-toc` 已与网页对齐（LLM 层级判定除外）及共享夹具位置；同步 `src/cli/chapter_extractor.py` 文件头说明
