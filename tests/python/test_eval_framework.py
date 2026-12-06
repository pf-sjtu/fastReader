"""提炼评测框架（tests/tour/eval_core）的单元测试：全部用 mock，不发任何请求。"""
import io
import json
import re
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
TOUR = REPO / "tests" / "tour"
for p in (str(TOUR), str(TOUR / "eval_corpus")):
    if p not in sys.path:
        sys.path.insert(0, p)

from eval_core import budget, configs, gate, judge, metrics  # noqa: E402
from eval_core.env import MissingEnv, gateway  # noqa: E402
from eval_core.families import FamilyError, ensure_cross_family, family_of  # noqa: E402
from eval_core.llm import ChatModel, MockModel, Reply  # noqa: E402
from eval_core.store import Store  # noqa: E402
import corpus  # noqa: E402


# ---------- 家族与凭据 ----------
def test_family_same_rejected_and_unknown_rejected():
    with pytest.raises(FamilyError, match="同属"):
        ensure_cross_family("MiniMax-M3", "MiniMax-M3.1-Flash")
    with pytest.raises(FamilyError, match="无法识别"):
        ensure_cross_family("some-private-model", "claude-sonnet-5-5")
    assert ensure_cross_family("MiniMax-M3", "claude-sonnet-5-5") == ("minimax", "anthropic")
    assert ensure_cross_family("some-private-model", "gpt-5", gen_family="Custom") == ("custom", "openai")


@pytest.mark.parametrize("name,fam", [("glm-5", "zhipu"), ("openai/gpt-5-mini", "openai"), ("gemini-3-pro", "google"), ("qwen3-max", "alibaba"), ("o3-mini", "openai"), ("mock-a-gen", "mock-a")])
def test_family_of(name, fam):
    assert family_of(name) == fam


def test_gateway_missing_lists_names_and_judge_inherits_gen_gateway():
    with pytest.raises(MissingEnv) as ei:
        gateway("gen", env={})
    assert set(ei.value.names) == {"EVAL_GEN_BASE_URL", "EVAL_GEN_API_KEY", "EVAL_GEN_MODEL"}
    env = {"EVAL_GEN_BASE_URL": "http://x/v1", "EVAL_GEN_API_KEY": "k", "EVAL_JUDGE_MODEL": "claude-x"}
    j = gateway("judge", env=env)
    assert (j.base_url, j.model) == ("http://x/v1", "claude-x")
    assert "k" not in repr(j).replace("api_key=***", "")  # repr 不带密钥
    # 旧键名回退
    assert gateway("gen", env={"VITE_TEST_LLM_BASE_URL": "u", "VITE_TEST_LLM_API_KEY": "k", "VITE_TEST_LLM_MODEL": "m"}).model == "m"


def test_eval_scripts_do_not_read_env_files_or_pi_config():
    """规格「凭据约定」：脚本不得解析 .env 或 ~/.pi 配置"""
    files = [*TOUR.glob("eval_*.py"), TOUR / "judge_genres.py", TOUR / "probe_structured.py", *(TOUR / "eval_core").glob("*.py")]
    bad = re.compile(r"read_env\(\s*(str\()?[^)]*\.env|\"\.env\"|'\.env'|/ \"\.env\"|\.pi[\"'/]|models\.json|\.claude/skills")
    hits = [f.name for f in files if bad.search(f.read_text(encoding="utf-8"))]
    assert hits == []


# ---------- 预算 ----------
def test_budget_constants_match_run_estimate_ts():
    src = (REPO / "src" / "services" / "runEstimate.ts").read_text(encoding="utf-8")
    assert float(re.search(r"TOKENS_PER_CJK = ([\d.]+)", src).group(1)) == budget.TOKENS_PER_CJK
    assert float(re.search(r"TOKENS_PER_OTHER = ([\d.]+)", src).group(1)) == budget.TOKENS_PER_OTHER
    assert float(re.search(r"OUTPUT_RATIO = ([\d.]+)", src).group(1)) == budget.OUTPUT_RATIO
    assert budget.estimate_tokens("中文abcd") == round(2 * 1.0 + 4 * 0.3)


def test_budget_exhaustion_stops_requests_and_estimate_check():
    b = budget.Budget(limit_tokens=100)
    m = budget.Metered(MockModel("mock-a-gen"), b)
    calls = 0
    with pytest.raises(budget.BudgetExhausted):
        for _ in range(50):
            m.ask("x" * 200)
            calls += 1
    assert 0 < calls < 50 and b.exhausted()
    est = budget.Estimate()
    est.add("生成", 400_000, 200_000)
    assert "超过上限" in budget.check_estimate(est, budget.Budget(limit_tokens=400_000))
    assert budget.check_estimate(est, budget.Budget(limit_tokens=10**7)) is None
    # 价格未知：不估金额
    assert est.usd(budget.Budget(limit_tokens=1)) is None
    assert est.usd(budget.Budget(price_in_per_m=1.0, price_out_per_m=2.0)) is not None


# ---------- 指标 ----------
def test_metrics_violations_and_aggregate():
    clean = "这是一段正常的总结。" * 30 + f"\n\n{metrics.META_MARK}\n" + json.dumps({"entities": [{"name": "甲", "aliases": []}]})
    dirty = "## 标题\n\n好的，" + "总结内容。" * 20
    mc, md = metrics.unit_metrics(clean, []), metrics.unit_metrics(dirty, [{"kind": "number", "text": "42"}] * 2)
    assert mc["violations"] == 0 and mc["meta_ok"] and mc["not_found"] == 0
    assert md["violations"] >= 1 and not md["meta_ok"] and md["not_found"] == 2 and md["not_found_items"][0] == "number:42"
    agg = metrics.aggregate([mc, md])
    assert agg["violation_rate"] == 0.5 and agg["meta_ok_rate"] == 0.5 and agg["not_found_mean"] == 1.0
    assert metrics.aggregate([metrics.unit_metrics(clean, None)])["not_found_mean"] is None  # 没跑核验：未测


def test_prose_length_excludes_rich_blocks():
    raw = "正文" * 100 + "\n\n```mermaid\ngraph LR\nA-->B\n```\n"
    assert metrics.unit_metrics(raw, None)["prose"] < len(raw) - 10


# ---------- 评判 ----------
class FakeJudge:
    def __init__(self, fn):
        self.fn, self.calls = fn, 0

    def ask(self, prompt):
        self.calls += 1
        return Reply(json.dumps({"winner": self.fn(prompt), "reason": "r"}), 10, 5)


def test_judge_pair_position_bias_is_recorded_as_tie_and_cached(tmp_path):
    store = Store(tmp_path)
    always_b = FakeJudge(lambda p: "B")  # 纯位置偏向：两种顺序给出相反的真实胜者
    a, b = "候选正文" * 60, "基线正文" * 60
    r = judge.judge_pair(always_b, store, "k/u1", a, b, "t", "原文")
    assert r["winner"] == "tie" and r["consistent"] is False and always_b.calls == 2
    again = judge.judge_pair(always_b, store, "k/u1", a, b, "t", "原文")  # 续跑：读盘
    assert again == r and always_b.calls == 2
    prefers_cand = FakeJudge(lambda p: "A" if p.index("候选正文") < p.index("基线正文") else "B")
    r2 = judge.judge_pair(prefers_cand, store, "k/u2", a, b, "t", "原文")
    assert r2["winner"] == "cand" and r2["consistent"] is True
    # 退化输出不评
    assert judge.judge_pair(always_b, store, "k/u3", "短", b, "t", "原文")["winner"] == "skip"


def _rows(n, winner="cand", consistent=True, ratio=1.0):
    return [{"unit": f"u{i}", "winner": winner, "consistent": consistent, "ratio": ratio} for i in range(n)]


def test_conclude_statuses_and_length_control():
    assert judge.conclude(_rows(9))["status"] == "样本不足"
    low = _rows(10, consistent=False)
    assert judge.conclude(low)["status"] == "不可判"  # 一致率 0
    mixed = _rows(10, "cand") + _rows(3, "base")
    assert judge.conclude(mixed)["status"] == "候选胜"
    assert judge.conclude(_rows(6, "cand") + _rows(8, "base"))["status"] == "候选负"
    # 长度比 2267/1500≈1.51 的配对不进控长统计，只在 all 里
    j = judge.conclude(_rows(10) + _rows(5, "base", ratio=judge.length_ratio(2267, 1500)))
    assert j["controlled"]["n"] == 10 and j["all"]["n"] == 15 and j["status"] == "候选胜"
    assert judge.length_ratio(1, 0) is None


# ---------- 门槛 ----------
def _agg(vr=0.1, meta=1.0, prose=2000.0, nf=1.0):
    return {"n": 10, "violation_rate": vr, "violations_mean": vr, "meta_ok_rate": meta, "prose_mean": prose, "not_found_mean": nf, "not_found_n": 10}


OK_JUDGE = {"status": "持平", "controlled": {"n": 12, "cand": 3, "base": 3, "tie": 6, "consistency": 0.8}}


def test_gate_scenarios():
    th = gate.Thresholds()
    # 规格场景：旁路可解析率 90% -> 不通过
    r = gate.evaluate(_agg(meta=0.9), _agg(), OK_JUDGE, th, True, False)
    assert r["verdict"] == "不通过" and r["triggered"] == ["旁路可解析率"]
    assert gate.evaluate(_agg(), _agg(), OK_JUDGE, th, True, False)["verdict"] == "通过"
    assert "格式违规率" in gate.evaluate(_agg(vr=0.25), _agg(vr=0.1), OK_JUDGE, th, True, False)["triggered"]
    assert "未找到项均值" in gate.evaluate(_agg(nf=2.0), _agg(nf=1.0), OK_JUDGE, th, True, False)["triggered"]
    # 基线为 0 时只多 0.3 项：不触发（绝对增量下限）
    assert gate.evaluate(_agg(nf=0.3), _agg(nf=0.0), OK_JUDGE, th, True, False)["verdict"] == "通过"
    # 篇幅 +30%：未声明意图不通过，声明后通过
    assert "正文长度" in gate.evaluate(_agg(prose=2600), _agg(), OK_JUDGE, th, True, False)["triggered"]
    assert gate.evaluate(_agg(prose=2600), _agg(), OK_JUDGE, th, True, True)["verdict"] == "通过"
    lose = {**OK_JUDGE, "status": "候选负", "controlled": {"n": 12, "cand": 2, "base": 6, "tie": 4, "consistency": 0.8}}
    assert "控长盲评" in gate.evaluate(_agg(), _agg(), lose, th, True, False)["triggered"]
    # 不可判 / 样本不足 / 核验未跑：记「未测」而不是通过或失败
    unk = {**OK_JUDGE, "status": "样本不足"}
    res = gate.evaluate(_agg(nf=None), _agg(nf=None), unk, th, False, False)
    assert [c["status"] for c in res["checks"] if c["name"] in ("控长盲评", "未找到项均值")] == ["未测", "未测"]
    assert th.overrides() == {} and gate.Thresholds(meta_ok_min=0.9).overrides() == {"meta_ok_min": 0.9}


# ---------- 样本集 ----------
def test_corpus_split_pick_normalize():
    text = "目录\n第一回 甲\n" + "甲" * 3000 + "\n第二回 乙\n" + "乙" * 3000 + "\n第三回 丙\n" + "丙" * 10
    parts = corpus.split_parts(text, {"mode": "regex", "pattern": r"^第[一二三]回", "min_chars": 2500, "max_chars": 9000})
    assert [t for t, _ in parts] == ["第一回 甲", "第二回 乙"]  # 过短的第三回与目录被丢
    win = corpus.split_parts("\n\n".join(["段" * 900] * 12), {"mode": "window", "window_chars": 3000, "min_chars": 2000}, "书")
    assert len(win) >= 3 and win[0][0] == "书 #1"
    assert corpus.pick(list(range(20)), 5, 7) == corpus.pick(list(range(20)), 5, 7)
    assert corpus.pick(list(range(20)), 5, 7) != corpus.pick(list(range(20)), 5, 8)
    assert corpus.pick([1, 2], 5, 1) == [1, 2]
    g = "头部许可\n*** START OF THE PROJECT GUTENBERG EBOOK X ***\n正文\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\n尾部"
    assert corpus.strip_gutenberg(g).strip() == "正文"
    assert corpus.normalize("a  \r\nb\r\n") == "a\nb\n"


def test_manifest_is_copyright_clean_and_pinned():
    mf = corpus.load_manifest()
    cats = {i["category"] for i in mf["items"]}
    assert {"long-novel", "pdf-extracted", "en-nonfiction", "synthetic-quick"} <= cats
    for it in mf["items"]:
        assert it["license"] and re.fullmatch(r"[0-9a-f]{64}", it["sha256"]), it["id"]
        if it["source"]["type"] == "url":
            assert "gutenberg.org" in it["source"]["url"]  # 只收公版来源；私人书库不是样本来源
    ids = {i["id"] for i in mf["items"]}
    assert all(s["item"] in ids for t in mf["tiers"].values() for s in t)


def test_prepare_url_excludes_on_sha_mismatch(tmp_path):
    import prepare

    f = tmp_path / "book.txt"
    f.write_text("*** START OF X ***\n公版正文\n*** END OF X ***\n", encoding="utf-8")
    item = {"id": "t", "source": {"type": "url", "url": f.as_uri()}, "strip": "gutenberg", "sha256": corpus.sha256_bytes(f.read_bytes())}
    text, digest = prepare.prepare_url(item, tmp_path, False)
    assert text.strip() == "公版正文" and digest == item["sha256"]
    (tmp_path / "t.raw").unlink()
    with pytest.raises(prepare.Excluded, match="校验和不符"):
        prepare.prepare_url({**item, "sha256": "0" * 64}, tmp_path, False)
    assert not (tmp_path / "t.raw").exists()  # 校验失败不留缓存


# ---------- 真实客户端的协议解析（假 urlopen） ----------
class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_chat_model_parses_three_protocols(monkeypatch):
    from eval_core.env import Gateway
    import urllib.request

    bodies = {
        "openai-chat": {"choices": [{"message": {"content": "<think>x</think>答"}}], "usage": {"prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10}},
        "anthropic-messages": {"content": [{"type": "text", "text": "答"}], "usage": {"input_tokens": 7, "output_tokens": 3}},
        "openai-responses": {"output": [{"content": [{"type": "output_text", "text": "答"}]}], "usage": {"input_tokens": 7, "output_tokens": 3}},
    }
    seen = {}
    for api, body in bodies.items():
        monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0, b=body: (seen.update(url=req.full_url), _Resp(json.dumps(b).encode()))[1])
        r = ChatModel(Gateway("http://gw/v1", "secret", "m", api)).ask("hi")
        assert (r.text, r.tokens_in, r.tokens_out) == ("答", 7, 3), api
    assert seen["url"].endswith("/responses")


def test_mock_model_is_deterministic_and_has_sidecar_for_v3():
    p = configs.build_prompt("v3", "第一章", "这是一个足够长的原文句子，用来给提示词提供可被摘取的内容。" * 20, "non-fiction")
    m = MockModel("mock-a-gen")
    assert m.ask(p).text == m.ask(p).text
    assert metrics.META_MARK in m.ask(p).text
    assert json.loads(m.ask("盲评 ... ").text)["winner"] in ("A", "B", "tie")
