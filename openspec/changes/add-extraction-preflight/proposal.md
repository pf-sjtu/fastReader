# Change: 提取预检——付费前拦住乱码、空章、空格化与切章异常

## Why

提炼的钱花在「送进模型的文本」上，但现在文本质量在付费前没有任何检查：PDF 文本项用空格拼接，中文会变成「字 间 空 格」；扫描件只有在一个字都提取不到时才报错；乱码、空章、切成一整章的书都会照常送去模型。质量闸只在**生成之后**判过短与缺旁路，钱已经花了。

## What Changes

- 新增**提取预检**：提取完成、开始处理之前，对章节文本跑一组确定性规则，不调用模型；覆盖 EPUB / PDF / TXT / MD。
- 规则：乱码（替换字符与典型错码串比例）、空章与过短章、CJK 字间空格化、跨页 / 跨章重复的页眉页脚行、切章异常（章长分布极端）、疑似扫描件。每条规则有可测阈值，阈值是初值，**以夹具校准**。
- 结论分两级：**整书阻断**（建议不处理）与**章级警告**（建议排除该章）；单书在选章步骤里呈现，可逐章排除、可「忽略并继续」。
- 与既有的运行前估算合流：估算按排除后的章节计算，并显示预检省下的 token。
- 批量处理不弹窗：整书阻断的队列项直接跳过并记录原因，章级问题按规则默认不选该章并计数。
- CLI `batch --dry-run` 输出同一份预检结论；规则两端以共享夹具 `tests/fixtures/extraction-preflight/cases.json` 对齐。

预检**只做判断和选章，不改写章节文本**，因此不改变章节缓存键，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| PDF 页内文本项用空格 `join(' ')`，没有行与段落边界 | `src/services/pdfProcessor.ts:96-106` |
| PDF 只有「一章都没提取到」时才报扫描件错误；部分扫描的书照常往下走 | `src/services/pdfProcessor.ts:405-407` |
| PDF 已有逐页报告 `textPages / emptyPages / failedPages / skippedPages` | `src/services/pdfProcessor.ts:24-30`、`:391-399` |
| 逐页报告的界面是 `PdfImportStatus`，挂在上传卡片里 | `src/components/sections/PdfImportStatus.tsx:14`、`src/components/sections/FileUploadCard.tsx:161` |
| 运行前估算只按「选中章字符数」估 token 与金额，在选章步骤显示 | `src/services/runEstimate.ts:36-50`、`src/components/sections/ChapterSelectionSection.tsx:58-61`、`:353-362` |
| 质量闸在生成后才判，只判过短与缺旁路 | `src/services/prompts/chapterMeta.ts:194-205` |
| 纯文本解码回退 GB18030，严格解都失败时退回带替换字符的 UTF-8；且注明 U+FFFD 可能是书里合法的占位符 | `src/services/pipeline/plainText.ts:49-73` |
| 批量引擎提取后只判「0 章」，然后按跳过词默认选章 | `src/services/batchProcessingEngine.ts:250-254`、`:52-58` |
| 队列项「跳过」时会清掉 `error`，没有记录跳过原因的字段 | `src/stores/batchQueueStore.ts:14-40`、`:412-425` |
| CLI `--dry-run` 只列队列与文件大小，不下载、不提取 | `src/cli/main.py:139-153` |
| CLI 用 pypdf 提取 PDF，与网页的 pdf.js 不是同一个提取器 | `src/cli/chapter_extractor.py:19` |
| 跨端规则已有「共享夹具 + 两端测试都读」的先例 | `tests/fixtures/chapter-skip-cases.json`、`tests/python/test_cli_skip_cases.py` |

推断 / 未验证：

- 各阈值（替换字符 0.5%、空格化 30%、扫描件空页 60% 等）只是经验初值，**未在真书上量过**；任务 1.x 已用脚本生成的夹具校准（见下方「校准记录」），但夹具是自写语料 + 人工变形，只能证明规则对「已知故障形态」不漏、对「已知正常形态」不误，**不代表真书上的误报率**。上线后要拿几本真实的坏书 / 好书补量。

### 校准记录（任务 1.3，夹具 25 例，脚本 `scripts/gen_preflight_fixtures.py`）

夹具上 11 条规则全部命中且无多余命中（误报 0、漏报 0；前端 `tests/preflight.test.ts` 与 CLI `tests/python/test_preflight_cases.py` 两端一致）。过程中为压低误报，对初值做了下列调整，均与原规格文字有出入，需要主代理 / 用户知悉：

| 规则 | 原初值 | 实际 | 原因 |
|---|---|---|---|
| 乱码 | 比例 > 0.5% | 比例 > 0.5% **且 U+FFFD 个数 ≥ 3**（全书同理） | 极短章里 1 个占位符就是 > 0.5%，会整章被默认不勾选 |
| 空格化 | 比例 > 30% | 相邻 CJK 字对 **≥ 20 对才判**；整书「过半」按**可判章**计 | 「第 一 章」这类标题行只有几个字对，比例必然失真 |
| 重复页眉（非 PDF） | 同一行 ≥ 4 字、全书 ≥ 10 次 | 另加：**不含章名行、不以句末标点结尾、长度 ≤ 120、至少分布在 min(3, 章数) 章、字母数 ≥ 4** | 小说里的「Okay.」「“是。”」多次重复、`Chapter N` 标题行、`* * *` 分隔符都会被误当页眉（夹具 `fiction-repeats`） |
| 重复页眉（PDF） | 页首 / 页尾**各 30 字**相同 | 页首 / 页尾取**长度 30 → 4 递减的最长公共前缀 / 后缀**，相同页 ≥ 30% 且 ≥ 5 页、含 ≥ 2 个字母 | pdf.js 页内不换行，页眉通常 < 30 字，30 字窗口会带进正文而永远对不上（夹具 `header-pdf`）；仍保留 30 字的严格情形 |
| 疑似扫描件 | 空页 ≥ 60% 或平均 < 50 | 同；平均 = 全书非空白字数 / 有文本页数 | — |

已知残余风险（夹具没覆盖、也不好用合成数据覆盖）：
- 对话很多的小说里，长度 ≥ 4 字母、不以标点结尾、且在 ≥ 3 章各出现的短句（如 `Okay` 无句号）仍会被当页眉——只是整书级「警告」，不会阻断也不会排除任何章。
- 按词切分的中文（词间有空格的语料）会被判「字间空格化」；这类文本对模型其实无害，只是提示。
- 乱码只认 U+FFFD 与几类典型错码串，其它编码错位（如 GBK 被当 Latin-1 读出的全角乱字）识别不到。
- pypdf 与 pdf.js 对同一 PDF 的空格与换行行为不同，同一本 PDF 两端的预检结论可能不一致；共享夹具只对齐「给定章节文本 → 结论」，不对齐提取器本身。
- CLI dry-run 增加预检后要逐本下载与提取，大队列耗时会明显增加；是否需要 `--preflight-limit` 之类的上限待实测。

## Impact

- Affected specs：新增 `extraction-preflight`
- Affected code：新增 `src/services/preflight/`（规则与报告，纯函数）；`src/components/sections/ChapterSelectionSection.tsx`、`src/services/runEstimate.ts`（合流）、`src/services/batchProcessingEngine.ts`、`src/stores/batchQueueStore.ts`（跳过原因）；CLI 新增 `src/cli/preflight.py`，`src/cli/main.py` 的 dry-run 分支
- 优先级：P0。无前置依赖；`update-pdf-extraction-quality`、`add-scanned-pdf-ocr` 可复用其空格化与扫描件判定作为验收口径
- 非目标：修复文本（去空格、去页眉页脚、重新解码）——属于 `update-pdf-extraction-quality`；OCR——属于 `add-scanned-pdf-ocr`；改变切章算法；任何模型调用；mobi / azw3
