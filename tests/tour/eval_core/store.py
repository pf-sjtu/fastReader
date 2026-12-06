"""运行产物存取：`.tmp/eval/<运行标识>/` 下按相对路径存文本 / JSON。

续跑靠它：同一运行标识下已有的产物直接读取，不再调用模型。基线运行的产物以只读方式查找（`readonly_roots`）。
"""
from __future__ import annotations

import json
from pathlib import Path


class Store:
    def __init__(self, root: Path, readonly_roots: list[Path] | None = None):
        self.root = Path(root)
        self.readonly_roots = [Path(p) for p in (readonly_roots or [])]
        self.root.mkdir(parents=True, exist_ok=True)

    def path(self, rel: str) -> Path:
        return self.root / rel

    def find(self, rel: str) -> Path | None:
        for base in (self.root, *self.readonly_roots):
            p = base / rel
            if p.exists():
                return p
        return None

    def get_text(self, rel: str) -> str | None:
        p = self.find(rel)
        return p.read_text(encoding="utf-8") if p else None

    def put_text(self, rel: str, text: str) -> None:
        p = self.path(rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")

    def get_json(self, rel: str, own_only: bool = False):
        """own_only：只读本次运行自己的产物（评判结果依赖评判模型，不能借用基线运行的）"""
        p = (self.root / rel) if own_only else self.find(rel)
        return json.loads(p.read_text(encoding="utf-8")) if p and p.exists() else None

    def put_json(self, rel: str, obj) -> None:
        self.put_text(rel, json.dumps(obj, ensure_ascii=False, indent=2))
