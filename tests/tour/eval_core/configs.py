"""被评配置：目前是章节总结的提示词版本（v2 / v3）。新增配置（如改过的提示词覆盖项）在这里登记。"""
from __future__ import annotations

import json
from functools import lru_cache

from src.cli.config import PromptConfig
from src.cli.prompts import PromptTemplates, get_language_instruction, load_shared_text

_PURPOSES = json.loads(load_shared_text("reading-purposes.json"))

CONFIGS: dict[str, dict] = {
    "v2": {"prompt_version": "v2", "sidecar": False},
    "v3": {"prompt_version": "v3", "sidecar": True},  # v3 要求「正文 + juhua:meta 旁路」
    **{f"v3-{key}": {"prompt_version": "v3", "sidecar": True, "purpose": key}
       for key in _PURPOSES["purposes"]},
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
    chapter = tpl.build_chapter_prompt(title, text, book_type)
    # 默认 v3 两种模板均已内联标题与正文。预设只追加纯文本，在语言指令之前。
    if purpose := CONFIGS[name].get("purpose"):
        extra = _PURPOSES["purposes"][purpose].strip().replace("{{", "{ {")
        chapter += f"\n\n{_PURPOSES['header']}\n{extra}"
    return chapter + "\n\n" + get_language_instruction(language)
