# Change: 原文定位地基——章节身份映射与块级定位符

## Why

咀华的定位是「提炼器为主，阅读器只用来查阅原文」，但「从总结回到原文」这条唯一的查阅主路径缺少地基：总结章与原文章之间没有身份映射，系统里也没有「原文里的某个位置」这种可被引用的坐标。溯源、问书检索原文、书内搜索、跨书检索命中定位都需要它，现在各自无从下手。

## What Changes

- 新增**章节身份映射**：为结果里的每个总结章解析出对应的原文章，不再要求两边 id 相同；新处理的书把原文章标识写进云端旁路，旧书按标题、序号回退，对不上就明确「未映射」而不猜。
- 新增**原文可用性三态**（就绪 / 加载中 / 不可用且带原因），所有依赖原文的功能据此退化。
- 新增**块级定位符**：`章 + 块序号 + 引文 + 前后文`，可在原文变动后凭引文重新定位，定位不到退化到章。
- 新增**跳到原文位置**这一共用动作：打开对照栏原文页签、滚到目标块并短暂高亮。
- 修复疑似缺陷：从云端 / 历史打开的书点「读原文」无反应。

不改章节提示词，不改章节缓存键，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 云端 / 历史加载的章节 id 是 `${idPrefix}-${index}` | `src/utils/chapterResults.ts:79` |
| 提取出的原文章 id 是 `chapter-${ordinal}` | `src/services/epubProcessor.ts:272`、`src/services/pdfProcessor.ts:308` |
| 「读原文」用结果章的 id 去原文章里精确查找，找不到静默返回 | `src/components/MarkdownCard.tsx:187`、`src/App.tsx:136-141` |
| 原文不落本机，打开已精读的书时在后台从 WebDAV 重新下载；没有 `sourcePath` 时跳过 | `src/hooks/useBookProcessing.ts:147-157`、`:322-336` |
| 云端旁路只记 `index / title / meta`，且只有带旁路的章才写 | `src/services/pipeline/metaSidecar.ts:13-25` |
| 旁路解析对版本号严格、对条目宽容（没有合法 `meta` 的条目被跳过） | `src/services/pipeline/metaSidecar.ts:40-49` |
| 「按标题 / 序号对章」已各写一遍 | `src/services/pipeline/metaSidecar.ts:27-33`、`src/notes/notes.ts:179-188` |
| 引文三级定位（exact → tolerant → fuzzy）已存在且是纯函数 | `src/notes/anchor.ts:341`、`:393` |
| 续读点存 localStorage，记章节 id 与像素偏移 | `src/reading/commands.ts:61-87` |
| PDF 文本项用空格拼接，没有段落边界 | `src/services/pdfProcessor.ts:96-106` |

未验证：「读原文无反应」只有代码层面的证据，没有在浏览器里复现；`tests/` 中没有覆盖该路径的用例。任务 1.1 先复现再修。

## Impact

- Affected specs：新增 `source-locator`
- Affected code：`src/utils/chapterResults.ts`、`src/App.tsx`、`src/services/pipeline/metaSidecar.ts`、`src/services/cloudCacheService.ts`、`src/hooks/useBookProcessing.ts`、`src/reading/commands.ts`、`src/components/EpubReader.tsx`、`src/components/PdfReader.tsx`、`src/services/library/types.ts`
- 优先级：P0。被依赖：`add-summary-traceback`、`update-ask-book-grounding`、`add-in-book-search`、`add-source-highlights`、`add-chapter-regeneration`、`update-epub-source-navigation`、`add-pdf-text-layer`、`add-selection-ask`、`add-document-import`；PDF 的段落级块依赖 `update-pdf-extraction-quality`；与命令行切出的总结对位依赖 `update-cli-chapter-parity`
- 已知前提缺陷：书指纹含下载时刻的修改时间，从 WebDAV 打开的书本机缓存不命中，由 `update-cache-identity` 修复；本变更「不触发重新付费」的场景以该修复为前提
- 非目标：以块为单位的续读位置记忆（属于连续阅读，不在「查阅原文」范围内，现有按章续读不变）、总结与原文的段落对齐（见 `add-summary-traceback`）、原文检索、原文划线、PDF 段落边界重建（见 `update-pdf-extraction-quality`）
