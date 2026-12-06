"""由公版文本生成带页眉与页码的中文 PDF（模拟真实 PDF 抽取时的页眉页脚噪声）。

用法（临时依赖，不进项目依赖）：
  uv run --no-project --with fpdf2 python tests/tour/eval_corpus/make_pdf.py <输入.txt> <输出.pdf> [--font <ttf>]
字体：--font，其次环境变量 EVAL_CJK_FONT，再次 Windows 的 simhei.ttf。fpdf2 读不了 .ttc，请给 .ttf / .otf。
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

DEFAULT_FONT = r"C:\Windows\Fonts\simhei.ttf"
HEADER = "紅樓夢（公版文本）  評測樣本  Vol.1"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--font", default=os.environ.get("EVAL_CJK_FONT") or DEFAULT_FONT)
    args = ap.parse_args()
    if not Path(args.font).exists():
        print(f"找不到 CJK 字体 {args.font}（用 --font 或 EVAL_CJK_FONT 指定 .ttf）", file=sys.stderr)
        return 2
    from fpdf import FPDF  # noqa: PLC0415 - 只在临时环境里有
    from fpdf.enums import WrapMode  # noqa: PLC0415

    class Doc(FPDF):
        def header(self):
            self.set_font("cjk", size=9)
            self.cell(0, 8, HEADER, align="C")
            self.ln(10)

        def footer(self):
            self.set_y(-15)
            self.set_font("cjk", size=9)
            self.cell(0, 10, f"- {self.page_no()} -", align="C")

    pdf = Doc()
    pdf.add_font("cjk", fname=args.font)
    pdf.set_auto_page_break(True, margin=18)
    pdf.add_page()
    pdf.set_font("cjk", size=11)
    for para in re.split(r"\n\s*\n", Path(args.src).read_text(encoding="utf-8")):
        para = " ".join(para.split())
        if para:
            pdf.multi_cell(0, 6, para, wrapmode=WrapMode.CHAR)
            pdf.ln(2)
    pdf.output(args.out)
    print(f"{pdf.page_no()} 页 -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
