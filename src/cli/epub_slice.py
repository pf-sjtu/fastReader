"""
EPUB 单个 spine 文档的锚点切片（与网页端 src/services/epub/sectionSlice.ts 同语义）

目录项 href 形如 `text00000.html#filepos0000046465`：一个 spine 文件里常塞了多章，
靠锚点把「本章起点 → 下一目录项起点」之间的内容切出来。

- 锚点是空元素 `<span id="x"/>` 时标题在它的后继兄弟里，下一章的锚点也可能嵌在别的容器里，
  所以按**文档顺序**遍历 [起点, 终点)，与嵌套层级无关（网页用 DOM Range，这里用 lxml 手工遍历）；
- 锚点精确匹配 id / name，不做子串模糊：`ch1` 不能命中 `ch10`；
- 先按 XHTML 解析，失败退到宽松 HTML 解析，不返回「解析失败」。
"""

import re
from typing import Optional
from urllib.parse import unquote

from lxml import etree, html as lxml_html

# 与 sectionSlice.ts 的 BLOCK_TAGS / SKIP_TAGS / VOID_TAGS 逐字一致
BLOCK_TAGS = frozenset({
    'address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details', 'div', 'dl', 'dt',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td',
    'tfoot', 'th', 'thead', 'tr', 'ul',
})
SKIP_TAGS = frozenset({'script', 'style', 'head', 'title', 'noscript'})
VOID_TAGS = frozenset({
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
})

_SELF_CLOSING = re.compile(r'<([A-Za-z][\w:-]*)(\s[^<>]*?)?\s*/>')
_XML_DECL = re.compile(r'^\s*<\?xml[^>]*\?>')
# 下一行字符类里除 \s 外还有 U+00A0（NBSP）与 U+FEFF（BOM），对齐 JS 的 \s

_WS = re.compile(r'[\s ﻿]+')


def expand_self_closing_tags(text: str) -> str:
    """`<span id="x"/>` → `<span id="x"></span>`：HTML 解析器会把它当开标签，吞掉后面所有内容"""
    def repl(m: re.Match) -> str:
        tag, attrs = m.group(1), m.group(2) or ''
        return m.group(0) if tag.lower() in VOID_TAGS else f'<{tag}{attrs}></{tag}>'
    return _SELF_CLOSING.sub(repl, text)


def _dedupe_root_xmlns(raw: bytes) -> bytes:
    """根元素偶发重复 xmlns，XML 解析会整体失败"""
    def fix(m: re.Match) -> bytes:
        seen = False
        def drop(a: re.Match) -> bytes:
            nonlocal seen
            if seen:
                return b''
            seen = True
            return a.group(0)
        return re.sub(rb'\sxmlns=("[^"]*"|\'[^\']*\')', drop, m.group(0))
    return re.sub(rb'<html\b[^>]*>', fix, raw, count=1, flags=re.IGNORECASE)


def localname(el) -> str:
    tag = el.tag
    return tag.rsplit('}', 1)[-1].lower() if isinstance(tag, str) else ''


class SectionDoc:
    """已解析的 spine 文档：正文根、锚点索引、文档顺序号（按需建立）"""

    def __init__(self, root):
        self.root = root
        self.body = next((el for el in root.iter() if localname(el) == 'body'), root)
        self.index: dict[str, object] = {}
        for el in root.iter():
            if not isinstance(el.tag, str):
                continue
            for attr in ('id', 'name'):
                value = el.get(attr)
                if value and value not in self.index:
                    self.index[value] = el
        self._order: Optional[dict] = None

    def order(self) -> dict:
        if self._order is None:
            self._order = {el: i for i, el in enumerate(self.root.iter()) if isinstance(el.tag, str)}
        return self._order

    def find_anchor(self, anchor: Optional[str]):
        """精确查锚点（id 优先，其次旧式 `<a name>`；兼容 URL 编码）"""
        if not anchor:
            return None
        hit = self.index.get(anchor)
        if hit is not None:
            return hit
        decoded = unquote(anchor)
        return self.index.get(decoded) if decoded != anchor else None


def parse_section_doc(raw) -> SectionDoc:
    """解析一个 spine 文档；先 XHTML，失败再宽松 HTML"""
    if isinstance(raw, str):
        raw = raw.encode('utf-8')
    root = None
    try:
        parser = etree.XMLParser(recover=False, resolve_entities=False, huge_tree=True)
        root = etree.fromstring(_dedupe_root_xmlns(raw), parser)
    except etree.XMLSyntaxError:
        root = None
    if root is None:
        text = _XML_DECL.sub('', raw.decode('utf-8-sig', errors='replace'))
        try:
            root = lxml_html.document_fromstring(expand_self_closing_tags(text))
        except (etree.ParserError, ValueError):
            root = etree.Element('html')
            etree.SubElement(root, 'body')
    for el in list(root.iter()):
        if isinstance(el.tag, str) and localname(el) in ('script', 'style'):
            _remove_keep_tail(el)
    return SectionDoc(root)


def _remove_keep_tail(el) -> None:
    parent = el.getparent()
    if parent is None:
        return
    if el.tail:
        prev = el.getprevious()
        if prev is not None:
            prev.tail = (prev.tail or '') + el.tail
        else:
            parent.text = (parent.text or '') + el.tail
    parent.remove(el)


def _is_inside(node, ancestor) -> bool:
    return any(a is ancestor for a in node.iterancestors())


def slice_text(doc: SectionDoc, anchor: Optional[str] = None, end_anchor: Optional[str] = None) -> tuple[str, bool]:
    """切出 [anchor, end_anchor) 并转纯文本；返回 (文本, 起点锚点是否缺失)。

    - anchor 缺省 / 找不到：从 body 开头起（找不到时第二项为 True，供调用方告警）
    - end_anchor 缺省 / 找不到 / 位于起点之前或之内：切到 body 末尾
    """
    start = doc.find_anchor(anchor)
    missing = bool(anchor) and start is None
    end = doc.find_anchor(end_anchor)
    if end is not None and start is not None:
        order = doc.order()
        if order[end] <= order[start] or _is_inside(end, start):
            end = None
    elif end is not None and not (end is doc.body or _is_inside(end, doc.body)):
        end = None

    out: list[str] = []
    state = {'emitting': start is None, 'done': False}

    def text_node(text: Optional[str], in_pre: bool) -> None:
        if text and state['emitting']:
            out.append(text if in_pre else _WS.sub(' ', text))

    def walk(el, in_pre: bool) -> None:
        if state['done']:
            return
        if el is end:
            state['done'] = True
            return
        if el is start:
            state['emitting'] = True
        tag = localname(el)
        if tag in SKIP_TAGS:
            return
        if tag == 'br':
            if state['emitting']:
                out.append('\n')
            return
        block = tag in BLOCK_TAGS
        pre = in_pre or tag == 'pre'
        if block and state['emitting']:
            out.append('\n')
        text_node(el.text, pre)
        for child in el:
            if isinstance(child.tag, str):
                walk(child, pre)
                if state['done']:
                    return
            text_node(child.tail, pre)
        if block and state['emitting']:
            out.append('\n')

    walk(doc.body, False)
    return _normalize_lines(''.join(out)), missing


def _normalize_lines(text: str) -> str:
    lines = (re.sub(r'[ \t]+', ' ', line).strip() for line in text.split('\n'))
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(lines)).strip()


def _text_content(el) -> str:
    parts: list[str] = []

    def walk(node) -> None:
        if localname(node) in ('script', 'style'):
            return
        if node.text:
            parts.append(node.text)
        for child in node:
            if isinstance(child.tag, str):
                walk(child)
            if child.tail:
                parts.append(child.tail)

    walk(el)
    return ''.join(parts)


def is_navigation_like(doc: SectionDoc) -> bool:
    """整页链接文字占比（目录页 / 导航页的特征）"""
    total = len(re.sub(r'\s+', '', _text_content(doc.body)))
    if total == 0:
        return False
    link_chars = links = 0
    for el in doc.body.iter():
        if isinstance(el.tag, str) and localname(el) == 'a' and el.get('href') is not None:
            links += 1
            link_chars += len(re.sub(r'\s+', '', _text_content(el)))
    return links >= 5 and link_chars / total > 0.6
