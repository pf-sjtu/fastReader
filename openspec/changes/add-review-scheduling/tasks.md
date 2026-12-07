## 1. 纯函数（`src/study/review/`）

- [x] 1.1 `cards.ts`：从速读包、自测 + 作答、笔记派生卡片（id 规则、快照、无批注不出卡）；夹具 `tests/fixtures/review/sources.json` / `sources.expected.json`
- [x] 1.2 `schedule.ts`：Leitner 六盒、本地日历日、逾期不追补、新卡每日上限 20；夹具 `tests/fixtures/review/schedule-cases.json`
- [x] 1.3 `merge.ts`：条目级合并与墓碑（30 天），复用笔记合并的判定口径
- [x] 1.4 `reconcile.ts`：来源重生成后标记 / 清除「来源已更新」、笔记删除时写墓碑

## 2. 存储

- [x] 2.1 `ArtifactKind` 增加 `review`；`reviewStore.ts` 接入既有信封 IO 与待写队列（防抖 3 秒）
- [x] 2.2 三种不覆盖云端情形与 `missing` 时推送的用例

## 3. 界面

- [x] 3.1 `StudyKitPanel` 顶部入口：未开启 / 有到期 / 无到期三态
- [x] 3.2 `ReviewSession.tsx`：正面 → 翻面 → 记得 / 忘了，完成后显示本次张数
- [x] 3.3 书库首页「今日待复习」行

## 4. 书库摘要

- [x] 4.1 核实书库索引合并对未知可选字段的处理（回填 proposal 的「未验证」）
- [x] 4.2 保存 `review` 信封时写入索引条目 `reviewSummary`；首页只读该字段

## 5. 收尾

- [x] 5.1 断言开启复习与复习会话无 `/api/ai` 请求
- [x] 5.2 `pnpm test` 与 `pnpm build` 通过
- [x] 5.3 速读页签入口、复习会话、书库行在 390px 下检查（已由 `tests/e2e/review-390.e2e.ts` 在 390px Chromium 实测通过：`pageWidth=390`、会话弹窗 `columns=1` 且翻面前后 `scrollWidth===clientWidth`、`maxRight<=390.5`、全程 0 次 `/api/ai` 调用）
- [x] 5.4 更新项目 `AGENTS.md` 的 Artifacts 段落（新增 `review` 种类）与 `docs/artifact-store.md` 的产物表
