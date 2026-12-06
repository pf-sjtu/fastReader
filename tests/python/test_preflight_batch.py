"""
提取预检接入 BatchProcessor：整书阻断的书被跳过并写进批量报告的原因列；--dry-run 路径输出结论
（只 mock AI 与 WebDAV 网络边界，提取 / 预检 / 报告均为真实逻辑）
"""

import shutil
from datetime import datetime
from unittest.mock import patch

from conftest import build_epub, long_body
from src.cli.batch_processor import BatchProcessor
from src.cli.logger import Logger
from src.cli.models import BookFile
from test_cli_batch import FakeAI, make_config, run

GARBLED = ["第一章 出发", "第二章 途中"]


def garbled_epub(tmp_path):
    """每章正文约三成是 U+FFFD：整书阻断"""
    body = lambda t: long_body(t).replace("这是一段", "���������")  # noqa: E731
    return build_epub(tmp_path / "bad.epub", [(t, body(t)) for t in GARBLED], title="坏书")


def test_blocked_book_is_skipped_without_calling_ai(tmp_path):
    epub = garbled_epub(tmp_path)
    ai = FakeAI()
    result, webdav, _ = run(tmp_path, epub, ai)

    assert (result.total, result.success, result.failed, result.skipped) == (1, 0, 0, 1)
    assert ai.prompts_seen == []                      # 没发出任何模型请求
    webdav.upload_file.assert_not_called()
    assert result.skipped_books[0]["name"] == "旅程.EPUB"
    assert "全书乱码" in result.skipped_books[0]["reason"]


def test_report_has_reason_column(tmp_path):
    epub = garbled_epub(tmp_path)
    run(tmp_path, epub, FakeAI())
    report = next((tmp_path / "log").glob("batch_report_*.md")).read_text(encoding="utf-8")
    assert "## 预检跳过列表" in report
    assert "| 旅程.EPUB | 全书乱码" in report
    log = next((tmp_path / "log").glob("batch_progress_*.log")).read_text(encoding="utf-8")
    assert "提取预检未通过" in log


def test_clean_book_is_not_affected(tmp_path):
    epub = build_epub(tmp_path / "ok.epub", [(t, long_body(t)) for t in GARBLED], title="好书")
    result, webdav, _ = run(tmp_path, epub, FakeAI())
    assert (result.success, result.skipped) == (1, 0)
    assert result.skipped_books == []
    webdav.upload_file.assert_called_once()
    report = next((tmp_path / "log").glob("batch_report_*.md")).read_text(encoding="utf-8")
    assert "预检跳过列表" not in report


def test_dry_run_preflight_queue_reports_per_book_and_writes_nothing(tmp_path, capsys):
    bad = garbled_epub(tmp_path)
    # 章节要够长（≥200 字），否则会得到「过短」警告而不是「通过」
    good = build_epub(tmp_path / "ok.epub", [(t, long_body(t, paragraphs=10)) for t in GARBLED], title="好书")
    files = {"/books/bad.epub": bad, "/books/good.epub": good}
    books = [BookFile(name=p.split("/")[-1], path=p, extension=".epub", size=1, last_modified=datetime(2024, 1, 1))
             for p in files]
    config = make_config(tmp_path)
    with patch("src.cli.batch_processor.WebDAVClientWrapper") as webdav_cls, \
         patch("src.cli.batch_processor.create_ai_client", return_value=FakeAI()):
        webdav_cls.return_value.download_file.side_effect = lambda remote, local: bool(shutil.copy(files[remote], local))
        processor = BatchProcessor(config, Logger(log_dir=str(tmp_path / "log")))
        rows = processor.preflight_queue(books)

    lines = {b.name: line for b, line in rows}
    assert lines["bad.epub"].startswith("阻断：全书乱码")
    assert lines["good.epub"] == "通过"
    assert "bad.epub" in capsys.readouterr().out
    assert not (tmp_path / "out").exists()            # 不写 output/
