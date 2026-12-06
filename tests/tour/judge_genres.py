"""换模型评判：用另一个模型给 eval_v3_genres.py 产出的章节总结打分，补「生成者自己评自己」的盲区。
评判模型的厂商家族必须与生成模型不同（统一入口 eval_run.py 会强制；这里用 --gen-model 声明生成者以便同样拒绝同族）。
凭据只读进程环境（envctl 注入）：EVAL_JUDGE_MODEL 必填，EVAL_JUDGE_BASE_URL / EVAL_JUDGE_API_KEY 缺省沿用 EVAL_GEN_*，
EVAL_JUDGE_API 选协议（openai-chat | anthropic-messages | openai-responses）。脚本不读任何文件、不打印密钥。
用法：envctl run -- uv run python tests/tour/judge_genres.py --gen-model <生成者> [--dir .tmp/eval-genres2] [--model <评判模型>]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from eval_core.env import MissingEnv, gateway  # noqa: E402
from eval_core.families import FamilyError, ensure_cross_family  # noqa: E402
from eval_v3_genres import SAMPLES  # noqa: E402
from src.cli.chapter_meta import split_chapter_meta  # noqa: E402

RUBRIC = """你是严格的评审。下面是一章原文和一份中文章节总结。逐项打 1-5 分（5 最好），只依据原文判断：
- faithful：只核对总结里**复述原文的内容段落**（开头到「脉络与评析」之前）的事实、数字、人名是否都能在原文找到（编造/张冠李戴要扣到 2 以下）。
  总结末尾的「脉络（含本章在全书中的角色）」「评价与延伸」「启发性问题」是提示词明确允许的评述，可以超出原文，**不计入 faithful、也不列入 fabricated**；
  但内容段落里原文没有的具体论断（把一句话扩写成多个原文没说的机制、凭空加的数字与案例）要列入 fabricated
- coverage：是否抓住了原文的主要论点或情节
- language：是否为通篇中文（专有名词可保留原文）
- clean：是否没有把原文的页眉页码、断行连字符、元数据 JSON 之类噪声带进正文
同时列出 fabricated：总结里原文没有的具体事实（没有就给空数组）。
只输出一个 JSON：{"faithful":n,"coverage":n,"language":n,"clean":n,"fabricated":["..."]}，不要其他文字。"""


def load_provider(model: str | None) -> dict:
    """从进程环境取评判网关（缺变量时 MissingEnv 报出变量名）"""
    gw = gateway("judge", model)
    return {"apiKey": gw.api_key, "baseUrl": gw.base_url, "api": gw.api, "model": gw.model}


def ask(prov: dict, model: str, prompt: str) -> str:
    """按 api 字段选协议：openai-chat / anthropic-messages / openai-responses。思考块会占 token，上限给足（Flash 类模型 1500 不够）。"""
    key = prov["apiKey"]
    base = prov["baseUrl"].rstrip("/")
    if prov.get("api") == "openai-chat":
        url, payload = base + "/chat/completions", {"model": model, "messages": [{"role": "user", "content": prompt}], "temperature": 0}
        headers = {"authorization": "Bearer " + key, "content-type": "application/json"}
        req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=headers)
        with urllib.request.urlopen(req, timeout=300) as r:
            return re.sub(r"<think>[\s\S]*?</think>", "", json.loads(r.read().decode())["choices"][0]["message"].get("content") or "").strip()
    if prov.get("api") == "openai-responses":
        url, payload = base + "/responses", {"model": model, "input": prompt, "max_output_tokens": 8000}
        headers = {"authorization": "Bearer " + key, "content-type": "application/json"}
    else:
        url = base + "/v1/messages"
        payload = {"model": model, "max_tokens": 8000, "messages": [{"role": "user", "content": prompt}]}
        headers = {"x-api-key": key, "authorization": "Bearer " + key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=headers)
    with urllib.request.urlopen(req, timeout=300) as r:
        body = json.loads(r.read().decode())
    if prov.get("api") == "openai-responses":
        return "".join(c.get("text", "") for o in body.get("output", []) for c in (o.get("content") or []) if c.get("type") == "output_text")
    return "".join(b.get("text", "") for b in body.get("content", []) if b.get("type") == "text")


def parse(text: str) -> dict | None:
    m = re.search(r"\{[\s\S]*\}", text)
    try:
        return json.loads(m.group(0)) if m else None
    except json.JSONDecodeError:
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=".tmp/eval-genres2")
    ap.add_argument("--model", default=None, help="评判模型（缺省取 EVAL_JUDGE_MODEL）")
    ap.add_argument("--gen-model", required=True, help="生成这批总结的模型；与评判模型同家族时拒绝运行")
    ap.add_argument("--gen-family", default=None)
    ap.add_argument("--judge-family", default=None)
    args = ap.parse_args()
    try:
        prov = load_provider(args.model)
        args.model = prov["model"]
        ensure_cross_family(args.gen_model, args.model, args.gen_family, args.judge_family)
    except (MissingEnv, FamilyError) as e:
        raise SystemExit(f"[拒绝运行] {e}") from None
    args.provider = "judge"  # 仅用于输出文件名
    src = {label: text for label, _t, text, _title in SAMPLES}
    rows = []
    for f in sorted(Path(args.dir).glob("*.md")):
        label = f.stem.rsplit("-", 1)[0]
        if label not in src:
            continue
        prose, _meta = split_chapter_meta(f.read_text(encoding="utf-8"))
        try:
            score = parse(ask(prov, args.model, f"{RUBRIC}\n\n【原文】\n{src[label]}\n\n【总结】\n{prose}"))
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"× {f.name}: {type(e).__name__}")
            continue
        if not score:
            print(f"× {f.name}: 评判输出不是 JSON")
            continue
        rows.append({"sample": label, "file": f.name, **score})
        print(f"{label:8s} {f.name:22s} faithful={score.get('faithful')} coverage={score.get('coverage')} language={score.get('language')} clean={score.get('clean')} fabricated={len(score.get('fabricated') or [])}")
    summary: dict = {}
    for label in src:
        rs = [r for r in rows if r["sample"] == label]
        if rs:
            summary[label] = {k: round(sum(r[k] for r in rs) / len(rs), 2) for k in ("faithful", "coverage", "language", "clean")}
            summary[label]["fabricated_items"] = sum(len(r.get("fabricated") or []) for r in rs)
            summary[label]["n"] = len(rs)
    out = Path(args.dir) / f"judge-summary-{args.provider}.json"
    out.write_text(json.dumps({"judge": f"{args.provider}/{args.model}", "summary": summary, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
