# Change: 跨书检索——在所有已精读的书里搜总结、笔记与实体

## Why

书库搜索只匹配书名、作者、分类、简介这类元数据，问书只在当前这一本书的总结里检索。读过几十上百本书之后，「哪本书讲过 X」「我在哪里划过关于 Y 的线」都无从查起。提炼结果已经花钱生成、存在 WebDAV 上，却只能一本一本打开看。

## What Changes

- 新增**跨书索引**：本机 IndexedDB 独立库，收录每本已精读书的章节总结、综述与关联、章节旁路里的实体、笔记（划线与批注）；**不含原文**，原文段落索引是 `book-text-index` 的职责，这里只引用不合并。
- 索引**只由用户显式触发构建 / 更新**，之后每次处理完或打开一本书时，用当时已在内存里的内容顺带更新这一本，不额外访问 WebDAV；进入书库**不扫描 WebDAV**。
- 增量更新按文件 ETag / 修改时间判断，没变的文件不下载；构建逐个文件排队，不长时间占住 WebDAV 串行队列。
- 书库页新增**跨书搜索**入口：结果按书分组，带命中片段与所在章，点击打开那本书并跳到该章。
- 新增**全部笔记**视图：跨书列出划线与批注，可按书、颜色、时间筛选。
- 索引状态显式化：未构建、构建中（进度可取消）、可能过期（显示上次更新时间与未入索引的书数）；WebDAV 不可达时照常用已有索引并标明时效。
- 全程不调用模型，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 书库搜索只拼接书名 / 作者 / 分类 / 出版社 / 年份 / 简介 | `src/services/library/libraryIndex.ts:253-255` |
| 问书检索只针对当前书的章节总结（CJK 二元组 + 拉丁词） | `src/study/retrieve.ts:21-33`、`:36-60` |
| 总结整文件 `{名}-完整摘要.md`，旁路 `{名}-完整摘要.meta.json` | `src/services/cloudCacheService.ts:104-108`、`:126-128` |
| 列出同步目录即可拿到全部摘要文件名（一次目录列表；现有函数只返回文件名，丢掉了 `lastmod` / `etag`） | `src/services/cloudCacheService.ts:475-496` |
| 目录列表项带 `lastmod`、`size`、可选 `etag` | `src/services/webdav/types.ts:5-13` |
| 旁路只有 `index / title / meta`；`meta` 含实体（规范名 + 别名）、术语、要点 | `src/services/pipeline/metaSidecar.ts:13-18`、`src/services/prompts/chapterMeta.ts:22-28` |
| 笔记条目带章序号、章标题、引文、批注、颜色（1–4）、创建 / 修改时间、墓碑 | `src/notes/notes.ts:17-34` |
| 笔记信封在 `{syncPath}/.juhua/books/<bookFolder>/notes.json.gz`，书身份 `书名\|作者` | `src/services/artifacts/envelope.ts:59-61`、`:95-96` |
| 结果缓存是 50MB LRU，装不下全库总结 | `src/services/cacheService.ts:12-13` |
| WebDAV 操作全部经 `runExclusive` 串行（FIFO 链） | `src/services/webdavService.ts:63-71` |
| 进入书库只读本地镜像，不联网 | `src/services/library/libraryStore.ts:130-143` |
| 云端 MD 由 `parseUnifiedMarkdown` 解析出章节，加载后章 id 按序号生成 | `src/services/metadataFormatter.ts:566`、`src/utils/chapterResults.ts:74-85` |
| 镜像按「服务器 + 用户 + 同步目录 + 书目录」分区，换账号不串书 | `src/services/library/libraryIO.ts:21-22` |

推断 / 未验证：
- **体量估算**：本机 `output/` 下 21 份 CLI 产出的 `-完整摘要.md` 平均约 80KB（16KB–216KB）；网页端产物、`.meta.json` 旁路的实际体积没有量过。已精读书数量未知（书库共 646 本）。若全部 646 本都已精读，首次构建约下载 52MB 总结 + 旁路与笔记，按每个请求 0.3–0.6 秒串行计约 10–20 分钟；100 本约 8MB、2–3 分钟。均为估算，任务 1.1 实测后回填。
- WebDAV 服务端是否对每个文件都返回强 ETag 未验证；没有 ETag 时以 `lastmod + size` 判变化。
- 全库文本在内存里做子串扫描的耗时未测；阈值写在规格里，超了再加预筛（见 design）。

## Impact

- Affected specs：新增 `cross-book-search`
- Affected code：新增 `src/services/crossBook/`（索引构建、存储、匹配）；`src/components/library/`（搜索入口、全部笔记视图）；处理完成与打开书的接线点（`src/hooks/useBookProcessing.ts`、`src/services/pipeline/cloudLoad.ts`）；`src/notes/notesStore.ts`（笔记变更时更新索引）
- 优先级：P1。依赖：无硬依赖（引用 `book-text-index` 只为划清边界）。被依赖：`add-cross-book-study`
- 非目标：原文全文检索（`book-text-index` / `add-in-book-search`）；向量 / 语义检索；把索引同步到 WebDAV（见 design 决定 3）；搜索未精读的书；任何模型调用；在搜索结果里编辑笔记
