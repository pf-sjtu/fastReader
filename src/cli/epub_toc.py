"""
EPUB `epub-toc` 切章（与网页端 src/services/epubProcessor.ts 的 epub-toc 分支同语义）

流程：目录（ebooklib）→ 扁平目录还原 → 目标层级过滤（浅层条目只作区间边界）→ 区间计划
（跨文件聚合、同文件按下一锚点截断）→ 按锚点切片转文本。阈值全部与网页一致：
近空页 20 字跳过、成章 100 字、整页链接的导航页（起始页除外）跳过。

不镜像网页的 LLM 层级判定（见 toc_outline.py）；网页会为之请求 LLM 的书，这里逐本告警。
契约夹具 tests/fixtures/epub-toc/cases.json（网页 tests/services/epubTocParity.test.ts 也读它）。
"""

import re
from dataclasses import dataclass
from typing import Callable, Optional
from urllib.parse import unquote

import ebooklib

from .epub_slice import SectionDoc, is_navigation_like, parse_section_doc, slice_text
from .toc_outline import NavItem, build_outline_tree, infer_outline, is_flat_toc

MIN_PART_CHARS = 20      # 区间内正文不足该字数的页跳过（插图 SVG 页通常只有书名）
MIN_CHAPTER_CHARS = 100  # 章正文须超过该字数（与网页 `> 100` 一致）

LLM_WARNING = "目录层级需 LLM 判定，CLI 按扁平处理，与网页可能不一致"
LLM_WARNING_APPLIED = "目录层级需 LLM 判定，CLI 采用算法推断的层级，与网页可能不一致"


@dataclass
class ChapterInfo:
    title: str
    href: str
    depth: int
    boundary: bool = False


@dataclass
class SpineDoc:
    name: str
    raw: bytes


# ---- href 工具（与 src/services/epub/utils.ts 同语义）----

def normalize_href(href) -> str:
    clean = re.sub(r'^\./', '', str(href or '').split('#', 1)[0])
    return unquote(clean)


def href_matches(spine_href, toc_href) -> bool:
    spine, toc = normalize_href(spine_href), normalize_href(toc_href)
    if not spine or not toc:
        return False
    if spine == toc or spine.endswith(toc) or toc.endswith(spine):
        return True
    file_name = toc.rsplit('/', 1)[-1] or toc
    return bool(file_name) and (spine == file_name or spine.endswith('/' + file_name))


def clean_chapter_title(title: str) -> str:
    cleaned = re.sub(r'&#160;|&nbsp;|&#xA0;', ' ', title or '', flags=re.IGNORECASE)
    cleaned = re.sub(r'&#\d+;|&[a-zA-Z]+;', '', cleaned)
    return re.sub(r'\s+', ' ', cleaned).strip()


# ---- 书 → 目录树 / spine ----

def nav_from_ebooklib(entries) -> list[NavItem]:
    """ebooklib 的 book.toc（Link / Section / (Section, [子项]) 混合）→ NavItem 树"""
    if not isinstance(entries, (list, tuple)):
        entries = [entries]
    out: list[NavItem] = []
    for entry in entries:
        if isinstance(entry, (tuple, list)) and len(entry) == 2 and isinstance(entry[1], (list, tuple)):
            section, children = entry
            out.append(NavItem((getattr(section, 'title', '') or '').strip(),
                               getattr(section, 'href', '') or '', nav_from_ebooklib(children)))
        elif hasattr(entry, 'href'):
            out.append(NavItem((getattr(entry, 'title', '') or '').strip(), entry.href or ''))
    return out


def spine_docs_all(book) -> list[SpineDoc]:
    """按 spine 阅读顺序返回全部 HTML 文档（含导航文档，与网页的 spineItems 一致）"""
    docs: list[SpineDoc] = []
    for entry in book.spine:
        idref = entry[0] if isinstance(entry, (tuple, list)) else entry
        item = book.get_item_with_id(idref)
        if item is None or item.get_type() not in (ebooklib.ITEM_DOCUMENT, ebooklib.ITEM_NAVIGATION):
            continue
        # 读入的文档用原始 content：EpubHtml.get_content() 会重新序列化，可能改写锚点元素
        raw = item.content if isinstance(item.content, (bytes, str)) else item.get_content()
        docs.append(SpineDoc(item.get_name(), raw.encode('utf-8') if isinstance(raw, str) else raw))
    return docs


# ---- 目录 → 章节计划 ----

def restructure_flat_toc(toc: list[NavItem], enabled: bool, warnings: list[str]) -> list[NavItem]:
    """扁平目录 → 带层级的目录树；不是扁平 / 编号信息不足 / 校验不通过时原样返回"""
    if not enabled or not is_flat_toc(toc):
        return toc
    inferred = infer_outline([t.label for t in toc])
    levels = inferred.levels if inferred.levels and (inferred.confident or inferred.apply_without_llm) else None
    tree = build_outline_tree(toc, levels) if levels else None
    if inferred.llm_candidate:
        warnings.append(LLM_WARNING_APPLIED if tree else LLM_WARNING)
    return tree or toc


def collect_infos(toc: list[NavItem], depth: int, max_depth: int, start: int = 0) -> list[ChapterInfo]:
    """目录树先序展开；只在 depth < max_depth - 1 时下探（max_depth=1 即只取一级）"""
    infos: list[ChapterInfo] = []
    index = start
    for item in toc:
        if item.href:
            infos.append(ChapterInfo(clean_chapter_title(item.label) or f'第{index + 1}章',
                                     item.href, depth, item.boundary))
            index += 1
        if item.subitems and max_depth > 0 and depth < max_depth - 1:
            sub = collect_infos(item.subitems, depth + 1, max_depth, index)
            infos.extend(sub)
            index += len(sub)
    return infos


def select_targets(infos: list[ChapterInfo], toc_depth: int) -> tuple[list[ChapterInfo], Callable[[ChapterInfo], bool]]:
    """精确层级：只输出目标层级；更浅的条目与「部 / 篇」留在列表里当区间边界，否则一章最后一节会读到下一章"""
    target = max(0, toc_depth - 1)
    if any(i.depth == target and not i.boundary for i in infos):
        return [i for i in infos if i.depth <= target or i.boundary], lambda i: i.depth == target and not i.boundary
    return infos, lambda i: not i.boundary  # 目标层级没有章节：保留全部（兜底）


def resolve_spine_index(spine: list[SpineDoc], href) -> int:
    if not normalize_href(href) or not spine:
        return -1
    for i, doc in enumerate(spine):
        if href_matches(doc.name, href):
            return i
    return -1


def compute_range_ends(spine: list[SpineDoc], infos: list[ChapterInfo]) -> list[int]:
    """每个目录项的 spine 区间右开边界（下一目录项的 spine 下标）"""
    starts = [resolve_spine_index(spine, i.href) for i in infos]
    ends: list[int] = []
    for i, start in enumerate(starts):
        if start < 0:
            ends.append(-1)
            continue
        end = None
        for j in range(i + 1, len(starts)):
            if starts[j] > start:
                end = starts[j]
                break
            if starts[j] == start:
                end = start + 1  # 同文件不同锚点：仅取当前文件，内容边界由 end_anchor 截断
                break
        if end is None:
            greater = [s for k, s in enumerate(starts) if k != i and s > start]
            end = min(greater) if greater else len(spine)
        ends.append(end)
    return ends


def compute_end_anchors(infos: list[ChapterInfo]) -> list[Optional[str]]:
    """同 spine 文件上下一条目录项的锚点（防止前章吞后章）"""
    out: list[Optional[str]] = []
    for i, info in enumerate(infos):
        clean = normalize_href(info.href)
        start_anchor = info.href.split('#', 1)[1] if '#' in info.href else None
        found = None
        if clean:
            for nxt in infos[i + 1:]:
                if normalize_href(nxt.href) != clean:
                    break
                next_anchor = nxt.href.split('#', 1)[1] if '#' in nxt.href else None
                if next_anchor and next_anchor != start_anchor:
                    found = next_anchor
                    break
        out.append(found)
    return out


# ---- 提取 ----

class TocChapterReader:
    """按区间计划读取各章正文；spine 文档解析结果缓存（一个大文件里常有几十章）"""

    def __init__(self, spine: list[SpineDoc], warnings: list[str]):
        self.spine = spine
        self.warnings = warnings
        self._docs: dict[int, SectionDoc] = {}

    def doc(self, index: int) -> SectionDoc:
        if index not in self._docs:
            self._docs[index] = parse_section_doc(self.spine[index].raw)
        return self._docs[index]

    def _text(self, index: int, anchor: Optional[str], end_anchor: Optional[str], href: str) -> str:
        text, missing = slice_text(self.doc(index), anchor, end_anchor)
        if missing:
            self.warnings.append(f"锚点 #{anchor} 在文件内不存在，按文件开头起算 (href: {href})")
        return text

    def read(self, href: str, end_index: int, end_anchor: Optional[str]) -> str:
        """聚合 [href, end_index) 区间内所有有实质文本的 spine 页（TOC 只指扉页、正文在后续文件的情形）"""
        start = resolve_spine_index(self.spine, href)
        if start < 0:
            return ''
        anchor = href.split('#', 1)[1] if '#' in href else None
        end = start + 1 if end_index < 0 else min(max(end_index, start + 1), len(self.spine))
        parts: list[str] = []
        try:
            for i in range(start, end):
                if i != start and is_navigation_like(self.doc(i)):
                    continue  # 区间里夹带的目录 / 导航页不是正文，起始页除外
                text = self._text(i, anchor if i == start else None, end_anchor if i == start else None, href)
                if len(text) >= MIN_PART_CHARS:
                    parts.append(text)
        except Exception as e:  # 单页解析失败不拖垮整本：回退单文件
            self.warnings.append(f"spine 区间提取失败 (href: {href}): {e}")
            parts = []
        if parts:
            return '\n\n'.join(parts)
        return self._single(start, anchor, end_anchor, href)

    def _single(self, index: int, anchor, end_anchor, href: str) -> str:
        text = self._text(index, anchor, end_anchor, href)
        # 封面 - 内容自动检测：内容过短时，下一个 xxx_0001.xhtml 往往才是正文
        if len(text) < 100 and index + 1 < len(self.spine) and re.search(r'_\d+\.xhtml$', self.spine[index + 1].name, re.I):
            nxt = self._text(index + 1, anchor, end_anchor, href)
            if len(nxt) > len(text):
                text = nxt
        return text


def extract_toc_chapters(
    book, toc_depth: int, restructure: bool, warnings: list[str],
    skip_title: Callable[[str], bool] = lambda _t: False,
) -> list[tuple[str, str]]:
    """返回 [(标题, 正文)]：skip_title 命中的不读；正文不足 100 字的不收。目录为空 / 无法对应正文时返回空列表"""
    spine = spine_docs_all(book)
    toc = restructure_flat_toc(nav_from_ebooklib(book.toc), restructure, warnings)
    infos = collect_infos(toc, 0, toc_depth)
    if not infos or not spine:
        return []
    infos, emit = select_targets(infos, toc_depth)
    ends = compute_range_ends(spine, infos)
    end_anchors = compute_end_anchors(infos)

    reader = TocChapterReader(spine, warnings)
    result: list[tuple[str, str]] = []
    for info, end, end_anchor in zip(infos, ends, end_anchors):
        if not emit(info) or skip_title(info.title):
            continue
        content = reader.read(info.href, end, end_anchor)
        if len(content.strip()) > MIN_CHAPTER_CHARS:
            result.append((info.title, content))
    return result
