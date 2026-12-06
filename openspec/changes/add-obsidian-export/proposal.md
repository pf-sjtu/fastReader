# Change: 导出为 Obsidian 库可用的 Markdown 文件夹

## Why

现有导出是一整份 Markdown（`{名}-完整摘要.md` 同款）和一个离线 HTML 学习包，都是「一本书一个文件」，放进 Obsidian 后既没有 frontmatter，也没有章节与实体之间的链接，划线批注也不在里面。提炼结果要进入个人知识库，需要一个 Obsidian 能直接识别的结构化导出。

## What Changes

- 结果页标题栏新增「Obsidian」导出按钮（与「MD」「HTML」并列），下载一个 zip：解压后是**一书一个文件夹**，内含书首页、每章一个文件、每个实体一个文件。
- 每个文件带 YAML frontmatter（字段名固定，见 spec）；章节与实体之间用 wikilink 互链，书首页列出全部章节链接。
- 划线与批注按章节归位，以 Obsidian callout 写在对应章节文件末尾。
- 富内容块与离线学习包同口径：mermaid 围栏原样保留（Obsidian 原生渲染）；genui 静态化为 Markdown；html 块替换为「交互内容，仅在线可用」说明。
- 文件名净化规则与重名去重规则写成纯函数，有夹具。
- 纯渲染放 `src/study/obsidian/`，不依赖 React / store / i18n（与 `src/study/pack/` 同风格）；接线层负责取数据与下载。

只读已有结果，**不调用模型、不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 现有 Markdown 导出把整本书拼成一个字符串 | `src/utils/exportSummary.ts:40`、`:108` |
| 学习包分「纯渲染 `src/study/pack/**`」与「接线 `src/study/exportPack.ts`」两层 | `docs/study-pack.md:10-22` |
| 学习包输入结构：书（章节含 summary）、图表、笔记、自测 | `src/study/exportPack.ts:41-86` |
| 富内容块静态化：mermaid 留源码、html 注明仅在线、genui 转静态、截断块按源码保留 | `src/study/pack/richStatic.ts:69-86` |
| 笔记字段：章节 id / 序号 / 标题、引文、前后文、批注、颜色、墓碑 | `src/notes/notes.ts:19-34` |
| 学习包导出前按当前章节归位笔记 | `src/study/exportPack.ts:104` |
| 章节旁路含规范实体名、类型、别名、角色与术语 | `src/services/prompts/chapterMeta.ts:13-29` |
| 图表实体节点有 id、name、type、description | `src/charts/types.ts:8-12` |
| `BookSummary` 只有书名、作者、章节、关联、综述、图表；没有模型与处理时间 | `src/types/book.ts:22-31` |
| `jszip` 在 `devDependencies`，不是运行时依赖 | `package.json:71`、`:88` |
| 学习包文件名有长度截断与净化 | `src/study/exportPack.ts:290-296` |

推断 / 未验证：Obsidian 对 wikilink 目标里 `# ^ [ ] |` 的处理（会被解析成标题 / 块引用 / 别名分隔）来自公开文档与使用经验，未在本机 Obsidian 实测；任务 4.2 用真实 Obsidian 打开导出包验证。处理模型与处理时间只能从云端摘要元数据取得，当前结果页能否在所有打开路径（本地处理 / 云端缓存 / 历史）都拿到，未逐一核实，拿不到时这两个字段省略。

## Impact

- Affected specs：新增 `export-integrations`
- Affected code：新增 `src/study/obsidian/`（纯渲染）、`src/study/exportObsidian.ts`（接线）、`src/components/study/ExportObsidianButton.tsx`；`package.json`（`jszip` 移到 `dependencies`，动态 import）；复用 `src/lib/richBlocks.ts`、`src/study/exportPack.ts` 的笔记归位
- 优先级：P2。无前置依赖；不被依赖
- 非目标：Anki、Readwise、Notion 导出；打印样式；与 Obsidian 库双向同步或增量更新；正文内联 `==高亮==`（需要逐处锚定，学习包同样未做）；自测题与速读包导出；CLI 侧导出
