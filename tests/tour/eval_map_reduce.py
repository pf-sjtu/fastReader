"""公版长小说的离线分段与书级分组演练。先准备 eval_corpus，再运行
uv run --no-project python tests/tour/eval_map_reduce.py
仅走前端管线和确定性占位输出，不能用作模型效果或费用结论。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from eval_corpus.corpus import (
    DEFAULT_CORPUS_DIR, REPO, load_manifest, load_tier, normalize, sha256_bytes, strip_gutenberg,
)


def novel_units():
    manifest = load_manifest()
    item = next(x for x in manifest["items"] if x["id"] == "zh-novel-hongloumeng")
    selection = next(x for x in manifest["tiers"]["full"] if x["item"] == item["id"])
    raw = (DEFAULT_CORPUS_DIR / f"{item['id']}.raw").read_bytes()
    if sha256_bytes(raw) != item["sha256"]:
        raise ValueError("公版原始文件校验和不符")
    source = normalize(strip_gutenberg(raw.decode("utf-8", errors="replace")))
    if source != (DEFAULT_CORPUS_DIR / f"{item['id']}.txt").read_text(encoding="utf-8"):
        raise ValueError("规范化文本与公版原始文件不匹配")
    units, warnings = load_tier("novel", manifest={"items": [item], "tiers": {"novel": [selection]}})
    if warnings or len(units) != selection["pick"]:
        raise ValueError("长小说单元未就绪，请先运行 eval_corpus/prepare.py")
    return [{"title": u.title, "text": u.text} for u in units]


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    pnpm = shutil.which("pnpm")
    if not pnpm:
        raise RuntimeError("找不到 pnpm")
    with tempfile.TemporaryDirectory() as folder:
        jobs, report = Path(folder) / "jobs.json", Path(folder) / "report.json"
        jobs.write_text(json.dumps(novel_units(), ensure_ascii=False), encoding="utf-8")
        result = subprocess.run(
            [pnpm, "exec", "vitest", "run", "tests/tour/evalMapReduce.test.ts"], cwd=REPO,
            env={**os.environ, "EVAL_MAP_IN": str(jobs), "EVAL_MAP_OUT": str(report)},
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180,
        )
        if result.returncode or not report.exists():
            # Vitest 失败信息可能带有样本文字，仅转述位置。
            for location in re.findall(r"evalMapReduce\.test\.ts:\d+:\d+", result.stdout + result.stderr):
                print(location, file=sys.stderr)
            raise RuntimeError("离线 map-reduce 演练失败")
        print(report.read_text(encoding="utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
