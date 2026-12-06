# Obsidian 导出

结果页「Obsidian」按钮（`src/components/study/ExportObsidianButton.tsx`，紧凑顶栏里收在「更多操作」菜单）下载 `<书名>-obsidian.zip`，解压后拖进 Obsidian 库即可。**只读已有结果，不调用模型、不产生费用。**

分层与学习包一致：纯渲染在 `src/study/obsidian/`（无 React / store / i18n 依赖），接线在 `src/study/exportObsidian.ts`；`jszip` 只在 `zip.ts` 里动态加载，不进首屏。

## 文件组织

```
<书名>/
  <书名>.md              书首页：全书综述、章节关联、章节目录、未归位的笔记
  章节/NN <章名>.md       每个已处理章一个：总结正文、出场实体、本章笔记
  实体/<实体名>.md         每个实体一个：描述、出现章节
```

- 只导出「已处理且有可用正文」的章；章节序号零填充（≥100 章三位），文件管理器里按原书顺序排。
- 全库基名由同一个分配器去重（大小写不敏感，重名追加 ` (2)`），因为 Obsidian 的 wikilink 按基名解析。
- 文件名净化：`\ / : * ? " < > | # ^ [ ]` 与控制字符 → `-`，折叠连续空白与 `-`，去首尾空白 / `.` / `-`，截 80 码点，空则 `untitled`。显示文字与目标不同时写 `[[目标|显示]]`。

## frontmatter 字段

值为空的字段省略（不写空值）。字符串一律 JSON 化，标题里的冒号 / 引号 / `#` 不会破坏解析。

| 文件 | 字段 |
|---|---|
| 书首页 | `title` `author` `source`（原文件名）`model` `processed_at` `chapters`（已导出章数）`exported_at` `tags`（含 `juhua/book`） |
| 章节页 | `title` `book`（指向书首页的 wikilink）`chapter_index`（从 1 起）`one_line`（旁路一句话）`tags`（含 `juhua/chapter`） |
| 实体页 | `title` `aliases`（旁路别名）`type` `book` `tags`（含 `juhua/entity`） |

`model` 取 `BookSummary.model`；`processed_at` 取各章 `provenance.at` 的最晚值，旧书 / 云端缓存拿不到就省略这两个键。时间均为 ISO 8601 带时区偏移。

## 链接与笔记

- 章节页末尾「出场实体」、实体页「出现章节」、书首页「章节目录」互链；**不改写总结正文**（应用内的实体标注是渲染期插件，不是改写文本）。
- 实体 = 各章旁路 `meta.entities` ∪ 图表实体节点，按规范名（去空白、折叠空白、大小写不敏感）合并；只在图表里的实体也出页，没有「出现章节」。旧 v2 结果没有旁路时只有图表实体。
- 笔记按 `packNotesOf` 归位（id → 标题 → 序号），以 `> [!quote] 颜色` callout 写在所在章的「笔记」，批注紧随其后；对不上的进书首页「未归位的笔记」，墓碑不导出。

## 富内容块

与离线学习包同口径：完整 mermaid 围栏原样保留（Obsidian 原生渲染）；genui 九种组件静态化为列表 / 表格 / callout；html 与解析失败的 genui 换成一行「交互内容，仅在线可用」；未闭合（截断）的块整段放进更长的代码围栏，不丢。

## 测试

`tests/obsidian/vault.test.ts`（纯渲染、快照、jszip 读回）、`tests/study/exportObsidian.test.ts`（接线、归位、无网络请求）；夹具 `tests/fixtures/obsidian-export/`。未验证：真实 Obsidian 里的属性面板 / 链接跳转 / callout 显示，Windows 资源管理器解压中文。
