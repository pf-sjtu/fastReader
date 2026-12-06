## 1. 共享夹具

- [x] 1.1 `tests/fixtures/epub-toc/cases.json`：`mobi-anchors`、`anchor-prefix`、`depth-boundary`、`flat-numbered`、`flat-unnumbered`、`nav-page`、`skip-ack`（另加 `skip-ack-keep`、`flat-numbered-no-restructure`、`html-fallback`）；期望值由网页现有实现生成，已核对章数与标题
- [x] 1.2 `tests/fixtures/toc-outline/cases.json`：标题序列 / 层级 / 建树 / 分类的期望（用例参照 `tocOutline.test.ts`，另补充小数、罗马、中文序号等），由网页 `tocOutline.ts` 生成
- [x] 1.3 网页测试 `tests/services/epubTocParity.test.ts` 读取两份夹具（jszip 组装、真 epubjs），61 项通过

## 2. CLI 切片与区间

- [x] 2.1 `pyproject.toml` 显式声明 `lxml`（已在 `uv.lock` 中，无新增安装）
- [x] 2.2 新建 `src/cli/epub_slice.py`（文档解析、锚点精确查找、按文档顺序切片转文本、导航页判定）；区间计划与提取在 `src/cli/epub_toc.py`
- [x] 2.3 移植区间计划：区间右界、结束锚点、目标层级过滤与边界节点、输出序号、20 / 100 字阈值
- [x] 2.4 `chapter_extractor.py` 的 `epub-toc` 改走新实现；旧 `_chapters_from_toc` 保留为旧切章分支（`legacy_split`）

## 3. 目录还原与选项

- [x] 3.1 新建 `src/cli/toc_outline.py`：`classify_label`、`infer_outline`、`build_outline_tree`；读 `toc-outline` 夹具
- [x] 3.2 `config.py` 读取 `epubTocRestructure`、`skipNonEssentialChapters`，非布尔值时报错；`llmCandidate` 的书逐本告警

## 4. 断点

- [x] 4.1 `checkpoint.py` 写入 `splitVersion: 2`；读到没有该字段且已有记录的旧断点时让本书走旧切章并记日志
- [x] 4.2 pytest：旧断点续跑 0 次重复章节调用；`skipProcessed` 下已有产物的书仍被跳过

## 5. 收尾

- [ ] 5.1 `uv run pytest -q`（tests/python 全量已通过，见报告）、`pnpm test` 与 `pnpm build`（交主代理统一跑）
- [ ] 5.2 本机用一本自有的 Mobi 转 EPUB 书（不入库）对比两端章节列表（需真实书籍，未做）
- [x] 5.3 更新项目 `AGENTS.md`：CLI 的 `epub-toc` 已与网页对齐（LLM 层级判定除外）及共享夹具位置；同步 `src/cli/chapter_extractor.py` 文件头说明
