"""模型厂商家族：评判与生成必须不同家族（规格「跨家族生成与评判」）。

按模型名识别；识别不了就要求显式声明，宁可拒绝也不放过「同族自评」。
"""
from __future__ import annotations

import re

# 顺序有意义：更具体的在前
_PATTERNS: list[tuple[str, str]] = [
    ("mock-" , r"^mock-([a-z0-9]+)"),  # 测试用：mock-a-xxx / mock-b-xxx，家族取 mock-a / mock-b
    ("minimax", r"minimax|abab"),
    ("anthropic", r"claude|fable|(^|[/\-])(opus|sonnet|haiku)([\-\d]|$)"),
    ("openai", r"gpt|chatgpt|codex|(^|[/\-])o[134](-|$)"),
    ("google", r"gemini|gemma"),
    ("zhipu", r"glm"),
    ("alibaba", r"qwen|qwq"),
    ("deepseek", r"deepseek"),
    ("moonshot", r"kimi|moonshot"),
    ("xai", r"grok"),
    ("meta", r"llama"),
    ("mistral", r"mistral|mixtral|codestral"),
    ("sensenova", r"sensenova|sensechat"),
    ("bytedance", r"doubao|seed-"),
]


class FamilyError(RuntimeError):
    pass


def family_of(model: str, override: str | None = None) -> str | None:
    """识别不出返回 None"""
    if override:
        return override.strip().lower()
    name = (model or "").lower()
    for fam, pat in _PATTERNS:
        m = re.search(pat, name)
        if m:
            return f"mock-{m.group(1)}" if fam == "mock-" else fam
    return None


def ensure_cross_family(gen_model: str, judge_model: str, gen_family: str | None = None, judge_family: str | None = None) -> tuple[str, str]:
    """返回 (生成家族, 评判家族)；同族或无法识别时抛 FamilyError（此时一个请求都还没发）"""
    gf, jf = family_of(gen_model, gen_family), family_of(judge_model, judge_family)
    unknown = [n for n, f in (("生成", gf), ("评判", jf)) if f is None]
    if unknown:
        raise FamilyError(f"无法识别{'、'.join(unknown)}模型的厂商家族，请用 --gen-family / --judge-family 显式声明")
    if gf == jf:
        raise FamilyError(f"评判模型 {judge_model} 与生成模型 {gen_model} 同属 {gf} 家族，拒绝运行（同族评判有自评偏好）")
    return gf, jf  # type: ignore[return-value]
