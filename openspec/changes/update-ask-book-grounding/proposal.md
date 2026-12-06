# Change: 问书改为依据原文——本书原文段落的本地词法索引与可点回原文的引用

## Why

问书现在只检索章节总结：总结没写到的细节（人物原话、具体数字、某个例子）一律答「材料里没有足够依据」，读者只能自己去翻原文。引用也只到「章」，无法核对回答依据的是哪一段原文。

## What Changes

- 新增 capability `book-text-index`：对本书原文块（`add-source-locator` 定义的块）建本地词法索引——CJK 二元组 + 拉丁词，沿用 `retrieve.ts` 的分词思路，**不引入向量库、不调用模型**。存独立的 IndexedDB 库，不占结果缓存的 50MB LRU；按原文章内容哈希增量构建；整库有容量上限，按书 LRU 淘汰；构建不阻塞界面。查询接口写成可复用的，供后续的书内搜索与跨书检索引用。
- 修改 `study-tools` 的「问书」：
  - 改为混合检索：原文块和章节总结一起检索；
  - 材料里的原文片段带编号，回答引用这个编号，界面映射成带定位符的出处，点击后用 `add-source-locator` 的「跳到原文位置」打开对应段落；
  - 材料总长有硬上限，在 `outputBudget.ts` 的输入预算之内按比例分配；
  - 原文不可用或章未映射时，退回只检索总结，并在答案旁标明「仅依据总结」；
  - 发送前显示本次提问的用量预估。
- 修改 `ask-book.md` 提示词，加入原文片段的引用写法。问书不走章节缓存，所以**改提示词不会让任何已处理的书重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 问书检索只对章节总结打分（CJK 二元组 + 拉丁词，TF·IDF，标题加权） | `src/study/retrieve.ts:1-5`、`:21-33`、`:36-60` |
| 检索取前 4 章，携带最近 3 轮对话 | `src/study/studyStore.ts:32-33`、`:459-464` |
| 上下文是「【标题】+ 总结」拼接，**没有长度上限** | `src/study/studyStore.ts:460` |
| 只有全书综述按 `connections / 2` 截断，章节材料与历史不截断 | `src/services/ai/aiService.ts:583-598` |
| 输入预算与后处理上限由模型元数据计算 | `src/services/ai/outputBudget.ts:209-213`、`:216-227` |
| 提示词要求依据不足时明确说明；引用写法是「【章节标题】」 | `src/services/prompts/config/ask-book.md:4`、`:13-15` |
| 引用映射不上就保持原文、不猜 | `src/study/retrieve.ts:73-81` |
| 结果缓存是 `fastReader-cache` 库，上限 50MB | `src/services/cacheService.ts:13`、`:16` |
| 已有「每个功能一个独立 IndexedDB 库」的先例 | `src/notes/notesStore.ts:163`、`src/study/persistence.ts:42` |
| 既定决定：问书检索不引入向量库 | `openspec/changes/archive/2026-12-06-add-reader-workspace/design.md:68` |
| 速读与自测发送前有用量预估，问书没有 | `src/components/study/StudyKitPanel.tsx:54`、`src/components/study/AskPanel.tsx:33-38` |
| 笔记锚点的 `normalizeText` / `foldText` 是可复用的纯函数 | `src/notes/anchor.ts:48`、`:85` |

推断 / 未验证：

- 「混合检索能回答总结没写到的细节」只是推断。任务 1.2 用问答夹具量出「总结能答 / 只有原文能答」两类问题各自的命中率。
- 索引体积（约为原文字节数的 1–2 倍）是估算，任务 2.5 用夹具实测后回填 `design.md`。
- `foldText` 不做全角 / 半角归一（它只做小写和去标点），所以索引的规范化需要另加 NFKC。这一点读代码可以确认，但对 CJK 标点的影响没有实测。

## Impact

- Affected specs：新增 `book-text-index`；修改 `study-tools`（「问书」）
- Affected code：新增 `src/services/textIndex/`（分词、构建、存储、查询）；`src/study/retrieve.ts`、`src/study/studyStore.ts`、`src/services/ai/aiService.ts`（`askBook`）、`src/services/prompts/config/ask-book.md`、`src/components/study/AskPanel.tsx`、`AskAnswer.tsx`
- 优先级：P1
- 依赖：`add-source-locator`（原文块、原文三态、章节映射、定位符、跳到原文位置）
- 被依赖：`add-in-book-search`、`add-cross-book-search`（引用 `book-text-index`）；`add-selection-ask`、`add-streaming-output`（都建立在问书上）
- 非目标：
  - 向量检索与嵌入模型；
  - 用模型改写或扩展查询；
  - 把原文正文持久化到本机或云端（索引不存正文）；
  - 跨书问答；
  - CLI 侧的问书；
  - 问书对话落盘
