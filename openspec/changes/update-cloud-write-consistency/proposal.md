# Change: 云端写回只改自己的部分，并能识别不匹配的文件

## Why

单章重生成已经按章合并、条件写入。但重做图表、重试关联或综述、整书同步仍然无条件覆盖整份摘要：设备甲刚改好第 3 章，设备乙没刷新就重做一次图表，第 3 章会退回旧版。

同一本书的摘要、章节哈希、图表和旁路是分开上传的。中途断网时，新摘要可能配着旧哈希，换设备续跑会把错代结果写进本机缓存。另外，长任务途中改了 WebDAV 目录，一组文件可能分散在两个目录。

## What Changes

- 书级单步（关联、综述、图表）只替换自己的那一段，沿用单章写回的条件写流程。
- 整书写回以读取时的版本为条件；云端已变时不静默覆盖。
- 先提交摘要，摘要里登记其他文件的内容指纹；读取时指纹不符就不采用。
- 用其他模型或带指示重写的章，不再被当成默认配置的结果续跑。
- 任务开始时固定 WebDAV 目标，途中变化则停止写入。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 图表完成后强制整份写摘要 | `src/hooks/useKeyCharts.ts:38-43` |
| 书级重试用打开时的整书对象写回 | `src/hooks/useBookSteps.ts:72-80` |
| 整书上传不带条件 | `src/services/autoSyncService.ts:105`；`src/services/webdavService.ts:245-252` 默认覆盖 |
| 单章写回已有条件写与文本级合并可复用 | `src/services/regeneration/cloudWriteback.ts:76-100`、`cloudMerge.ts:158-173` |
| 哈希上传失败只记日志 | `src/services/pipeline/cloudResume.ts:84-96` |
| 续跑按章数与序号取摘要，不核对是否同批 | `src/services/pipeline/cloudResume.ts:106-117`；用旧哈希配新摘要的合成输入，纯函数返回了新摘要（已复现） |
| 写回时重新读取当前配置 | `src/services/autoSyncService.ts:78-90` |
| 带目标核对的写法已有先例 | `src/services/artifacts/io.ts:47-69` |

推断 / 未验证：多设备交错覆盖与断写由代码推出，未在真实 WebDAV 上复现。

## Impact

- Affected specs：`cloud-cache`（新增需求）
- Affected code：`src/services/autoSyncService.ts`、`src/services/regeneration/cloudWriteback.ts`、`src/services/pipeline/cloudResume.ts`、`src/services/cloudCacheSidecars.ts`、`src/hooks/useKeyCharts.ts`、`src/hooks/useBookSteps.ts`、`src/services/pipeline/batchItem.ts`
- 优先级：**P0**
- 依赖：`add-chapter-regeneration`（单章条件写扩展到书级与整书）；`update-cache-identity` 须先归档，其续跑条件由本变更收窄
- 已处理的书：没有新标识的旧文件按原规则读取，不会重新付费；断写后不可复用的章会先显示预估
- 非目标：实时协同；自动合并同一章的两份改写
