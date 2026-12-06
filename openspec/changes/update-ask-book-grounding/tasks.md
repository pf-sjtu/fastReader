## 1. 夹具

- [x] 1.1 写脚本生成合成书：50 章 × 60 块 × 约 300 字，含全角字符、中英混排、同名人物跨章出现。存为 `tests/fixtures/book-text-index/synthetic-book.json`，不使用真书（实际：json 只存生成参数与种子，正文由同目录 `syntheticBook.ts` 确定性生成——直接存正文约 2.7MB，入库代价大于收益）
- [x] 1.2 问答夹具 `tests/fixtures/ask-book/grounding-cases.json`：在合成书上标注「总结能答」与「仅原文可答」两类问题，以及每题的目标原文块
- [x] 1.3 分词夹具 `tests/fixtures/book-text-index/tokenize-cases.json`

## 2. 原文索引（`book-text-index`）

- [x] 2.1 分词器：NFKC → 小写 → 折叠空白 → CJK 二元组 + 拉丁词；带版本号；与 `retrieve.ts` 共用实现，停用二元组只在查询时过滤
- [x] 2.2 Worker 内按章构建倒排表（词项 → 块号 + 词频），只存倒排，不存正文和位置（Worker 在浏览器里的实际运行需浏览器实测；单测走主线程兜底）
- [x] 2.3 独立库 `juhua-text-index`：键为「书身份 | 原文章内容哈希 | 分词版本」，实现增量构建
- [x] 2.4 容量规则：整库 64MB 按书 LRU 淘汰；单书超过 16MB 只留内存；当前书不淘汰
- [x] 2.5 在合成书上实测：构建耗时、索引体积、查询中位数，结果回填 `design.md`（真实 ≥100 万字大书的体积仍待实测，见 design.md Open Questions）
- [x] 2.6 查询接口与状态（无索引 / 待校验 / 构建中 n/m / 就绪），与 `source-locator` 的原文三态对接

## 3. 问书

- [x] 3.1 混合检索：原文块 TF·IDF 打分，与总结同章的命中加权 ×1.5，片段为命中块 ± 1 块
- [x] 3.2 材料预算：按 `resolveInputBudget` 计算总上限，按比例分配、顺延、句末截断；补上现在章节材料无上限的缺口
- [x] 3.3 `ask-book.md` 加入「〔原n〕」引用写法；`AskAnswer` 把它映射成定位符，点击调用跳到原文位置，编号越界的丢弃（提示词措辞未经真模型验证：模型是否稳定写出〔原n〕需真模型复测）
- [x] 3.4 原文不可用、索引构建中、章未映射时的退化，以及「仅依据总结」标记
- [x] 3.5 `AskPanel` 发送前显示用量预估（复用 `RunEstimateLine` / `estimateRun`）

## 4. 收尾

- [ ] 4.1 `pnpm test` 与 `pnpm build` 通过（由主代理统一跑；相关定向测试已通过）
- [ ] 4.2 在 390px 下检查问书面板：引用标签换行不溢出，「仅依据总结」与预估行不遮挡输入框（需浏览器实测）
- [x] 4.3 更新项目 `AGENTS.md`：问书材料组成、`book-text-index` 的存储与容量约定
