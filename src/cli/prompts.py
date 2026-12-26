"""
Prompt 模板（与前端共享 src/services/prompts/config/v{2,3}-prompts.yaml）

- 模板来源优先级：配置文件 promptVersionConfig > 仓库内 YAML
- 支持 v2 / v3（默认 v3）：v1 已废弃，读到 v1 声明时告警并使用默认版本
- 输入组装与前端 aiService 对齐：章节摘要用「标题 + 原文」，关联/全书只喂章节摘要 JSON
- 模板渲染语义见 src/services/prompts/config/README.md；render_prompt 与前端 renderPrompt 等价
  （跨端用例 tests/fixtures/prompts/render-cases.json）
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from pathlib import Path
from typing import Optional

import yaml

# 前端 configStore 的 currentPromptVersion 默认值
DEFAULT_PROMPT_VERSION = "v3"  # 与前端 DEFAULT_PROMPT_VERSION 一致
SUPPORTED_PROMPT_VERSIONS = ("v2", "v3")

# 仓库内共享 YAML 目录（src/cli/ → src/services/prompts/config）
DEFAULT_PROMPTS_DIR = Path(__file__).resolve().parent.parent / "services" / "prompts" / "config"

# 后处理输入软上限（与前端 aiService.ts POST_PROCESS_* 一致）
POST_PROCESS_SOFT_LIMIT_CHARS = 200_000
POST_PROCESS_CONNECTIONS_SOFT_LIMIT = 50_000

# 语言指令：文本与前端 prompts/utils.ts getLanguageInstruction 一致；
# 唯一差异是 auto —— 前端跟随界面语言，CLI 跟随原书语言（约定 C8）
# 前端与 CLI 共用 config/language-instructions.json；auto 在前端由界面语言决定，CLI 用 autoNoUi 的双语指令
_LANG_TABLE: dict = json.loads((DEFAULT_PROMPTS_DIR / "language-instructions.json").read_text(encoding="utf-8-sig"))
LANGUAGE_INSTRUCTIONS = {**{k: v for k, v in _LANG_TABLE.items() if not k.startswith("_") and k != "autoNoUi"},
                         "auto": _LANG_TABLE["autoNoUi"]}
SHARED_STRINGS: dict = json.loads((DEFAULT_PROMPTS_DIR / "shared-strings.json").read_text(encoding="utf-8-sig"))

# 结果状态前缀（与前端 src/utils/resultStatus.ts RESULT_PREFIX 一致）
RESULT_PREFIX = {
    "chapterFailed": "【处理失败】",
    "chapterSkipped": "【已跳过】",
    "connectionsFailed": "【关联分析失败】",
    "overallFailed": "【全书总结失败】",
}

# 前端 aiService 在可用章节不足时直接返回的文案（不调用 AI）
CONNECTIONS_NOT_ENOUGH = "章节数量不足，无法分析关联。"
OVERALL_NO_CHAPTERS = "没有可用的章节摘要，无法生成全书总结。"


def failed_text(prefix: str, err: object) -> str:
    return f"{prefix}{err if err else '未知错误'}"


def is_placeholder_text(text: Optional[str]) -> bool:
    return bool(text) and any(text.startswith(p) for p in RESULT_PREFIX.values())


def is_usable_text(text: Optional[str]) -> bool:
    return bool(text) and bool(text.strip()) and not is_placeholder_text(text)


def get_language_instruction(language: str) -> str:
    return LANGUAGE_INSTRUCTIONS.get(language, LANGUAGE_INSTRUCTIONS["auto"])


def load_shared_text(name: str, prompts_dir: Optional[str] = None) -> str:
    """读取共享提示词文件（config/*.md）；自定义目录里没有就退回仓库默认，避免旧的自定义目录缺新文件"""
    for base in ([Path(prompts_dir)] if prompts_dir else []) + [DEFAULT_PROMPTS_DIR]:
        path = base / name
        if path.exists():
            return path.read_text(encoding="utf-8-sig").strip()
    raise FileNotFoundError(f"共享提示词不存在: {name}")


def load_yaml_prompts(version: str, prompts_dir: Optional[str] = None) -> dict:
    """读取共享 YAML（文件可能带 BOM，用 utf-8-sig）

    v1 模板已删除：未知版本入参读默认版本，保证旧配置仍能跑。
    """
    if version not in SUPPORTED_PROMPT_VERSIONS:
        logging.getLogger(__name__).warning(
            "提示词版本 %s 已废弃（仅支持 %s），将使用 %s 模板",
            version,
            "/".join(SUPPORTED_PROMPT_VERSIONS),
            DEFAULT_PROMPT_VERSION,
        )
        version = DEFAULT_PROMPT_VERSION
    base = Path(prompts_dir) if prompts_dir else DEFAULT_PROMPTS_DIR
    path = base / f"{version}-prompts.yaml"
    if not path.exists():
        raise FileNotFoundError(f"Prompt 模板不存在: {path}（可用 advanced.promptsDir 指定目录）")
    with open(path, "r", encoding="utf-8-sig") as f:
        data = yaml.safe_load(f) or {}
    if not isinstance(data, dict):
        raise ValueError(f"Prompt 模板格式错误: {path}")
    return data


def _truncate(text: str, max_len: int) -> str:
    s = (text or "").strip()
    if len(s) <= max_len:
        return s
    return s[: max(0, max_len - 1)] + "…"


def prepare_post_process_chapters(
    chapters: list[tuple[str, str]],
    soft_limit: int = POST_PROCESS_SOFT_LIMIT_CHARS,
) -> list[dict]:
    """(title, summary) → [{index, title, summary}]；只保留可用摘要，超软上限时按章均分截断"""
    valid = [(t, s.strip()) for t, s in chapters if is_usable_text(s)]
    full = [{"index": i + 1, "title": t, "summary": s} for i, (t, s) in enumerate(valid)]
    total = sum(len(c["summary"]) for c in full)
    if total <= soft_limit or not full:
        return full
    # 按章均分；不设每章保底（与前端 promptInputs 一致：保底会让小窗口模型超上限）
    per = max(1, soft_limit // len(full))
    return [{**c, "summary": _truncate(c["summary"], per)} for c in full]


_log = logging.getLogger(__name__)

_RICH_GUIDE_PLACEHOLDER = re.compile(r"\{\{\s*richBlocksGuide\s*\}\}")
_RICH_GUIDE_BRIEF_PLACEHOLDER = re.compile(r"\{\{\s*richBlocksGuideBrief\s*\}\}")
# 决策层与参考层的分界（与前端 richGuide.ts 的 REFERENCE_HEADING 逐字一致）
RICH_GUIDE_REFERENCE_HEADING = "## 各块写法（参考）"

# {{name}}，允许花括号内两侧空白；name 须以字母或下划线开头（与前端 PLACEHOLDER 一致）
_PLACEHOLDER = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")


def _replace_placeholders(template: str, values: dict) -> tuple[str, set, list]:
    """一次性替换已知占位符（值中的 {{…}} 不会被二次替换）；返回 (文本, 已用名, 未知名)"""
    used: set = set()
    unknown: list = []

    def sub(match: re.Match) -> str:
        name = match.group(1)
        if name not in values:
            if name not in unknown:
                unknown.append(name)
            return match.group(0)
        used.add(name)
        return str(values[name])

    return _PLACEHOLDER.sub(sub, template or ""), used, unknown


def render_prompt(template: str, variables: list[dict]) -> str:
    """渲染模板（语义与前端 renderPrompt 一致）

    variables: [{name, label, value, inline?}]，顺序即回退追加顺序
    1. 模板引用的已知占位符全部替换
    2. 未知占位符保留原样并告警
    3. 模板未引用的变量以「标签: 值」追加到末尾——每个变量恰好发送一次
    """
    rendered, used, unknown = _replace_placeholders(template, {v["name"]: v["value"] for v in variables})
    if unknown:
        _log.warning("[render_prompt] 模板含未知占位符，已原样保留: %s", ", ".join(unknown))
    appended = [
        v["label"] + ":" + (" " if v.get("inline") else "\n") + str(v["value"])
        for v in variables if v["name"] not in used
    ]
    if not appended:
        return rendered
    base = rendered.rstrip()
    return "\n\n".join(([base] if base else []) + appended)


def _json(data) -> str:
    """与前端 JSON.stringify 一致的紧凑 JSON"""
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def rich_guide_brief(guide: str) -> str:
    """只保留决策层（参考层从分界标题起到文末）；找不到分界标题就退回全文，不给出半截说明"""
    at = guide.find(RICH_GUIDE_REFERENCE_HEADING)
    return guide[:at].strip() if at > 0 else guide


class PromptTemplates:
    """Prompt 模板管理器"""

    def __init__(self, prompt_config=None, prompts_dir: Optional[str] = None):
        """
        Args:
            prompt_config: config.PromptConfig（含用户导出的 promptVersionConfig 与 currentVersion）
            prompts_dir: 共享 YAML 目录覆盖（CLI 打包场景）
        """
        self.prompt_config = prompt_config
        self.prompts_dir = prompts_dir
        version = getattr(prompt_config, "currentVersion", "") or DEFAULT_PROMPT_VERSION
        if version not in SUPPORTED_PROMPT_VERSIONS:
            logging.getLogger(__name__).warning(
                "配置声明的提示词版本 %s 已废弃，改用 %s", version, DEFAULT_PROMPT_VERSION
            )
            version = DEFAULT_PROMPT_VERSION
        self.version = version
        self._yaml: Optional[dict] = None

    def _legacy_default(self, prompt_type: str, is_fiction: bool) -> str:
        """v2 内置默认文本（读不到 v2 文件就当没有，即不会误判为「等于默认」）"""
        try:
            data = load_yaml_prompts("v2", self.prompts_dir)
        except (FileNotFoundError, ValueError):
            return ""
        if prompt_type == "chapterSummary":
            return (data.get("chapterSummary") or {}).get("fiction" if is_fiction else "nonFiction", "") or ""
        return data.get(prompt_type, "") or ""

    def _yaml_prompts(self) -> dict:
        if self._yaml is None:
            self._yaml = load_yaml_prompts(self.version, self.prompts_dir)
        return self._yaml

    def get_prompt(self, prompt_type: str, book_type: str = "non-fiction") -> str:
        """prompt_type: chapterSummary / connectionAnalysis / overallSummary"""
        is_fiction = book_type == "fiction"
        # 1. 配置文件中的自定义模板
        versions = getattr(self.prompt_config, "versions", None) or {}
        # 旧配置（v2 时代导出）里的自定义模板只存在 v2 条目下：默认升到 v3 后仍然生效，
        # 它们不含 JSON 旁路，clean_chapter_summary 会照常处理
        vc = versions.get(self.version)
        from_legacy = False
        if vc is None and self.version != "v2":
            vc = versions.get("v2")
            from_legacy = vc is not None
        if vc is not None:
            if prompt_type == "chapterSummary":
                custom = vc.chapterSummary_fiction if is_fiction else vc.chapterSummary_nonFiction
            else:
                custom = getattr(vc, prompt_type, "")
            # 旧导出里没改过的条目就是 v2 默认全文：不算自定义，应跟随当前默认（v3），
            # 否则 CLI 嘴上说 v3、实际一直在用旧 v2 文本（前端导入时同样按 v2 基线求覆盖项）
            if custom and not (from_legacy and custom == self._legacy_default(prompt_type, is_fiction)):
                return custom
        # 2. 共享 YAML
        data = self._yaml_prompts()
        if prompt_type == "chapterSummary":
            return (data.get("chapterSummary") or {}).get("fiction" if is_fiction else "nonFiction", "")
        return data.get(prompt_type, "") or ""

    def format_prompt(self, template: str, **kwargs) -> str:
        """仅替换占位符（不追加）"""
        return _replace_placeholders(template, kwargs)[0]

    # ---- 输入组装（对齐前端 aiService）----

    def expand_rich_guide(self, template: str) -> str:
        """把模板里的 {{richBlocksGuide}} / {{richBlocksGuideBrief}} 预展开成「富内容块能力说明」
        （与前端 expandRichGuide 同语义）；精简版只保留决策层、不含语法参考。
        没有占位符（用户自定义的旧提示词）就原样返回，不追加"""
        if not _RICH_GUIDE_PLACEHOLDER.search(template or "") and not _RICH_GUIDE_BRIEF_PLACEHOLDER.search(template or ""):
            return template
        guide = load_shared_text("rich-blocks-guide.md", self.prompts_dir)
        brief = rich_guide_brief(guide)
        out = _RICH_GUIDE_PLACEHOLDER.sub(lambda _m: guide, template)
        return _RICH_GUIDE_BRIEF_PLACEHOLDER.sub(lambda _m: brief, out)

    def chapter_digest(self, book_type: str, language: str) -> str:
        """只比较本书生效的章节模板、展开的指南和系统语言指令，正文由断点旧键覆盖。"""
        template = self.build_chapter_prompt("{{title}}", "{{content}}", book_type)
        data = _json([get_language_instruction(language), template.replace("\r\n", "\n")])
        return hashlib.sha256(data.encode("utf-8")).hexdigest()

    def build_chapter_prompt(self, title: str, content: str, book_type: str, hint: Optional[str] = None) -> str:
        template = self.expand_rich_guide(self.get_prompt("chapterSummary", book_type))
        if hint:
            # 定向重写：上一次输出的问题说明追加在模板之后（与前端 aiService.summarizeChapter 同一文案）
            template = f"{template}\n\n{SHARED_STRINGS['rewriteHeader']}\n{hint}"
        return render_prompt(template, [
            {"name": "title", "label": "章节标题", "value": title, "inline": True},
            {"name": "content", "label": "章节内容", "value": content},
        ])

    def build_rich_repair_prompt(self, items: list[dict]) -> str:
        """富内容块修复提示词：模板是前后端共用的 config/rich-repair.md"""
        template = load_shared_text("rich-repair.md", self.prompts_dir)
        return render_prompt(template, [{"name": "blocks", "label": "待修复的块", "value": _json(items)}])

    def build_connections_prompt(self, chapters_json: list[dict]) -> str:
        return render_prompt(self.get_prompt("connectionAnalysis"), [
            {"name": "chapterSummaries", "label": "已处理的章节列表", "value": _json(chapters_json)},
        ])

    def build_overall_prompt(self, book_title: str, chapters_json: list[dict], connections: str,
                             connections_limit: int = POST_PROCESS_CONNECTIONS_SOFT_LIMIT) -> str:
        return render_prompt(self.get_prompt("overallSummary"), [
            {"name": "bookTitle", "label": "书名", "value": book_title, "inline": True},
            {"name": "chapterInfo", "label": "已处理的章节列表", "value": _json(chapters_json)},
            {"name": "connections", "label": "章节关联分析",
             "value": _truncate(connections or "", connections_limit)},
        ])


def resolve_prompts_dir(configured: str = "") -> Optional[str]:
    """配置 > 环境变量 FASTREADER_PROMPTS_DIR > 仓库默认"""
    return configured or os.environ.get("FASTREADER_PROMPTS_DIR") or None
