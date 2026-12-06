# Change: 章节处理附带书级上下文快照（默认关闭）

## Why

章节总结时模型只看到本章标题与正文，不知道书名、作者、全书目录，也不知道前面章节已经确定的人物与术语写法，于是同一人物在不同章里写法不一、章节作用判断失准。`add-reader-workspace` 里写过「上下文感知的章节处理」，但从未实现（10.10 列为未做）；原文还要求「取启动时已完成章节的快照」，这在并发下不确定，会让缓存键不稳定。本变更重新写清楚这条需求，并把确定性与费用说透。

## What Changes

- 新增**书级上下文快照**：书名、作者、全书章节目录与当前章位置，以及来自「种子章」的已归并规范实体名。
- 新增**缓存友好的提示词顺序**：静态指令 → 本书快照 → 本章位置、标题、正文；不改提示词模板文本。
- 新增**确定性规则**：实体部分只来自固定的前 K 章（种子章），按章节顺序归并后冻结，不随并发完成顺序变化（见 design）。
- 新增**开关，默认关闭**：关闭时提示词与章节缓存键与现在逐字相同；开启后缓存键不同，已处理的书不受影响，再处理会提示重新计费。
- 新增**费用预估**：开启时运行前预估计入快照带来的输入增量。
- 写明**默认开启的判定条件**，由 `add-extraction-eval` 的评测结果决定。
- CLI 不镜像；导出配置里开启该项时 CLI 启动时给出告警（见 design）。

`add-reader-workspace` 的 `processing-v3` 增量里原有一条同名需求，它从未实现，已在 2026-12-06 归档前从增量中删除，没有进入 `openspec/specs/processing-v3/spec.md`；以本变更为准。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 原需求要求附带书级上下文、取「启动时已完成章节」的快照 | 归档前的增量（git 历史：`openspec/changes/add-reader-workspace/specs/processing-v3/spec.md:3-8`，提交 `902b89c` 及更早） |
| 书级上下文快照与缓存友好排序标为未做 | `openspec/changes/archive/2026-12-06-add-reader-workspace/tasks.md:95`（10.10） |
| `add-reader-workspace/design.md` 没有关于该需求的段落 | `openspec/changes/archive/2026-12-06-add-reader-workspace/design.md`（全文标题 `:1-70`） |
| 章节提示词只有 `{{title}}`、`{{content}}` 两个变量，且已是「静态指令在前、本章在后」 | `src/services/ai/promptInputs.ts:69-74`、`src/services/prompts/config/v3-prompts.yaml:27-32`、`:66-71` |
| 章节调用不带书名与实体表；实体表只在章节全部完成后传给书级步骤 | `src/services/ai/aiService.ts:321-345`、`src/services/pipeline/bookPipeline.ts:311-313` |
| 实体表由各章旁路按传入顺序归并，结果依赖输入顺序 | `src/services/prompts/chapterMeta.ts:209-235` |
| 章节并发调度为 `mapPoolOrdered`，默认并发 3 | `src/services/pipeline/bookPipeline.ts:246-254`、`src/hooks/useProcessingRun.ts:158` |
| 章节缓存键 = 「标题 + 正文」哈希 + 模型 + 模板哈希 + 语言 + 书籍类型 | `src/services/pipeline/persistence.ts:83-92` |
| 运行前预估只计章节正文，不计提示词模板 | `src/services/runEstimate.ts:41-55` |
| 各 provider 没有显式提示词缓存（无 `cache_control`），也不读取缓存命中 token | `src/services/ai/` 下全部 `.ts` 检索 `cache_control`、`cached_tokens`、`cachedContent` 无结果 |
| CLI 章节并发用线程池，提示词由 `build_chapter_prompt(title, content, …)` 生成 | `src/cli/chapter_summarizer.py:105-106`、`src/cli/ai_client.py:281-317` |

推断 / 未验证：

- 「快照能改善实体写法一致性与章节定位」没有数据，正是 `add-extraction-eval` 要回答的问题；本变更因此默认关闭。
- 服务商的隐式前缀缓存（OpenAI、DeepSeek、Gemini 等）能否命中取决于各家最小长度与路由，项目内无法观测；本变更不把缓存折扣计入预估。
- 种子章数 K=3 是经验值，未评测。

## Impact

- Affected specs：`processing-v3`（只 ADDED）
- Affected code：新建 `src/services/pipeline/bookContext.ts`；`src/services/pipeline/bookPipeline.ts`、`src/services/pipeline/persistence.ts`、`src/services/ai/aiService.ts`、`src/services/runEstimate.ts`、`src/stores/types.ts`（处理选项）、处理设置界面、批量对话框；CLI `src/cli/config.py`（告警）
- 优先级：P1。依赖：`add-extraction-eval`（决定是否默认开启）。与 `update-pdf-extraction-quality`、`update-extraction-fidelity` 无冲突（快照不含正文）
- 非目标：显式提示词缓存（Anthropic `cache_control`）；跨书上下文；把前文章节总结喂给后文章节；书级步骤的改动；CLI 镜像
