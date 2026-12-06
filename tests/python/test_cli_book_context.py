"""
书级上下文快照（add-book-context-snapshot）：CLI 不实现，导出配置开启时启动告警并按关闭照常运行
"""

import textwrap
from unittest.mock import patch

import pytest

from src.cli.config import BOOK_CONTEXT_UNSUPPORTED, ConfigLoader, config_warnings, validate_config

BASE = """
webdavConfig:
  serverUrl: "https://dav.example.com/dav/"
  username: "user"
  password: "pass"
batch:
  sourcePath: "/books"
aiConfigManager:
  providers:
    - provider: openai
      apiKey: "k"
      model: "gpt-4o"
  currentModelId: 1
"""


def write(tmp_path, extra=""):
    path = tmp_path / "config.yaml"
    path.write_text(textwrap.dedent(BASE) + textwrap.dedent(extra), encoding="utf-8")
    return path


def load(path):
    config = ConfigLoader(str(path)).load()
    assert config is not None
    return config


@pytest.fixture(autouse=True)
def _no_dotenv(monkeypatch):
    from src.cli import main as main_mod
    monkeypatch.setattr(main_mod, "_load_env", lambda: None)


def test_default_off_no_warning(tmp_path):
    config = load(write(tmp_path))
    assert config.processing.bookContextSnapshot is False
    assert config_warnings(config) == []


def test_enabled_in_export_warns_but_validates(tmp_path):
    config = load(write(tmp_path, "processingOptions:\n  bookContextSnapshot: true\n"))
    assert config.processing.bookContextSnapshot is True
    assert config_warnings(config) == [BOOK_CONTEXT_UNSUPPORTED]
    # 只告警，不算校验错误
    assert validate_config(config) == []


def test_non_bool_value_treated_as_off(tmp_path):
    config = load(write(tmp_path, "processingOptions:\n  bookContextSnapshot: 'yes'\n"))
    assert config_warnings(config) == []


def test_main_logs_warning_and_runs(tmp_path, monkeypatch):
    from src.cli import main as main_mod
    from src.cli.models import BatchResult
    path = write(tmp_path, "processingOptions:\n  bookContextSnapshot: true\n")
    monkeypatch.setattr("sys.argv", ["fastreader", "batch", "-c", str(path)])
    warned = []
    monkeypatch.setattr(main_mod.Logger, "warning", lambda self, msg: warned.append(msg))
    with patch.object(main_mod, "BatchProcessor") as bp:
        bp.return_value.run.return_value = BatchResult(total=1, success=1)
        assert main_mod.main() == 0
    assert BOOK_CONTEXT_UNSUPPORTED in warned
