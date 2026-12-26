"""CLI 续跑实测，保留真实提取、并发、断点、计价、产物和批量报告。"""
import json
import shutil
from datetime import datetime
from unittest.mock import MagicMock, patch

import pytest

from conftest import build_epub, long_body
from test_cli_batch import FakeAI, TITLES, make_config
from test_cli_parity import BAD_GENUI, GOOD_GENUI, META
from src.cli.batch_processor import BatchProcessor
from src.cli.chapter_extractor import Chapter
from src.cli.config import PromptVersionConfig
from src.cli.fallback_client import FallbackAIClient
from src.cli.main import create_argparse
from src.cli.models import BookFile
from src.cli.run_usage import RunUsage


class MeteredAI(FakeAI):
    def _call(self, prompt, system, max_tokens, low_reasoning=False, fmt=None):
        self.prompts_seen.append(prompt)
        if fmt:
            return json.dumps({"fixes": [{"id": 0, "code": GOOD_GENUI}]}), 150, 50
        if "章节内容" in prompt:
            return "本章的摘要正文", 2000, 1000
        return "书级分析", 400, 100


def processor(tmp_path, policy=None, ai=None):
    config = make_config(tmp_path, concurrency=3)
    path = build_epub(tmp_path / "src.epub", [(t, long_body(t)) for t in TITLES])
    with patch("src.cli.batch_processor.WebDAVClientWrapper") as webdav, \
            patch("src.cli.batch_processor.create_ai_client", return_value=ai or MeteredAI()):
        proc = BatchProcessor(config, MagicMock(), auto_confirm=True, checkpoint_policy=policy)
        proc.ai_client.prompts = proc.prompt_templates
        dav = webdav.return_value
        dav.list_books.return_value = [BookFile("旅程.epub", "/旅程.epub", ".epub", 1, datetime(2024, 1, 1))]
        dav.download_file.side_effect = lambda remote, local: bool(shutil.copy(path, local))
        dav.upload_file.return_value = False
        return proc


def checkpoint(tmp_path):
    return tmp_path / "out" / ".checkpoints" / "旅程.json"


def staged(tmp_path):
    return checkpoint(tmp_path).parent / "restart" / "旅程.json"


def read_entries(tmp_path, restart=False):
    path = staged(tmp_path) if restart else checkpoint(tmp_path)
    data = json.loads(path.read_text(encoding="utf-8"))
    return {k: v for k, v in data.items() if isinstance(v, dict)}


def seed(tmp_path):
    proc = processor(tmp_path)
    assert proc.run().failed == 1  # 上传失败，留下真实断点
    return read_entries(tmp_path)


@pytest.mark.parametrize("upload_ok", [False, True])
def test_resume_repair_and_report(tmp_path, upload_ok, capsys):
    entries = seed(tmp_path)
    by_title = {v["title"]: k for k, v in entries.items()}
    del entries[by_title[TITLES[2]]]
    first = by_title[TITLES[0]]
    entries[first]["summary"] += "\n\n" + BAD_GENUI
    checkpoint(tmp_path).write_text(json.dumps({"splitVersion": 2, **entries}), encoding="utf-8")

    proc = processor(tmp_path)
    proc.webdav.upload_file.return_value = upload_ok
    result = proc.run()
    assert result.success == int(upload_ok)
    assert (result.input_tokens, result.output_tokens, result.reused_tokens) == (2950, 1250, 6000)
    assert result.total_cost_usd == proc.ai_client.calculate_cost(2950, 1250)[0]
    assert len(proc.ai_client.prompts_seen) == 4
    md = (tmp_path / "out" / "旅程-完整摘要.md").read_text(encoding="utf-8")
    assert "inputTokens: 2950" in md and "outputTokens: 1250" in md and GOOD_GENUI in md
    report = max((tmp_path / "log").glob("batch_report_*.md"), key=lambda p: p.stat().st_mtime_ns)
    for text in (report.read_text(encoding="utf-8"), capsys.readouterr().out):
        assert "本轮" in text and "4,200" in text and "复用" in text and "6,000" in text
    if not upload_ok:
        repaired = read_entries(tmp_path)[first]
        assert repaired["input_tokens"] == 2000 and repaired["output_tokens"] == 1000
        again = processor(tmp_path).run()
        assert again.input_tokens + again.output_tokens == 1000 and again.reused_tokens == 9000


def test_unknown_legacy_history_survives_repair(tmp_path, capsys):
    entries = seed(tmp_path)
    legacy = next(iter(entries.values()))
    del legacy["promptDigest"], legacy["output_tokens"]
    legacy["summary"] += "\n\n" + BAD_GENUI
    checkpoint(tmp_path).write_text(json.dumps(entries), encoding="utf-8")
    proc = processor(tmp_path)
    result = proc.run()
    assert result.reused_tokens is None and result.input_tokens + result.output_tokens == 1200
    assert "复用历史 未知" in capsys.readouterr().out
    assert "没有提示词摘要" in str(proc.logger.warning.call_args_list)
    row = read_entries(tmp_path)[next(iter(entries))]
    assert "promptDigest" not in row and "output_tokens" not in row and GOOD_GENUI in row["summary"]
    assert "splitVersion" not in json.loads(checkpoint(tmp_path).read_text(encoding="utf-8"))


def test_excess_failures_and_exceptions_keep_cost(tmp_path):
    ai = MeteredAI()
    ai._call = MagicMock(return_value=("", 70, 30))
    proc = processor(tmp_path, ai=ai)
    result = proc.run()
    assert "超过 50%" in result.failed_books[0]["error"]
    assert (result.input_tokens, result.output_tokens) == (210, 90)
    assert result.total_cost_usd == ai.calculate_cost(210, 90)[0]
    assert not checkpoint(tmp_path).exists()

    proc = processor(tmp_path)
    proc.formatter.save_to_file = MagicMock(side_effect=OSError("disk full"))
    result = proc.run()
    assert "disk full" in result.failed_books[0]["error"]
    assert result.input_tokens + result.output_tokens == 10000
    assert result.total_cost_cny == proc.ai_client.calculate_cost(6800, 3200)[1]


def test_retry_failure_and_failed_repair_charge_received_responses(tmp_path):
    entries = seed(tmp_path)
    next(iter(entries.values()))["summary"] += "\n\n" + BAD_GENUI
    checkpoint(tmp_path).write_text(json.dumps({"splitVersion": 2, **entries}), encoding="utf-8")
    proc = processor(tmp_path)
    proc.ai_client._call = MagicMock(side_effect=[
        ("", 50, 150),  # 坏块修复收到空正文后抛错
        ("", 20, 8192), ValueError("retry failed"),  # 关联分析补救失败
        ("全书", 40, 60),
    ])
    result = proc.run()
    assert (result.input_tokens, result.output_tokens, result.reused_tokens) == (110, 8402, 9000)
    assert result.total_cost_usd == proc.ai_client.calculate_cost(110, 8402)[0]


def test_repeated_chapter_only_counts_history_once(tmp_path):
    proc = processor(tmp_path)
    book = proc.webdav.list_books.return_value[0]
    chapters = [Chapter(index=i, title="同名", content="正文" * 100) for i in range(4)]
    first, cp = proc._summarize_chapters(book, chapters)
    assert len(first) == 4 and len(proc.ai_client.prompts_seen) == 1
    usage = RunUsage()
    resumed, _ = proc._summarize_chapters(book, chapters, cp, usage)
    assert all(o.reused for o in resumed)
    assert usage.reused_tokens == 3000 and usage.input_tokens == usage.output_tokens == 0


def test_rewrite_and_fallback_charge_each_request_once(tmp_path):
    proc = processor(tmp_path)
    book = proc.webdav.list_books.return_value[0]
    primary = proc.ai_client
    primary._call = MagicMock(side_effect=[
        ("太短" + META, 400, 30), ("", 200, 8192), ValueError("content_policy_violation"),
    ])
    backup = MeteredAI()
    backup.model = "gpt-4o"
    backup._call = MagicMock(return_value=("重写内容" * 150, 500, 600))
    proc.ai_client = FallbackAIClient(primary, [backup], MagicMock())
    usage = RunUsage()
    chapter = Chapter(index=0, title="章节", content="原文" * 3000)
    outcomes, cp = proc._summarize_chapters(book, [chapter], usage=usage)
    assert outcomes[0].summary.startswith("重写内容")
    assert (usage.input_tokens, usage.output_tokens) == (1100, 8822)
    assert usage.totals(proc.ai_client)["cost_usd"] == pytest.approx(
        primary.calculate_cost(600, 8222)[0] + backup.calculate_cost(500, 600)[0])
    history = RunUsage()
    proc._summarize_chapters(book, [chapter], cp, history)
    assert history.reused_tokens == 9922 and history.input_tokens == history.output_tokens == 0


def test_checkpoint_cli():
    parser = create_argparse()
    argv = ["batch", "-c", "book.yaml"]
    assert parser.parse_args(argv).checkpoint is None
    for policy in ("reuse", "restart"):
        assert parser.parse_args([*argv, "--checkpoint", policy]).checkpoint == policy
    with pytest.raises(SystemExit):
        parser.parse_args([*argv, "--checkpoint", "reset"])


def custom_processor(tmp_path, policy=None):
    proc = processor(tmp_path, policy)
    proc.config.prompts.versions["v3"] = PromptVersionConfig(
        chapterSummary_nonFiction="新版章节内容 {{title}} {{content}}")
    return proc


def test_template_change_blocks_before_first_call_and_preserves_mixed_sources(tmp_path):
    entries = seed(tmp_path)
    key = next(iter(entries))
    old = entries[key]["promptDigest"]
    entries[key]["summary"] += "\n\n" + BAD_GENUI
    checkpoint(tmp_path).write_text(json.dumps({"splitVersion": 2, key: entries[key]}), encoding="utf-8")
    before = checkpoint(tmp_path).read_bytes()
    proc = custom_processor(tmp_path)
    result = proc.run()
    err = result.failed_books[0]["error"]
    assert "--checkpoint reuse" in err and "--checkpoint restart" in err
    assert not proc.ai_client.prompts_seen and checkpoint(tmp_path).read_bytes() == before

    proc = custom_processor(tmp_path, "reuse")
    result = proc.run()
    assert result.reused_tokens == 3000
    new = proc.prompt_templates.chapter_digest("non-fiction", "zh")
    rows = read_entries(tmp_path)
    assert old != new and rows[key]["promptDigest"] == old and GOOD_GENUI in rows[key]["summary"]
    assert [v["promptDigest"] for k, v in rows.items() if k != key] == [new, new]
    for factory in (processor, custom_processor):
        again = factory(tmp_path)
        assert "提示词模板已变化" in again.run().failed_books[0]["error"]
        assert not again.ai_client.prompts_seen


def test_restart_preserves_old_until_successful_write(tmp_path):
    seed(tmp_path)
    before = checkpoint(tmp_path).read_bytes()
    proc = custom_processor(tmp_path, "restart")
    proc.ai_client._call = MagicMock(return_value=("", 300, 100))
    assert proc.run().failed == 1 and checkpoint(tmp_path).read_bytes() == before
    proc = custom_processor(tmp_path, "restart")
    with patch("src.cli.checkpoint.os.replace", side_effect=OSError("locked")):
        assert proc.run().failed == 1 and checkpoint(tmp_path).read_bytes() == before
    proc = custom_processor(tmp_path, "restart")
    result = proc.run()
    assert result.reused_tokens == 0 and result.input_tokens + result.output_tokens == 10000
    new = proc.prompt_templates.chapter_digest("non-fiction", "zh")
    assert checkpoint(tmp_path).read_bytes() == before
    assert {v["promptDigest"] for v in read_entries(tmp_path, restart=True).values()} == {new}


def test_restart_interrupt_then_resume_only_new_chapters(tmp_path):
    seed(tmp_path)
    original = checkpoint(tmp_path).read_bytes()
    proc = custom_processor(tmp_path, "restart")
    proc.config.batch.concurrency = 1
    proc.ai_client._call = MagicMock(side_effect=[
        ("新章", 2000, 1000), KeyboardInterrupt(), KeyboardInterrupt(),
    ])
    result = proc.run()
    assert checkpoint(tmp_path).read_bytes() == original
    assert result.interrupted and result.input_tokens + result.output_tokens == 3000
    assert len(read_entries(tmp_path, restart=True)) == 1
    # 即使原件恰好匹配旧模板，仍先核对重跑暂存，不能退回旧进度
    blocked = processor(tmp_path)
    assert "提示词模板已变化" in blocked.run().failed_books[0]["error"]
    assert not blocked.ai_client.prompts_seen
    resume = custom_processor(tmp_path)
    resume.webdav.upload_file.return_value = True
    result = resume.run()
    assert result.success == 1 and result.reused_tokens == 3000
    assert result.input_tokens + result.output_tokens == 7000
    assert len(resume.ai_client.prompts_seen) == 4
    assert not checkpoint(tmp_path).exists() and not staged(tmp_path).exists()


def test_explicit_restart_ignores_previous_stage_and_keeps_it_until_new_write(tmp_path):
    seed(tmp_path)
    original = checkpoint(tmp_path).read_bytes()
    assert custom_processor(tmp_path, "restart").run().failed == 1
    prior_stage = staged(tmp_path).read_bytes()
    proc = custom_processor(tmp_path, "restart")
    proc.ai_client._call = MagicMock(return_value=("", 10, 20))
    assert proc.run().failed == 1 and staged(tmp_path).read_bytes() == prior_stage
    proc = custom_processor(tmp_path, "restart")
    proc.config.batch.concurrency = 1
    proc.ai_client._call = MagicMock(side_effect=[("重新开始", 10, 20), ("", 10, 20), ("", 10, 20)])
    result = proc.run()
    assert result.failed == 1 and result.reused_tokens == 0
    assert checkpoint(tmp_path).read_bytes() == original
    assert len(read_entries(tmp_path, restart=True)) == 1


def test_unreadable_stage_never_falls_back_to_original(tmp_path):
    seed(tmp_path)
    original = checkpoint(tmp_path).read_bytes()
    staged(tmp_path).parent.mkdir()
    staged(tmp_path).write_text('{"splitVersion": 1}', encoding="utf-8")
    proc = processor(tmp_path)
    assert "重跑暂存断点不可用" in proc.run().failed_books[0]["error"]
    assert not proc.ai_client.prompts_seen and checkpoint(tmp_path).read_bytes() == original


def test_upload_interrupt_reports_current_book_and_stops_queue(tmp_path):
    entries = seed(tmp_path)
    entries.popitem()
    checkpoint(tmp_path).write_text(json.dumps({"splitVersion": 2, **entries}), encoding="utf-8")
    proc = processor(tmp_path)
    proc.webdav.list_books.return_value.append(BookFile("续篇.epub", "/续篇.epub", ".epub", 1, datetime(2024, 1, 1)))
    proc.webdav.upload_file.side_effect = KeyboardInterrupt
    result = proc.run()
    assert (result.input_tokens, result.output_tokens, result.reused_tokens) == (2800, 1200, 6000)
    assert result.interrupted and result.failed == 1 and result.success == 0
    assert result.total_cost_usd == proc.ai_client.calculate_cost(2800, 1200)[0]
    assert proc.webdav.download_file.call_count == 1 and checkpoint(tmp_path).exists()
    reports = [p.read_text(encoding="utf-8") for p in (tmp_path / "log").glob("batch_report_*.md")]
    assert any("中断" in report and "4,000" in report and "6,000" in report for report in reports)


def test_interrupt_during_fallback_keeps_its_own_rate(tmp_path):
    seed(tmp_path)
    proc = processor(tmp_path)
    primary = proc.ai_client
    primary._call = MagicMock(side_effect=ValueError("content_policy_violation"))
    backup = MeteredAI()
    backup.model = "gpt-4o"
    backup._call = MagicMock(side_effect=[("", 100, 8192), KeyboardInterrupt()])
    proc.ai_client = FallbackAIClient(primary, [backup], MagicMock())
    result = proc.run()
    assert result.total_cost_usd == backup.calculate_cost(100, 8192)[0]
    assert result.interrupted and result.reused_tokens == 9000


def test_mismatch_skips_only_affected_book(tmp_path):
    seed(tmp_path)
    proc = custom_processor(tmp_path)
    proc.webdav.list_books.return_value.append(BookFile("续篇.epub", "/续篇.epub", ".epub", 1, datetime(2024, 1, 1)))
    proc.webdav.upload_file.return_value = True
    result = proc.run()
    assert (result.failed, result.success) == (1, 1)
    assert result.failed_books[0]["name"] == "旅程.epub"
    assert len(proc.ai_client.prompts_seen) == 5 and result.input_tokens + result.output_tokens == 10000


def test_digest_uses_only_effective_chapter_template_and_guide(tmp_path):
    proc = custom_processor(tmp_path)
    prompts = proc.prompt_templates
    config = proc.config.prompts.versions["v3"]
    config.chapterSummary_nonFiction = "正文\r\n{{richBlocksGuideBrief}}"
    prompts.prompts_dir = str(tmp_path)
    guide = tmp_path / "rich-blocks-guide.md"
    guide.write_text("甲\n## 各块写法（参考）\n说明", encoding="utf-8")
    first = prompts.chapter_digest("non-fiction", "zh")
    config.chapterSummary_nonFiction = "正文\n{{richBlocksGuideBrief}}"
    config.chapterSummary_fiction = config.overallSummary = "其他模板"
    guide.write_text("甲\n## 各块写法（参考）\n新说明", encoding="utf-8")
    assert prompts.chapter_digest("non-fiction", "zh") == first
    guide.write_text("乙", encoding="utf-8")
    assert prompts.chapter_digest("non-fiction", "zh") != first
