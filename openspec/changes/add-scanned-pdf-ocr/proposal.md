# Change: 扫描版 PDF 用视觉模型逐页识别

## Why

扫描版 PDF 没有文字层，现在提取直接报「请先进行文字识别（OCR）」，用户只能离开咀华去找别的工具。咀华已经接了能看图的模型服务商，可以按页识别后接回既有管线；但这是一笔按页计费的新开销，必须先预估、经确认、结果只付一次费。

## What Changes

- 提取发现「没有可提取的文本」时，不再直接报错，而是给出「用当前模型识别文字」入口（仅当前模型可接受图片时可用）。
- 识别前做费用预估（页数、估计 token、金额或「价格未知」），用户确认后才开始；可选页范围。
- 按页渲染为 JPEG（长边上限、单张字节上限）送视觉模型，逐页显示进度，可取消；部分页失败可只重试失败页。
- 识别结果按「PDF 内容指纹 + 页码 + 模型 + 识别提示词哈希 + 渲染档位」缓存，本机 IndexedDB 之外**写入 WebDAV 产物信封** `ocr.json.gz`，换设备不再付费。
- 识别文本替换空页后进入既有的章节划分与处理管线，章节缓存照常生效。
- 模型目录补充「是否接受图片输入」字段，从三个元数据源读取。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 无文本时抛「PDF 没有可提取的文本……请先进行文字识别（OCR）」 | `src/services/pdfProcessor.ts:405-407` |
| 已有逐页读取报告 `textPages / emptyPages / failedPages / skippedPages` | `src/services/pdfProcessor.ts:391-398`、`:26-31` |
| PDF 页已能用 pdfjs 渲染到 canvas（scale 1.5） | `src/services/pdfProcessor.ts:595-608` |
| 导入状态组件已显示扫描件提示 | `src/components/sections/PdfImportStatus.tsx:45` |
| 模型目录只有上下文、输出、价格、推理、温度字段，**没有**图片输入能力字段 | `src/services/ai/catalog.ts:4-18`、`src/types/ai.ts:28-37` |
| 服务端目录精简时丢弃了三个源的其余字段 | `functions/_lib/catalog.js:64-111` |
| 生成请求只有文本 prompt，没有图片参数 | `src/types/ai.ts:173-180` |
| 已有处理前预估（按字符估 token，价格未知不估金额） | `src/services/runEstimate.ts:1-45` |
| 现有文件指纹含 `lastModified`，跨设备不稳定 | `src/services/pipeline/cacheKeys.ts:64-75` |
| 产物信封种类只有 `study / quiz / notes`，路径 `{syncPath}/.juhua/books/<书>/<kind>.json.gz` | `src/services/artifacts/envelope.ts:23`、`:95-96` |
| AI 请求经 `/api/ai` 代理透传 | `src/services/ai/utils.ts:53` |

已核对（2026-12-06 抽样三个源的线上数据）：models.dev `modalities.input`（如 `["text","image"]`）、OpenRouter `architecture.input_modalities`、LiteLLM `supports_vision`（缺字段 = 未知，不是 false）三个字段名属实。推断 / 未验证：每页图片的 token 消耗随服务商算法不同（按图块或按固定额度），预估系数是经验值，任务 3.2 用前 3 页的真实用量校准；`/api/ai` 代理对单个请求体的大小限制未核实，单张图片上限按 1.5MB 设定以留余量。

## Impact

- Affected specs：`pdf-extraction`（ADDED；该 capability 由 `update-pdf-extraction-quality` 定义）
- Affected code：`src/services/pdfProcessor.ts`、新增 `src/services/ocr/`、`src/types/ai.ts` 与四个 provider（图片输入）、`functions/_lib/catalog.js`、`src/services/ai/catalog.ts`、`src/services/artifacts/envelope.ts`（新增种类 `ocr`）、`src/components/sections/PdfImportStatus.tsx`
- 优先级：P3。依赖 `update-pdf-extraction-quality`（capability 与逐页文本结构）；不被依赖
- 非目标：本地识别引擎（理由见 design）；批量处理中的自动识别（批量遇扫描件仍报错并跳过）；混合 PDF 中「有文字层但质量差」页的重识别；版面还原（表格、公式、双栏）；图片 / 插图描述；CLI 侧识别
