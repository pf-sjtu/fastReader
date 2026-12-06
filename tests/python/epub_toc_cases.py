"""
共用切章夹具（tests/fixtures/epub-toc/cases.json）的 EPUB 组装器：标准库 zipfile 现场生成，不入库二进制。
布局必须与网页侧 tests/services/epubTocFixtureBuilder.ts 一致。
"""

import json
import re
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
NS = "http://www.w3.org/1999/xhtml"


def load_cases(name: str = "epub-toc") -> dict:
    return json.loads((FIXTURES / name / "cases.json").read_text(encoding="utf-8"))


def _page(body: str) -> str:
    return (f'<?xml version="1.0" encoding="utf-8"?><html xmlns="{NS}"><head><title>t</title></head>'
            f'<body>{body}</body></html>')


def _nav_points(nodes: list, counter: list) -> str:
    out = []
    for node in nodes:
        counter[0] += 1
        n = counter[0]
        inner = _nav_points(node.get("children") or [], counter)
        out.append(f'<navPoint id="n{n}" playOrder="{n}"><navLabel><text>{escape(node["label"])}</text></navLabel>'
                   f'<content src="{node["href"]}"/>{inner}</navPoint>')
    return "".join(out)


def build_fixture_epub(path, case: dict) -> str:
    spine = case["spine"]
    manifest = "".join(f'<item id="t{i}" href="{s["file"]}" media-type="application/xhtml+xml"/>' for i, s in enumerate(spine))
    itemrefs = "".join(f'<itemref idref="t{i}"/>' for i in range(len(spine)))
    opf = (f'<?xml version="1.0" encoding="utf-8"?>\n'
           f'<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">\n'
           f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{case["name"]}</dc:title>'
           f'<dc:creator>某人</dc:creator><dc:language>zh</dc:language><dc:identifier id="uid">{case["name"]}</dc:identifier></metadata>\n'
           f'<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>{manifest}</manifest>\n'
           f'<spine toc="ncx">{itemrefs}</spine>\n</package>')
    ncx = ('<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
           f'<head/><docTitle><text>t</text></docTitle><navMap>{_nav_points(case["toc"], [0])}</navMap></ncx>')
    container = ('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                 '<rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", container, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("toc.ncx", ncx, compress_type=zipfile.ZIP_DEFLATED)
        for s in spine:
            z.writestr(s["file"], _page(s["body"]), compress_type=zipfile.ZIP_DEFLATED)
    return str(path)


def digest(content: str) -> dict:
    flat = re.sub(r"\s+", "", content)
    return {"head": flat[:20], "tail": flat[-20:], "chars": len(flat)}


def chars_close(actual: int, expected: int) -> bool:
    return abs(actual - expected) <= max(1, expected * 0.02)
