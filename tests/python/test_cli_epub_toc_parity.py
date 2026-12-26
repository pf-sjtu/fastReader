"""
epub-toc 切章与网页对齐：两份共用夹具（tests/fixtures/epub-toc、toc-outline）+ 选项校验 + 断点不重新付费。
网页侧对应 tests/services/epubTocParity.test.ts。
"""

import json
import shutil
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import pytest
from ebooklib import epub

from conftest import build_epub, long_body
from epub_toc_cases import build_fixture_epub, chars_close, digest, load_cases
from test_cli_batch import FakeAI, make_config
from src.cli.batch_processor import BatchProcessor
from src.cli.chapter_extractor import ChapterExtractorFactory, EPUBExtractor
from src.cli.checkpoint import SPLIT_VERSION, SPLIT_VERSION_KEY, ChapterCheckpoint
from src.cli.config import ConfigLoader, ProcessingConfig, validate_config
from src.cli.logger import Logger
from src.cli.models import BookFile
from src.cli.toc_outline import NavItem, build_outline_tree, classify_label, infer_outline, is_flat_toc

CASES = load_cases("epub-toc")["cases"]
OUTLINE = load_cases("toc-outline")


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_epub_toc_fixture(tmp_path, case):
    path = build_fixture_epub(tmp_path / "b.epub", case)
    opts = case["options"]
    extractor = ChapterExtractorFactory.create(
        path, "epub-toc", opts["epubTocDepth"],
        toc_restructure=opts["epubTocRestructure"], skip_non_essential=opts["skipNonEssentialChapters"])
    chapters = extractor.extract(path).chapters
    expected = case["expect"]["chapters"]
    assert [c.title for c in chapters] == [e["title"] for e in expected]
    for chapter, exp in zip(chapters, expected):
        d = digest(chapter.content)
        assert d["head"] == exp["head"] and d["tail"] == exp["tail"], chapter.title
        assert chars_close(d["chars"], exp["chars"]), (chapter.title, d["chars"], exp["chars"])
    for fragment in (case.get("cli") or {}).get("warningsInclude", []):
        assert any(fragment in w for w in extractor.warnings), extractor.warnings


def test_flat_unnumbered_makes_no_model_calls_and_warns(tmp_path):
    case = next(c for c in CASES if c["name"] == "flat-unnumbered")
    path = build_fixture_epub(tmp_path / "b.epub", case)
    extractor = EPUBExtractor("epub-toc", 1)
    chapters = extractor.extract(path).chapters
    assert len(chapters) == 35  # 按扁平切章
    assert sum("目录层级需 LLM 判定，CLI 按扁平处理，与网页可能不一致" in w for w in extractor.warnings) == 1


# ---- toc-outline 契约 ----

@pytest.mark.parametrize("label,kind", OUTLINE["classify"])
def test_classify_label(label, kind):
    assert classify_label(label) == kind


@pytest.mark.parametrize("case", OUTLINE["cases"], ids=[c["name"] for c in OUTLINE["cases"]])
def test_infer_outline(case):
    labels, exp = case["labels"], case["expect"]
    r = infer_outline(labels)
    assert is_flat_toc([NavItem(x, f"t.html#{i}") for i, x in enumerate(labels)]) == exp["flat"]
    assert r.levels == exp["levels"]
    assert (r.confident, r.llm_candidate, r.apply_without_llm) == (
        exp["confident"], exp["llmCandidate"], exp["applyWithoutLlm"])
    assert r.kinds == exp["kinds"]


def _tree(nodes):
    return [{"label": n.label, "boundary": n.boundary, "children": _tree(n.subitems)} for n in nodes]


@pytest.mark.parametrize("case", OUTLINE["trees"], ids=[c["name"] for c in OUTLINE["trees"]])
def test_build_outline_tree(case):
    toc = [NavItem(x, f"t.html#{i}") for i, x in enumerate(case["labels"])]
    tree = build_outline_tree(toc, case["levels"])
    assert (_tree(tree) if tree else None) == case["expect"]


# ---- 选项读取与校验 ----

def _processing(**kw):
    return ConfigLoader("unused.yaml")._parse_processing({"processingOptions": kw})


def test_options_default_true_and_read():
    assert (_processing().epubTocRestructure, _processing().skipNonEssentialChapters) == (True, True)
    p = _processing(epubTocRestructure=False, skipNonEssentialChapters=False)
    assert (p.epubTocRestructure, p.skipNonEssentialChapters) == (False, False)


@pytest.mark.parametrize("key", ["epubTocRestructure", "skipNonEssentialChapters"])
def test_non_bool_option_rejected(tmp_path, key):
    config = make_config(tmp_path)
    config.processing = ProcessingConfig(**{key: "maybe"})
    errors = validate_config(config)
    assert f"{key} 必须是 true 或 false" in errors


def test_skip_option_false_keeps_ack_in_normal_mode(tmp_path):
    path = build_epub(tmp_path / "b.epub", [("致谢", long_body("谢")), ("正文", long_body("文"))])
    assert [c.title for c in ChapterExtractorFactory.extract(path).chapters] == ["正文"]
    kept = ChapterExtractorFactory.extract(path, skip_non_essential=False).chapters
    assert [c.title for c in kept] == ["致谢", "正文"]


# ---- 断点：旧断点沿用旧切章；已有云端产物仍跳过 ----

def _anchor_book(tmp_path):
    """单个 spine 文件塞 3 章：旧切章得 1 章，新切章得 3 章"""
    case = next(c for c in CASES if c["name"] == "skip-ack-keep")
    return build_fixture_epub(tmp_path / "src.epub", case), case


def _processor(tmp_path, mode="epub-toc"):
    config = make_config(tmp_path)
    config.processing = ProcessingConfig(chapterDetectionMode=mode, outputLanguage="zh", skipNonEssentialChapters=False)
    return config


def test_new_checkpoint_carries_split_version(tmp_path):
    ck = ChapterCheckpoint(tmp_path / "c.json", "m", "v3", "t", "zh")
    assert ck.legacy_split is False
    ck.put(ck.key("a", "b"), "a", "s", 1, 1)
    data = json.loads((tmp_path / "c.json").read_text(encoding="utf-8"))
    assert data[SPLIT_VERSION_KEY] == SPLIT_VERSION
    assert len(ChapterCheckpoint(tmp_path / "c.json", "m", "v3", "t", "zh")) == 1


def _run_with_legacy_checkpoint(tmp_path, epub_path, legacy: bool, capsys, restart=False):
    config = _processor(tmp_path)
    ai = FakeAI()
    book = BookFile(name="旅程.EPUB", path="/books/旅程.EPUB", extension=".epub", size=1,
                    last_modified=datetime(2024, 1, 1))
    with patch("src.cli.batch_processor.WebDAVClientWrapper") as webdav_cls, \
         patch("src.cli.batch_processor.create_ai_client", return_value=ai):
        webdav = webdav_cls.return_value
        webdav.connect.return_value = True
        webdav.list_books.return_value = [book]
        webdav.list_cache_files.return_value = set()
        webdav.download_file.side_effect = lambda remote, local: bool(shutil.copy(epub_path, local))
        webdav.cache_path_for.side_effect = lambda b: f"/fastReader/{b.cache_file_name}"
        webdav.upload_file.return_value = True
        processor = BatchProcessor(config, Logger(log_dir=str(tmp_path / "log")))
        if legacy:
            # 模拟旧版本留下的断点：键按旧切章（每个 spine 文件一章）算出，文件里没有 splitVersion
            old = EPUBExtractor("epub-toc", 1, legacy_split=True).extract(epub_path).chapters
            ck = processor._checkpoint_for(book)
            for ch in old:
                ck.put(ck.key(ch.title, ch.content), ch.title, f"旧摘要:{ch.title}", 10, 5)
            raw = json.loads(ck.path.read_text(encoding="utf-8"))
            raw.pop(SPLIT_VERSION_KEY, None)
            ck.path.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            n_old = len(old)
        if restart:
            processor.checkpoint_policy = "restart"
            webdav.upload_file.return_value = False
        result = processor.run()
    out = capsys.readouterr().out
    return (result, ai, out, n_old) if legacy else (result, ai, out, None)


def test_legacy_checkpoint_resumes_with_zero_duplicate_calls(tmp_path, capsys):
    path, _ = _anchor_book(tmp_path)
    result, ai, out, n_old = _run_with_legacy_checkpoint(tmp_path, path, True, capsys)
    assert n_old == 1  # 旧切章：整个文件一章
    assert result.success == 1
    assert not [p for p in ai.prompts_seen if "章节内容" in p]  # 章节 0 次重复调用
    assert f"沿用旧切章以复用 {n_old} 章断点" in out


def test_restart_uses_current_split_with_legacy_original(tmp_path, capsys):
    path, case = _anchor_book(tmp_path)
    result, ai, out, _ = _run_with_legacy_checkpoint(tmp_path, path, True, capsys, restart=True)
    assert "沿用旧切章" not in out and result.reused_tokens == 0
    assert sum("章节内容" in p for p in ai.prompts_seen) == len(case["expect"]["chapters"]) == 3
    folder = Path(_processor(tmp_path).output.localDir) / ".checkpoints"
    original = json.loads((folder / "旅程.json").read_text(encoding="utf-8"))
    staged = json.loads((folder / "restart" / "旅程.json").read_text(encoding="utf-8"))
    assert SPLIT_VERSION_KEY not in original and staged[SPLIT_VERSION_KEY] == SPLIT_VERSION


def test_without_checkpoint_uses_anchor_split(tmp_path, capsys):
    path, case = _anchor_book(tmp_path)
    result, ai, out, _ = _run_with_legacy_checkpoint(tmp_path, path, False, capsys)
    assert result.success == 1
    assert sum("章节内容" in p for p in ai.prompts_seen) == len(case["expect"]["chapters"]) == 3
    assert "沿用旧切章" not in out


def test_skip_processed_still_skips_book_with_cloud_output(tmp_path):
    path, _ = _anchor_book(tmp_path)
    config = _processor(tmp_path)
    config.batch.skipProcessed = True
    ai = FakeAI()
    with patch("src.cli.batch_processor.WebDAVClientWrapper") as webdav_cls, \
         patch("src.cli.batch_processor.create_ai_client", return_value=ai):
        webdav = webdav_cls.return_value
        webdav.connect.return_value = True
        webdav.list_books.return_value = [BookFile(
            name="旅程.EPUB", path="/books/旅程.EPUB", extension=".epub", size=1, last_modified=datetime(2024, 1, 1))]
        webdav.list_cache_files.return_value = {"旅程-完整摘要.md"}
        result = BatchProcessor(config, Logger(log_dir=str(tmp_path / "log"))).run()
    assert (result.total, result.skipped) == (0, 1)
    assert ai.prompts_seen == []
    webdav.download_file.assert_not_called()
