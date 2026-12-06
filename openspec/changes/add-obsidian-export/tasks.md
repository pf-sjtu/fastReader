## 1. 纯渲染（`src/study/obsidian/`）

- [ ] 1.1 `fileName.ts`：净化与目录内去重；夹具 `tests/fixtures/obsidian-export/filenames.json`
- [ ] 1.2 `frontmatter.ts`：字段序列化（字符串 JSON 化、空值省略），测试里用已有依赖 `yaml` 回读断言（运行时不引入它）
- [ ] 1.3 `entities.ts`：旁路实体 ∪ 图表实体按规范名合并，产出「实体 → 出现章节」
- [ ] 1.4 `richMarkdown.ts`：富内容块 → Markdown（mermaid 原样、genui 九种组件静态化、html / 坏块说明、截断块代码围栏）；复用 `src/lib/richBlocks.ts` 的 `mapRichBlocks` 与 `src/components/markdown/genui/schema.ts` 的 `parseGenUi`
- [ ] 1.5 `buildVault.ts`：输入结构 → `{ path, text }[]`；单文件不超过 400 行
- [ ] 1.6 夹具 `basic.input.json` / `basic.expected.json`、`rich.input.json` / `rich.expected.json`（脚本生成的合成内容，不用真书）

## 2. 接线与下载

- [ ] 2.1 `src/study/exportObsidian.ts`：从 `BookSummary`、笔记 store、云端摘要元数据取输入；笔记归位复用 `packNotesOf`
- [ ] 2.2 `jszip` 移到 `dependencies`，导出时动态 import；文件名「书名-obsidian.zip」
- [ ] 2.3 `ExportObsidianButton.tsx`：与「MD」「HTML」并列；导出中禁用；失败用既有 toast

## 3. 验证

- [ ] 3.1 断言导出过程无 `/api/ai` 请求
- [ ] 3.2 构建产物检查：入口 chunk 不含 jszip
- [ ] 3.3 用 jszip 读回 zip，断言中文路径与清单一致

## 4. 收尾

- [ ] 4.1 `pnpm test` 与 `pnpm build` 通过
- [ ] 4.2 真实 Obsidian 打开导出包：frontmatter 属性面板正常、wikilink 可跳、mermaid 渲染、callout 显示；在 Windows 资源管理器解压中文不乱码，记录结果
- [ ] 4.3 标题栏在 390px 下检查：新增按钮按顶栏降级约定收进「更多操作」，不溢出
- [ ] 4.4 新增 `docs/obsidian-export.md`（文件组织与字段表），更新项目 `AGENTS.md` 的导出段落
