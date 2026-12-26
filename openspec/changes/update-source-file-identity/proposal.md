# Change: 同名不同书时先问，不误读也不覆盖

## Why

云端摘要按「去掉扩展名的文件名」存放。`甲.txt` 与 `甲.md`，或两个目录里的 `甲.epub`，对应同一个摘要文件：打开第二本会看到第一本的总结，批量会把它当成已处理而跳过，关闭跳过则会覆盖第一本已付费的结果。`update-batch-plain-text` 只在同一次勾选里提示，分两次处理就没有任何提示。

2026-12-26（UTC+08:00）补测坚果云书目录。634 份 EPUB 和 5 份 Markdown 去扩展名、过滤文件名非法字符并归一空白后，重复主干为 0 组。该快照无法排除换目录或后续导入时的冲突，仍保留来源核对。

## What Changes

- 写云端结果时记录源文件的完整内容摘要；读取、跳过与覆盖前核对。
- 不是同一本书时说明情况，由用户决定继续还是取消。要让两本并存，请用户改源文件名。
- 旧结果没有身份信息时，可以查看；覆盖前需要确认。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 摘要路径去掉扩展名并清洗 | `src/services/cloudCacheService.ts:54-64`、`:85-87` |
| 单书直接接受同名缓存 | `src/hooks/useBookFileCloudCache.ts:75-97` |
| 批量在下载源文件之前就决定跳过 | `src/services/batch/processBatchItem.ts:122-130`、`src/services/pipeline/batchItem.ts:64-83` |
| 现有提示只看同一次选择 | `src/components/project/batch/stemConflicts.ts:8-15` |
| 既有书指纹只取大小与前 64KB，不足以授权覆盖 | `src/services/pipeline/cacheKeys.ts:88-112` |
| 已登记为残余风险 | `docs/roadmap.md` 已知缺陷第 10 条 |

推断 / 未验证：你的书库里有多少同主干文件没有统计，可用任务 1.1 的只读脚本得到。

## Impact

- Affected specs：`cloud-cache`（1 条修改、2 条新增）、`library`（1 条修改）
- Affected code：`src/services/cloudCacheService.ts`、`src/services/metadataHeader.ts`、`src/hooks/useBookFileCloudCache.ts`、`src/services/pipeline/batchItem.ts`、`src/services/batch/processBatchItem.ts`
- 优先级：P1。批准前先看任务 1.1 的数字
- 依赖：条件写入用 `update-cloud-write-consistency`；`update-batch-plain-text` 须先归档，其「后处理的会覆盖先处理的」随后由本变更改写
- 已处理的书：路径与本机缓存键不变，不会重新付费
- 非目标：
  - 自动另存或改名。这会牵动命名规则、CLI、书库索引、产物目录与清理，代价远大于让用户改一次文件名
  - CLI：仍按文件是否存在跳过（`update-cli-chapter-parity` 的约定）；关闭跳过后同名覆盖的风险保留，在 CLI 说明中写明
  - 笔记、速读等产物仍按书名与作者归档，同名同作者的两本书会共用目录，本变更不处理
