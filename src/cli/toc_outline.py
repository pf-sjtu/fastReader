"""
扁平目录的层级还原（算法部分，与网页端 src/services/epub/tocOutline.ts 同语义）

Mobi 转 EPUB 的 NCX 常把「部 / 章 / 节」摊平在同一层。按标题自带的编号体系推断层级，再回挂到**原始目录项**
（href / 锚点原样保留），所以正文区间永远由锚点确定。

层级约定（levels[i]）：0 = 部 / 篇 / 卷（只做边界，不单独成章）；1 = 章；2 = 节；3 = 小节……；
前言 / 附录等无编号条目取 1（与章并列）。

CLI 不镜像网页的 LLM 层级判定：无人值守、每本书多一次模型调用不在预期内，且网页的 LLM 结果只缓存在本机。
拿不准的书（llm_candidate）按算法能给出的结果处理，调用方负责告警。
契约夹具：tests/fixtures/toc-outline/cases.json（网页 tests/services/tocOutlineParity.test.ts 也读它）。
"""

import math
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Optional

# 编号体系由大到小的惯例顺序；同一本书里出现的种类按此顺序依次定级
ORDER = ('chapter', 'jie', 'cnOrd', 'bare', 'roman', 'paren', 'dec2', 'dec3', 'dec4')

_CN = '零〇一二三四五六七八九十百千两'
_NUM = rf'(?:[0-9]+|[{_CN}]+)'
# JS 的 \b 只认 ASCII 单词字符；Python 的 \b 认 Unicode（「3市场」里 3 与 市 之间不算边界），所以用显式前瞻
_END = r'(?![A-Za-z0-9_])'
_WORDNUM = r'(?:[0-9]+|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten)'

PART_PREFIX = re.compile(
    rf'^(?:第\s*{_NUM}\s*(?:部分|部|篇|卷|编)|[上中下前后]篇|[上中下]卷|(?:part|book|volume)\s+{_WORDNUM}{_END})\s*[：:.、-]?\s*',
    re.IGNORECASE)
RE_CHAPTER = re.compile(rf'^(?:第\s*{_NUM}\s*[章回讲课封]|chapter\s+{_WORDNUM}{_END})', re.IGNORECASE)
RE_JIE = re.compile(rf'^第\s*{_NUM}\s*节')
RE_CNORD = re.compile(rf'^[{_CN}]+\s*[、,.，]')
RE_PAREN = re.compile(rf'^[(（]\s*(?:[0-9]+|[{_CN}]+)\s*[)）]')
RE_DEC = re.compile(r'^([0-9]{1,3}(?:\.[0-9]{1,3}){1,3})(?![0-9])')
# 「1 战略」「2．企业」「3、…」；只靠空白分隔时排除数量 / 日期（「20 世纪」「30 %」「5 月」）
RE_BARE = re.compile(r'^([0-9]{1,3})(?:\s*[.、)]\s*\S|\s+(?![年月日世%0-9])\S)')
RE_ROMAN = re.compile(r'^[IVXLC]{1,6}(?:\s*[.、)]\s*\S|\s*\Z)')
_LEADING_DECOR = re.compile(r'^[\s　•·\-–—*#>|︱｜│]+')

# 夹在编号条目中间的无编号条目占比超过它，就认为算法没把握
MAX_MID_OTHER_RATIO = 0.15
# 完全没有编号信息时，目录至少这么长才值得问一次 LLM（CLI 不问，仅用于告警）
LLM_MIN_ENTRIES = 30


def normalize_label(label: Optional[str]) -> str:
    """NFKC 把全角数字 / 点号 / 括号统一成半角，再去掉行首装饰符"""
    return _LEADING_DECOR.sub('', unicodedata.normalize('NFKC', label or ''))


def classify_label(label: str) -> str:
    s = normalize_label(label)
    if not s:
        return 'other'
    prefix = PART_PREFIX.match(s)
    if prefix:
        # 「第一篇 第二章 xxx」其实是章：篇号只是前缀
        return 'chapter' if RE_CHAPTER.match(s[prefix.end():]) else 'part'
    if RE_CHAPTER.match(s):
        return 'chapter'
    if RE_JIE.match(s):
        return 'jie'
    dec = RE_DEC.match(s)
    if dec:
        depth = len(dec.group(1).split('.'))
        return 'dec4' if depth >= 4 else f'dec{depth}'
    if RE_PAREN.match(s):
        return 'paren'
    if RE_CNORD.match(s):
        return 'cnOrd'
    if RE_ROMAN.match(s):
        return 'roman'
    if RE_BARE.match(s):
        return 'bare'
    return 'other'


@dataclass
class NavItem:
    """目录项（对应网页 epubjs 的 NavItem）；boundary = 「部 / 篇」边界节点，不成章但截断上一章右界"""
    label: str
    href: str
    subitems: list['NavItem'] = field(default_factory=list)
    boundary: bool = False


def is_flat_toc(toc: list[NavItem], min_entries: int = 10) -> bool:
    """扁平目录：条目够多且没有任何嵌套"""
    return len(toc) >= min_entries and all(not t.subitems for t in toc)


@dataclass
class InferredOutline:
    levels: Optional[list[int]]   # None = 没有可还原的层级
    confident: bool
    llm_candidate: bool           # 网页会为这类书请 LLM 判层级
    apply_without_llm: bool       # 没有 LLM 时是否仍采用算法给出的 levels
    kinds: dict = field(default_factory=dict)


def infer_outline(labels: list[str]) -> InferredOutline:
    n = len(labels)
    raw = [classify_label(x) for x in labels]
    counts: dict[str, int] = {}
    for k in raw:
        counts[k] = counts.get(k, 0) + 1

    # 零星出现的编号种类（<2 条或 <3%）更像噪声，不参与定级
    min_count = max(2, math.ceil(n * 0.03))  # 浮点写法与网页一致，避免边界上差 1
    kinds = ['other' if (k != 'other' and counts.get(k, 0) < min_count) else k for k in raw]
    kept: dict[str, int] = {}
    for k in kinds:
        kept[k] = kept.get(k, 0) + 1

    has_part = kept.get('part', 0) > 0
    present = [k for k in ORDER if kept.get(k, 0) > 0]
    ranked_kinds = len(present) + (1 if has_part else 0)

    first = next((i for i, k in enumerate(kinds) if k != 'other'), -1)
    last = -1
    for i in range(n - 1, -1, -1):
        if kinds[i] != 'other':
            last = i
            break
    mid_other = sum(1 for i, k in enumerate(kinds) if k == 'other' and first < i < last)
    mid_ratio = mid_other / n if n else 0

    # 编号信息不足：没有层级可还原
    if ranked_kinds == 0:
        return InferredOutline(None, False, n >= LLM_MIN_ENTRIES, False, kept)

    rank: dict[str, int] = {}
    if has_part:
        rank['part'] = 0
    for i, k in enumerate(present):
        rank[k] = i + 1
    max_rank = max(len(present), 1)

    def build() -> list[int]:
        levels = [1] * n
        for i in range(n):
            k = kinds[i]
            if k != 'other':
                levels[i] = rank.get(k, 1)
            elif i < first or i > last:
                levels[i] = 1  # 前言 / 版权页 / 后记 / 致谢：与章并列
            else:
                # 夹在编号条目中间的无编号标题（副标题）：当作上一条的下一级
                levels[i] = min(max(levels[i - 1], 0) + 1, max_rank + 1)
        return levels

    if ranked_kinds >= 2:
        confident = mid_ratio <= MAX_MID_OTHER_RATIO
        return InferredOutline(build(), confident, not confident, True, kept)

    # 只有一种编号（典型：几十个「第N章」+ 一大堆无编号小标题，或干净的纯章目录）
    only = 'part' if has_part else present[0]
    if mid_ratio <= MAX_MID_OTHER_RATIO or only == 'part':
        return InferredOutline(None, True, False, False, kept)
    return InferredOutline(build(), False, True, False, kept)


def validate_levels(levels: list[int]) -> bool:
    """至少 2 个章级（1）条目，且存在层级差"""
    return sum(1 for x in levels if x == 1) >= 2 and len(set(levels)) >= 2


def build_outline_tree(toc: list[NavItem], levels: list[int]) -> Optional[list[NavItem]]:
    """把层级回挂到原始目录项：0 级（部 / 篇）作为边界节点留在根上，其余按栈嵌套；章级不足返回 None"""
    if len(toc) != len(levels) or not validate_levels(levels):
        return None
    roots: list[NavItem] = []
    stack: list[tuple[int, NavItem]] = []
    for i, item in enumerate(toc):
        level = levels[i]
        node = NavItem(item.label, item.href, [], False)
        if level <= 0:
            # 篇 / 部下面一个章都没有（紧跟另一篇或到了末尾）：它自己就是一整篇正文，当章处理
            nxt = levels[i + 1] if i + 1 < len(levels) else None
            if nxt is not None and nxt > 0:
                node.boundary = True
            roots.append(node)
            stack.clear()
            continue
        while stack and stack[-1][0] >= level:
            stack.pop()
        if stack:
            stack[-1][1].subitems.append(node)
        else:
            roots.append(node)
        stack.append((level, node))
    return roots if sum(1 for r in roots if not r.boundary) >= 2 else None
