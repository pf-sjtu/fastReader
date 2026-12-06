## 1. 夹具与校准

- [x] 1.1 写脚本 `scripts/gen_preflight_fixtures.py` 生成 `tests/fixtures/extraction-preflight/cases.json`：每个用例是「章节列表（标题 + 正文）+ 可选的 PDF 逐页报告 + 期望命中的规则集合」；正文全部自写或由脚本变形得到（插入 U+FFFD、按 pdf.js 方式在字间插空格、追加页眉页码、合并章节），不放任何真书文本
- [x] 1.2 覆盖干净样本、少量合法占位符、中英混排、空章、过短章、空格化、重复页眉、未切章、章长极端、切得过碎、部分扫描与全扫描 PDF 报告
- [x] 1.3 用夹具量出各规则的误报与漏报，回填 `proposal.md` 的阈值与「推断 / 未验证」（夹具为合成数据，真书误报率未测，见 proposal「校准记录」）

## 2. 规则（前端）

- [x] 2.1 `src/services/preflight/rules.ts`：六类规则纯函数，阈值集中在一个常量表
- [x] 2.2 `src/services/preflight/report.ts`：汇总为整书阻断 / 章级警告，带规则名、数值、阈值
- [x] 2.3 `tests/preflight.test.ts` 读共享夹具；补一条「预检前后章节文本逐字相同」的断言

## 3. 单书界面与估算合流

- [x] 3.1 `useBookFile` 提取完成后运行预检并暴露报告；预检异常时返回「未完成」
- [x] 3.2 `ChapterSelectionSection` 呈现整书结论与章级标记，空章 / 乱码章默认不勾选
- [x] 3.3 整书阻断时「开始处理」先弹确认（`AlertDialogContent` 保留 `grid-cols-1`）
- [x] 3.4 估算显示「预检已排除 N 章，约 X token」；i18n 文案补齐中英文（文案在 `.tmp/wave2-i18n-add-extraction-preflight.json`，待主代理合并进 locales）

## 4. 批量

- [x] 4.1 `BatchQueueItem` 增加可选的跳过原因字段，`markItemSkipped` 接收原因且刷新后保留（store 与测试完成；`batchQueueRunner.ts` 调用处需传 `result.skipReason`，待主代理改）
- [x] 4.2 `batchProcessingEngine` 提取后运行预检：阻断 → 跳过并记原因；章级 → 从默认选章中去掉并计数；用户显式选章时不改（批量里 PDF 拿不到逐页统计，疑似扫描件规则暂不触发，见最终报告）
- [x] 4.3 队列行显示跳过原因

## 5. CLI

- [x] 5.1 `src/cli/preflight.py` 镜像规则，`tests/python/test_preflight_cases.py` 读同一份夹具
- [x] 5.2 `main.py` 的 `--dry-run` 分支逐本下载、提取、输出结论；不写 `output/`
- [x] 5.3 正式运行跳过阻断书并写入批量报告的原因列

## 6. 收尾

- [ ] 6.1 `pnpm test`、`uv run pytest -q`、`pnpm build` 通过（主代理统一跑）
- [ ] 6.2 390px 下检查预检报告与章节行无横向溢出（主代理做）
- [x] 6.3 更新项目 `AGENTS.md`：预检规则位置、「只判断不改文本」的原因、共享夹具路径
- [ ] 6.4 批量 PDF 接逐页报告（`batchItem.extractChaptersFromData` 的 PDF 分支未传出 `PdfReadReport`，批量里「疑似扫描件」不触发）
