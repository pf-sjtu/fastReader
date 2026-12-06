"""样本准备：按 manifest.json 下载 / 生成评测样本到 `.tmp/eval-corpus/`，校验和不符即排除。

用法：
  uv run python tests/tour/eval_corpus/prepare.py            # 全部
  uv run python tests/tour/eval_corpus/prepare.py --only zh-novel-hongloumeng
  uv run python tests/tour/eval_corpus/prepare.py --print-hashes   # 只打印实测校验和（更新清单时用）

产物：`<id>.txt`（规范化后的正文）、`status.json`（每项 ok / excluded 与原因）。正文不入库：`.tmp/` 已在 .gitignore。
类型：url（下载，校验和是原始字节的 SHA-256）、inline（项目自写文本，校验和是正文的）、
pdf（由另一项的片段生成 PDF，再用仓库内 pdf.js 抽取；校验和是**片段**的，抽取结果只做合理性检查）。
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE.parents[2]))

from corpus import DEFAULT_CORPUS_DIR, REPO, load_manifest, normalize, sha256_bytes, sha256_text, slice_text, strip_gutenberg  # noqa: E402


class Excluded(Exception):
    """该项被排除：message 即原因"""


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "eval-corpus-prepare"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def _check(label: str, got: str, want: str | None, pin: bool) -> None:
    if pin:
        return
    if not want:
        raise Excluded(f"{label} 清单里没有 sha256（先用 --print-hashes 实测并填入）")
    if got != want:
        raise Excluded(f"{label} 校验和不符：清单 {want[:12]}… 实测 {got[:12]}…")


def prepare_url(item: dict, out: Path, pin: bool) -> tuple[str, str]:
    raw_path = out / f"{item['id']}.raw"
    data = raw_path.read_bytes() if raw_path.exists() else fetch(item["source"]["url"])
    digest = sha256_bytes(data)
    _check("下载内容", digest, item.get("sha256"), pin)
    raw_path.write_bytes(data)  # 校验通过才缓存，校验失败的不留
    text = data.decode("utf-8", errors="replace")
    if item.get("strip") == "gutenberg":
        text = strip_gutenberg(text)
    return normalize(text), digest


def prepare_inline(item: dict, out: Path, pin: bool) -> tuple[str, str]:
    from eval_v3_genres import SAMPLES  # noqa: PLC0415 - 自写合成章节：快速档来源（tasks 1.4）

    label = item["source"]["label"]
    hit = next((s for s in SAMPLES if s[0] == label), None)
    if hit is None:
        raise Excluded(f"eval_v3_genres.SAMPLES 里没有 {label}")
    text = normalize(hit[2])
    digest = sha256_text(text)
    _check("自写文本", digest, item.get("sha256"), pin)
    return text, digest


def prepare_pdf(item: dict, out: Path, parent_text: str, pin: bool) -> tuple[str, str]:
    piece = normalize(slice_text(parent_text, item["source"]))
    digest = sha256_text(piece)
    _check("PDF 源片段", digest, item.get("sha256"), pin)
    if not shutil.which("uv") or not shutil.which("node"):
        raise Excluded("缺 uv 或 node，无法生成 / 抽取 PDF")
    src, pdf, txt = out / f"{item['id']}.src.txt", out / f"{item['id']}.pdf", out / f"{item['id']}.extracted.txt"
    src.write_text(piece, encoding="utf-8")
    gen = subprocess.run(["uv", "run", "--no-project", "--with", "fpdf2", "python", str(HERE / "make_pdf.py"), str(src), str(pdf)], capture_output=True, text=True, encoding="utf-8")
    if gen.returncode != 0:
        raise Excluded("生成 PDF 失败：" + (gen.stderr or gen.stdout)[-300:])
    ext = subprocess.run(["node", str(HERE / "extract_pdf.mjs"), str(pdf), str(txt)], cwd=REPO, capture_output=True, text=True, encoding="utf-8")
    if ext.returncode != 0:
        raise Excluded("pdf.js 抽取失败：" + (ext.stderr or ext.stdout)[-300:])
    extracted = txt.read_text(encoding="utf-8")
    # 合理性检查：抽取结果至少保留源片段汉字的九成（字体缺字 / 编码错会远低于此）
    cjk = lambda s: sum("一" <= c <= "鿿" for c in s)  # noqa: E731
    if cjk(piece) and cjk(extracted) < 0.9 * cjk(piece):
        raise Excluded(f"抽取只保留了 {cjk(extracted)}/{cjk(piece)} 个汉字（字体缺字？）")
    return normalize(extracted), digest


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_CORPUS_DIR))
    ap.add_argument("--only", default="")
    ap.add_argument("--print-hashes", action="store_true")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    mf = load_manifest()
    status_path = out / "status.json"
    status = json.loads(status_path.read_text(encoding="utf-8")) if status_path.exists() else {}
    texts: dict[str, str] = {}
    failed = 0
    for item in mf["items"]:
        iid = item["id"]
        if args.only and iid != args.only and item["source"].get("from") != args.only:
            continue
        try:
            kind = item["source"]["type"]
            if kind == "url":
                text, digest = prepare_url(item, out, args.print_hashes)
            elif kind == "inline":
                text, digest = prepare_inline(item, out, args.print_hashes)
            elif kind == "pdf":
                parent = texts.get(item["source"]["from"])
                if parent is None:
                    pf = out / f"{item['source']['from']}.txt"
                    if not pf.exists():
                        raise Excluded(f"父样本 {item['source']['from']} 未就绪")
                    parent = pf.read_text(encoding="utf-8")
                text, digest = prepare_pdf(item, out, parent, args.print_hashes)
            else:
                raise Excluded(f"未知来源类型 {kind}")
            if len(text) < int(item.get("min_chars", 0)):
                raise Excluded(f"正文只有 {len(text)} 字，少于要求的 {item['min_chars']}")
            texts[iid] = text
            if args.print_hashes:
                print(f"{iid}\t{digest}\t{len(text)} 字")
                continue
            (out / f"{iid}.txt").write_text(text, encoding="utf-8")
            status[iid] = {"status": "ok", "sha256": digest, "chars": len(text)}
            print(f"ok       {iid}  {len(text)} 字")
        except Excluded as e:
            failed += 1
            status[iid] = {"status": "excluded", "reason": str(e)}
            print(f"excluded {iid}  {e}")
        except Exception as e:  # noqa: BLE001 - 网络等故障同样排除该项，不让整批作废
            failed += 1
            status[iid] = {"status": "excluded", "reason": f"{type(e).__name__}: {str(e)[:200]}"}
            print(f"excluded {iid}  {type(e).__name__}: {str(e)[:200]}")
    if not args.print_hashes:
        status_path.write_text(json.dumps(status, ensure_ascii=False, indent=2), encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
