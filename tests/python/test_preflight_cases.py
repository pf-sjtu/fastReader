"""
提取预检：CLI 与前端共用 tests/fixtures/extraction-preflight/cases.json
（前端对应 tests/preflight.test.ts；夹具由 scripts/gen_preflight_fixtures.py 生成）
"""

import json
from pathlib import Path

import pytest

from src.cli.preflight import (
    block_reason, describe_finding, evaluate_rules, format_of, run_preflight, summary_line,
)

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures" / "extraction-preflight" / "cases.json").read_text(encoding="utf-8")
)["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_shared_preflight_cases(case):
    report = run_preflight(case["chapters"], case["format"], case["pdf"])
    assert sorted({f.key() for f in report.findings}) == case["expect"]["rules"]
    assert report.blocked is case["expect"]["blocked"]


def test_does_not_modify_chapter_text():
    for case in CASES:
        before = json.dumps(case["chapters"], ensure_ascii=False)
        run_preflight(case["chapters"], case["format"], case["pdf"])
        assert json.dumps(case["chapters"], ensure_ascii=False) == before, case["id"]


def test_default_exclusions_are_empty_and_garbled_only():
    by_id = {c["id"]: c for c in CASES}
    assert run_preflight(by_id["empty-chapters"]["chapters"]).excluded_indices == [1, 3]
    assert run_preflight(by_id["too-short"]["chapters"]).excluded_indices == []
    assert run_preflight(by_id["garbled-fffd"]["chapters"]).excluded_indices == [0]


def test_block_reason_text_matches_frontend():
    by_id = {c["id"]: c for c in CASES}
    scan = by_id["pdf-scan-partial"]
    assert block_reason(run_preflight(scan["chapters"], scan["format"], scan["pdf"])) == "疑似扫描件（空页 73%）"
    garbled = by_id["garbled-fffd"]
    finding = next(f for f in evaluate_rules(garbled["chapters"]) if f.rule == "garbled")
    assert describe_finding(finding) == "乱码（0.8%，阈值 0.5%）"


def test_summary_line_three_states():
    by_id = {c["id"]: c for c in CASES}
    assert summary_line(run_preflight(by_id["clean-zh"]["chapters"])) == "通过"
    assert summary_line(run_preflight(by_id["empty-chapters"]["chapters"])).startswith("警告 2 条")
    scan = by_id["pdf-scan-partial"]
    assert summary_line(run_preflight(scan["chapters"], scan["format"], scan["pdf"])).startswith("阻断：疑似扫描件")


def test_boundaries_mirror_frontend():
    zh = lambda n: "云" * n  # noqa: E731
    one = lambda content: [{"title": "第1章", "content": content}]  # noqa: E731
    too_short = lambda content: any(f.rule == "tooShort" for f in evaluate_rules(one(content)))  # noqa: E731
    assert too_short(zh(199)) and not too_short(zh(200))
    assert too_short(" ".join(["word"] * 99)) and not too_short(" ".join(["word"] * 100))
    no_split = lambda n: any(f.rule == "noSplit" for f in evaluate_rules(one("a" * n), "text"))  # noqa: E731
    assert not no_split(50000) and no_split(50001)
    # 短章里只有 1-2 个替换字符不报乱码
    assert not any(f.rule == "garbled" for f in evaluate_rules(one(zh(150) + "��")))


def test_format_of_routes_pdf_to_line_based_rules():
    assert format_of("a.PDF") == "text" and format_of("a.epub") == "epub" and format_of("a.txt") == "text"
