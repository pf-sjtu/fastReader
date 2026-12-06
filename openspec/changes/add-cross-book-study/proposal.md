# Change: 跨书学习——跨书问答与多书对比

## Why

读同一主题的几本书时，用户真正想要的是「这几本书在 X 上各怎么说、分歧在哪」。现在只能逐本打开、逐本问书，再自己拼。跨书索引（`add-cross-book-search`）与书单（`add-library-collections`）落地后，已经有了「选哪几本」与「从哪取材」，缺的是一个以总结和笔记为依据、带出处、先报价再花钱的跨书生成入口。

## What Changes

- 新增**选书范围**：书单 / 标签 / 手选，只取已入跨书索引的已精读书；问答最多 50 本，对比最多 6 本。
- 新增**跨书问答**：先在跨书索引里检索，再把命中的章节总结与笔记交给模型作答；引用写作「【书名 · 章】」，映射为可点击的出处，映射不上的引用丢弃；依据不足时明说，不编造。
- 新增**多书对比**：给定主题，输出「方面 × 书」的观点对照（结构化 JSON，经 schema 校验），用 genui `compare` 的表格版式呈现，每格带出处；没有依据的格子显示「未涉及」。
- **主题阅读报告并入对比结果**：对比产物带一段「共识 / 分歧 / 各书独有」的综述（同样带出处），不另设第三种产物。
- 对比结果**持久化**到 WebDAV `.juhua/cross/`，沿用产物信封与「绝不覆盖云端」规则；参与的书总结变化后标「按旧总结生成」，**不自动重做**。问答与问书一致只留本机（IndexedDB 缓存同输入的答案）。
- **每次调用前显示用量预估并经确认**；相同输入（问题或主题 + 书集合 + 各书内容哈希 + 模型 + 提示词）命中缓存时不再请求模型。
- 上下文按 `outputBudget` 的输入预算裁剪材料；裁到每本书只剩一份材料仍超预算时拒绝并提示减书。
- 只用总结、综述、旁路与笔记，**不读原文**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 单书问书：检索当前书的章节总结，取前 4 章，非流式，对话只在内存 | `src/study/retrieve.ts:36-60`、`openspec/specs/study-tools/spec.md:46-47` |
| 引用约定「【章节标题】」，映射不上的保持原文 / 丢弃 | `src/study/retrieve.ts:62-90` |
| genui `compare` 的形状是 `columns + rows[label, cells[]]`，上限 6 列、12 行、每格 300 字 | `src/components/markdown/genui/schema.ts:16`、`:25` |
| `compare` 的格子按纯文本渲染，不支持链接 | `src/components/markdown/genui/GenUi.tsx:95-118` |
| 输入预算按上下文窗口与输出上限计算；无元数据时返回 `undefined`（不限制） | `src/services/ai/outputBudget.ts:205-213` |
| token 预估按字符数折算 | `src/services/ai/outputBudget.ts:27-29` |
| 生成前用量提示组件已有，价格未知时只给 token | `src/components/study/RunEstimateLine.tsx:4-14` |
| 信封 `kind` 只有 `study / quiz / notes`，解析时校验 `kind` 一致 | `src/services/artifacts/envelope.ts:23`、`:127-133` |
| 信封目录固定在 `.juhua/books/<bookFolder>/`，按单本书身份 | `src/services/artifacts/envelope.ts:21`、`:91-96` |
| 清理只看 `.juhua/books/` 下能解析的信封 | `docs/artifact-store.md:61` |
| 速读的上游指纹只用「章 id + 总结长度」，不是内容哈希 | `src/study/persistence.ts:55-56` |

推断 / 未验证：
- 每章总结平均约 5KB 是由 `output/` 下 21 本书平均约 80KB / 约 15 章推出的粗值；6 本书各取 3 章 + 综述约需 100KB 以上字符，小窗口模型必然要裁剪。未实测。
- 模型能否稳定按 schema 输出「每格带引用」的对照表未测；任务 3.4 用合成材料跑真模型量出无效率后定阈值。
- 跨书问答相比「逐本问书」的增量价值没有用户数据支撑，见交付报告里的判断。

## Impact

- Affected specs：新增 `cross-book-study`
- Affected code：新增 `src/study/crossBook/`（范围、取材、预算、引用映射、缓存）、`src/components/study/CrossBook*`；提示词 `src/services/prompts/config/cross-book-ask.md`、`cross-book-compare.md` + `.schema.json`；`src/services/artifacts/envelope.ts`（新 `kind` 与目录）；genui `compare` 渲染增加出处位
- 优先级：P2。依赖 `add-cross-book-search`（索引、检索、打开书并跳章）、`add-library-collections`（书单 / 标签作范围）
- 非目标：独立的长篇主题阅读报告（见 design 决定 1）；读取原文；流式输出；对话持久化到云端；自动生成或自动重做；跨书自测 / 复习调度；把结果写回各书的总结
