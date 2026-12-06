## 1. 白名单与书名

- [x] 1.1 `BATCH_EXTENSIONS` 改为与书库 `BOOK_EXTENSIONS` 共用同一常量（不再各写一份），覆盖 `.txt .md .markdown`
- [x] 1.2 `batchProcessingEngine.ts` 的书名推导：纯文本书改用 `plainBookTitle`；epub / pdf 保持现有正则
- [x] 1.3 `BatchFileTab.tsx` 文件图标：纯文本用书库同款图标

## 2. 同名冲突提示

- [x] 2.1 纯函数 `findStemConflicts(已选文件)`：按 `cloudCacheService.sanitizeFileName` 的结果分组，返回冲突主干名
- [x] 2.2 对话框在开始按钮附近显示提示（语义 token `text-warning`），不阻断

## 3. 测试

- [x] 3.1 `useBatchFileSelection` 的白名单用例：五种扩展名可选、大小写不敏感、`.docx` 不可选
- [x] 3.2 `extractChaptersFromData` 读 `tests/fixtures/plain-text-cases.json`，断言与单书 `splitPlainText` 结果一致
- [x] 3.3 书名用例：`读书笔记.md`、`v1.2 说明.markdown`、`甲.TXT`
- [x] 3.4 `findStemConflicts` 用例：同目录、跨目录、无冲突
- [x] 3.5 缓存命中用例：同一纯文本书第二次批量处理时章节全部命中本机缓存

## 4. 收尾

- [ ] 4.1 `pnpm test` 与 `pnpm build` 通过
- [ ] 4.2 批量对话框在 390px 下检查：提示文字不撑出对话框（`scrollWidth === clientWidth`）
- [x] 4.3 更新项目 `AGENTS.md` 的 Overview（「批量只支持 epub/pdf」类描述如有则删除，注明批量与单书同一套纯文本规则）
