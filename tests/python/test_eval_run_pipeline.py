"""统一入口 eval_run.py 的整条管线（mock 模型）：生成 → 盲评 → 指标 → 门槛 → 报告，以及续跑、预算耗尽、基线复用、同族拒绝。

不发任何网络请求：urlopen 被换成会报错的桩，凡是真的发了请求测试就红。
"""
import json
import sys
import urllib.request
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
TOUR = REPO / "tests" / "tour"
for p in (str(TOUR), str(TOUR / "eval_corpus")):
    if p not in sys.path:
        sys.path.insert(0, p)

import eval_run  # noqa: E402
from eval_core.llm import MockModel  # noqa: E402
import corpus  # noqa: E402


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("评测测试不得发网络请求")

    monkeypatch.setattr(urllib.request, "urlopen", boom)
    for k in ("EVAL_GEN_BASE_URL", "EVAL_GEN_API_KEY", "EVAL_GEN_MODEL", "EVAL_JUDGE_MODEL", "VITE_TEST_LLM_BASE_URL", "VITE_TEST_LLM_API_KEY", "VITE_TEST_LLM_MODEL"):
        monkeypatch.delenv(k, raising=False)


@pytest.fixture
def corpus_dir(tmp_path):
    """造一个已就绪的小样本目录：6 个自写单元（不含任何真书）"""
    d = tmp_path / "corpus"
    d.mkdir()
    mf = corpus.load_manifest()
    status = {}
    for it in mf["items"]:
        if it["category"] != "synthetic-quick":
            continue
        from eval_v3_genres import SAMPLES

        text = next(s[2] for s in SAMPLES if s[0] == it["source"]["label"])
        (d / f"{it['id']}.txt").write_text(corpus.normalize(text), encoding="utf-8")
        status[it["id"]] = {"status": "ok"}
    (d / "status.json").write_text(json.dumps(status), encoding="utf-8")
    return d


def run_cli(tmp_path, corpus_dir, *extra, run_id="r1"):
    return eval_run.main(["--tier", "quick", "--mock", "--verify", "off", "--corpus-dir", str(corpus_dir), "--work-root", str(tmp_path), "--run-id", run_id, *extra])


def test_mock_pipeline_end_to_end_writes_report_without_touching_docs(tmp_path, corpus_dir, capsys):
    docs_before = {p.name for p in (REPO / "docs" / "eval").glob("*.md")} if (REPO / "docs" / "eval").exists() else set()
    code = run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--label", "mock-v3")
    out = capsys.readouterr().out
    assert code in (0, 1)  # 门槛结论取决于 mock 数据，这里只要求跑完
    rd = tmp_path / ".tmp" / "eval" / "r1"
    res = json.loads((rd / "result.json").read_text(encoding="utf-8"))
    assert res["pairs_done"] == 5 and res["complete"] and res["mock"] is True
    assert res["judge"]["status"] == "样本不足"  # 5 对 < 10
    assert {c["name"]: c["status"] for c in res["gate"]["checks"]}["未找到项均值"] == "未测"  # 核验关闭
    assert (rd / "gen" / "v3").is_dir() and (rd / "gen" / "v2").is_dir() and list((rd / "judge").rglob("*.json"))
    md = (rd / "report.md").read_text(encoding="utf-8")
    assert "mock 模型" in md and "未控制长度" in md
    # 报告里不得出现生成正文 / 样本正文
    assert "Planning Fallacy" not in md and "雪夜" not in md
    assert {p.name for p in (REPO / "docs" / "eval").glob("*.md")} == docs_before  # mock 不写 docs/eval
    assert "写出" in out


def test_resume_does_not_call_models_again(tmp_path, corpus_dir, monkeypatch):
    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000")
    calls = []
    orig = MockModel.ask
    monkeypatch.setattr(MockModel, "ask", lambda self, p: (calls.append(1), orig(self, p))[1])
    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000")  # 同一 run-id 续跑
    assert calls == []


def test_budget_exhaustion_marks_incomplete_and_resume_finishes(tmp_path, corpus_dir):
    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--dry-run")  # 预估可以过
    # 上限只够做一部分：预估会超限而拒绝，所以放宽上限后用「运行中耗尽」路径——这里直接把上限设在预估与实际之间
    from eval_core.budget import Budget, Metered
    from eval_core.runner import Options, run
    from eval_core.store import Store
    from eval_core.verify import NoVerifier

    units, _ = corpus.load_tier("quick", corpus_dir)
    opts = Options("r2", "quick", "v3", "v2", "x", "mock-a-gen", "mock-b-judge", "mock-a", "mock-b", manifest_sha="m")
    store = Store(tmp_path / "r2")
    b = Budget(limit_tokens=6000)
    res = run(units, store, Metered(MockModel("mock-a-gen"), b), Metered(MockModel("mock-b-judge"), b), NoVerifier(), opts)
    assert not res["complete"] and 0 <= res["pairs_done"] < 5 and b.exhausted()
    done = res["pairs_done"]
    b2 = Budget(limit_tokens=10**9)
    res2 = run(units, store, Metered(MockModel("mock-a-gen"), b2), Metered(MockModel("mock-b-judge"), b2), NoVerifier(), opts)
    assert res2["complete"] and res2["pairs_done"] == 5
    assert done < 5 and b2.used_tokens < 10**9  # 续跑只补缺的


def test_estimate_over_limit_refuses_before_any_request(tmp_path, corpus_dir, capsys):
    code = run_cli(tmp_path, corpus_dir, "--budget-tokens", "1000")
    assert code == 2 and "超过上限" in capsys.readouterr().out
    assert not (tmp_path / ".tmp" / "eval" / "r1" / "gen").exists()


def test_budget_required_unless_dry_run(tmp_path, corpus_dir, capsys):
    assert run_cli(tmp_path, corpus_dir) == 2 and "必须设置费用上限" in capsys.readouterr().out
    assert run_cli(tmp_path, corpus_dir, "--dry-run") == 0


def test_budget_usd_without_price_refused_for_real_runs(tmp_path, corpus_dir, monkeypatch, capsys):
    from eval_core.budget import Budget, check_limits

    assert "单价未知" in check_limits(Budget(limit_usd=5.0), mock=False)
    assert check_limits(Budget(limit_usd=5.0, price_in_per_m=1, price_out_per_m=2), mock=False) is None
    assert check_limits(Budget(limit_usd=5.0), mock=True) is None  # mock 不花钱
    assert "必须设置" in check_limits(Budget(), mock=False)
    assert "大于 0" in check_limits(Budget(limit_tokens=0), mock=True)
    assert "单价未知" in check_limits(Budget(limit_tokens=10, limit_usd=5.0), mock=False)  # 两种上限并存也要有价
    # 真实路径：凭据齐全、只给 --budget-usd、无单价 -> 在建模型、发请求之前拒绝
    for k, v in (("EVAL_GEN_BASE_URL", "http://x"), ("EVAL_GEN_API_KEY", "k"), ("EVAL_GEN_MODEL", "glm-5"), ("EVAL_JUDGE_MODEL", "claude-x")):
        monkeypatch.setenv(k, v)
    code = eval_run.main(["--tier", "quick", "--corpus-dir", str(corpus_dir), "--work-root", str(tmp_path), "--budget-usd", "5", "--verify", "off"])
    assert code == 2 and "EVAL_PRICE_IN_PER_M" in capsys.readouterr().out
    assert not (tmp_path / ".tmp" / "eval").exists() or not list((tmp_path / ".tmp" / "eval").rglob("gen"))


def test_same_family_refused_with_no_request(tmp_path, corpus_dir, capsys):
    code = run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--gen-model", "mock-a-gen", "--judge-model", "mock-a-judge")
    assert code == 2 and "同属" in capsys.readouterr().out
    assert not (tmp_path / ".tmp" / "eval" / "r1").exists()


def test_missing_credentials_names_variables_and_reads_no_file(tmp_path, corpus_dir, capsys):
    code = eval_run.main(["--tier", "quick", "--corpus-dir", str(corpus_dir), "--work-root", str(tmp_path), "--budget-tokens", "1000000"])
    out = capsys.readouterr().out
    assert code == 2 and "EVAL_GEN_API_KEY" in out and "EVAL_JUDGE_MODEL" not in out.split("EVAL_GEN_MODEL")[0]


def test_baseline_reuse_reads_stored_artifacts_and_checks_compat(tmp_path, corpus_dir, monkeypatch, capsys):
    # 基线运行：把 v2 当「基线配置」先跑出来（候选随便）
    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--run-id", "base", "--label", "base")
    calls = []
    orig = MockModel.ask
    monkeypatch.setattr(MockModel, "ask", lambda self, p: (calls.append(p), orig(self, p))[1])
    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--run-id", "new", "--baseline-run", "base")
    # 基线与候选的生成全部读基线运行的产物；只有评判（依赖本次评判模型）会重新调用：5 单元 × 2 顺序
    assert len(calls) == 10 and all("盲评" in p[:200] for p in calls)
    assert not (tmp_path / ".tmp" / "eval" / "new" / "gen").exists()
    # 生成模型不同 -> 不能对照
    code = run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--run-id", "x", "--baseline-run", "base", "--gen-model", "mock-a-other")
    assert code == 2 and "不能对照" in capsys.readouterr().out


def test_report_and_baseline_json_contain_metrics_but_no_text(tmp_path, corpus_dir):
    from eval_core.report import write_outputs

    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--label", "lab")
    rd = tmp_path / ".tmp" / "eval" / "r1"
    res = json.loads((rd / "result.json").read_text(encoding="utf-8"))
    docs = tmp_path / "docs-eval"
    paths = write_outputs(res, res["usage"], True, rd, docs, True)
    names = {p.name for p in paths}
    assert "lab.json" in names and any(n.endswith("-lab.md") for n in names)
    base = json.loads((docs / "baselines" / "lab.json").read_text(encoding="utf-8"))
    assert base["run_id"] == "r1" and base["config"] == "v3" and base["gen_model"] == "mock-a-gen" and base["agg"]["n"] == 5
    blob = json.dumps(base, ensure_ascii=False)
    assert "Planning Fallacy" not in blob and "雪夜" not in blob  # 基线只含指标
    # 基线 JSON 可作 --baseline-json 使用：把候选结果当作下一轮的基线
    assert eval_run.main(["--tier", "quick", "--mock", "--verify", "off", "--corpus-dir", str(corpus_dir), "--work-root", str(tmp_path), "--run-id", "r9", "--baseline-json", str(docs / "baselines" / "lab.json"), "--candidate", "v2", "--budget-tokens", "5000000"]) in (0, 1)


def test_regression_field_when_already_default_and_gate_fails(tmp_path, corpus_dir):
    th = tmp_path / "th.json"
    th.write_text(json.dumps({"meta_ok_min": 1.01}), encoding="utf-8")  # 人为抬高门槛，必触发
    run_cli(tmp_path, corpus_dir, "--budget-tokens", "5000000", "--already-default", "--thresholds", str(th))
    res = json.loads((tmp_path / ".tmp" / "eval" / "r1" / "result.json").read_text(encoding="utf-8"))
    assert res["gate"]["verdict"] == "不通过" and "旁路可解析率" in res["regression"]["triggered"]
    assert res["regression"]["suggest_rollback_to"] == "v2" and res["thresholds_overrides"] == {"meta_ok_min": 1.01}
