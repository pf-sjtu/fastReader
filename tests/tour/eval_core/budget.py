"""用量预估与费用上限。

字符 → token 系数与网页端「运行前估算」`src/services/runEstimate.ts` 同值（`tests/python/test_eval_budget.py` 会比对源码里的常量）。
诚实边界：估算只看字符数，不含推理模型的思考 token；因此再乘一个经验安全系数 `SAFETY`，
并且运行中按服务商返回的真实 usage 累计，达到上限即停。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

TOKENS_PER_CJK = 1.0
TOKENS_PER_OTHER = 0.3
OUTPUT_RATIO = 0.18
# 以下两项是本框架自加的（runEstimate.ts 没有）：
MIN_SUMMARY_OUT = 500  # 短章节的总结输出下限（按比例会低估）
SAFETY = 1.5  # 旧报告 docs/eval-prompts-v2-v3.md 实测约为字符估算的 1.7 倍（思考 token、重试），取 1.5 作初值，首轮基线后校准

_CJK = re.compile(r"[⺀-鿿豈-﫿가-힯]")


def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    cjk = len(_CJK.findall(text))
    return round(cjk * TOKENS_PER_CJK + (len(text) - cjk) * TOKENS_PER_OTHER)


def summary_out_tokens(source: str) -> int:
    return max(MIN_SUMMARY_OUT, round(estimate_tokens(source) * OUTPUT_RATIO))


class BudgetExhausted(RuntimeError):
    """累计用量已达上限：不再发新请求"""


@dataclass
class Budget:
    limit_tokens: int | None = None
    limit_usd: float | None = None
    price_in_per_m: float | None = None
    price_out_per_m: float | None = None
    used_in: int = 0
    used_out: int = 0

    @property
    def used_tokens(self) -> int:
        return self.used_in + self.used_out

    @property
    def price_known(self) -> bool:
        return self.price_in_per_m is not None and self.price_out_per_m is not None

    def usd(self, tokens_in: int | None = None, tokens_out: int | None = None) -> float | None:
        if not self.price_known:
            return None
        i = self.used_in if tokens_in is None else tokens_in
        o = self.used_out if tokens_out is None else tokens_out
        return (i * self.price_in_per_m + o * self.price_out_per_m) / 1_000_000  # type: ignore[operator]

    def exhausted(self) -> bool:
        if self.limit_tokens is not None and self.used_tokens >= self.limit_tokens:
            return True
        u = self.usd()
        return self.limit_usd is not None and u is not None and u >= self.limit_usd

    def add(self, tokens_in: int, tokens_out: int) -> None:
        self.used_in += tokens_in
        self.used_out += tokens_out


@dataclass
class Estimate:
    calls: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    parts: dict[str, int] = field(default_factory=dict)

    def add(self, kind: str, tokens_in: int, tokens_out: int) -> None:
        self.calls += 1
        self.tokens_in += tokens_in
        self.tokens_out += tokens_out
        self.parts[kind] = self.parts.get(kind, 0) + tokens_in + tokens_out

    @property
    def total(self) -> int:
        return round((self.tokens_in + self.tokens_out) * SAFETY)

    def usd(self, b: Budget) -> float | None:
        return b.usd(round(self.tokens_in * SAFETY), round(self.tokens_out * SAFETY))


def check_estimate(est: Estimate, budget: Budget) -> str | None:
    """预估超过上限时返回说明（运行不开始），否则 None"""
    if budget.limit_tokens is not None and est.total > budget.limit_tokens:
        return f"预估 {est.total} token 超过上限 {budget.limit_tokens}：请缩小样本档或提高上限"
    u = est.usd(budget)
    if budget.limit_usd is not None and u is not None and u > budget.limit_usd:
        return f"预估 ${u:.2f} 超过上限 ${budget.limit_usd:.2f}：请缩小样本档或提高上限"
    return None


def check_limits(budget: Budget, mock: bool) -> str | None:
    """上限本身是否有效；无效时返回拒绝原因。防止「设了上限却不生效」的真实付费"""
    if budget.limit_tokens is None and budget.limit_usd is None:
        return "必须设置费用上限：--budget-tokens 或 --budget-usd"
    if (budget.limit_tokens is not None and budget.limit_tokens <= 0) or (budget.limit_usd is not None and budget.limit_usd <= 0):
        return "费用上限必须大于 0"
    if budget.limit_usd is not None and not budget.price_known and not mock:
        return "设置了 --budget-usd 但单价未知，金额上限无法生效：请设置 EVAL_PRICE_IN_PER_M / EVAL_PRICE_OUT_PER_M，或改用 --budget-tokens"
    return None


class Metered:
    """给任一模型加上预算闸门：发请求前检查，返回后按真实 usage 累计"""

    def __init__(self, model, budget: Budget):
        self.model, self.budget = model, budget
        self.name = getattr(model, "name", getattr(model, "model", "?"))

    def ask(self, prompt: str):
        if self.budget.exhausted():
            raise BudgetExhausted("累计用量已达上限")
        reply = self.model.ask(prompt)
        self.budget.add(reply.tokens_in, reply.tokens_out)
        return reply
