## 1. 夹具

- [x] 1.1 用脚本生成对齐夹具 `tests/fixtures/summary-traceback/alignment-cases.json`：自写的非虚构章与小说章各若干，人工标注每个总结段落对应的原文块窗口，评析段落标为「无对应」（3 章非虚构 + 2 章小说、32 个单元；夹具本身就是「按单元标注」的格式，测试把各单元以空行拼成整章总结，不需要额外的生成步骤）
- [x] 1.2 核验夹具 `verify-cases.json`：能找到与找不到的引文、数字（含全角、千分位、中文数字、百分比写法）、实体名与别名（另加跨语言用例）

## 2. 对齐

- [x] 2.1 硬锚点提取：引文、斜体短语、数字、实体名在原文块里的位置（`src/services/traceback/anchors.ts`）
- [x] 2.2 保序软对齐，输出每个总结段落的原文块窗口、置信度与依据（`align.ts`）
- [x] 2.3 结果缓存：键为总结哈希 + 原文章哈希，独立于结果缓存的 50MB 配额（`traceStore.ts`，独立 IndexedDB 库 `juhua-traceback`）
- [x] 2.4 在夹具上量出精确率与覆盖率，回填 `design.md` 的阈值与 `proposal.md` 的推断（精确率 100%、覆盖率 81.5%；夹具自写，有偏差，见 design）
- [x] 2.5 长章节分批计算，不阻塞主线程上的总结渲染（按章在 requestIdleCallback 里分批；单章内不再切片，超长章会有一次空闲片卡顿，见 design 风险）

## 3. 界面

- [x] 3.1 段落级「看原文」入口，调用 `add-source-locator` 的跳到原文位置；不改动总结文本节点
- [x] 3.2 引文与斜体短语的精确回链
- [x] 3.3 原文页签里选中一段后「看这段的总结」（仅 EPUB 阅读器；PDF 是画布、纯文本原文没有接选区）
- [x] 3.4 原文加载中、不可用、该章未映射时的呈现（不出入口与核验计数，原因沿用原文页签的三态面板）
- [x] 3.5 确认已有笔记划线在加入口后仍能定位（回归用例 `tests/services/traceback/remarkTraceLink.test.tsx`）

## 4. 核验

- [x] 4.1 引文、数字、实体名的确定性核验与数字规范化
- [x] 4.2 章节卡上的「N 处未在原文中找到」及明细列表，逐项可跳到原文
- [x] 4.3 用该核验重跑 10.18 记录的那份评测产物，记录「11 个编造项」里有几项被确定性检查命中（命中 0 项，原因见 proposal 回填；`EVAL_TRACE_DIR=.tmp/eval-genres5 pnpm exec vitest run tests/tour/tracebackEval.test.ts`）

## 5. 收尾

- [ ] 5.1 `pnpm test` 与 `pnpm build` 通过；390px 下入口不遮挡正文（由主代理统一跑）
- [x] 5.2 更新项目 `AGENTS.md`（对齐与核验的口径、不改提示词的原因）
