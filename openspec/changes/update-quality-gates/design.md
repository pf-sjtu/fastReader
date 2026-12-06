# Design: 质量门禁可执行化

## Context

约定能不能被遵守，取决于它是不是 CI 上会红的检查。本变更要把四条只写在文档里的约定（行数、覆盖率、样式检查、零引用模块）和一条从未有过的检查（可访问性）变成守卫。难点是存量：15 个超限文件、未知的覆盖率、可能存在的样式违规，都不能要求一次清零，否则守卫开不起来。

## Goals / Non-Goals

- Goals：每条守卫都能在 CI 上失败；存量用「棘轮」收敛，只许变好；尽量不加依赖。
- Non-Goals：一次补齐覆盖率；为拆文件而改行为；引入通用的代码质量平台。

## Decisions

### 1. 棘轮由一个比对脚本统一执行

`scripts/check-ratchets.mjs` 在 PR 上用 `git show origin/master:<文件>` 取基准，比对两类数据：

- `vitest.config.ts` 的 `coverage.thresholds` 与 `pyproject.toml` 的 `fail_under`：任何一项低于基准即失败。
- `tests/fileSize.test.ts` 的例外表：新增条目、登记行数升高即失败。

为什么不靠测试本身：测试只能看到当前文件，看不到「上一个版本是多少」，改测试的人可以同时放宽阈值。为什么不用 vitest 的 `thresholds.autoUpdate`：它会在 CI 里改写配置文件，结果不进版本库；可以在本地用来抬阈值，但不作为守卫。推送到 `master` 本身时基准就是自己，脚本跳过。

### 2. 行数口径与 `wc -l` 一致

按换行符计数（末尾无换行的最后一行也算一行），排除 `.d.ts`。只管 `src/` 下的 `.ts/.tsx`：CLI 的 Python 文件另有 3 个超限，本变更只记录不设守卫，避免一次铺太大。

### 3. 孤儿检测用生产构建自己的模块图，不加依赖

- 前端：`vite.config.ts` 加一个只在环境变量 `JUHUA_MODULE_GRAPH=<输出路径>` 存在时启用的插件，在 `generateBundle` 里收集各 chunk 的 `modules` 键，写到 `dist/` 之外。
- Functions：`check-functions-build.mjs` 打开 esbuild 的 `metafile`，把各入口的 `inputs` 一并写出。
- `scripts/check-orphans.mjs` 取两者并集，与 `src/**/*.{ts,tsx}`（排除 `.d.ts` 与 `src/cli`）求差；差集即孤儿。

备选 knip：能做到导出级（未使用的导出），但要维护一份入口与别名配置，且是新依赖。否决理由：文件级已经覆盖现有已知问题；构建模块图天然处理别名、动态 `import()` 与 `?raw`，与线上真实可达性一致。只被测试引用的文件也算孤儿——生产代码没人用，测试守着它没有意义。

### 4. 可访问性冒烟放在 jsdom，只跑 jsdom 算得准的规则

新增开发依赖 `axe-core`（不加封装库，直接 `axe.run(container)`）。启用名称 / 角色 / 标签 / ARIA 属性类规则，关闭 `color-contrast`（jsdom 不做布局与层叠计算，结果不可信；对比度已有 `tests/themeContrast.test.ts`）。影响级别为 serious / critical 的违规使测试失败；首次跑出的存量违规按「视图 + 规则 id + 次数」登记，同样走棘轮。真实浏览器里的 axe 留给 `add-e2e-smoke` 以后按需加，不在本变更内。

### 5. 拆分按「行为不变」验收

每拆一个文件：原有测试不改断言即通过；对外导出路径保持（原文件改为再导出或调用方同步改 import）；拆完从例外表删除该条。优先顺序按行数从大到小，`epubProcessor.ts`、`aiService.ts` 先做。

## Risks / Trade-offs

- 覆盖率阈值向下取整后，波动 1% 以内的删测试不会被拦。接受：棘轮防的是持续下滑，不是单次波动。
- `check-ratchets.mjs` 依赖 CI 拉到 `origin/master`；`actions/checkout` 需 `fetch-depth: 0` 或单独 `git fetch origin master`。

## Open Questions

- 存量 serious / critical 的 a11y 违规有多少，任务 5.2 跑出后回填。
