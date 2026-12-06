# Change: 稳定的书身份——让已付费的章节在任何打开方式下都能命中缓存

## Why

章节缓存键以「书指纹」为前缀，而书指纹包含文件的修改时间。从书库（WebDAV）打开的书是现场下载后构造的 `File`，修改时间取的是下载那一刻，所以每次打开都换一个指纹：中途取消或只选了部分章节的书，再打开续跑时已完成的章会**再付一次费**。批量处理把修改时间固定记为 0，单书与批量的缓存也互不相通。这是「不让已处理的书重新付费」这条硬约束的直接漏洞，也是多个在途 change 里「命中缓存」场景的共同前提。

## What Changes

- 书指纹改为**只由内容决定**（大小 + 开头字节的哈希），不含修改时间；单书与批量用同一算法。
- 读缓存时**新旧两种键都查**：旧键命中的结果照常使用并补写到新键，不让本变更本身造成一次重新付费。
- 续跑时把**云端已有的可用章**当作已完成：云端 `-完整摘要.md` 里非占位、非失败的章，在章节标题与正文哈希可对上时直接采用，不依赖本机缓存是否还在。
- 顺带得到「同一本书的新版本只为改动过的章付费」：章节键本来就含「标题 + 正文」哈希，书身份稳定后，未改动的章自然命中。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 指纹 = `size | lastModified | 开头字节哈希` | `src/services/pipeline/cacheKeys.ts:68-75` |
| 单书模式的书 id 由当前 `File` 计算指纹 | `src/hooks/useBookFile.ts:89-97` |
| 从 WebDAV 下载时构造 `File` 未传 `lastModified`，取构造时刻 | `src/services/webdav/sync.ts:82-83`；书库打开走此路径 `src/hooks/useLibraryOpen.ts:112` |
| 批量处理指纹的修改时间固定为 0 | `src/services/pipeline/batchItem.ts:115-122` |
| 整书处理的缓存以书 id 为前缀，书 id 为空时等于不用缓存 | `src/hooks/useProcessingRun.ts:120-122` |
| 章节缓存键含「标题 + 正文」哈希、模型、提示词哈希、语言、书籍类型 | `src/services/pipeline/persistence.ts:84-92` |
| 扫描件识别的变更已因同一原因另造了不含修改时间的指纹 | `openspec/changes/add-scanned-pdf-ocr/design.md` |

推断 / 未验证：「从书库打开、中途取消、再打开续跑会对已完成章重新请求模型」只有代码证据，未在浏览器复现；任务 1.1 先复现。本机上传的文件修改时间稳定，不受影响。

## Impact

- Affected specs：`cloud-cache`（新增需求）
- Affected code：`src/services/pipeline/cacheKeys.ts`、`persistence.ts`、`batchItem.ts`；`src/hooks/useBookFile.ts`、`useProcessingRun.ts`；`src/services/cloudCacheService.ts`
- 优先级：P0。无依赖；`add-source-locator`、`add-extraction-preflight`、`add-chapter-regeneration`、`update-pdf-extraction-quality`、`update-extraction-fidelity` 的「命中缓存 / 不重新付费」场景以它为前提；`add-scanned-pdf-ocr` 应改用本变更的指纹而不是另造一个
- 非目标：跨设备共享本机章节缓存；改变章节缓存键的其余组成
