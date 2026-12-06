"""提炼评测统一入口（`openspec/changes/add-extraction-eval`）：样本档 × 生成模型 × 评判模型 × 对比对象 × 预算上限。

先准备样本（只下载 / 生成，不调模型）：
  uv run python tests/tour/eval_corpus/prepare.py

看预估（不发任何请求，不需要凭据）：
  uv run python tests/tour/eval_run.py --tier full --candidate v3 --baseline v2 --gen-model <生成模型> --judge-model <评判模型> --dry-run

用 mock 模型跑通整条管线（不发请求、没有费用，报告只写在 .tmp/eval/<run>/）：
  uv run python tests/tour/eval_run.py --tier quick --candidate v3 --baseline v2 --mock --budget-tokens 1000000

真实运行（会产生费用，须用户批准；凭据由 envctl 注入进程环境，脚本不读任何文件）：
  envctl run -- uv run python tests/tour/eval_run.py --tier full --candidate v3 --baseline v2 \
      --gen-model <生成模型> --judge-model <评判模型> --budget-tokens 800000 --label v3-baseline --save-baseline
续跑：加同一个 --run-id。对照已存基线：--baseline-json docs/eval/baselines/<标签>.json（读取基线运行的已存产物，不重新生成）。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
for p in (str(REPO), str(HERE), str(HERE / "eval_corpus")):
    if p not in sys.path:
        sys.path.insert(0, p)

from eval_core import configs  # noqa: E402
from eval_core.budget import Budget, Metered, check_estimate  # noqa: E402
from eval_core.env import MissingEnv, gateway, optional_price  # noqa: E402
from eval_core.families import FamilyError, ensure_cross_family  # noqa: E402
from eval_core.gate import Thresholds  # noqa: E402
from eval_core.llm import ChatModel, MockModel  # noqa: E402
from eval_core.report import write_outputs  # noqa: E402
from eval_core.runner import EvalError, Options, check_baseline_compat, manifest_sha, plan, run, run_dir, usage_summary  # noqa: E402
from eval_core.store import Store  # noqa: E402
from eval_core.verify import NoVerifier, NodeVerifier  # noqa: E402
from corpus import DEFAULT_CORPUS_DIR, load_manifest, load_tier  # noqa: E402


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tier", default="quick", help="样本档：quick（自写小样本）| full（公版长小说 / 英文非虚构 / PDF 抽取），见 manifest.json 的 tiers")
    ap.add_argument("--candidate", default="v3", help="被评配置（configs.py）")
    ap.add_argument("--baseline", default="v2", help="对照配置")
    ap.add_argument("--baseline-run", default=None, help="读取该运行 id 已存的基线产物（只读）")
    ap.add_argument("--baseline-json", default=None, help="docs/eval/baselines/<标签>.json：取其中的运行 id 与配置名作基线")
    ap.add_argument("--gen-model", default=None)
    ap.add_argument("--judge-model", default=None)
    ap.add_argument("--gen-family", default=None, help="模型名识别不出厂商时显式声明")
    ap.add_argument("--judge-family", default=None)
    ap.add_argument("--budget-tokens", type=int, default=None, help="累计 token 上限（运行必填其一）")
    ap.add_argument("--budget-usd", type=float, default=None, help="累计金额上限（需 EVAL_PRICE_IN_PER_M / EVAL_PRICE_OUT_PER_M）")
    ap.add_argument("--run-id", default=None, help="运行标识；同一标识再跑即续跑")
    ap.add_argument("--label", default=None, help="报告 / 基线标签，缺省取运行标识")
    ap.add_argument("--save-baseline", action="store_true", help="把候选结果存为 docs/eval/baselines/<标签>.json")
    ap.add_argument("--already-default", action="store_true", help="候选已是默认配置：触发门槛时报告里出 regression 字段")
    ap.add_argument("--length-intent", action="store_true", help="改动说明已声明有意改变篇幅（正文长度门槛不判）")
    ap.add_argument("--thresholds", default=None, help="覆盖门槛初值的 JSON 文件（如 {\"meta_ok_min\":0.9}）；与默认不同的项会写进报告")
    ap.add_argument("--verify", choices=("node", "off"), default="node", help="未找到项核验：node=经 vitest 调前端实现；off=关闭（记未测）")
    ap.add_argument("--corpus-dir", default=str(DEFAULT_CORPUS_DIR))
    ap.add_argument("--work-root", default=str(REPO), help="产物根目录（运行产物写到 <根>/.tmp/eval/<运行标识>/；测试用）")
    ap.add_argument("--dry-run", action="store_true", help="只打印样本与预估，不发请求")
    ap.add_argument("--mock", action="store_true", help="用确定性 mock 模型（不发请求、不需要凭据）")
    ap.add_argument("--no-docs", action="store_true", help="真实运行也不复制报告到 docs/eval/")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    sys.stdout.reconfigure(line_buffering=True)  # pyright: ignore[reportAttributeAccessIssue]
    try:
        return _main(args)
    except (MissingEnv, FamilyError, EvalError) as e:
        print(f"[拒绝运行] {e}")
        return 2


def _main(args) -> int:
    for c in (args.candidate, args.baseline):
        if not configs.known(c):
            raise EvalError(f"未知配置 {c}（可用：{', '.join(configs.CONFIGS)}）")
    base_run = args.baseline_run
    if args.baseline_json:
        bj = json.loads(Path(args.baseline_json).read_text(encoding="utf-8"))
        base_run, args.baseline = bj["run_id"], bj["config"]
    # 模型与家族：同族拒绝发生在任何请求之前
    if args.mock:
        gen_name, judge_name = args.gen_model or "mock-a-gen", args.judge_model or "mock-b-judge"
        gen_gw = judge_gw = None
    else:
        gen_gw, judge_gw = gateway("gen", args.gen_model), gateway("judge", args.judge_model)
        gen_name, judge_name = gen_gw.model, judge_gw.model
    gfam, jfam = ensure_cross_family(gen_name, judge_name, args.gen_family, args.judge_family)

    manifest = load_manifest()
    units, warns = load_tier(args.tier, Path(args.corpus_dir), manifest)
    for w in warns:
        print("[样本]", w)
    if not units:
        raise EvalError("没有可用的样本单元：先运行 tests/tour/eval_corpus/prepare.py（失败项见 .tmp/eval-corpus/status.json）")

    run_id = args.run_id or time.strftime("%Y%m%d-%H%M%S")
    root = Path(args.work_root)
    ro = [run_dir(root, base_run)] if base_run else []
    store = Store(run_dir(root, run_id), ro)
    th = Thresholds(**json.loads(Path(args.thresholds).read_text(encoding="utf-8"))) if args.thresholds else Thresholds()
    opts = Options(run_id, args.tier, args.candidate, args.baseline, args.label or run_id, gen_name, judge_name, gfam, jfam, base_run, th,
                   args.length_intent, args.already_default, manifest_sha(manifest))
    base_meta = None
    if base_run:
        mp = run_dir(root, base_run) / "meta.json"
        base_meta = json.loads(mp.read_text(encoding="utf-8")) if mp.exists() else None
    check_baseline_compat(store, opts, base_meta)

    price_in, price_out = optional_price()
    budget = Budget(args.budget_tokens, args.budget_usd, price_in, price_out)
    est = plan(units, store, opts)
    usd = est.usd(budget)
    print(f"样本 {len(units)} 个单元；预估 {est.calls} 次调用，{est.total} token（含安全系数；分项 {est.parts}）" + (f"，约 ${usd:.2f}" if usd is not None else "，价格未知故不估金额"))
    if args.dry_run:
        return 0
    if args.budget_tokens is None and args.budget_usd is None:
        raise EvalError("必须设置费用上限：--budget-tokens 或 --budget-usd")
    if (msg := check_estimate(est, budget)):
        raise EvalError(msg)

    gen_model = MockModel(gen_name) if args.mock else ChatModel(gen_gw)
    judge_model = MockModel(judge_name) if args.mock else ChatModel(judge_gw)
    store.put_json("meta.json", {"gen_model": gen_name, "judge_model": judge_name, "tier": args.tier, "manifest_sha": opts.manifest_sha, "candidate": args.candidate, "baseline": args.baseline})
    res = run(units, store, Metered(gen_model, budget), Metered(judge_model, budget), NoVerifier() if args.verify == "off" else NodeVerifier(), opts)
    usage = usage_summary(budget)
    docs = None if (args.mock or args.no_docs) else REPO / "docs" / "eval"
    for p in write_outputs(res, usage, args.mock, store.root, docs, args.save_baseline):
        print("写出", p)
    print(f"结论：{res['gate']['verdict']}；盲评 {res['judge']['status']}；完成 {res['pairs_done']}/{res['pairs_total']}" + ("" if res["complete"] else "（预算耗尽，不完整）"))
    return 0 if res["gate"]["verdict"] != "不通过" else 1


if __name__ == "__main__":
    sys.exit(main())
