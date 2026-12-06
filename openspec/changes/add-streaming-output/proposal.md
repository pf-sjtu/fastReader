# Change: 流式呈现——问书与单章重新生成的预览逐字出现

## Why

四个 provider 的线上请求其实已经是流式的（为了避开 Cloudflare 代理「100 秒没有响应就返回 524」的限制），但增量只在 provider 内部累加，上层要等全部生成完才拿到文本。问书一次回答常要等十几秒到几十秒，期间只有一个转圈。这是纯体验改进，不改变任何结果，也不增加请求。

## What Changes

- 新增 capability `ai-streaming`：
  - provider 层通过可选的增量回调向上暴露「到目前为止的累积文本」；
  - 不传回调时，行为与现在完全一致。
- 问书逐步呈现回答。
- 单章重新生成的预览逐步呈现。「单章重新生成」本身由 `add-chapter-regeneration` 定义，这里只引用。
- 预览清洗：
  - 隐藏开头的思考块；
  - 隐藏 `<!--juhua:meta-->` 标记及其后的旁路，包括标记尚未写完时的残缺前缀；
  - 未闭合的富内容块围栏不渲染，显示占位。
- 收尾：结束后仍执行现有的清理、质量闸与富内容块修复，最终文本可能与预览不同。最终文本一次性替换预览，替换时保持卡片顶部位置不动；预览期间标明「生成中」。
- 取消、流中断、网关不支持流式、缓存命中、批量与整书处理的行为（详见 spec）：
  - 取消：保留已显示的部分并标为已取消；
  - 流中断：沿用现有重试，预览清空重来；
  - 网关不支持流式：退回一次性显示；
  - 缓存命中、批量与整书处理：不流式。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 四个 provider 默认发流式请求 | `src/services/ai/openaiProvider.ts:76`、`:100`；`geminiProvider.ts:45`、`:50`；`anthropicProvider.ts:60`；`ollamaProvider.ts:81` |
| 四个 provider 都声明 `supportsStreaming = false` | `openaiProvider.ts:35`、`geminiProvider.ts:21`、`anthropicProvider.ts:23`、`ollamaProvider.ts:17`；抽象声明 `baseProvider.ts:56` |
| 流解析只在内部累加，结束后一次返回 | `src/services/ai/streamParse.ts:42-68`、`:93-122` |
| 调用选项里没有增量回调 | `src/services/ai/types.ts:33-43` |
| 网关忽略 `stream:true` 时按一次性 JSON 解析 | `anthropicProvider.ts:121-122`、`ollamaProvider.ts:119-120`、`openaiProvider.ts:180` |
| 流式无数据时抛 502，交给上层重试 | `openaiProvider.ts:182-185` |
| 网络错误与 5xx 由 `executeWithRetry` 整请求重发 | `src/services/ai/baseProvider.ts:121-176` |
| 思考块只在累积完后剥离；未闭合的开头思考块返回空串 | `openaiProvider.ts:189`、`src/services/ai/stripThinking.ts:10-22` |
| 用量只在流末尾记录 | `openaiProvider.ts:186` |
| 带 `signal` 的调用不参与请求去重 | `src/services/ai/aiService.ts:193-196` |
| 旁路标记；拆分时取最后一个标记 | `src/services/prompts/chapterMeta.ts:10`、`:102-107` |
| 未闭合的富内容块按「到文末都是块」处理 | `src/lib/richBlocks.ts:6-8` |
| 章节结果会经过清理、质量闸（可能定向重写一次）与富内容块修复 | `src/services/pipeline/bookPipeline.ts:169-200`、`:258-260` |
| `/api/ai` 代理原样透传上游响应体 | `functions/api/ai/[[path]].js:147` |
| 问书生成中只显示转圈 | `src/components/study/AskPanel.tsx:66-70` |

推断 / 未验证：

- 取消后，服务商是否仍对已生成的 token 计费，各家不同，本机拿不到这部分用量（用量在流末尾才返回）。本变更不改变这一点，只如实不记录。
- Cloudflare 代理是否会缓冲 SSE、导致前端收到的增量变成大块，没有实测。任务 1.1 在 `wrangler pages dev` 与线上各测一次首字时间。

## Impact

- Affected specs：新增 `ai-streaming`
- Affected code：
  - `src/services/ai/types.ts`（`AICallOptions` 增加增量回调）；
  - `streamParse.ts` 与四个 `*Provider.ts`；
  - `aiService.ts`（`askBook` 透传回调）；
  - 新增预览清洗纯函数（建议放在 `src/services/ai/streamPreview.ts`）；
  - `src/study/studyStore.ts`、`AskPanel.tsx`、`AskAnswer.tsx`。
- 优先级：P2
- 依赖：`add-chapter-regeneration`，仅预览部分依赖，问书流式可以先做。
- 非目标：
  - 整书处理与批量处理时每张章节卡都流式；
  - 速读包、自测、图表、思维导图的流式；
  - CLI 流式；
  - 改动缓存、计费、重试策略；
  - 流式过程中渲染 mermaid / genui / html 块
