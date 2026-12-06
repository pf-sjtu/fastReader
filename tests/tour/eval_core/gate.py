"""回归门槛：候选配置对照已存基线，任一条件成立即「不通过」。数值是初值（规格 proposal 前提假设），首轮基线后可调，
调整须写入报告——`Thresholds` 里与默认不同的项会被报告列出。
"""
from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass
class Thresholds:
    violation_rate_delta: float = 0.1  # 格式违规率绝对值上升超过它
    meta_ok_min: float = 0.95  # 旁路可解析率下限（候选配置声明有旁路时才判）
    not_found_rel: float = 0.2  # 每章「未找到」项均值相对基线上升超过它
    not_found_abs_floor: float = 0.5  # 本框架自加：基线均值接近 0 时，相对比例会被一两项放大，要求绝对增量也超过它才判不通过
    length_rel: float = 0.2  # 正文长度均值变化超过 ±它（改动说明未声明此意图时）
    judge_min_consistency: float = 0.7
    judge_min_pairs: int = 10
    length_ratio_lo: float = 0.8
    length_ratio_hi: float = 1.25

    def overrides(self) -> dict:
        d0 = asdict(Thresholds())
        return {k: v for k, v in asdict(self).items() if d0[k] != v}


def _check(name: str, status: str, detail: str) -> dict:
    return {"name": name, "status": status, "detail": detail}  # status: 通过 | 不通过 | 未测


def evaluate(cand: dict, base: dict, judge: dict, th: Thresholds, expect_sidecar: bool, length_intent: bool) -> dict:
    """cand / base 是 metrics.aggregate 的结果，judge 是 judge.conclude 的结果。返回 {verdict, checks, triggered}"""
    checks = []

    d = (cand["violation_rate"] or 0) - (base["violation_rate"] or 0)
    checks.append(_check("格式违规率", "不通过" if d > th.violation_rate_delta else "通过", f"候选 {cand['violation_rate']} / 基线 {base['violation_rate']}（上升 {d:+.3f}，限 {th.violation_rate_delta}）"))

    if expect_sidecar:
        r = cand["meta_ok_rate"] or 0
        checks.append(_check("旁路可解析率", "不通过" if r < th.meta_ok_min else "通过", f"{r}（下限 {th.meta_ok_min}）"))
    else:
        checks.append(_check("旁路可解析率", "通过", "候选配置不要求旁路，跳过"))

    cn, bn = cand["not_found_mean"], base["not_found_mean"]
    if cn is None or bn is None:
        checks.append(_check("未找到项均值", "未测", "核验未运行（桥接关闭或不可用）"))
    else:
        bad = cn - bn > th.not_found_abs_floor and cn > bn * (1 + th.not_found_rel)
        checks.append(_check("未找到项均值", "不通过" if bad else "通过", f"候选 {cn} / 基线 {bn}（相对上升限 {th.not_found_rel:.0%}，绝对增量须 > {th.not_found_abs_floor}）"))

    cp, bp = cand["prose_mean"] or 0, base["prose_mean"] or 0
    change = (cp - bp) / bp if bp else 0.0
    if abs(change) > th.length_rel and not length_intent:
        checks.append(_check("正文长度", "不通过", f"均值 {bp} → {cp}（{change:+.0%}，限 ±{th.length_rel:.0%}，改动说明未声明此意图）"))
    else:
        note = "，已声明此意图" if abs(change) > th.length_rel else ""
        checks.append(_check("正文长度", "通过", f"均值 {bp} → {cp}（{change:+.0%}{note}）"))

    st = judge["status"]
    if st == "候选负":
        c = judge["controlled"]
        checks.append(_check("控长盲评", "不通过", f"一致率 {c['consistency']}，候选胜 {c['cand']} 负 {c['base']} 平 {c['tie']}"))
    elif st in ("样本不足", "不可判"):
        checks.append(_check("控长盲评", "未测", f"{st}：控长配对 {judge['controlled']['n']}（下限 {th.judge_min_pairs}），一致率 {judge['controlled']['consistency']}（下限 {th.judge_min_consistency}）"))
    else:
        c = judge["controlled"]
        checks.append(_check("控长盲评", "通过", f"{st}：候选胜 {c['cand']} 负 {c['base']} 平 {c['tie']}，一致率 {c['consistency']}"))

    triggered = [c["name"] for c in checks if c["status"] == "不通过"]
    return {"verdict": "不通过" if triggered else "通过", "checks": checks, "triggered": triggered}
