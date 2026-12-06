"""零成本确定性指标：格式违规、旁路可解析率、剔除富内容块后的正文长度，以及总结溯源的「未找到」计数。

「未找到」只统计，规则不在这里：核验由网页端 `src/services/traceback/verify.ts` 实现（见 `verify.py` 的桥接），
本模块只接收它的结果，不另写一套。
"""
from __future__ import annotations

import re

from src.cli.chapter_meta import META_MARK, sanitize_summary, split_chapter_meta
from src.cli.rich_blocks import prose_length

BOLD_RE = re.compile(r"(?<!\*)\*\*(?!\*)([^*\n]+?)(?<!\*)\*\*(?!\*)")
GREETING_RE = re.compile(r"^\s*(?:好的|当然|没问题|收到|以下是|下面是)")


def body_of(raw: str) -> str:
    """原始回复 → 清理后的总结正文（与管线落库口径一致：拆旁路再 sanitize）"""
    return sanitize_summary(split_chapter_meta(raw)[0])


def raw_metrics(raw: str) -> dict:
    """对「模型原始输出」统计（反映提示词本身的格式遵从度）"""
    body, meta = split_chapter_meta(raw)
    return {
        "chars": len(body),
        "has_heading": bool(re.search(r"^[ \t]{0,3}#{1,6}[ \t]+", body, re.M)),
        "has_hr": bool(re.search(r"^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$", body, re.M)),
        "has_triple_star": "***" in body,
        "bold": len(BOLD_RE.findall(body)),
        "greeting": bool(GREETING_RE.match(body)),
        "meta_mark": META_MARK in raw,
        "meta_ok": meta is not None,
        "entities": len(meta["entities"]) if meta else 0,
        "aliases": sum(len(e["aliases"]) for e in meta["entities"]) if meta else 0,
    }


def violations(m: dict) -> int:
    return sum([m["has_heading"], m["has_hr"], m["has_triple_star"], m["bold"] > 6, m["greeting"]])


def unit_metrics(raw: str, not_found: list[dict] | None) -> dict:
    """单份生成的指标行；not_found 为 None 表示本次没跑核验（桥接不可用 / 关闭），汇总时该项记「未测」"""
    m = raw_metrics(raw)
    m["violations"] = violations(m)
    m["prose"] = prose_length(body_of(raw))
    m["not_found"] = None if not_found is None else len(not_found)
    m["not_found_items"] = [] if not_found is None else [f"{i['kind']}:{i['text']}" for i in not_found][:20]
    return m


def _mean(xs: list[float]) -> float | None:
    return round(sum(xs) / len(xs), 3) if xs else None


def aggregate(rows: list[dict]) -> dict:
    """一组单份指标 → 汇总（门槛判定与基线都读它）"""
    n = len(rows)
    nf = [r["not_found"] for r in rows if r.get("not_found") is not None]
    return {
        "n": n,
        "violation_rate": _mean([1.0 if r["violations"] > 0 else 0.0 for r in rows]),  # 至少 1 项违规的输出占比
        "violations_mean": _mean([r["violations"] for r in rows]),
        "meta_ok_rate": _mean([1.0 if r["meta_ok"] else 0.0 for r in rows]),
        "prose_mean": _mean([r["prose"] for r in rows]),
        "not_found_mean": _mean(nf),
        "not_found_n": len(nf),
    }
