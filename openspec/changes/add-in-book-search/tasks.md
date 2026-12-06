## 1. 夹具

- [x] 1.1 复用 `update-ask-book-grounding` 的合成书脚本，再补 50 章总结（约 15 万字，含富内容块与旁路）和 500 条笔记（含墓碑）（实现为脚本 `tests/fixtures/in-book-search/searchBook.ts` 现场生成，不落盘 book.json）
- [x] 1.2 匹配夹具 `tests/fixtures/in-book-search/match-cases.json`：全半角、大小写、换行与多空格、忽略标点开关、多词

## 2. 匹配与结果

- [x] 2.1 规范化：NFKC + 小写 + 空白折叠；忽略标点模式复用 `foldText` 并补 NFKC，命中坐标映射回原文（`fold.ts` 自带带映射的折叠，丢弃规则与 `foldText` 同一条正则，未改动 anchor.ts）
- [x] 2.2 原文：`book-text-index` 取候选块，再在就绪原文上逐字核对（仅纯 CJK 查询且未开忽略标点时用索引预筛；其余整章扫描，因索引只存二元组 / ≤8 字词前缀，子串与忽略标点会漏）
- [x] 2.3 总结：先经 `splitChapterMeta`、`stripRichBlocks` 处理再匹配；笔记：过滤墓碑后匹配引文与批注
- [x] 2.4 按「范围 → 章」分组、命中片段（前后约 30 字，不截断代理对）、每范围 200 条上限（一个块 / 段落 / 笔记算一条命中）
- [x] 2.5 原文不可用、索引构建中时的退化与「重新搜索」入口

## 3. 界面与入口

- [x] 3.1 `BookSearchDialog`：范围勾选、忽略标点开关、200ms 防抖、保留上次的查询与结果
- [x] 3.2 跳转：原文调用跳到原文位置；总结展开章并高亮命中文本（不改动文本节点）；笔记跳到划线处或笔记页签（jsdom 测过接线与 DOM 定位，真实浏览器里的滚动与 CSS 高亮未实测）
- [x] 3.3 在夹具上测性能（中位数 ≤ 150ms）：随机 2-8 字查询中位数约 5ms，忽略标点整章扫描约 57ms（`tests/services/search/searchPerf.test.ts`，结果未回填 proposal.md，因属主代理合并范围）
- [x] 3.4 `/` 快捷键（输入框、对话框内不触发）、命令面板「在书中搜索」、快捷键帮助列表；确认没有拦截 Ctrl/Cmd+F
- [x] 3.5 i18n：zh、en 同步补文案

## 4. 收尾

- [ ] 4.1 `pnpm test` 与 `pnpm build` 通过（需主代理统一跑全量）
- [ ] 4.2 在 390px 下检查对话框：`scrollWidth === clientWidth`，没有越界子元素（需浏览器实测）
- [x] 4.3 更新项目（需主代理合并 `.tmp/wave4-agents-add-in-book-search.md`） `AGENTS.md`：书内搜索的数据来源、匹配规则、快捷键
