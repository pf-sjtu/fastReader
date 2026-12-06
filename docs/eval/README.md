# 提炼评测（docs/eval）

提示词或管线改动会让已处理的书重新付费，所以改默认之前必须用同一样本集、同一生成模型对照已存基线跑一轮评测。
方法与门槛见 `openspec/changes/add-extraction-eval/`；评测是 `tests/tour/` 实测，**不进 CI**，真实运行会产生费用。

## 流程

```bash
# 1. 准备样本（只下载 / 生成，不调模型）：公版《紅樓夢》《On Liberty》，以及由前者生成并经 pdf.js 抽取的 PDF
uv run python tests/tour/eval_corpus/prepare.py          # 产物在 .tmp/eval-corpus/，校验和不符的项被排除

# 2. 看预估（不发请求，不需要凭据）
uv run python tests/tour/eval_run.py --tier full --candidate v3 --baseline v2 --dry-run

# 3. mock 管线自检（不发请求、没有费用，报告只写 .tmp/eval/<run>/）
uv run python tests/tour/eval_run.py --tier quick --candidate v3 --baseline v2 --mock --budget-tokens 1000000

# 4. 真实运行（费用！须先获批；凭据由 envctl 注入进程环境，脚本不读任何文件）
envctl run -- uv run python tests/tour/eval_run.py --tier full --candidate v3 --baseline v2 \
    --gen-model <生成模型> --judge-model <另一厂商的评判模型> --budget-tokens 800000 \
    --label v3-baseline --save-baseline
```

- 续跑：同一 `--run-id` 再跑，已有产物直接读盘。对照已存基线：`--baseline-json docs/eval/baselines/<标签>.json`（读取基线运行已存的产物，不重新生成基线；要求同一生成模型、样本档与清单指纹）。
- 样本档：`quick`（5 段自写合成文本，几分钟，用来冒烟）、`full`（22 个单元：红楼梦 8 回、On Liberty 8 段、PDF 抽取 6 段）。
- 同家族的生成 / 评判模型直接拒绝；模型名认不出家族时用 `--gen-family` / `--judge-family` 显式声明。
- 报告与基线写到 `docs/eval/<日期>-<标签>.md`、`docs/eval/baselines/<标签>.json`，只含指标与模型名，不含样本或生成正文；原始产物在 `.tmp/eval/<run>/`，不提交。

## 凭据（键名见 `.env.example`）

`EVAL_GEN_BASE_URL / EVAL_GEN_API_KEY / EVAL_GEN_MODEL`（旧键 `VITE_TEST_LLM_*` 回退可用）、`EVAL_JUDGE_MODEL`（必填；网关缺省沿用生成的）、
`EVAL_JUDGE_API`（协议）、`EVAL_PRICE_IN_PER_M / EVAL_PRICE_OUT_PER_M`（缺省则预估只给 token）、`EVAL_CJK_FONT`（生成 PDF 样本的字体）。
脚本只读进程环境；缺变量时报出变量名并退出。

## 回归门槛（初值，首轮基线后可调，调整须写入报告）

任一成立即「不通过」：格式违规率（至少一项违规的输出占比）绝对值上升 > 0.1；候选声明有旁路时可解析率 < 95%；
每章「未找到」项均值相对基线上升 > 20%（且绝对增量 > 0.5，本框架自加，防止基线接近 0 时被放大）；
正文长度均值变化超过 ±20% 且未用 `--length-intent` 声明；控制长度（长度比 0.8–1.25）的盲评在两次一致率 ≥ 70% 时负多于胜。
盲评控长配对 < 10 记「样本不足」、一致率 < 70% 记「不可判」，在门槛里记「未测」而不是通过。

## 已知边界

- 「未找到」核验经 vitest 调用 `src/services/traceback/verify.ts`（`tests/tour/evalVerify.test.ts`），需在有 pnpm 的宿主机上跑；`--verify off` 时该项记「未测」。
- 预估只按字符数，不含推理模型的思考 token；`budget.py` 的 `SAFETY=1.5` 来自旧报告的实测倍数（约 1.7），是初值。运行中按服务商返回的真实 usage 累计，达上限即停。
- 「map-reduce 对超长章节」路径（任务 4.2）需要章节超过模型输入预算才会触发；红楼梦单回约 0.7–1.6 万字，不一定触发，需真实运行后看。
- 样本只覆盖「章节总结」这一层；书级关联分析 / 综述尚未接入统一入口（旧脚本 `eval_prompts.py` 有书级盲评，但样本来自私人书库）。
