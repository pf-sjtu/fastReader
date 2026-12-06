"""人读报告与基线。只写指标、模型名、样本清单引用；不含样本正文，不含生成正文。"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="minutes")  # 带时区偏移


def _fmt(v) -> str:
    return "未测" if v is None else str(v)


def headline(res: dict) -> str:
    gate = res["gate"]["verdict"]
    notes = []
    if not res["complete"]:
        notes.append("预算耗尽，不完整")
    unmeasured = [c["name"] for c in res["gate"]["checks"] if c["status"] == "未测"]
    if unmeasured:
        notes.append("未测：" + "、".join(unmeasured))
    return gate + (f"（{'；'.join(notes)}）" if notes else "")


def render_markdown(res: dict, usage: dict, mock: bool) -> str:
    a, j = res["agg"], res["judge"]
    L = [f"# 提炼评测 {res['label']}", ""]
    if mock:
        L += ["> 本报告来自 mock 模型（验证管线用），数字没有任何质量含义。", ""]
    L += [
        f"- 运行：`{res['run_id']}`（{now_iso()}）；样本档 `{res['tier']}`；清单指纹 `{res['manifest_sha']}`",
        f"- 对比：候选 `{res['candidate']}` vs 基线 `{res['baseline']}`" + (f"（读取基线运行 `{res['baseline_run']}` 的已存产物）" if res.get("baseline_run") else "（同一次运行内生成）"),
        f"- 生成模型 `{res['gen_model']}`（{res['gen_family']}）；评判模型 `{res['judge_model']}`（{res['judge_family']}）",
        f"- 完成配对 {res['pairs_done']}/{res['pairs_total']}" + ("" if res["complete"] else "，**预算耗尽，不完整**"),
        f"- 用量：{usage['tokens']} token（入 {usage['tokens_in']} / 出 {usage['tokens_out']}）" + (f"，约 ${usage['usd']:.2f}" if usage.get("usd") is not None else "，价格未知故不估金额"),
        "", f"## 结论：{headline(res)}", "",
    ]
    if res["thresholds_overrides"]:
        L += [f"门槛与默认值不同（须在此说明理由）：`{json.dumps(res['thresholds_overrides'], ensure_ascii=False)}`", ""]
    if res.get("regression"):
        r = res["regression"]
        L += [f"**回退条件触发**：{'、'.join(r['triggered'])}；对比基线运行 `{r['baseline_run']}`；建议回退到 `{r['suggest_rollback_to']}`。", ""]
    L += ["| 条件 | 判定 | 说明 |", "|---|---|---|"]
    L += [f"| {c['name']} | {c['status']} | {c['detail']} |" for c in res["gate"]["checks"]]
    L += ["", "## 确定性指标（零成本）", "", "| 指标 | 候选 | 基线 |", "|---|---|---|"]
    for k, name in (("violation_rate", "格式违规率（至少 1 项违规的输出占比）"), ("violations_mean", "平均违规项数"), ("meta_ok_rate", "旁路可解析率"), ("prose_mean", "正文长度均值（剔除富内容块）"), ("not_found_mean", "每章未找到项均值")):
        L.append(f"| {name} | {_fmt(a['cand'][k])} | {_fmt(a['base'][k])} |")
    L += ["", "## 盲评（两种顺序各一次，两次一致才计胜负）", "",
          f"- 质量结论（只基于长度比 {j['range'][0]}–{j['range'][1]} 的配对）：**{j['status']}**",
          f"- 控制长度：{j['controlled']['n']} 对，候选胜 {j['controlled']['cand']} / 基线胜 {j['controlled']['base']} / 平 {j['controlled']['tie']}，两次一致率 {_fmt(j['controlled']['consistency'])}",
          f"- 原始结果（**未控制长度**）：{j['all']['n']} 对，候选胜 {j['all']['cand']} / 基线胜 {j['all']['base']} / 平 {j['all']['tie']}，两次一致率 {_fmt(j['all']['consistency'])}",
          "", "## 逐样本", "", "| 样本 | 长度比 | 评判 | 一致 | 候选违规/未找到 | 基线违规/未找到 |", "|---|---|---|---|---|---|"]
    for u in res["units"]:
        c, b = u["cand"], u["base"]
        L.append(f"| {u['title']} | {_fmt(u['ratio'])} | {u['judge']['winner']} | {'是' if u['judge']['consistent'] else '否'} | {c['violations']}/{_fmt(c['not_found'])} | {b['violations']}/{_fmt(b['not_found'])} |")
    missing = [u for u in res["units"] if u["cand"]["not_found_items"]]
    if missing:
        L += ["", "## 未在原文中找到的项（候选，每章至多列 20 项）", ""]
        L += [f"- {u['title']}：{'；'.join(u['cand']['not_found_items'])}" for u in missing]
    return "\n".join(L) + "\n"


def write_outputs(res: dict, usage: dict, mock: bool, run_dir: Path, docs_dir: Path | None, save_baseline: bool) -> list[Path]:
    """result.json 与 report.md 总是写在运行目录；docs_dir 非空时再复制到 docs/eval/（真实运行才传）。返回写出的路径"""
    written = []
    (run_dir / "result.json").write_text(json.dumps({**res, "usage": usage, "mock": mock, "created": now_iso()}, ensure_ascii=False, indent=2), encoding="utf-8")
    md = render_markdown(res, usage, mock)
    (run_dir / "report.md").write_text(md, encoding="utf-8")
    written += [run_dir / "result.json", run_dir / "report.md"]
    if docs_dir is not None:
        docs_dir.mkdir(parents=True, exist_ok=True)
        p = docs_dir / f"{datetime.now().astimezone().strftime('%Y-%m-%d')}-{res['label']}.md"
        p.write_text(md, encoding="utf-8")
        written.append(p)
        if save_baseline:
            bd = docs_dir / "baselines"
            bd.mkdir(parents=True, exist_ok=True)
            bp = bd / f"{res['label']}.json"
            base = {k: res[k] for k in ("label", "run_id", "tier", "gen_model", "gen_family", "manifest_sha")}
            base.update({"config": res["candidate"], "created": now_iso(), "complete": res["complete"], "agg": res["agg"]["cand"],
                         "units": [{"unit": u["unit"], "prose": u["cand"]["prose"], "violations": u["cand"]["violations"], "meta_ok": u["cand"]["meta_ok"], "not_found": u["cand"]["not_found"]} for u in res["units"]]})
            bp.write_text(json.dumps(base, ensure_ascii=False, indent=2), encoding="utf-8")
            written.append(bp)
    return written
