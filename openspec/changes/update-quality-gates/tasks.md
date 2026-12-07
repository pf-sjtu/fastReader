## 1. 覆盖率基线与棘轮

- [x] 1.1 2026-12-07 02:59 +08:00，前端实测行 84.72%、分支 74.18%、函数 80.36%、语句 82.55%。CLI 实测见 1.3，两端的分母和口径见 `design.md`。
- [x] 1.2 `vitest.config.ts` 使用 v8，范围 `src/**/*.{ts,tsx}`，排除 `.d.ts`、`src/cli`、`tests/tour`，行／分支／函数／语句门槛分别为 84%／74%／80%／82%。
- [x] 1.3 `pyproject.toml` 设置 `fail_under = 93`，CI 的 CLI 任务启用覆盖率。2026-12-07 02:41 +08:00 实测 CLI 可执行行及语句 93.32%、分支 86.40%、函数 95.60%（有执行行的 326／341 个命名函数）。
- [x] 1.4 与 `origin/master` 比对覆盖率阈值、行数例外表及 a11y 例外次数。CI checkout 拉取完整基准，棘轮单测覆盖下降、上升与首次引入。

## 2. 文件行数守卫

- [x] 2.1 按 `wc -l` 口径复核 `2afe6fd` 的超限清单，20 个文件按实测行数登记并由 `tests/fileSize.test.ts` 守卫。
- [x] 2.2 测试覆盖新文件超限、例外变长、例外已达标未移除、例外文件不存在。
- [x] 2.3 拆分前为四条章节缓存路径生成 LF 与 CRLF 两套快照，核对完整读写键与配置指纹。

## 3. 行为不变的拆分（每完成一个即移出例外表；含后续新增的 5 个超限文件一并拆完清零）

- [x] 3.1 `src/services/epubProcessor.ts`（854 → 353）
- [x] 3.2 `src/services/ai/aiService.ts`（761 → 384）
- [x] 3.3 `src/services/metadataFormatter.ts`（681 → 292）、`src/components/workspace/ReaderWorkspace.tsx`（758 → 367）
- [x] 3.4 `src/services/pdfProcessor.ts`（734 → 208）、`src/stores/batchQueueStore.ts`（641 → 350）、`src/study/pack/buildPack.ts`（608 → 386）
- [x] 3.5 `src/components/EpubReader.tsx`（578 → 376）、`src/App.tsx`（608 → 327）、`src/services/cloudCacheService.ts`（529 → 387）
- [x] 3.6 `src/study/studyStore.ts`（553 → 233）、`src/hooks/useBookProcessing.ts`（536 → 374）、`src/services/shared/sharedState.ts`（446 → 394）；另拆 `src/hooks/useBookFile.ts`（439 → 342）、`src/services/pipeline/bookPipeline.ts`（485 → 375）、`src/services/pipeline/persistence.ts`（403 → 300）、`src/components/sections/ChapterSelectionSection.tsx`（416 → 223）、`src/services/webdavService.ts`（402 → 367）
- [x] 3.7 `src/charts/plugins/person-graph/PersonGraphChart.tsx`（421 → 382）、`src/services/batchProcessingEngine.ts`（543 → 246）

## 4. 样式检查与孤儿模块

- [x] 4.1 `pnpm lint:css` 本地通过并接入 CI。
- [x] 4.2 前端主构建和 Worker 输出模块清单，9 个 Functions 入口输出 esbuild 输入清单。实测纯再导出入口及被摇树移除的模块在 `chunk.modules` 缺席。
- [x] 4.3 `scripts/check-orphans.mjs` 接入 CI。首轮 19 个候选，审计清理 `src/services/epub/index.ts` 后登记 15 个纯类型/构建再导出模块，最终剩余 0 个未登记候选。
- [x] 4.4 两个 EPUB 孤儿在基准提交中已删除。首轮实测另清理 5 个运行时无用模块，审计复核后一并删除仅测试引用的 `src/services/epub/index.ts`。

## 5. 可访问性冒烟

- [x] 5.1 新增 `axe-core`，在 jsdom 中渲染登录、书库、处理配置与阅读工作台。
- [x] 5.2 四个视图实测均无 serious / critical 违规，例外登记为空。测试同时拦截新增违规和过期登记。
- [x] 5.3 正 `tabindex`、非原生点击目标语义与设置弹窗的焦点进入、Escape 关闭、焦点恢复均有断言。

## 6. 收尾

- [x] 6.1 `pnpm test`、`uv run pytest -q`、`pnpm build` 通过；CI 全绿（2026-12-07 GitHub Actions run `47793945495`：`cli` 18s / `web` 4m21s / `e2e` 1m51s 全部通过）
- [x] 6.2 更新项目 `AGENTS.md`：列出各守卫与例外登记方式，删除文档中与守卫重复的口头约定
