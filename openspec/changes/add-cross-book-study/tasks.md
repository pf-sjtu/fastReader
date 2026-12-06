## 1. 范围与取材

- [x] 1.1 `src/study/crossBook/scope.ts`：书单 / 标签 / 手选 → 已入索引的书集合，返回被排除的书与原因；问答 ≤50、对比 2–6 的校验
- [x] 1.2 `src/study/crossBook/materials.ts`：基于跨书检索取材（问答全局前 8 章、单书 ≤3；对比每书前 3 章 + 综述首段；零命中标注）
- [x] 1.3 预算裁剪纯函数：按分数丢章、每书至少一份、裁到底仍超则拒绝；无窗口元数据不裁剪
- [x] 1.4 夹具 `tests/fixtures/cross-book-study/materials-cases.json`（由 `add-cross-book-search` 的合成书库脚本生成，不用真书）

## 2. 引用与校验

- [x] 2.1 「【书名 · 章】」映射：只在本次材料里找，章标题复用 `matchChapterHint`，映射不上丢弃
- [x] 2.2 对比 schema（`cross-book-compare.schema.json`）与校验：每格 `{text, cites[]}` 或未涉及；引用全失败的格改「未找到依据」并计数；schema 失败整体报错
- [x] 2.3 夹具 `tests/fixtures/cross-book-study/compare-cases.json`：正常、材料外引用、全格无依据、检索未命中的书、schema 坏

## 3. 生成、缓存与持久化

- [x] 3.1 提示词 `cross-book-ask.md`、`cross-book-compare.md`：只依据材料、依据不足明说、引用格式；走 `/api/ai` 与 AIService
- [x] 3.2 生成前预估与确认（复用 `RunEstimateLine` 口径）；缓存命中直接显示并注明未产生费用
- [x] 3.3 信封新增 `kind: compare` 与 `.juhua/cross/` 路径，上游指纹取跨书索引的内容哈希；过期只标注、列出变化的书
- [ ] 3.4 用合成材料跑真模型各 20 次，记录 schema 无效率与「未找到依据」格占比，回填 proposal 的未验证项。本轮禁止付费模型调用，保留待验。

## 4. 界面

- [x] 4.1 跨书学习面板：范围选择、问答、对比两个页签
- [x] 4.2 genui `compare` 渲染增加可选出处位（不改 JSON 形状，总结里已有的 genui 块渲染不变，加回归测试）
- [x] 4.3 出处点击打开书并跳章（复用跨书检索的打开动作）

## 5. 收尾

- [x] 5.1 测试断言：确认前 `/api/ai` 请求数为 0；缓存命中不增加请求；全程无源文件下载
- [x] 5.2 `pnpm test` 与 `pnpm build` 通过
- [x] 5.3 面板与对照表在 390px 下检查：表格容器内横滚、页面无横向溢出，弹窗保留 `grid-cols-1`，样式只用语义 token
- [ ] 5.4 更新项目 `AGENTS.md`（新增「跨书学习」段：取材边界、引用检查、`.juhua/cross/` 信封）与 `docs/artifact-store.md` 的产物表。由主线程合并后统一更新。
