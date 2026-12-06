# Change: 质量门禁可执行化——覆盖率棘轮、文件行数守卫、样式检查、孤儿模块与可访问性冒烟

## Why

这个项目写成测试的约定都守住了（`tests/designSystem.test.ts`、`tests/i18nCoverage.test.ts`、`scripts/check-chunk-cycles.mjs`），只写在文档里的约定却在漂移：「单文件不超过 400 行」现有 15 个文件违反，覆盖率 80% 的目标没有任何度量，`lint:css` 不进 CI，零引用模块要靠人工检索才发现。本变更把这些约定改写成 CI 上会红的守卫，并用「棘轮」（只许变好、不许变坏）收敛存量，不要求一次还清。

## What Changes

- **覆盖率棘轮**：前端（vitest + v8，依赖已装未配置）与 CLI（pytest-cov，`fail_under`）分别度量；阈值取首次实测值向下取整，此后只许升、不许降，长期目标 80%；进 CI。
- **文件行数守卫**：`src/` 下 `.ts/.tsx`（不含 `.d.ts`）不超过 400 行，写成测试；现有 15 个超限文件登记为例外并记下当前行数，例外清单只减不增、登记行数只降不升；逐个做行为不变的拆分，拆完即移出例外。
- **棘轮比对脚本**：一个脚本在 PR 上把「覆盖率阈值」与「行数例外清单」和 `master` 上的版本比对，任何放松都失败。
- **`lint:css` 进 CI**。
- **孤儿模块检测**：用生产构建本身的模块图（Vite / Rollup 与 Functions 的 esbuild）找出不被任何生产入口引用的 `src/` 文件，不新增依赖；孤儿默认删除，保留须登记理由。
- **可访问性冒烟**：新增开发依赖 `axe-core`，在 jsdom 里对登录、书库、处理配置、阅读工作台四个主要视图跑名称 / 角色 / 标签类规则；加键盘可达的最小断言。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| CI 的 web 任务只有 typecheck、lint、test、vite build 与三个检查脚本；CLI 只跑 `pytest -q` | `.github/workflows/ci.yml:19-25`、`:33` |
| `lint:css` 只出现在 `lint:all` 里，CI 不调用 | `package.json:14-15`；`.github/workflows/ci.yml:20` 只跑 `pnpm lint` |
| `@vitest/coverage-v8` 已装，但 vitest 配置没有 `coverage` 段 | `package.json:79`、`vitest.config.ts:19-25` |
| CLI 有 `pytest-cov` 与 `[tool.coverage.run]`，没有 `fail_under`，`addopts` 不带 `--cov` | `pyproject.toml:19`、`:29`、`:33-36` |
| 超过 400 行的 `src` 文件共 15 个（`wc -l` 于 2026-12-06 复核）：`services/epubProcessor.ts` 804、`services/ai/aiService.ts` 736、`services/metadataFormatter.ts` 674、`components/workspace/ReaderWorkspace.tsx` 674、`services/pdfProcessor.ts` 636、`stores/batchQueueStore.ts` 620、`study/pack/buildPack.ts` 601、`components/EpubReader.tsx` 538、`App.tsx` 523、`services/cloudCacheService.ts` 516、`study/studyStore.ts` 496、`hooks/useBookProcessing.ts` 485、`services/shared/sharedState.ts` 427、`charts/plugins/person-graph/PersonGraphChart.tsx` 421、`services/batchProcessingEngine.ts` 404 | `find src -name '*.ts' -o -name '*.tsx' \| xargs wc -l` |
| 既有守卫测试的写法：扫描 `src/`、例外表 `EXEMPT` 逐条写理由 | `tests/designSystem.test.ts:10-25` |
| `src/services/epub/textExtractor.ts` 导出 `extractTextFromXHTML`，`src/`、`tests/`、`functions/`、`scripts/` 中无任何引用 | `src/services/epub/textExtractor.ts:11`；对四个目录 `*.ts/*.tsx/*.js/*.mjs` 检索 `textExtractor` 与 `extractTextFromXHTML` 无命中 |
| `anchorExtractor.ts` 只被 `epub/index.ts` 再导出、被孤儿 `textExtractor.ts` 引用；`epubProcessor.ts` 从 `./epub` 只取工具函数 | `src/services/epub/index.ts:24-27`、`src/services/epubProcessor.ts:9-15` |
| 「零引用模块要删除」已是需求，但只能人工检索 | `openspec/specs/lint-quality-gates/spec.md:32-47` |
| Functions 会引用 `src/` 下的模块（如 `webdavProxyUtils`），CI 已用 esbuild 逐入口打包 | `functions/api/ai/[[path]].js:3-6`、`scripts/check-functions-build.mjs:24-33` |
| ESLint 配置里没有 jsx-a11y 之类的可访问性规则，仓库里没有 axe | `config/eslint.config.js:8-29`、`package.json:71-95` |
| CLI 也有超过 400 行的文件：`ai_client.py` 562、`config.py` 537、`batch_processor.py` 452 | `wc -l src/cli/*.py` |

推断 / 未验证：当前覆盖率数值未测（本变更禁止在测之前写数字，任务 1.1 测得后回填）；`pnpm lint:css` 现在是否零违规未跑；Rollup 对「整模块被摇树掉」的文件是否仍列在 `chunk.modules` 里未实测，这决定 `anchorExtractor.ts` 能否被脚本自动发现（任务 4.2 实测）；jsdom 下 axe 对 Radix 弹层的结果是否稳定未验证。

## Impact

- Affected specs：`lint-quality-gates`（只加 ADDED）
- Affected code：`vitest.config.ts`、`pyproject.toml`、`.github/workflows/ci.yml`、`package.json`、`vite.config.ts`（仅加一个按环境变量启用的模块清单插件）、`scripts/check-functions-build.mjs`（输出 metafile）；新增 `tests/fileSize.test.ts`、`tests/a11ySmoke.test.tsx`、`scripts/check-ratchets.mjs`、`scripts/check-orphans.mjs`；拆分涉及上表 15 个文件
- 优先级：P1。无前置依赖；`add-e2e-smoke` 可复用本变更的 CI 结构
- 非目标：CLI Python 文件的行数守卫（只记录，另议）；颜色对比度（jsdom 算不出，已由 `tests/themeContrast.test.ts` 守着）；屏幕阅读器人工走查；变异测试；一次性把覆盖率补到 80%
