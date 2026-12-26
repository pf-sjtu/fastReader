"""
章节级断点续跑

每完成一章即把摘要落盘到 {localDir}/.checkpoints/{sanitizedName}.json；
重跑同一本书时，键（章节标题+正文哈希、模型、prompt 版本、书籍类型、输出语言）
一致的章节还需检查实际模板摘要。整本成功后清除。
"""

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Optional

CHECKPOINT_DIR_NAME = ".checkpoints"
# 切章版本：2 = epub-toc 按目录锚点切章（与网页一致）。没有该字段的断点来自旧切章
SPLIT_VERSION_KEY = "splitVersion"
SPLIT_VERSION = 2


class ChapterCheckpoint:
    """线程安全的章节结果缓存（原子写）"""

    def __init__(self, path: Path, model: str, prompt_version: str, book_type: str, language: str,
                 *, restart: bool = False):
        self._original = Path(path)
        # 整本只选一个来源。重新开始时暂存区也从空白起步，首次写成前不碰已有文件。
        stage = self._original.parent / "restart" / self._original.name
        self.path = stage if restart or stage.exists() else self._original
        self._salt = "\0".join([model or "", prompt_version or "", book_type or "", language or ""])
        self._lock = threading.Lock()
        self._data: dict = {}
        if not restart and self.path.exists():
            try:
                loaded = json.loads(self.path.read_text(encoding="utf-8"))
                if self.path == stage and (not isinstance(loaded, dict) or loaded.get(SPLIT_VERSION_KEY) != SPLIT_VERSION):
                    raise ValueError("重跑暂存切章版本不符")
                if isinstance(loaded, dict):
                    self._data = loaded
            except (OSError, ValueError) as exc:
                if self.path == stage:
                    raise ValueError("重跑暂存断点不可用，请检查文件或用 --checkpoint restart 重新生成（会重新计费）") from exc
                # 损坏的中间文件直接丢弃，按全新处理
                self._data = {}
        # 旧版断点没有 splitVersion：它的章节键按旧切章算出，本书须沿用旧切章才能命中（见模块说明）。
        # 已有记录的旧文件保持原样（不补写版本号），直到整本成功清除；空文件当作全新
        self.legacy_split = bool(self.entry_count()) and SPLIT_VERSION_KEY not in self._data
        if not self.legacy_split:
            self._data[SPLIT_VERSION_KEY] = SPLIT_VERSION

    @classmethod
    def for_book(cls, local_dir: str, sanitized_name: str, **kwargs) -> "ChapterCheckpoint":
        return cls(Path(local_dir) / CHECKPOINT_DIR_NAME / f"{sanitized_name}.json", **kwargs)

    def key(self, title: str, content: str) -> str:
        digest = hashlib.sha256(f"{self._salt}\0{title}\0{content}".encode("utf-8"))
        return digest.hexdigest()[:32]

    def get(self, key: str) -> Optional[dict]:
        with self._lock:
            entry = self._data.get(key)
            return dict(entry) if isinstance(entry, dict) else None

    def matching(self, keys: set[str], digest: str, policy: Optional[str], warn) -> dict[str, dict]:
        """全书预查，保证任一命中冲突都在并发发请求前发现。重跑只忽略旧值，不清盘。"""
        if policy == "restart":
            return {}
        matches = {key: entry for key in keys if (entry := self.get(key))}
        legacy = sum(not row.get("promptDigest") for row in matches.values())
        if legacy:
            warn(f"{legacy} 章旧断点没有提示词摘要，沿用已有结果，无法核对原模板")
        changed = sum(bool(row.get("promptDigest")) and row["promptDigest"] != digest
                      for row in matches.values())
        if changed:
            message = f"{changed} 章断点的提示词模板已变化"
            if policy != "reuse":
                raise ValueError(f"{message}，请用 --checkpoint reuse 沿用或 --checkpoint restart 重新生成（会重新计费）")
            warn(f"{message}，按 --checkpoint reuse 沿用")
        return matches

    def put(self, key: str, title: str, summary: str, input_tokens: int, output_tokens: int,
            prompt_digest: Optional[str] = None) -> None:
        with self._lock:
            self._data[key] = {
                "title": title,
                "summary": summary,
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                **({"promptDigest": prompt_digest} if prompt_digest else {}),
            }
            self._flush()

    def update_summary(self, key: str, summary: str) -> None:
        """修复只改正文，保留原模板来源与历史用量，包括旧断点的缺失字段。"""
        with self._lock:
            self._data[key]["summary"] = summary
            self._flush()

    def _flush(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def entry_count(self) -> int:
        return sum(1 for v in self._data.values() if isinstance(v, dict))

    def __len__(self) -> int:
        return self.entry_count()

    def clear(self) -> None:
        with self._lock:
            self._data = {SPLIT_VERSION_KEY: SPLIT_VERSION}
            self.legacy_split = False
            # 已交付才清理。先清原件，避免两次删除之间中断后误用旧章。
            if self.path != self._original:
                self._original.unlink(missing_ok=True)
            self.path.unlink(missing_ok=True)
