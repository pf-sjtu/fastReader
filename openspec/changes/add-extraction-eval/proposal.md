# Change: 提炼评测——有样本、有指标、有门槛的回归手段

## Why

改提示词或管线是会让已处理的书重新付费的高代价动作，但目前判断「改得好不好」只靠零散脚本：样本来自本机私人书库或自写合成章节，生成与评判同一家族，长度不受控，结论也没有门槛约束。`add-reader-workspace` 的 10.10、10.11、10.18 三项因此一直停在「部分完成」。

## What Changes

- 新增**版权干净的样本集**：只用公版作品或自写文本；至少覆盖长小说、经真实 pdf.js 抽取的 PDF、英文非虚构三类；样本以「清单 + 下载 / 生成脚本 + 校验和」入库，正文不入库。
- 新增**跨家族生成与评判**：评判模型的厂商家族 MUST 与生成模型不同；每对两种顺序各评一次，报告一致率。
- 新增**控制长度的对比**：只用长度相近的配对下结论，原始结果另列。
- 新增**零成本确定性指标**：格式违规、旁路可解析率、正文长度，以及复用 `add-summary-traceback` 的引文 / 数字 / 实体名核验（「未在原文中找到」计数），不重新定义。
- 新增**回归门槛与回退条件**：默认提示词或管线改动必须对照已存基线通过门槛，否则不切换默认。
- 新增**费用上限与运行前预估**：超出上限即停，已得结果保留并标记。
- 约定产物与报告的存放位置；凭据经 env-manager 注入进程环境，脚本不再直接读 `.env` 或其它配置文件。
- 评测属于 `tests/tour/` 实测，**不进 CI**。

本变更只定义方法与门槛，不预设任何「哪一版更好」的结论。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 10.10 未做「map-reduce 对真实长书的效果评测」 | `openspec/changes/archive/2026-12-06-add-reader-workspace/tasks.md:95` |
| 10.11 未做「换家族评判、小说 / PDF / 英文书、控制长度的对比」 | `openspec/changes/archive/2026-12-06-add-reader-workspace/tasks.md:96` |
| 10.18 记录：无长小说样本、PDF 样本是文本模拟、一份被判 11 个编造项未追查 | `openspec/changes/archive/2026-12-06-add-reader-workspace/tasks.md:105` |
| 既有报告：小样本、单一家族、同族评判，不宣称 v3 质量更好 | `docs/eval-prompts-v2-v3.md:5`、`:45-46` |
| 评判者位置偏向严重、长度混杂无法分离 | `docs/eval-prompts-v2-v3.md:42`、`:44` |
| 全量一次约 45 分钟、43 万 token | `docs/eval-prompts-v2-v3.md:81` |
| `eval_prompts.py` 的样本来自本机私人 EPUB 目录 | `tests/tour/eval_prompts.py:227`、`docs/eval-prompts-v2-v3.md:78` |
| 跨体裁样本是自写合成章节 | `tests/tour/eval_v3_genres.py:3` |
| 脚本直接解析 `.env` 读取密钥 | `tests/tour/eval_prompts.py:243`、`tests/tour/eval_v3_genres.py:102`、`tests/tour/eval_rich_guide.py:253` |
| 换模型评判从 `~/.pi/agent/models.json` 读凭据 | `tests/tour/judge_genres.py:37` |
| 脚本只累计 token，没有上限与运行前预估 | `tests/tour/eval_prompts.py:85`、`:330`、`tests/tour/eval_v3_genres.py:135` |
| pytest 只收 `tests/python`，tour 下的 Python 脚本不进 CI | `pyproject.toml:28`、`.github/workflows/ci.yml:33` |
| 前端已有 pdf.js 依赖，可在 Node 里真实抽取 | `package.json:54` |

推断 / 未验证：

- 「11 个编造项」能否被确定性核验命中由 `add-summary-traceback` 任务 4.3 回答，本变更只引用其结论。
- 公版长小说（如《红楼梦》）的章长可能远超默认模型窗口，会触发分段总结；这正是 10.10 要评的路径，但单次费用可能接近上限，需实测。
- 生成带页眉页脚的中文 PDF 需要临时依赖（如 `uv run --with fpdf2` 加系统中文字体），字体可用性未在宿主机核实。
- 门槛数值（违规率 +0.1、旁路可解析率 95%、未找到项 +20%、长度 ±20%、一致率 70%）是初值，首轮基线跑完后再定。

## Impact

- Affected specs：新增 `extraction-eval`
- Affected code：`tests/tour/` 下新增 `eval_corpus/`（清单与生成脚本）与统一入口；改造 `eval_prompts.py`、`eval_v3_genres.py`、`judge_genres.py`、`eval_rich_guide.py` 的凭据读取；`docs/eval/`（报告与基线）
- 优先级：P0。对 `add-summary-traceback` 是**软依赖**：先交付样本、跨家族评判、控长对比与回归门槛，引文 / 数字 / 实体名核验计数等 traceback 落地后再接入，不阻塞提炼质量链；被 `add-chapter-regeneration`、`add-extraction-preflight` 及任何改默认提示词的变更作为验收手段引用
- 非目标：进 CI；评测结论驱动自动切换默认；人工标注大规模金标准；向量检索类评测；任何版权书籍正文入库
