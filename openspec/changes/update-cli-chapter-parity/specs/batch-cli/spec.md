## ADDED Requirements

### Requirement: CLI 按目录锚点切章

`chapterDetectionMode` 为 `epub-toc` 时，CLI SHALL 按目录项的锚点切章：每章内容为从本章锚点（含）到下一目录项锚点（不含）之间的文档内容，跨文件时按 spine 区间聚合；锚点按 id 或 name 精确匹配，MUST NOT 做子串匹配。同一 spine 文件里的多个目录项 MUST 各自成章，不得只保留第一个。

#### Scenario: Mobi 风格的多章单文件

- **GIVEN** 夹具 `tests/fixtures/epub-toc/cases.json` 的 `mobi-anchors`：2 个 spine 文件、5 个目录项，锚点是空 `<span id>`，标题在其后继兄弟里
- **WHEN** CLI 以 `epub-toc`、`epubTocDepth: 1` 提取
- **THEN** 得到 5 章，标题与目录项一致
- **AND** 每章不包含下一章标题之后的内容

#### Scenario: 相似锚点

- **GIVEN** 夹具 `anchor-prefix`：同一文件里有 `ch1` 与 `ch10` 两个锚点
- **WHEN** CLI 切 `ch1` 这一章
- **THEN** 起点是 id 恰为 `ch1` 的元素

### Requirement: CLI 区间计划与网页一致

CLI SHALL 采用与网页相同的区间规则：只输出目标层级的目录项，更浅的条目与「部 / 篇」边界节点只作区间边界不成章；同文件下一条目的锚点截断本章；区间内整页都是链接的导航页（起始页除外）跳过；区间内正文不足 20 字的页跳过；正文不足 100 字的章不输出。CLI MUST 读取处理选项里的 `skipNonEssentialChapters`（缺省为真），只在其为真时按跳过词表丢弃章节。

#### Scenario: 浅层条目作边界

- **GIVEN** 夹具 `depth-boundary`：章下有节，`epubTocDepth: 2`，下一章的标题页与上一章最后一节在同一文件
- **WHEN** CLI 提取
- **THEN** 上一章最后一节不包含下一章的标题页内容

#### Scenario: 不跳过非核心章节

- **GIVEN** 导出配置里 `skipNonEssentialChapters: false`，书里有一章「致谢」
- **WHEN** CLI 提取
- **THEN** 「致谢」作为一章输出，与网页一致

### Requirement: CLI 扁平目录还原

CLI SHALL 移植网页的扁平目录判定与层级推断算法：目录全部为一层且不少于 10 条时推断层级；推断结果为「有把握」或「无 LLM 时仍可采用」时按推断层级切章，否则保持扁平。CLI MUST NOT 调用模型判定目录层级；对网页会请求 LLM 判定的书，CLI MUST 逐本输出告警，说明「目录层级需 LLM 判定，CLI 按扁平处理，与网页可能不一致」。CLI MUST 读取处理选项里的 `epubTocRestructure`（缺省为真），为假时不还原。

#### Scenario: 编号目录还原

- **GIVEN** 夹具 `flat-numbered`：40 条扁平目录，「第N章」与「N.M」节交替出现
- **WHEN** CLI 以 `epub-toc`、`epubTocDepth: 1` 提取
- **THEN** 输出的章节数等于「第N章」条目数，与网页对同一夹具的输出相同

#### Scenario: 需要 LLM 的书

- **GIVEN** 夹具 `flat-unnumbered`：35 条无编号的扁平目录
- **WHEN** CLI 提取
- **THEN** 按扁平切章，日志出现上述告警，没有任何模型调用

#### Scenario: 层级推断契约

- **GIVEN** 夹具 `tests/fixtures/toc-outline/cases.json`（标题序列与期望的 `levels`、`confident`、`llmCandidate`、`applyWithoutLlm`）
- **WHEN** 网页 `inferOutline` 与 CLI 对应函数分别读取
- **THEN** 两端对每条用例的输出完全相同

### Requirement: 两端共用切章夹具

切章规则的契约 SHALL 以 `tests/fixtures/epub-toc/cases.json` 为准：每条用例描述 spine 文件、目录与选项，并给出期望的章标题、顺序与每章首尾各 20 字。网页测试与 CLI 测试 MUST 都读取该文件、各自现场组装 EPUB 并断言：章数与标题逐条相同；每章首尾 20 字去除空白后相同；每章字数与期望相差不超过 2%。

#### Scenario: 夹具变更

- **WHEN** 有人修改网页的切章规则并更新夹具期望
- **THEN** 若 CLI 未同步修改，`uv run pytest -q` 失败

### Requirement: CLI 切章变化不重新付费

CLI SHALL 在断点文件中记录切章版本。处理一本书时若存在没有该记录的旧断点，CLI MUST 对这本书沿用旧切章直到整本成功，并在日志中写明沿用的原因与可复用的章数。「跳过已处理」规则 MUST 保持只依据云端产物是否存在，已有云端产物的书 MUST NOT 因切章变化被重新处理。

#### Scenario: 已有云端产物的书

- **GIVEN** `skipProcessed: true`，某书已有 `{名}-完整摘要.md`
- **WHEN** 本变更上线后运行批量
- **THEN** 这本书被跳过，没有任何模型调用

#### Scenario: 部分完成的书

- **GIVEN** 某书在旧版本下完成了 12 章，断点文件没有切章版本
- **WHEN** 本变更上线后再次处理这本书
- **THEN** 使用旧切章，12 章全部命中断点，只对剩余章节调用模型
- **AND** 日志写明「沿用旧切章以复用 12 章断点」

### Requirement: CLI 不支持项的启动校验

本变更新增的选项 SHALL 沿用现有启动校验风格：`chapterDetectionMode` 不在支持列表内时报错并列出支持值；`epubTocRestructure`、`skipNonEssentialChapters` 不是布尔值时报错；PDF 使用 `epub-toc` 时只告警并按 `normal` 处理。

#### Scenario: 非法选项

- **GIVEN** 配置里 `epubTocRestructure: "maybe"`
- **WHEN** 运行 CLI
- **THEN** 启动校验报错「epubTocRestructure 必须是 true 或 false」，不开始处理
