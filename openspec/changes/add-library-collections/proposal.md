# Change: 书库自建标签与书单

## Why

书架现在只能按 EPUB 元数据里的分类（`dc:subject`，一套 18 类的受控词表）组织，用户不能按自己的读书目的归类，也不能把几本书排成一个有顺序的书单。跨书学习（`add-cross-book-study`）需要一个「选书范围」，书单与标签是最自然的来源。

## What Changes

- 新增**用户标签**：给书打多个自定义标签；标签可重命名、删除。
- 新增**书单**：有名字、有顺序的书集合；可增删书、调整顺序。
- 标签与书单存进**共享状态的新分区 `collections`**（服务端 D1 / KV，乐观锁 + 三方合并），以云端书目 id 指书，**真实条目与虚拟条目一视同仁**；不写进 WebDAV 的 `library.json`，也不写进云端书目条目。
- 接入书架：标签筛选 chip、按标签分组（`GroupBy` 新增 `tag`）、书单视图（按书单顺序展示）。
- 悬挂引用：书从云端书目删除后，书单里保留它的名字并标「已不在书库」，**不自动移除**，由用户手动清理。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 分组维度只有状态 / 格式 / 作者 / 目录 / 分类 / 年份 / 出版社 | `src/services/library/libraryOrganize.ts:6` |
| 分类来自云端书目的 `subjects`，分组只取第一个分类以免重复出现 | `src/services/library/libraryOrganize.ts:28-30`、`src/services/library/cloudCatalog.ts:177-178` |
| 书库索引条目以 WebDAV 路径为主键；云端叠加字段与虚拟条目不写进 `library.json` | `src/services/library/types.ts:20-22`、`:53-66`、`src/services/library/cloudCatalog.ts:5-8` |
| 虚拟条目路径是 `cloud://<id>/<文件名>`，只在内存里生成 | `src/services/library/cloudCatalog.ts:15-17`、`:108-131` |
| `library.json` 合并按**整条目** `updatedAt` 取新，一台设备写进度会盖掉另一台对同一条目的其它改动 | `src/services/library/libraryIndex.ts:107-115` |
| 云端书目条目经服务端白名单清洗，只留已知字段 | `functions/_lib/covers.js:35-61` |
| 书变了时 `?replace=1` 整条替换云端条目（旧字段不残留） | `docs/covers-kv.md:124` |
| 书的云端 id：有 `catalogId` 用它，否则 `bookIdOf(path)` | `src/services/library/libraryStore.ts:274` |
| 共享状态分区白名单（服务端与客户端各一份） | `functions/_lib/kv.js:4`、`src/services/shared/sharedState.ts:40`、`:53` |
| 共享状态写入带 `If-Match` 乐观锁，冲突回 409 与最新值 | `functions/api/state/[[section]].js:148-165` |
| 客户端三方合并：对象逐键向下合并，标量 / 数组双改时远端胜出并记冲突 | `src/services/shared/sharedState.ts:87-115` |
| 共享状态单次写入上限 2MB | `functions/api/state/[[section]].js:8` |

推断 / 未验证：
- 标签与书单的数据量按「≤200 个标签、≤100 个书单、每单 ≤500 本」估算在几十 KB，远低于 2MB 上限；未实测。
- 共享状态在启动时整体读取（`readAllSections`），新增一个小分区对首屏的影响未测，预计可忽略。
- 旧版本客户端收到不认识的分区时是否静默忽略，未读到对应代码确认；任务 1.2 用测试锁定。

## Impact

- Affected specs：`library`（只 ADDED）
- Affected code：`functions/_lib/kv.js`、`src/services/shared/sharedState.ts`（新分区）；新增 `src/stores/collections/`、`src/services/library/collections.ts`（纯函数）；`src/services/library/libraryOrganize.ts`、`libraryIndex.ts`（筛选与分组）；`src/components/library/`（标签编辑、书单视图、工具栏）
- 优先级：P2。被依赖：`add-cross-book-study`（选书范围）
- 非目标：智能书单 / 规则书单；从 EPUB 分类自动生成标签；标签层级；书单分享给他人或公开链接（不做多用户）；改动云端书目的 `subjects`；书签（明确不做）
