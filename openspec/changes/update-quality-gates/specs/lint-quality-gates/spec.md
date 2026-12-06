## ADDED Requirements

### Requirement: 覆盖率棘轮

前端（vitest + v8）与 CLI（pytest-cov）SHALL 各自度量测试覆盖率并在 CI 上强制阈值。初始阈值 MUST 取首次实测值向下取整到整数百分比（数值由任务 1.1 测得后回填，规格不预设），此后阈值 MUST 只升不降，长期目标为 80%。前端度量范围 MUST 为 `src/**/*.{ts,tsx}`，排除 `.d.ts` 与 `src/cli`；CLI 度量范围 MUST 为 `src/cli`。

#### Scenario: 覆盖率跌破阈值

- **GIVEN** 前端 `lines` 阈值为首次实测值 N
- **WHEN** 一次提交删除测试使实测 `lines` 低于 N
- **THEN** CI 的 web 任务失败，输出实测值与阈值

#### Scenario: CLI 覆盖率跌破阈值

- **GIVEN** `pyproject.toml` 的 `[tool.coverage.report] fail_under` 为首次实测值 M
- **WHEN** CI 执行带覆盖率的 `uv run pytest -q` 且实测值低于 M
- **THEN** CI 的 cli 任务失败

#### Scenario: 阈值被调低

- **GIVEN** `master` 上前端 `branches` 阈值为 B
- **WHEN** 一个 PR 把该阈值改为低于 B 的数
- **THEN** `scripts/check-ratchets.mjs` 失败并指出被调低的项与基准值

#### Scenario: 阈值上调

- **WHEN** 一个 PR 补了测试并把阈值调高
- **THEN** 棘轮检查通过

### Requirement: 源文件行数上限守卫

`src/` 下的 `.ts` 与 `.tsx` 文件（不含 `.d.ts`）SHALL 不超过 400 行，行数口径 MUST 与 `wc -l` 一致。守卫 MUST 以 vitest 测试实现（建议 `tests/fileSize.test.ts`，写法同 `tests/designSystem.test.ts`）。现存超限文件 MUST 登记在例外表中并记下登记时的行数；例外表 MUST 只减不增，登记行数 MUST 只降不升。

#### Scenario: 新文件超限

- **WHEN** 新增的 `src/services/foo.ts` 有 401 行且不在例外表中
- **THEN** 测试失败，信息包含文件路径、实际行数与上限 400

#### Scenario: 例外文件继续变长

- **GIVEN** 例外表登记 `src/services/epubProcessor.ts` 为 804 行
- **WHEN** 该文件增长到 810 行
- **THEN** 测试失败，提示「例外文件只许变短」

#### Scenario: 例外文件已拆到上限以内

- **GIVEN** 例外表登记 `src/services/batchProcessingEngine.ts` 为 404 行
- **WHEN** 拆分后该文件为 380 行，但例外表仍保留这一条
- **THEN** 测试失败，提示把该条从例外表移除

#### Scenario: 例外表被放宽

- **GIVEN** `master` 上例外表有 15 条
- **WHEN** 一个 PR 新增第 16 条，或把某条登记行数调高
- **THEN** `scripts/check-ratchets.mjs` 失败

#### Scenario: 例外指向不存在的文件

- **WHEN** 例外表中的文件被删除或改名
- **THEN** 测试失败，提示清理该条

### Requirement: 超限文件按行为不变拆分

例外表中的每个文件 SHALL 拆分到 400 行以内，且拆分 MUST NOT 改变行为：既有测试不修改断言即通过，外部模块的 import 路径要么保持可用、要么在同一提交内全部更新。拆分顺序 MUST 从行数最大的文件开始。

#### Scenario: 拆分 epubProcessor

- **WHEN** `src/services/epubProcessor.ts` 拆成多个文件
- **THEN** `tests/services/epubProcessor*.test.ts` 不改断言全部通过
- **AND** 每个产物文件不超过 400 行，例外表移除该条

#### Scenario: 拆分不触发重新付费

- **WHEN** 拆分涉及章节缓存键或提示词渲染所在的文件
- **THEN** `tests/w2pipePersistence.test.ts` 与 `tests/fixtures/prompts/render-cases.json` 的契约用例不改断言全部通过
- **AND** 新增的快照夹具 `tests/fixtures/cache-keys/snapshot.json`（拆分前生成：固定输入下的章节缓存键）在拆分后逐字相同

### Requirement: 样式检查进入 CI

CI 的 web 任务 SHALL 执行 `pnpm lint:css`，任一违规 MUST 使任务失败。

#### Scenario: 样式违规

- **WHEN** 一次提交在 `src/index.css` 中引入 stylelint 报错
- **THEN** CI 的 web 任务失败

### Requirement: 孤儿模块自动检测

CI SHALL 自动找出不被任何生产入口引用的 `src/` 模块。可达性 MUST 以生产构建的模块图为准：前端取 Vite / Rollup 构建产物中各 chunk 的模块清单，Functions 取 esbuild 打包的输入清单，二者并集之外的 `src/**/*.{ts,tsx}`（排除 `.d.ts` 与 `src/cli`）即为孤儿。只被测试引用的文件 MUST 视为孤儿。检测出的孤儿 MUST 删除；确需保留的 MUST 在检查脚本的例外表中登记理由。检测 MUST NOT 引入新的开发依赖。

#### Scenario: 已知零引用文件

- **GIVEN** `src/services/epub/textExtractor.ts` 没有任何生产代码引用
- **WHEN** 执行 `node scripts/check-orphans.mjs`
- **THEN** 输出包含该文件且退出码非零

#### Scenario: 动态导入与 Functions 引用不误报

- **GIVEN** 某模块只经 `import()` 懒加载，另一模块只被 `functions/` 引用（如 `src/services/webdavProxyUtils.ts`）
- **WHEN** 执行孤儿检测
- **THEN** 两者都不被列为孤儿

#### Scenario: 只被测试引用

- **WHEN** 一个 `src/` 文件只被 `tests/` 下的用例 import
- **THEN** 它被列为孤儿，除非在例外表中登记了理由

### Requirement: 主要视图的可访问性冒烟

测试套件 SHALL 在 jsdom 中渲染登录页、书库、处理配置、阅读工作台四个主要视图，并用 `axe-core` 检查名称、角色、标签与 ARIA 属性类规则；`color-contrast` 规则 MUST 关闭。影响级别为 serious 或 critical 的新违规 MUST 使测试失败；首次检出的存量违规 MUST 按「视图 + 规则 id + 次数」登记，登记次数只降不升。

#### Scenario: 图标按钮缺少可访问名称

- **WHEN** 工作台顶栏新增一个只有图标、没有 `aria-label` 或 `title` 的按钮
- **THEN** 冒烟测试失败，报告规则 `button-name` 与该元素

#### Scenario: 存量违规减少

- **GIVEN** 书库视图登记了 3 处 `label` 违规
- **WHEN** 修复其中 1 处后登记仍为 3
- **THEN** 测试失败，提示把登记次数降到 2

### Requirement: 键盘可达的最小断言

主要视图 SHALL 满足以下可由测试断言的键盘可达条件：不存在 `tabindex` 大于 0 的元素；带点击处理的非原生交互元素 MUST 具有 `role` 与 `tabindex="0"`；弹窗打开后焦点 MUST 位于弹窗内，按 Escape MUST 关闭弹窗并把焦点还给触发元素。

#### Scenario: 正 tabindex

- **WHEN** 任一主要视图渲染出 `tabindex="2"` 的元素
- **THEN** 冒烟测试失败

#### Scenario: 设置弹窗的焦点

- **WHEN** 用键盘触发打开设置弹窗再按 Escape
- **THEN** 打开时 `document.activeElement` 在弹窗内
- **AND** 关闭后 `document.activeElement` 是原触发按钮
