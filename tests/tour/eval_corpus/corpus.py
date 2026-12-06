"""样本集：清单读取、文本规范化、切分与确定性抽样（纯函数，prepare.py 与评测运行共用）。

样本正文不入库：`prepare.py` 把它们下载 / 生成到 `.tmp/eval-corpus/`，这里只读那里的文件。
"""
from __future__ import annotations

import hashlib
import json
import random
import re
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
MANIFEST = HERE / "manifest.json"
DEFAULT_CORPUS_DIR = REPO / ".tmp" / "eval-corpus"


def load_manifest(path: Path = MANIFEST) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_text(t: str) -> str:
    return sha256_bytes(t.encode("utf-8"))


def normalize(text: str) -> str:
    """统一换行、去行尾空白与 BOM；不动正文字符"""
    t = text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    return "\n".join(line.rstrip() for line in t.split("\n")).strip() + "\n"


def strip_gutenberg(text: str) -> str:
    """去掉 Project Gutenberg 的头尾许可说明，只留作品本身"""
    m = re.search(r"^\*\*\* ?START OF[^\n]*\*\*\*[^\n]*\n", text, re.M)
    e = re.search(r"^\*\*\* ?END OF[^\n]*", text, re.M)
    if m:
        text = text[m.end() :]
        e = re.search(r"^\*\*\* ?END OF[^\n]*", text, re.M)
    return text[: e.start()] if e else text


def slice_text(text: str, spec: dict) -> str:
    """derive 型样本的截取：从正则首个匹配处起取 chars 个字符"""
    m = re.search(spec["from_regex"], text, re.M)
    if not m:
        raise ValueError(f"找不到起点 {spec['from_regex']!r}")
    return text[m.start() : m.start() + int(spec["chars"])]


@dataclass
class Unit:
    id: str
    item: str
    title: str
    text: str
    book_type: str
    language: str
    category: str


def split_parts(text: str, spec: dict, title: str = "") -> list[tuple[str, str]]:
    """按 split 规格切成 (标题, 正文) 列表；太短（目录、扉页）与太长的片段直接丢弃"""
    mode = spec.get("mode", "whole")
    lo, hi = int(spec.get("min_chars", 0)), int(spec.get("max_chars", 10**9))
    if mode == "whole":
        parts = [(title, text.strip())]
    elif mode == "regex":
        ms = list(re.finditer(spec["pattern"], text, re.M))
        parts = []
        for i, m in enumerate(ms):
            end = ms[i + 1].start() if i + 1 < len(ms) else len(text)
            nl = text.find("\n", m.start())
            heading = text[m.start() : end if nl == -1 else nl].strip()
            parts.append((heading[:40], text[m.start() : end].strip()))
    elif mode == "window":
        target = int(spec["window_chars"])
        paras = [p for p in re.split(r"\n\s*\n", text) if p.strip()]
        parts, buf, k = [], "", 0
        for p in paras:
            buf += p.strip() + "\n\n"
            if len(buf) >= target:
                k += 1
                parts.append((f"{title} #{k}", buf.strip()))
                buf = ""
    else:
        raise ValueError(f"未知切分模式 {mode}")
    return [(t, x) for t, x in parts if lo <= len(x) <= hi]


def pick(parts: list, n: int, seed: int) -> list:
    """确定性抽样：同种子同结果，保持原顺序；n 不够就全取"""
    if n >= len(parts):
        return list(parts)
    idx = sorted(random.Random(seed).sample(range(len(parts)), n))
    return [parts[i] for i in idx]


def load_status(corpus_dir: Path) -> dict:
    p = corpus_dir / "status.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def load_tier(tier: str, corpus_dir: Path = DEFAULT_CORPUS_DIR, manifest: dict | None = None) -> tuple[list[Unit], list[str]]:
    """返回 (样本单元, 警告)。清单里被 prepare.py 排除（校验和不符 / 生成失败）的项不会出现，警告里说明原因"""
    mf = manifest or load_manifest()
    items = {i["id"]: i for i in mf["items"]}
    status = load_status(corpus_dir)
    units: list[Unit] = []
    warns: list[str] = []
    for sel in mf["tiers"][tier]:
        item = items[sel["item"]]
        st = status.get(item["id"], {})
        if st.get("status") != "ok":
            warns.append(f"{item['id']}: 未就绪（{st.get('reason', '未运行 prepare.py')}），已排除")
            continue
        f = corpus_dir / f"{item['id']}.txt"
        text = f.read_text(encoding="utf-8")
        parts = split_parts(text, item.get("split", {"mode": "whole"}), item.get("title", item["id"]))
        for title, body in pick(parts, int(sel.get("pick", len(parts))), int(sel.get("seed", 20261206))):
            uid = f"{item['id']}--{sha256_text(title + body)[:8]}"
            units.append(Unit(uid, item["id"], title, body, item["book_type"], item["language"], item["category"]))
    return units, warns
