## 1. 覆盖率基线与棘轮

- [ ] 1.1 本地实测前端（`pnpm exec vitest run --coverage`）与 CLI（`uv run pytest -q --cov`）的 lines / branches / functions / statements，记录数值与日期（带时区），回填 `design.md` 与本文件
- [ ] 1.2 `vitest.config.ts` 增加 `coverage`（provider v8，范围 `src/**/*.{ts,tsx}`，排除 `.d.ts`、`src/cli`、`tests/tour`），阈值取 1.1 实测值向下取整
- [ ] 1.3 `pyproject.toml` 增加 `[tool.coverage.report] fail_under`；CI 的 cli 任务改为带覆盖率运行
- [ ] 1.4 编写 `scripts/check-ratchets.mjs`：与 `origin/master` 比对覆盖率阈值与行数例外表；CI checkout 拉取 `master` 基准

## 2. 文件行数守卫

- [ ] 2.1 用 `wc -l` 复核超限清单，编写 `tests/fileSize.test.ts`，15 个文件按当前行数登记例外
- [ ] 2.2 覆盖场景：新文件超限、例外变长、例外已达标未移除、例外文件不存在
- [ ] 2.3 拆分前为章节缓存键生成快照夹具 `tests/fixtures/cache-keys/snapshot.json`

## 3. 行为不变的拆分（每完成一个即移出例外表）

- [ ] 3.1 `src/services/epubProcessor.ts`（804）
- [ ] 3.2 `src/services/ai/aiService.ts`（736）
- [ ] 3.3 `src/services/metadataFormatter.ts`（674）、`src/components/workspace/ReaderWorkspace.tsx`（674）
- [ ] 3.4 `src/services/pdfProcessor.ts`（636）、`src/stores/batchQueueStore.ts`（620）、`src/study/pack/buildPack.ts`（601）
- [ ] 3.5 `src/components/EpubReader.tsx`（538）、`src/App.tsx`（523）、`src/services/cloudCacheService.ts`（516）
- [ ] 3.6 `src/study/studyStore.ts`（496）、`src/hooks/useBookProcessing.ts`（485）、`src/services/shared/sharedState.ts`（427）
- [ ] 3.7 `src/charts/plugins/person-graph/PersonGraphChart.tsx`（421）、`src/services/batchProcessingEngine.ts`（404）

## 4. 样式检查与孤儿模块

- [ ] 4.1 本地跑 `pnpm lint:css`，存量违规先修；CI web 任务加 `pnpm lint:css`
- [ ] 4.2 `vite.config.ts` 加按 `JUHUA_MODULE_GRAPH` 启用的模块清单插件；`check-functions-build.mjs` 输出 metafile；实测摇树掉的模块是否仍在清单里
- [ ] 4.3 编写 `scripts/check-orphans.mjs`（含例外表与理由），接入 CI
- [ ] 4.4 处理首批孤儿：删除 `src/services/epub/textExtractor.ts`；核对 `anchorExtractor.ts` 与 `epub/index.ts` 的再导出是否仍有生产使用，无则一并删除

## 5. 可访问性冒烟

- [ ] 5.1 加开发依赖 `axe-core`，编写 `tests/a11ySmoke.test.tsx`：登录页、`LibraryView`、处理配置（`ConfigStep`）、`ReaderWorkspace`
- [ ] 5.2 跑出存量 serious / critical 违规，修掉能低成本修的，其余按「视图 + 规则 + 次数」登记
- [ ] 5.3 键盘断言：无正 tabindex；可点击的非原生元素带 role 与 tabindex；设置弹窗的焦点进入与 Escape 归还

## 6. 收尾

- [ ] 6.1 `pnpm test`、`uv run pytest -q`、`pnpm build` 通过；CI 全绿
- [ ] 6.2 更新项目 `AGENTS.md`：列出各守卫与例外登记方式，删除文档中与守卫重复的口头约定
