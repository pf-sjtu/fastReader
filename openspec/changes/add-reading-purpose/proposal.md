# Change: 按阅读目的提炼——修好「补充提示词」并提供目的预设

## Why

同一本书，速览、拆论证、提炼可执行清单、批判性阅读要的是不同的总结。现在唯一的手段是选章页的「补充提示词」，而它的实际行为与界面说明相反：界面说「将会拼接到 AI 请求中」，代码却用它**整个替换**章节模板。用户输入一句「侧重管理实践」，就会丢掉 v3 的旁路标记、富内容块指南与格式约束——实体联动、速读、图谱因此缺数据，质量闸也被跳过。这是提炼侧最直接的可用性缺口。

## What Changes

- **修复**：补充提示词改为**附加**在默认章节模板之后（沿用已有的「重写附言」通道的拼接方式），不再替换模板；旁路、富内容块与质量闸照常生效。
- 新增 **4 个阅读目的预设**：速览、论证结构、实操清单、批判阅读。选择预设等于填入一段内置的附加说明，可与自定义补充同时使用。
- 目的与补充说明进入章节缓存键，并写入处理元数据，结果页可见「按什么目的提炼」。
- 迁移：本变更上线前用「补充提示词」处理过的书，按旧的替换语义也查一次缓存，命中即用，不重新付费。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 有补充提示词时整个替换章节模板 | `src/services/ai/aiService.ts:337-342` |
| 缓存键按同一替换语义计算 | `src/services/pipeline/persistence.ts:51-57` |
| 界面说明称「将会拼接到 AI 请求中」 | `src/i18n/locales/zh.json:62` |
| 有补充提示词时跳过旁路拆分后的质量闸 | `src/services/pipeline/bookPipeline.ts:179` |
| 已有附言通道：模板后追加一段带标题的说明 | `src/services/ai/aiService.ts:343`、`src/services/prompts/config/shared-strings.json:3` |
| 补充提示词由选章页传入整书处理 | `src/components/sections/ChapterSelectionSection.tsx:21`、`src/hooks/useProcessingRun.ts:129` |

推断 / 未验证：附加说明能否让模型显著改变侧重而不破坏旁路格式，需要用 `add-extraction-eval` 的样本对四个预设各跑一轮确认；预设措辞以评测结果定稿。

## Impact

- Affected specs：新增 `reading-purpose`
- Affected code：`src/services/ai/aiService.ts`、`src/services/pipeline/persistence.ts`、`bookPipeline.ts`；选章页；`src/services/prompts/config/`（预设文案）；处理元数据
- 优先级：P1（修复部分可先单独发布）。验收用 `add-extraction-eval`
- 非目标：按目的改写书级步骤（关联、综述）；用户自建并保存预设；命令行镜像（命令行没有补充提示词入口，配置里的自定义提示词仍按现有语义）
