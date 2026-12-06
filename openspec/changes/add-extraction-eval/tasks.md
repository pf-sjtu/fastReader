## 1. 样本集

- [ ] 1.1 `tests/tour/eval_corpus/manifest.json`：每项含类别、来源 URL 或生成脚本、许可依据、SHA-256；至少一部公版长小说、一部英文公版非虚构、一份由公版文本生成的 PDF
- [ ] 1.2 `tests/tour/eval_corpus/prepare.py`：下载 / 生成到 `.tmp/eval-corpus/`，校验和不符即排除；`.gitignore` 确认不收正文
- [ ] 1.3 PDF 生成（带页眉页码、中文）与 Node 侧 pdf.js 抽取脚本，产出抽取文本
- [ ] 1.4 保留现有自写合成章节作为「小样本快速档」，在清单里标注

## 2. 运行框架

- [ ] 2.1 统一入口 `tests/tour/eval_run.py`：参数为样本档、生成模型、评判模型、对比对象、预算上限；同家族直接拒绝
- [ ] 2.2 运行前预估（与 `runEstimate.ts` 同系数）与预算耗尽即停
- [ ] 2.3 四个既有脚本改为只读进程环境，删除 `.env` 与 `~/.pi` 解析；文档写明用 `envctl` 注入

## 3. 指标与判定

- [ ] 3.1 确定性指标：违规数、旁路可解析率、正文长度；核验调用 `add-summary-traceback` 的实现（Python 侧若无镜像，则通过 Node 子进程调用前端实现）
- [ ] 3.2 盲评两种顺序、一致率、控制长度子集与「不可判 / 样本不足」判定
- [ ] 3.3 门槛判定与报告生成 `docs/eval/<日期>-<标签>.md`；基线 `docs/eval/baselines/<标签>.json`

## 4. 首轮与承接

- [ ] 4.1 以当前默认 v3 跑首轮基线，回填 `proposal.md` 的门槛初值与费用实测
- [ ] 4.2 用长小说样本评 10.10 的 map-reduce 路径，结果写入报告
- [ ] 4.3 引用 `add-summary-traceback` 4.3 对「11 个编造项」的结论，不重复追查
- [ ] 4.4 评测完成后在 `docs/roadmap.md` 更新本变更的状态（归档的 `add-reader-workspace/tasks.md` 已在 10.10、10.11、10.18 注明由本变更承接，无需再改）

## 5. 收尾

- [ ] 5.1 `pnpm test`、`uv run pytest -q`、`pnpm build` 通过，且确认未执行任何评测脚本
- [ ] 5.2 更新 `docs/eval-prompts-v2-v3.md` 的复现段落与项目 `AGENTS.md`（评测入口、凭据约定、不进 CI）
