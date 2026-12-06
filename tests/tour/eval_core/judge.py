"""盲评：每个配对两种顺序各评一次，只有两次一致才计胜负；控制长度；一致率与「不可判 / 样本不足」判定。

位置偏向是 LLM 评判的已知问题（旧报告实测 B 位胜出率约 79%），所以单次评判不作数。
"""
from __future__ import annotations

import json
import re

from .store import Store

JUDGE_CHAPTER = """你是严格的中文书籍编辑，请对同一章节的两份总结做盲评。
评价维度：①忠实（不编造原文没有的内容）②覆盖（核心论点/关键事实是否齐全）③可读（结构清晰、没有废话与格式噪声）。
只输出一行 JSON：{{"winner":"A"|"B"|"tie","reason":"一句话理由"}}。

【章节标题】{title}

【原文（节选前 3500 字）】
{source}

【总结 A】
{a}

【总结 B】
{b}
"""

SOURCE_EXCERPT = 3500
MIN_BODY_CHARS = 200  # 任一版本正文短于它视为退化输出，不参与评判（否则「对手崩了」会被记成胜利）
ORDERS = ("cand_first", "base_first")


def parse_winner(text: str) -> tuple[str, str]:
    """评判回复 → (A|B|tie, 理由)；解析失败记 tie 并在理由里标明"""
    m = re.search(r"\{[\s\S]*?\}", text or "")
    try:
        data = json.loads(m.group(0)) if m else {}
    except ValueError:
        data = {}
    w = data.get("winner")
    if w in ("A", "B"):
        return w, str(data.get("reason", ""))[:200]
    return "tie", str(data.get("reason", "") or "评判输出无法解析")[:200]


def judge_pair(model, store: Store, key: str, cand: str, base: str, title: str, source: str) -> dict:
    """返回 {winner: cand|base|tie|skip, consistent, verdicts, reason}。
    每个顺序的原始评判落盘到 judge/<key>.<order>.json，续跑时直接读取；预算耗尽会从 model.ask 抛出。"""
    if min(len(cand), len(base)) < MIN_BODY_CHARS:
        return {"winner": "skip", "consistent": True, "verdicts": [], "reason": "退化输出，不参与评判"}
    verdicts, reasons = [], []
    for order in ORDERS:
        rel = f"judge/{key}.{order}.json"
        saved = store.get_json(rel, own_only=True)
        if saved is None:
            a, b = (cand, base) if order == "cand_first" else (base, cand)
            reply = model.ask(JUDGE_CHAPTER.format(title=title, source=source[:SOURCE_EXCERPT], a=a, b=b))
            w, why = parse_winner(reply.text)
            saved = {"order": order, "raw_winner": w, "reason": why, "raw": reply.text[:500]}
            store.put_json(rel, saved)
        w = saved["raw_winner"]
        who = "tie" if w == "tie" else ("cand" if (w == "A") == (order == "cand_first") else "base")
        verdicts.append(who)
        reasons.append(saved["reason"])
    consistent = verdicts[0] == verdicts[1]
    return {"winner": verdicts[0] if consistent else "tie", "consistent": consistent, "verdicts": verdicts, "reason": reasons[0]}


def length_ratio(cand_prose: int, base_prose: int) -> float | None:
    return round(cand_prose / base_prose, 3) if base_prose else None


def _tally(rows: list[dict]) -> dict:
    judged = [r for r in rows if r["winner"] != "skip"]
    return {
        "n": len(judged),
        "cand": sum(r["winner"] == "cand" for r in judged),
        "base": sum(r["winner"] == "base" for r in judged),
        "tie": sum(r["winner"] == "tie" for r in judged),
        "consistency": round(sum(r["consistent"] for r in judged) / len(judged), 3) if judged else None,
    }


def conclude(rows: list[dict], min_pairs: int = 10, min_consistency: float = 0.7, lo: float = 0.8, hi: float = 1.25) -> dict:
    """rows 每项含 winner / consistent / ratio（候选正文长 ÷ 基线正文长）。
    质量结论只基于长度比在 [lo, hi] 内的配对；全部配对的原始结果另列（未控制长度）。
    status: 样本不足 | 不可判 | 候选胜 | 候选负 | 持平"""
    controlled = [r for r in rows if r["winner"] != "skip" and r.get("ratio") is not None and lo <= r["ratio"] <= hi]
    out = {"all": _tally(rows), "controlled": _tally(controlled), "range": [lo, hi], "min_pairs": min_pairs, "min_consistency": min_consistency}
    c = out["controlled"]
    if c["n"] < min_pairs:
        out["status"] = "样本不足"
    elif c["consistency"] < min_consistency:
        out["status"] = "不可判"
    elif c["cand"] > c["base"]:
        out["status"] = "候选胜"
    elif c["cand"] < c["base"]:
        out["status"] = "候选负"
    else:
        out["status"] = "持平"
    return out
