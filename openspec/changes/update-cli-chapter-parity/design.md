# Design: CLI 切章与网页对齐

## Context

网页的 `epub-toc` 经过两轮修复（锚点切片、扁平目录还原），CLI 停在「每个 spine 文件一章」。两端切章不一致的直接后果是：CLI 批量写到云端的总结，在网页里与原文章对不上。CLI 已有断点续跑（键含正文哈希）与「云端有同名产物就跳过」两条规则，改切章必须不破坏这两条。

## Goals / Non-Goals

- Goals：同一本书、同样的 `epub-toc` 设置，两端得到相同的章数、标题、顺序与边界；两端由同一份夹具约束。
- Non-Goals：正文逐字一致；`normal` 模式对齐；LLM 层级判定；PDF。

## Decisions

### 1. 切片用 lxml 按文档顺序遍历，不用正则

网页用 DOM Range 切 `[锚点, 下一锚点)`。CLI 用 lxml 解析（已随 ebooklib 安装，本变更把它显式写进 `pyproject.toml`，不新增安装），按文档顺序遍历元素，从起点元素开始、遇到终点元素停止，块级 / 跳过 / `br` / `pre` 规则照搬 `fragmentToText`。解析失败时退回 HTML 宽松解析，与 `parseSectionDoc` 一致。

- 备选：继续正则。否决：空 `<span id>` 锚点、嵌套容器里的终点锚点正是正则处理不了的情形。

### 2. 区间计划逐条移植，常量对齐

`computeSpineRangeEnds`、`computeEndAnchors`、`planSpineParts`、目标层级过滤（浅层只作边界、`boundaryOnly` 不成章）、输出序号、近空页 20 字、成章 100 字、导航页判定全部移植，阈值与网页一致。CLI `epub-toc` 模式不再使用 `MIN_RAW_BYTES = 200`。

### 3. 目录还原只移植算法

`classifyLabel`、`inferOutline`、`buildOutlineTree` 移植为 `src/cli/toc_outline.py`，共用夹具 `tests/fixtures/toc-outline/cases.json`（标题序列 → `levels / confident / llmCandidate / applyWithoutLlm`）。采用规则与网页「没有 LLM 时」相同：`confident` 或 `applyWithoutLlm` 才用算法层级，否则保持扁平。

不镜像 LLM：CLI 无人值守，每本书额外一次模型调用不在用户预期内；而且网页的 LLM 结果只缓存在本机，CLI 拿不到，镜像了也不保证两端一致。代价：对 `llmCandidate` 的书，网页（有凭据时）可能还原出层级而 CLI 保持扁平，两端切章不同。CLI 对这类书逐本告警，写明「目录层级需 LLM 判定，CLI 按扁平处理，与网页可能不一致」。

### 4. 两端共用的切章夹具

`tests/fixtures/epub-toc/cases.json` 每条用例描述一本书的结构（spine 文件的 XHTML、NCX 目录、`epubTocDepth`、`epubTocRestructure`、`skipNonEssentialChapters`）与期望（章标题、顺序、每章首尾 20 字）。网页测试用 jszip 组装、走真 epubjs；CLI 测试用标准库 `zipfile` 组装、走 ebooklib。夹具不含二进制。

### 5. 断点：旧断点沿用旧切章

断点文件新增 `splitVersion: 2`。处理一本书前若发现已有断点且没有该字段（旧版），本书沿用旧切章直到整本成功（断点随之清除），日志写明「沿用旧切章以复用 N 章断点」。旧切章即现有 `_chapters_from_toc`，保留为一个分支，不再演进。

- 为什么：断点键含正文哈希，换切章后旧断点全部失效，部分完成的书会对已完成章节重新付费。
- 备选：启动时列出受影响的书并要求确认。否决：批量常在计划任务里无人值守运行。

「跳过已处理」只看云端文件名，切章变化不影响它：已有云端产物的书照旧跳过，不会因本变更重跑。

## Risks / Trade-offs

- 旧的 CLI 产物仍是旧切章，网页里依然对不上；它们不会被重跑，由 `add-source-locator` 标为「未映射」。用户若想对齐，需要关闭 `skipProcessed` 主动重跑，并承担费用。
- 两套实现长期可能漂移。缓解：共享夹具是唯一事实来源，网页改切章规则时必须同时更新夹具。

## Migration Plan

无数据迁移。旧断点按第 5 节处理；新断点带版本号。

## Open Questions

- CLI `normal` 模式是否也应对齐网页？两端 `normal` 语义不同（网页按无锚点目录项、CLI 按 spine），先不动。
