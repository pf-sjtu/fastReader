# Change: 最小复习调度——用已有产物做间隔复习卡片

## Why

速读包里的术语、自测里答错的题、带批注的划线，都是读完一本书后最值得回看的东西，但现在只能在各自面板里手动翻。用户没有选择「学习闭环」方向，所以这里只做最小可行版本：不新增任何模型调用，把已有产物变成按间隔出现的复习卡片。

## What Changes

- 新增复习卡片，来源只有三类已有产物：速读包术语（术语 → 释义）、自测中答错的题（题目 → 正确答案与解析）、带批注的划线（批注 → 引文）。**不调用模型生成任何卡片内容。**
- 复习按本书开启（「开始复习本书」）；开启后新答错的题、新写批注的划线自动加入。
- 调度用 Leitner 六盒固定间隔（1 / 2 / 4 / 8 / 16 / 32 天），自评「记得 / 忘了」两档，规则写成纯函数并有夹具。
- 入口两处：对照栏「速读」页签顶部显示本书「今日待复习 N 张」；书库首页显示「今日待复习」书目行（只列有到期卡片的书，数据来自书库索引上的摘要字段，不逐书读取云端）。
- 复习记录作为新的产物种类 `review` 存 WebDAV 信封，遵守产物信封既有规则，按卡片 id + `updatedAt` 合并。
- 卡片保存内容快照：来源产物重新生成后，卡片与复习进度保留并标注「来源已更新」；来源笔记被删除时卡片随之删除（写墓碑）。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 速读包每章有术语与释义 | `src/study/schema.ts:23`、`:26-33` |
| 自测题含题目、选项、答案下标或参考答案、解析、出处章节 | `src/study/schema.ts:85-97` |
| 作答记录 `picked` / `correct`，与题目按 id 对位 | `src/study/persistence.ts:14-20` |
| 重新出题会清空作答记录 | `openspec/specs/study-tools/spec.md:40` |
| 「只看错题」按 `correct === false` 筛 | `src/components/study/QuizPanel.tsx:139` |
| 笔记含引文、批注、章节信息、`updatedAt` 与墓碑 | `src/notes/notes.ts:19-34` |
| 笔记合并按 id 取 `updatedAt` 较新者 | `src/notes/notes.ts:134-142` |
| 共用信封含 `schema / bookKey / inputsFp / updatedAt`，复习使用同一套读写和路径 | `src/services/artifacts/envelope.ts`、`src/services/artifacts/io.ts` |
| 绝不覆盖云端的三种情形与笔记墓碑 30 天 | `docs/artifact-store.md:40-41` |
| 对照栏已有 `study`、`quiz`、`notes` 页签 | `src/components/workspace/ReaderWorkspace.tsx:351-353` |
| 书库索引条目可携带按书的附加字段（如 `studyFp`） | `src/services/library/types.ts:39-43` |

已核实，旧版 `migrateIndex` 通过白名单重建条目，会丢弃未知可选字段。`mergeIndexes` 原先用更新时间较新的整条记录覆盖较旧条目，也会丢掉只出现在较旧条目上的字段。本次让索引读写及合并保留未知附加字段，已知字段仍按原规则清洗，云端书目叠加字段仍不写入索引。复习摘要按信封更新时间独立选新，后续的阅读进度等更新也能保留它。`tests/library/libraryIndex.test.ts` 覆盖读入、合并和序列化往返。仍运行旧代码的客户端在重写索引时可能丢弃这些字段。

`reviewSummary` 保留 `{ due, next }`，附带各到期日的张数 `byDay` 和信封更新时间 `at`。日期变化后，书库可以从同一个字段算出实际到期数。简答题的 `correct` 来自用户自评，作为错题来源时同样采信。

## Impact

- Affected specs：新增 `review`
- Affected code：新增 `src/study/review/`（卡片派生、调度、合并，纯函数）与 `reviewStore.ts`；`src/services/artifacts/envelope.ts`（新增种类 `review`）；`src/components/study/StudyKitPanel.tsx`（入口）；新增 `src/components/study/ReviewSession.tsx`；`src/services/library/types.ts`（可选摘要字段）与书库首页
- 优先级：P3（最低）。不依赖其它 change；不被依赖
- 非目标：Anki 导出；阅读目标、打卡、连续天数与统计图；推送 / 邮件提醒；用模型生成新卡片或改写卡片；SM-2 / FSRS 等自适应算法；跨书混合复习会话（书库只列书，复习仍按书进行）
