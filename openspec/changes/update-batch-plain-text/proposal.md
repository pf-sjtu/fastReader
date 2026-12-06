# Change: 批量处理放开纯文本（.txt / .md / .markdown）

## Why

单书、书库、WebDAV 浏览器与 CLI 批量都已经把 `.txt` / `.md` / `.markdown` 当作书，唯独网页批量对话框只列 `.epub`、`.pdf`。核实后发现批量引擎的提取路径早已能处理纯文本，差的只是文件选择白名单与一处书名去扩展名，所以这是一个很小的补齐。

## What Changes

- 批量对话框的可选文件白名单加入 `.txt`、`.md`、`.markdown`，与书库 `BOOK_EXTENSIONS` 一致。
- 批量处理时纯文本书的书名改用与单书相同的 `plainBookTitle`（去掉任意扩展名），不再出现 `笔记.md` 这样带扩展名的书名。
- 批量文件列表为纯文本文件显示与书库一致的图标。
- 同一目录下同名不同扩展的书（如 `甲.txt` 与 `甲.md`）在选择时给出可见提示：两者会写到同一个云端摘要文件名。

不改提取、切章、提示词与章节缓存键，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 批量白名单只有 `.epub`、`.pdf` | `src/components/project/batch/useBatchFileSelection.ts:10-12` |
| 书库与 WebDAV 浏览器都认 `.txt .md .markdown` | `src/services/library/libraryService.ts:60`、`src/services/webdav/browse.ts:6`、`src/components/project/WebDAVFileBrowser.tsx:41` |
| 批量提取对没有解析器的格式走纯文本解码与切章，与单书同一套函数 | `src/services/pipeline/batchItem.ts:85-101` |
| `detectBookFormat` 对纯文本返回 `null` | `src/utils/file.ts:16-23` |
| 批量书名正则不含 `md` / `markdown` | `src/services/batchProcessingEngine.ts:267` |
| 单书纯文本书名用 `plainBookTitle`（去掉任意扩展名） | `src/services/pipeline/plainText.ts:22-26` |
| 云端摘要文件名去掉扩展名后拼接，不同扩展的同名书会落到同一文件 | `src/services/cloudCacheService.ts:75-85`、`:104-108` |
| CLI 批量已支持纯文本 | `src/cli/webdav_client.py:84-85`、`src/cli/chapter_extractor.py:343-349` |
| 章节缓存键不含书名，书名去扩展名不影响缓存命中 | `src/services/pipeline/persistence.ts:87-92` |
| 文件列表图标只区分 `.pdf` 与其它 | `src/components/project/batch/BatchFileTab.tsx:116-120` |

推断 / 未验证：书名进入了章节与书级提示词的上下文，所以对**已经**用旧书名（带 `.md`）批量处理过的纯文本书，修正书名后若重新处理，书级步骤的输入会变；但章节缓存键不含书名，章节不会重新付费。目前网页批量无法选中纯文本，所以这类旧结果理论上只可能来自手工构造的队列，实际数量推断为零，未核实。

## Impact

- Affected specs：`batch-ui`（ADDED）
- Affected code：`src/components/project/batch/useBatchFileSelection.ts`、`src/components/project/batch/BatchFileTab.tsx`、`src/services/batchProcessingEngine.ts`
- 优先级：P2。无依赖，不被依赖
- 非目标：mobi / azw3；批量里的文档导入（见 `add-document-import`）；修改云端摘要的命名规则（同名冲突只提示，不改名，改名会让既有缓存失联）；CLI 改动（已支持）
