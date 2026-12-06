## 1. 数据与兼容

- [x] 1.1 `Note` 增加可选的 `surface: 'source'` 与 `block`；`makeNote` 支持原文面输入；`sanitizeNotes` 接受版本 1 / 2 / 3 并保留这两个字段
- [x] 1.2 写出时按需决定载荷版本（含原文笔记或其墓碑 → 3，否则 2），本机 IndexedDB、云端信封与人可读副本三处一致；信封 `schema` 不变
- [x] 1.3 夹具 `tests/fixtures/notes/source-notes-cases.json`：旧存档（无所在面）、混合存档、原文笔记的修改与墓碑合并、期望的 Markdown 导出

## 2. 原文上的划线入口

- [ ] 2.1 在 Chrome / Edge / Firefox / Safari 实测 Shadow DOM 内选区的读取方式（`getComposedRanges`、`shadowRoot.getSelection()`），把结论回填 `design.md`（需浏览器实测；`src/notes/shadowSelection.ts` 已按「shadowRoot.getSelection → getComposedRanges → 提示不支持」实现）
- [x] 2.2 工具条改为由各面提供「章、块、选中文字、前后文、屏幕矩形」：总结面保持现有行为，新增 EPUB 原文面与 PDF 文本层面（`SourceSelectionToolbar` 两种模式：EPUB 读 Shadow DOM，PDF 读 `[data-pdf-text-layer]`，接线在 `src/components/pdf/PdfNoteLayer.tsx`；jsdom 验证，真浏览器选区见 2.1）
- [x] 2.3 跨原文章的选区只取起点所在章；PDF 无文本层的页不出工具条（EPUB 面板一次只渲染一章，天然满足；PDF 页没有 `[data-pdf-text-layer]` 或页文本为空时不渲染工具条，选区两端必须都在本页文本层内）

## 3. 原文划线的呈现

- [x] 3.1 原文内容重建后，按 `createNoteResolver(原文章纯文本)` 解析该章原文笔记，经 `add-source-locator` 的块映射用 DOM API 包裹 `mark.note-mark`（EPUB；实现上对已渲染 DOM 的折叠文本跑同一个解析器，jsdom 单测验证，未在真浏览器实测）
- [ ] 3.2 Shadow root 内的 `.note-mark` 样式引用宿主语义 token 变量，不写死颜色；PDF 文本层上复用 `add-pdf-text-layer` 的页内高亮（样式与 PDF 画线代码都已做：`paintSourceNotes` 直接包在文本层文字上；jsdom 验证，需浏览器实测高亮与 pdf.js 文本层的对齐）

## 4. 笔记页签、导出与学习包

- [x] 4.1 `NotesPanel`：按所在面选择解析文本；原文三态与「章未映射」时显示「原文未加载，暂无法定位」/「原文加载中」；分组按章节映射 → 原文章标题 → 游离
- [x] 4.2 原文笔记点击调用「跳到原文位置」；总结笔记保持现有跳转（按钮「跳到原文位置」，走既有 `jumpToSource`，原文不可用时由其三态闸门提示原因）
- [x] 4.3 `notesToMarkdown`、`packNotesOf` 与学习包渲染带「原文」标注，学习包不附原文

## 5. 测试

- [x] 5.1 单测：原文笔记的创建、块漂移重定位、找不到时标「已失去定位」、页签与原文高亮的判断一致
- [x] 5.2 单测：原文不可用时原文笔记全部列出且不被标为「已失去定位」（状态函数层面；页签组件未做渲染测试）
- [x] 5.3 兼容回归：用当前（v2）`sanitizeNotes` / `readableNotes` 的副本读取 v3 载荷，断言走「只读」分支、不产出可写回的数据
- [x] 5.4 合并规则回归：`mergeNotes` 对原文笔记与总结笔记的结果同构

## 6. 收尾

- [ ] 6.1 `pnpm test` 与 `pnpm build` 通过
- [ ] 6.2 390px 下检查原文面板的工具条不溢出视口、笔记页签的「原文」标注不挤压正文
- [x] 6.3 更新项目 `AGENTS.md` 的「笔记划线高亮」段落与 `docs/artifact-store.md`（所在面、按需 v3 的原因）
