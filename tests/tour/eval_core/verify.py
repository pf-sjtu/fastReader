"""总结溯源核验的桥接：Python 侧不镜像核验规则，而是起 Node 子进程调用前端实现。

做法：写一份 JSON 输入，用 vitest 跑 `tests/tour/evalVerify.test.ts`（它直接 import
`src/services/traceback/verify.ts`，与网页同口径），再读它写出的 JSON。vitest 在没有输入环境变量时整个用例跳过。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
TEST_FILE = "tests/tour/evalVerify.test.ts"


class NoVerifier:
    """关闭核验：所有「未找到」计数记为未测（None）"""

    def verify(self, batch: list[dict]) -> dict[str, list[dict] | None]:
        return {b["id"]: None for b in batch}


class NodeVerifier:
    """batch 项为 {id, source, reply}；返回 {id: [{kind,text,found}...]}（只含 found=False 的项）"""

    def __init__(self, timeout: int = 300):
        self.timeout = timeout

    def verify(self, batch: list[dict]) -> dict[str, list[dict] | None]:
        if not batch:
            return {}
        pnpm = shutil.which("pnpm")
        if not pnpm:
            raise RuntimeError("找不到 pnpm：核验桥接需要在宿主机（有 Node 与 pnpm）上运行，或用 --verify off 关闭")
        with tempfile.TemporaryDirectory() as td:
            fin, fout = Path(td) / "in.json", Path(td) / "out.json"
            fin.write_text(json.dumps(batch, ensure_ascii=False), encoding="utf-8")
            env = {**os.environ, "EVAL_VERIFY_IN": str(fin), "EVAL_VERIFY_OUT": str(fout)}
            proc = subprocess.run([pnpm, "exec", "vitest", "run", TEST_FILE], cwd=REPO, env=env, capture_output=True, text=True, encoding="utf-8", timeout=self.timeout)
            if proc.returncode != 0 or not fout.exists():
                raise RuntimeError("核验桥接失败:\n" + (proc.stdout + proc.stderr)[-1500:])
            return json.loads(fout.read_text(encoding="utf-8"))
