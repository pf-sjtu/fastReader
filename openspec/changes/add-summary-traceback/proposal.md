# Change: 总结溯源——从总结段落点回原文，并零成本核验引文与数字

## Why

提炼结果的可信度取决于能否核对出处。现在总结只能回到「章」，读者要在整章原文里自己找对应段落；模型有没有编造引文、数字、人名，也没有任何检查——质量闸只看「是否过短」和「有没有旁路」。一次评测里出现过「11 个编造项」，至今无法判断是评判噪声还是真问题。

## What Changes

- 新增**本机对齐**：把总结段落与原文块对上，完全在浏览器内计算，不调用模型。
- 新增**从总结点回原文**：有可靠对应的段落提供「看原文」，跳到对照栏的对应原文段并高亮；引文与原文短语能精确命中时直接回链到那一句。
- 新增**从原文反查总结**：在原文里选中一段，定位到讲这段的总结段落。
- 新增**零成本忠实度核验**：总结里的引文、数字、实体名在原文里找不到时标为「未在原文中找到」，按章汇总。
- 对不上的段落（例如模型自己的评析）**不给链接**，不勉强指向一个相似段落。

不改章节提示词，不改章节缓存键，**不触发任何重新付费**；旧书在补到原文后同样可用。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 非虚构总结要求「按原文顺序」逐论点展开 | `src/services/prompts/config/v3-prompts.yaml:41` |
| 小说总结要求「按情节顺序写」 | `src/services/prompts/config/v3-prompts.yaml:12` |
| 逐字引文是可选的，仅非虚构、每处不超过 2–3 句 | `src/services/prompts/config/v3-prompts.yaml:55` |
| 斜体用于「具体案例、数字、原文短语」 | `src/services/prompts/config/v3-prompts.yaml:54`、`:16` |
| 非虚构输出含「脉络与评析」部分，但格式禁止标题，无法从输出里可靠切分 | `src/services/prompts/config/v3-prompts.yaml:47-56` |
| 章节旁路只有一句话、要点、实体、术语、事件，没有引文或段落序号 | `src/services/prompts/chapterMeta.ts:22-29` |
| 质量闸只判「过短」与「缺旁路」 | `src/services/prompts/chapterMeta.ts:195-206` |
| 章节缓存键含提示词哈希，改提示词会使全部旧缓存失效 | `src/services/pipeline/persistence.ts:83-92` |
| 引文三级定位是可复用的纯函数 | `src/notes/anchor.ts:341`、`:393` |
| 总结上已有两个按文本标注的 remark 插件（笔记、实体） | `src/notes/remarkNoteMark.ts`、`src/charts/linking/remarkEntityMark.ts` |
| 「11 个编造项」未追查 | `openspec/changes/archive/2026-12-06-add-reader-workspace/tasks.md:105`（10.18） |

推断（未验证）：按顺序写的非虚构总结对齐效果较好；小说改写程度高，能给出链接的段落比例会明显偏低。任务 2.4 用夹具量出实际数字后回填，不预设结论。

## Impact

- Affected specs：新增 `summary-traceback`
- Affected code：新增 `src/services/source/` 下的对齐与核验模块；`src/components/MarkdownCard.tsx`、`src/components/workspace/ReaderWorkspace.tsx`、`src/components/EpubReader.tsx`；复用 `src/notes/anchor.ts`
- 优先级：P0。依赖 `add-source-locator`（章节映射、定位符、跳到原文位置、原文三态）
- 非目标：让模型输出引文或段落序号；自动重写未核验的内容；离线学习包里的溯源；PDF 的段落级溯源（依赖 `update-pdf-extraction-quality`）
