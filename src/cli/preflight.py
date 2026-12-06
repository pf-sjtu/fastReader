"""
提取预检（CLI 镜像）：给定章节文本，确定性地判断「值不值得送去模型」。

与前端 src/services/preflight/rules.ts 同语义，两端读同一份夹具
tests/fixtures/extraction-preflight/cases.json（tests/python/test_preflight_cases.py）。
只判断、不改文本、不调模型。改规则必须同步前端与夹具。

CLI 与网页的差异（提取器不同，规则对齐的是「给定章节文本 → 结论」）：
- pypdf 的页文本按行输出、页边界在提取时已丢弃，所以 CLI 的 PDF 一律按「逐行重复」判页眉页脚
  （format 传 'text'），也没有逐页统计，疑似扫描件规则在 CLI 里不触发；
- 字符计数口径：Python 按码点，JS 按 UTF-16 码元，只对增补平面汉字有差别，可忽略。
"""

import math
import re
from dataclasses import dataclass, field
from typing import Optional

# ---- 阈值：与 rules.ts 的 PREFLIGHT_THRESHOLDS 逐项一致 ----
T = {
    "garbled_chapter_ratio": 0.005,
    "garbled_min_count": 3,
    "mojibake_count": 3,
    "garbled_book_ratio": 0.02,
    "too_short_chars": 200,
    "too_short_words": 100,
    "cjk_dominant_share": 0.3,
    "spaced_ratio": 0.3,
    "spaced_min_pairs": 20,
    "spaced_book_share": 0.5,
    "header_line_repeats": 10,
    "header_line_min_letters": 4,
    "header_line_max_len": 120,
    "header_min_chapters": 3,
    "header_page_share": 0.3,
    "header_min_pages": 5,
    "header_prefix_max": 30,
    "header_prefix_min": 4,
    "header_prefix_min_letters": 2,
    "no_split_chars": 50000,
    "extreme_min_chapters": 5,
    "extreme_share": 0.4,
    "over_split_chapters": 200,
    "over_split_median_chars": 500,
    "scan_empty_share": 0.6,
    "scan_avg_chars": 50,
}

CJK_CLASS = "[぀-ヿ㐀-䶿一-鿿]"
CJK_RE = re.compile(CJK_CLASS)
CJK_PAIR_RE = re.compile(CJK_CLASS + "( ?)(?=" + CJK_CLASS + ")")
MOJIBAKE_RE = re.compile("锟斤拷|烫烫烫|屯屯屯|ï¿½|â€[™œ\u009d\"]|Ã[©¨¤¶¼]")
SENTENCE_END = set(".。!！?？…”’\"」』")
DEFAULT_EXCLUDE_RULES = {"empty", "garbled"}

RULE_LABELS = {
    "empty": "空章",
    "tooShort": "过短",
    "garbled": "乱码",
    "cjkSpaced": "字间空格化",
    "garbledBook": "全书乱码",
    "cjkSpacedBook": "文本被空格打散",
    "repeatedHeader": "重复页眉页脚",
    "noSplit": "疑似未切章",
    "extremeLength": "章长极端",
    "overSplit": "切得过碎",
    "scanned": "疑似扫描件",
}


@dataclass
class Finding:
    rule: str
    scope: str  # 'book' | 'chapter'
    severity: str  # 'block' | 'warn'
    value: float
    threshold: float
    unit: str  # 'percent' | 'count' | 'chars' | 'words'
    chapter_index: Optional[int] = None
    detail: Optional[str] = None

    def key(self) -> str:
        """夹具口径：整书级 `规则`，章级 `规则:下标`"""
        return self.rule if self.scope == "book" else f"{self.rule}:{self.chapter_index}"


@dataclass
class Report:
    findings: list = field(default_factory=list)

    @property
    def blocked(self) -> bool:
        return any(f.severity == "block" for f in self.findings)

    @property
    def excluded_indices(self) -> list:
        """默认不选的章（空章、乱码章），保持章节顺序"""
        return sorted({f.chapter_index for f in self.findings
                       if f.scope == "chapter" and f.rule in DEFAULT_EXCLUDE_RULES})


@dataclass
class _Stats:
    nws: int
    cjk: int
    words: int
    fffd: int
    mojibake: int
    spaced_pairs: int
    pairs: int
    length: int


def _analyze(content: str) -> _Stats:
    pairs = spaced = 0
    for m in CJK_PAIR_RE.finditer(content):
        pairs += 1
        if m.group(1) == " ":
            spaced += 1
    stripped = content.strip()
    return _Stats(
        nws=len(re.sub(r"\s", "", content)),
        cjk=len(CJK_RE.findall(content)),
        words=len(stripped.split()) if stripped else 0,
        fffd=content.count("�"),
        mojibake=len(MOJIBAKE_RE.findall(content)),
        spaced_pairs=spaced,
        pairs=pairs,
        length=len(stripped),
    )


def _chapter_findings(idx: int, content: str, s: _Stats) -> list:
    def f(rule, value, threshold, unit, detail=None):
        return Finding(rule, "chapter", "warn", value, threshold, unit, idx, detail)

    if s.nws == 0:
        return [f("empty", 0, 1, "chars")]
    out = []
    cjk_dominant = s.cjk / s.nws >= T["cjk_dominant_share"]
    if cjk_dominant and s.nws < T["too_short_chars"]:
        out.append(f("tooShort", s.nws, T["too_short_chars"], "chars"))
    elif not cjk_dominant and s.words < T["too_short_words"]:
        out.append(f("tooShort", s.words, T["too_short_words"], "words"))
    ratio = s.fffd / (len(content) or 1)
    if ratio > T["garbled_chapter_ratio"] and s.fffd >= T["garbled_min_count"]:
        out.append(f("garbled", ratio, T["garbled_chapter_ratio"], "percent", "fffd"))
    elif s.mojibake >= T["mojibake_count"]:
        out.append(f("garbled", s.mojibake, T["mojibake_count"], "count", "mojibake"))
    if s.pairs >= T["spaced_min_pairs"] and s.spaced_pairs / s.pairs > T["spaced_ratio"]:
        out.append(f("cjkSpaced", s.spaced_pairs / s.pairs, T["spaced_ratio"], "percent"))
    return out


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[0-9]+", "#", s)).strip()


def _letters(s: str) -> int:
    return sum(1 for ch in s if ch.isalpha())


def _repeated_lines(chapters: list):
    titles = {_norm(c["title"]) for c in chapters}
    seen = {}
    for idx, c in enumerate(chapters):
        for raw in re.split(r"\r?\n", c["content"]):
            line = _norm(raw)
            if len(line) < T["header_line_min_letters"] or len(line) > T["header_line_max_len"]:
                continue
            if line in titles or line[-1] in SENTENCE_END:
                continue
            entry = seen.setdefault(line, [0, set()])
            entry[0] += 1
            entry[1].add(idx)
    spread = min(T["header_min_chapters"], len(chapters))
    hits = [(line, e[0]) for line, e in seen.items()
            if e[0] >= T["header_line_repeats"] and len(e[1]) >= spread
            and _letters(line) >= T["header_line_min_letters"]]
    if not hits:
        return None
    hits.sort(key=lambda kv: (-kv[1], kv[0]))
    return hits[0][1], [line for line, _ in hits[:3]]


def _repeated_page_edges(chapters: list):
    pages = [p for p in (_norm(x) for c in chapters for x in re.split(r"\n{2,}", c["content"])) if p]
    if len(pages) < T["header_min_pages"]:
        return None
    # 与 JS 的 Math.ceil(n * share) 逐位相同（同为 IEEE 双精度乘法）
    need = max(T["header_min_pages"], math.ceil(len(pages) * T["header_page_share"]))
    edges, best = [], 0
    for side in ("head", "tail"):
        for k in range(T["header_prefix_max"], T["header_prefix_min"] - 1, -1):
            counts = {}
            for p in pages:
                if len(p) < k:
                    continue
                key = p[:k] if side == "head" else p[len(p) - k:]
                counts[key] = counts.get(key, 0) + 1
            if not counts:
                continue
            top_key, top_n = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0]
            if top_n >= need and _letters(top_key) >= T["header_prefix_min_letters"]:
                edges.append(top_key)
                best = max(best, top_n)
                break
    return (best / len(pages), edges) if edges else None


def _median(nums: list) -> float:
    a = sorted(nums)
    mid = len(a) // 2
    return a[mid] if len(a) % 2 else (a[mid - 1] + a[mid]) / 2


def evaluate_rules(chapters: list, fmt: str = "epub", pdf: Optional[dict] = None) -> list:
    """
    chapters：[{'title':…, 'content':…}, …]；fmt：'pdf' | 'epub' | 'text'；
    pdf：{'totalPages','textPages','emptyPages'}（仅 fmt == 'pdf'）。返回全部命中（整书级 + 章级）。
    """
    stats = [_analyze(c["content"]) for c in chapters]
    findings = []
    for i, c in enumerate(chapters):
        findings += _chapter_findings(i, c["content"], stats[i])

    def book(rule, severity, value, threshold, unit, detail=None):
        findings.append(Finding(rule, "book", severity, value, threshold, unit, None, detail))

    total_len = sum(len(c["content"]) for c in chapters)
    total_fffd = sum(s.fffd for s in stats)
    if total_len > 0 and total_fffd >= T["garbled_min_count"] and total_fffd / total_len > T["garbled_book_ratio"]:
        book("garbledBook", "block", total_fffd / total_len, T["garbled_book_ratio"], "percent")

    judgeable = [s for s in stats if s.pairs >= T["spaced_min_pairs"]]
    spaced_hits = sum(1 for s in judgeable if s.spaced_pairs / s.pairs > T["spaced_ratio"])
    if judgeable and spaced_hits / len(judgeable) > T["spaced_book_share"]:
        book("cjkSpacedBook", "warn", spaced_hits / len(judgeable), T["spaced_book_share"], "percent")

    if fmt == "pdf":
        hit = _repeated_page_edges(chapters)
        if hit:
            book("repeatedHeader", "warn", hit[0], T["header_page_share"], "percent", " | ".join(hit[1]))
    else:
        hit = _repeated_lines(chapters)
        if hit:
            book("repeatedHeader", "warn", hit[0], T["header_line_repeats"], "count", " | ".join(hit[1]))

    lens = [s.length for s in stats]
    total = sum(lens)
    if len(chapters) == 1 and total > T["no_split_chars"]:
        book("noSplit", "warn", total, T["no_split_chars"], "chars")
    if len(chapters) >= T["extreme_min_chapters"] and total > 0 and max(lens) / total > T["extreme_share"]:
        book("extremeLength", "warn", max(lens) / total, T["extreme_share"], "percent")
    if len(chapters) > T["over_split_chapters"] and _median(lens) < T["over_split_median_chars"]:
        book("overSplit", "warn", _median(lens), T["over_split_median_chars"], "chars")

    if fmt == "pdf" and pdf and pdf.get("totalPages", 0) > 0:
        empty_share = pdf["emptyPages"] / pdf["totalPages"]
        avg = sum(s.nws for s in stats) / pdf["textPages"] if pdf["textPages"] > 0 else 0
        if empty_share >= T["scan_empty_share"]:
            book("scanned", "block", empty_share, T["scan_empty_share"], "percent", "emptyPages")
        elif pdf["textPages"] > 0 and avg < T["scan_avg_chars"]:
            book("scanned", "block", avg, T["scan_avg_chars"], "chars", "avgChars")
    return findings


def run_preflight(chapters: list, fmt: str = "epub", pdf: Optional[dict] = None) -> Report:
    return Report(findings=evaluate_rules(chapters, fmt, pdf))


# ---- 文案（与前端 describe.ts 同口径）----

def _fmt_number(f: Finding, n: float) -> str:
    if f.unit == "percent":
        pct = n * 100
        return f"{pct:.0f}%" if pct >= 10 else f"{pct:.1f}%"
    if f.unit == "chars":
        return f"{round(n)} 字"
    if f.unit == "words":
        return f"{round(n)} 词"
    return f"{round(n)} 次"


def describe_finding(f: Finding) -> str:
    label = RULE_LABELS[f.rule]
    if f.rule == "scanned" and f.detail == "emptyPages":
        return f"{label}（空页 {_fmt_number(f, f.value)}）"
    if f.rule == "scanned" and f.detail == "avgChars":
        return f"{label}（有文本页平均 {_fmt_number(f, f.value)}）"
    return f"{label}（{_fmt_number(f, f.value)}，阈值 {_fmt_number(f, f.threshold)}）"


def block_reason(report: Report) -> Optional[str]:
    blocks = [describe_finding(f) for f in report.findings if f.severity == "block"]
    return "；".join(blocks) if blocks else None


def summary_line(report: Report) -> str:
    """dry-run 每本书一行：通过 / 警告 N 条 / 阻断及原因"""
    reason = block_reason(report)
    if reason:
        return f"阻断：{reason}"
    if report.findings:
        return f"警告 {len(report.findings)} 条：" + "；".join(describe_finding(f) for f in report.findings[:3]) + (
            " …" if len(report.findings) > 3 else "")
    return "通过"


def format_of(file_name: str) -> str:
    """CLI 的 pypdf 输出按行（见模块说明），所以 PDF 也走逐行重复判定"""
    ext = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else ""
    return "epub" if ext == "epub" else "text"
