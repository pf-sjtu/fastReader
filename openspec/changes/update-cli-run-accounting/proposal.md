# Change: 命令行续跑只算这一次花的钱

## Why

命令行中断后续跑，会把断点里旧章节的 token 也算进本轮费用，看起来像重新付了一次。断点只按提示词版本名区分：在 v3 下改了自定义模板，旧模板生成的章节仍会混进新结果。

## What Changes

- 报告分开列出本轮消耗与复用章节的历史用量。
- 断点记录实际提示词的摘要，变化时停下说明，由参数决定沿用或重跑。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 复用章节返回旧用量 | `src/cli/chapter_summarizer.py:63-68` |
| 汇总时计入全部章节 | `src/cli/batch_processor.py:381-402`、`:266-276` |
| 富内容块修复费用可能记到复用的第一章 | `src/cli/chapter_summarizer.py:130-138` |
| 断点键只含提示词版本名 | `src/cli/batch_processor.py:295-302`、`src/cli/checkpoint.py:25-27` |

推断 / 未验证：由代码推出，没有运行命令行复现。

## Impact

- Affected specs：`batch-cli`（新增需求）
- Affected code：`src/cli/chapter_summarizer.py`、`src/cli/batch_processor.py`、`src/cli/checkpoint.py`
- 优先级：P2
- 已处理的书：旧断点默认沿用，不自动重跑
- 非目标：命令行费用上限；把命令行用量上报到网页
