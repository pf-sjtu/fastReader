# Design: 质量门禁可执行化

## Context

项目将文件行数、覆盖率、样式和生产模块可达性写成 CI 门禁，同时加入可访问性冒烟。实现以 `2afe6fd` 为起点，按 `wc -l` 口径实测有 20 个超限文件。

## Goals / Non-Goals

- Goals：每条守卫都能在 CI 上失败；存量用「棘轮」收敛，只许变好；尽量不加依赖。
- Non-Goals：一次补齐覆盖率；为拆文件而改行为；引入通用的代码质量平台。

## Decisions

### 1. 棘轮由一个比对脚本统一执行

`scripts/check-ratchets.mjs` 在 PR 上用 `git show origin/master:<文件>` 取基准，比对三类数据：

- `vitest.config.ts` 的 `coverage.thresholds` 与 `pyproject.toml` 的 `fail_under`：任何一项低于基准即失败。
- `tests/fileSize.test.ts` 的例外表：新增条目、登记行数升高即失败。
- `tests/a11ySmoke.test.tsx` 的例外表：按视图与 axe 规则登记，禁止新增或提高次数。实测次数减少时必须同步更新登记。

为什么不靠测试本身：测试只能看到当前文件，看不到「上一个版本是多少」，改测试的人可以同时放宽阈值。为什么不用 vitest 的 `thresholds.autoUpdate`：它会在 CI 里改写配置文件，结果不进版本库；可以在本地用来抬阈值，但不作为守卫。CI 推送到 `master` 时通过 `GITHUB_EVENT_BEFORE` 与推送前提交比对（本地缺对象时先尝试 fetch，仍不可读则直接失败；仅全零 SHA 的首次建分支跳过历史对比）。

前端基线采于 2026-12-07 02:59 +08:00，使用 `pnpm exec vitest run --coverage --maxWorkers=4` 测量。

| 前端指标 | 实测 | 向下取整的门槛 |
| --- | ---: | ---: |
| 行 | 84.72%（18,798／22,186） | 84% |
| 分支 | 74.18%（15,368／20,715） | 74% |
| 函数 | 80.36%（5,149／6,407） | 80% |
| 语句 | 82.55%（22,294／27,006） | 82% |

2026-12-07 03:08 +08:00 启用门槛后的复验，前端 3,694 项通过、27 项跳过。行 84.72%、分支 74.18%、函数 80.34%、语句 82.54%，四项均达到门槛。复验前补齐批处理测试配置，并让缓存复用用例核对并发请求涉及的完整章节列表。

CLI 基线采于 2026-12-07 02:41 +08:00，使用 Windows x64 CPython 3.13.18。可执行行及语句均为 3,462／3,710（93.32%），`fail_under` 取 93%。同轮补测分支命中 1,042／1,206（86.40%），覆盖率 JSON 中有执行行的命名函数为 326／341（95.60%）。分支与函数数字用于记录，CLI 门禁使用语句覆盖率。

### 2. 行数口径

按换行符计数，LF / CRLF / CR / U+2028 / U+2029 均计为一次，末尾无换行的最后一行同样计入（与 TypeScript 行号口径一致）。范围为 `src/` 下的 `.ts/.tsx`，排除 `.d.ts`。存量 20 个超限文件已全部拆到 400 行以内，例外表已清零并强制 `Object.freeze`。

### 3. 孤儿检测用生产构建自己的模块图，不加依赖

- 前端：`vite.config.ts` 加一个只在环境变量 `JUHUA_MODULE_GRAPH=<输出路径>` 存在时启用的插件，在主构建与独立 Worker 构建的 `generateBundle` 中收集各 chunk 的 `modules` 键，写到 `dist/` 之外。
- Functions：`check-functions-build.mjs` 打开 esbuild 的 `metafile`，把各入口的 `inputs` 写到 `JUHUA_FUNCTIONS_METAFILE` 指定路径，缺省为 `tmp/functions-metafile.json`。
- `scripts/check-orphans.mjs` 取两者并集，与 `src/**/*.{ts,tsx}`（排除 `.d.ts` 与 `src/cli`）求差；差集即孤儿。

备选 knip：能做到导出级（未使用的导出），但要维护一份入口与别名配置，且是新依赖。否决理由：文件级已经覆盖现有已知问题；构建模块图天然处理别名、动态 `import()` 与 `?raw`，与线上真实可达性一致。只被测试引用的文件也算孤儿——生产代码没人用，测试守着它没有意义。

首轮实测有 19 个候选，清理 5 个模块并登记 14 项；第 3 组拆分后新增 2 个纯类型模块（`pdf/types.ts`、`studyStoreTypes.ts`），审计核查后又删除仅剩测试引用的 `src/services/epub/index.ts`，最终保留 15 个仍有生产引用的纯类型或再导出入口，0 未登记孤儿。

### 4. 可访问性冒烟放在 jsdom，只跑 jsdom 算得准的规则

新增开发依赖 `axe-core`（不加封装库，直接 `axe.run(container)`）。启用名称 / 角色 / 标签 / ARIA 属性类规则，关闭 `color-contrast`（jsdom 不做布局与层叠计算，结果不可信；对比度已有 `tests/themeContrast.test.ts`）。影响级别为 serious / critical 的违规使测试失败；首次跑出的存量违规按「视图 + 规则 id + 次数」登记，同样走棘轮。真实浏览器里的 axe 留给 `add-e2e-smoke` 以后按需加，不在本变更内。

### 5. 拆分按「行为不变」验收

每拆一个文件：原有测试不改断言即通过；对外导出路径保持（原文件改为再导出或调用方同步改 import）；拆完从例外表删除该条。优先顺序按行数从大到小，`epubProcessor.ts`、`aiService.ts` 先做。

拆分前的缓存快照覆盖默认总结、思维导图、旧提示词迁移与携带书级快照的总结。富内容指南以原样字节进入提示词哈希，夹具分别记录 LF 和 CRLF 的既有读写键和配置指纹，两种口径都在同一轮测试校验。

## Risks / Trade-offs

- 覆盖率阈值向下取整后，波动 1% 以内的删测试不会被拦。接受：棘轮防的是持续下滑，不是单次波动。
- `check-ratchets.mjs` 依赖 CI 拉到 `origin/master`；`actions/checkout` 需 `fetch-depth: 0` 或单独 `git fetch origin master`。
- 登录首屏 gzip 预算为 200 KiB：曾涨至 208.5 KiB，通过取消 `vite.config.ts` 对 `@radix-ui/*` 的单一强制合包（避免登录页提前拉入未用到的弹层原语）已压回 **190.0 KiB gzip**（118 chunk 无静态循环依赖），CI 门禁全绿。

## 可访问性实测

2026-12-07 02:53 +08:00，登录、带真实书卡的书库、选章配置、含章节正文的阅读工作台均无 serious / critical 违规，例外表为空。设置弹窗的初始焦点、Escape 关闭及触发按钮焦点恢复均通过。
