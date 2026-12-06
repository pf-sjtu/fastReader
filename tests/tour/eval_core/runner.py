"""评测运行编排：预估 → 生成（候选 + 基线）→ 盲评 → 指标汇总 → 门槛。

续跑：产物都落在 `.tmp/eval/<运行标识>/`，同一标识再跑时已有的「样本 × 配置」生成与每个顺序的评判直接读盘；
基线运行（`baseline_run`）的产物只读查找，不重新生成基线。预算耗尽即停，已得结果保留并标记「不完整」。
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path

from . import configs
from .budget import Budget, BudgetExhausted, Estimate, Metered, estimate_tokens, summary_out_tokens
from .gate import Thresholds, evaluate
from .judge import JUDGE_CHAPTER, ORDERS, SOURCE_EXCERPT, conclude, judge_pair, length_ratio
from .metrics import aggregate, body_of, unit_metrics
from .store import Store


class EvalError(RuntimeError):
    pass


@dataclass
class Options:
    run_id: str
    tier: str
    candidate: str
    baseline: str
    label: str
    gen_model: str
    judge_model: str
    gen_family: str
    judge_family: str
    baseline_run: str | None = None
    thresholds: Thresholds = field(default_factory=Thresholds)
    length_intent: bool = False  # 改动说明已声明「有意改变篇幅」
    already_default: bool = False  # 候选已是默认配置：触发门槛时按「已上线后发现退化」出 regression 字段
    manifest_sha: str = ""


def _gen_rel(cfg: str, unit_id: str) -> str:
    return f"gen/{cfg}/{unit_id}.txt"


def manifest_sha(manifest: dict) -> str:
    return hashlib.sha256(repr(sorted((i["id"], i.get("sha256")) for i in manifest["items"])).encode()).hexdigest()[:16]


def check_baseline_compat(store: Store, opts: Options, baseline_meta: dict | None) -> None:
    """基线必须与本次同一生成模型、同一样本档与清单，否则对照没有意义"""
    if not opts.baseline_run:
        return
    if baseline_meta is None:
        raise EvalError(f"找不到基线运行 {opts.baseline_run} 的 meta.json（.tmp/eval/{opts.baseline_run}/）")
    for k, mine in (("gen_model", opts.gen_model), ("tier", opts.tier), ("manifest_sha", opts.manifest_sha)):
        if baseline_meta.get(k) != mine:
            raise EvalError(f"基线运行的 {k}={baseline_meta.get(k)!r} 与本次 {mine!r} 不同，不能对照")


def plan(units, store: Store, opts: Options) -> Estimate:
    """运行前预估：只算还没有产物的调用。系数见 budget.py"""
    est = Estimate()
    for u in units:
        for cfg in (opts.candidate, opts.baseline):
            if store.find(_gen_rel(cfg, u.id)) is None:
                est.add("生成", estimate_tokens(configs.build_prompt(cfg, u.title, u.text, u.book_type, u.language)), summary_out_tokens(u.text))
        body_tokens = summary_out_tokens(u.text)
        for order in ORDERS:
            if not store.path(f"judge/{opts.candidate}__vs__{opts.baseline}/{u.id}.{order}.json").exists():  # 评判只认本次运行自己的产物
                est.add("评判", estimate_tokens(JUDGE_CHAPTER) + estimate_tokens(u.text[:SOURCE_EXCERPT]) + 2 * body_tokens, 150)
    return est


def _generate(gen: Metered, store: Store, cfg: str, u) -> str:
    rel = _gen_rel(cfg, u.id)
    saved = store.get_text(rel)
    if saved is not None:
        return saved
    reply = gen.ask(configs.build_prompt(cfg, u.title, u.text, u.book_type, u.language))
    store.put_text(rel, reply.text)
    return reply.text


def _verify(store: Store, verifier, cfg: str, pairs: list) -> dict[str, list | None]:
    """pairs: [(unit, raw)]；已有核验结果的读盘，其余批量走桥接"""
    out: dict[str, list | None] = {}
    todo = []
    for u, raw in pairs:
        rel = f"verify/{cfg}/{u.id}.json"
        saved = store.get_json(rel)
        if saved is not None:
            out[u.id] = saved["not_found"]
        else:
            todo.append({"id": u.id, "source": u.text, "reply": raw})
    if todo:
        got = verifier.verify(todo)
        for t in todo:
            out[t["id"]] = got.get(t["id"])
            if out[t["id"]] is not None:  # 只缓存真正核验过的；关闭核验时不留空壳
                store.put_json(f"verify/{cfg}/{t['id']}.json", {"not_found": out[t["id"]]})
    return out


def run(units, store: Store, gen: Metered, judge: Metered, verifier, opts: Options) -> dict:
    cfgs = (opts.candidate, opts.baseline)
    raws: dict[str, dict[str, str]] = {c: {} for c in cfgs}
    judged: dict[str, dict] = {}
    incomplete = False
    try:
        for u in units:
            for cfg in cfgs:
                raws[cfg][u.id] = _generate(gen, store, cfg, u)
            judged[u.id] = judge_pair(judge, store, f"{opts.candidate}__vs__{opts.baseline}/{u.id}", body_of(raws[opts.candidate][u.id]), body_of(raws[opts.baseline][u.id]), u.title, u.text)
    except BudgetExhausted:
        incomplete = True
    done = [u for u in units if u.id in judged]  # 两份生成与评判都齐的配对
    rows: dict[str, dict[str, dict]] = {c: {} for c in cfgs}
    for cfg in cfgs:
        nf = _verify(store, verifier, cfg, [(u, raws[cfg][u.id]) for u in done])
        for u in done:
            rows[cfg][u.id] = unit_metrics(raws[cfg][u.id], nf.get(u.id))
    cand_rows = [rows[opts.candidate][u.id] for u in done]
    base_rows = [rows[opts.baseline][u.id] for u in done]
    jrows, per_unit = [], []
    for u in done:
        cm, bm = rows[opts.candidate][u.id], rows[opts.baseline][u.id]
        ratio = length_ratio(cm["prose"], bm["prose"])
        j = judged[u.id]
        jrows.append({"unit": u.id, "winner": j["winner"], "consistent": j["consistent"], "ratio": ratio})
        per_unit.append({"unit": u.id, "title": u.title, "category": u.category, "ratio": ratio, "judge": j, "cand": cm, "base": bm})
    th = opts.thresholds
    verdict = conclude(jrows, th.judge_min_pairs, th.judge_min_consistency, th.length_ratio_lo, th.length_ratio_hi)
    agg = {"cand": aggregate(cand_rows), "base": aggregate(base_rows)}
    gate = evaluate(agg["cand"], agg["base"], verdict, th, configs.expects_sidecar(opts.candidate), opts.length_intent) if done else {"verdict": "无结果", "checks": [], "triggered": []}
    regression = None
    if opts.already_default and gate["triggered"]:
        regression = {"triggered": gate["triggered"], "baseline_run": opts.baseline_run or opts.run_id, "suggest_rollback_to": opts.baseline}
    return {
        "run_id": opts.run_id, "label": opts.label, "tier": opts.tier, "candidate": opts.candidate, "baseline": opts.baseline, "baseline_run": opts.baseline_run,
        "gen_model": opts.gen_model, "judge_model": opts.judge_model, "gen_family": opts.gen_family, "judge_family": opts.judge_family,
        "manifest_sha": opts.manifest_sha, "complete": not incomplete, "pairs_done": len(done), "pairs_total": len(units),
        "agg": agg, "judge": verdict, "gate": gate, "regression": regression, "thresholds_overrides": th.overrides(), "length_intent": opts.length_intent,
        "units": per_unit,
    }


def usage_summary(b: Budget) -> dict:
    return {"tokens_in": b.used_in, "tokens_out": b.used_out, "tokens": b.used_tokens, "usd": b.usd()}


def run_dir(root: Path, run_id: str) -> Path:
    return root / ".tmp" / "eval" / run_id
