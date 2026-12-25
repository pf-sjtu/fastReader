# Change: 本机写不进去时要说，并能备份自己的数据

## Why

笔记先更新界面，再写本机；写失败只记日志。如果这时云端也不可用，界面看起来一切正常，刷新后笔记就没了。付费得到的章节缓存写失败同样没有提示，下次会重新付费。

「导出配置」不含笔记、复习进度、标签与书单。更换 WebDAV 或重建浏览器环境时，这些亲手写的内容没有整体备份。

## What Changes

- 本机写失败时显示常驻提示，并能立即导出未保存的内容。
- 向浏览器申请持久存储。
- 空间不足时先清可再生的索引，不动手写与付费内容。
- 新增「用户数据备份」的导出与恢复。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 笔记本机保存失败只记日志 | `src/notes/notesStore.ts:229-233` |
| 待同步队列保存失败只记日志 | `src/services/artifacts/outbox.ts:25-32` |
| 章节缓存写失败的返回值被忽略 | `src/services/pipeline/persistence.ts:186-192` |
| 没有申请持久存储 | 在 `src/` 中检索 `storage.persist` 为 0 处 |
| 本机有十余个独立数据库 | `src/` 中 `createStore(` 共 13 处，其中笔记、复习、OCR、采用版不可再生 |
| 配置导出不含用户内容 | `src/services/configExportService.ts:49-64`、`:145-163` |

推断 / 未验证：配额耗尽未在真实浏览器触发；各库实际占用没有数据。

## Impact

- Affected specs：`local-data`（新能力）
- Affected code：`src/notes/notesStore.ts`、`src/services/artifacts/outbox.ts`、`src/services/cacheService.ts`、`src/study/review/reviewStore.ts`、设置弹窗，新增 `src/services/localData/`
- 优先级：P1。第 1 组可单独交付
- 已处理的书：不改缓存键；减少误清导致的重新付费
- 非目标：备份原书；把密钥放进备份；自动定时备份
