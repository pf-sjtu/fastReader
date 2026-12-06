"""被评配置：目前是章节总结的提示词版本（v2 / v3）。新增配置（如改过的提示词覆盖项）在这里登记。"""
from __future__ import annotations

from functools import lru_cache

from src.cli.config import PromptConfig
from src.cli.prompts import PromptTemplates, get_language_instruction

CONFIGS: dict[str, dict] = {
    "v2": {"prompt_version": "v2", "sidecar": False},
    "v3": {"prompt_version": "v3", "sidecar": True},  # v3 要求「正文 + juhua:meta 旁路」
}


@lru_cache(maxsize=None)
def _templates(version: str) -> PromptTemplates:
    return PromptTemplates(prompt_config=PromptConfig(currentVersion=version))


def known(name: str) -> bool:
    return name in CONFIGS


def expects_sidecar(name: str) -> bool:
    return bool(CONFIGS[name]["sidecar"])


def build_prompt(name: str, title: str, text: str, book_type: str, language: str = "zh") -> str:
    tpl = _templates(CONFIGS[name]["prompt_version"])
    return tpl.build_chapter_prompt(title, text, book_type) + "\n\n" + get_language_instruction(language)
