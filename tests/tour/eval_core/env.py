"""网关凭据：只读进程环境，缺什么报什么，不读 `.env` 或其它本机配置文件，不打印密钥。

注入方式：`envctl run -- uv run python tests/tour/eval_run.py ...`（env-manager 技能），或在 shell 里 export。
变量名（键名见 `.env.example`）：
  生成：EVAL_GEN_BASE_URL / EVAL_GEN_API_KEY / EVAL_GEN_MODEL（缺省回退旧键 VITE_TEST_LLM_*）
  评判：EVAL_JUDGE_MODEL 必填；EVAL_JUDGE_BASE_URL / EVAL_JUDGE_API_KEY 缺省沿用生成网关（同一网关多模型）
  评判协议：EVAL_JUDGE_API = openai-chat（缺省）| anthropic-messages | openai-responses
"""
from __future__ import annotations

import os
from dataclasses import dataclass


class MissingEnv(RuntimeError):
    """缺凭据：message 里只含变量名"""

    def __init__(self, names: list[str]):
        self.names = names
        super().__init__("缺少环境变量: " + ", ".join(names) + "（用 envctl 注入进程环境；脚本不会读取任何文件补救）")


@dataclass(frozen=True)
class Gateway:
    base_url: str
    api_key: str
    model: str
    api: str = "openai-chat"

    def __repr__(self) -> str:  # 防止日志里不小心带出密钥
        return f"Gateway(base_url={self.base_url!r}, model={self.model!r}, api={self.api!r}, api_key=***)"


def _first(env: dict, *names: str) -> str:
    for n in names:
        v = (env.get(n) or "").strip()
        if v:
            return v
    return ""


def gateway(role: str, model: str | None = None, env: dict | None = None) -> Gateway:
    """role 为 gen 或 judge；model 是命令行覆盖值。env 缺省取 os.environ（测试可注入）"""
    e = os.environ if env is None else env
    if role == "gen":
        base = _first(e, "EVAL_GEN_BASE_URL", "VITE_TEST_LLM_BASE_URL")
        key = _first(e, "EVAL_GEN_API_KEY", "VITE_TEST_LLM_API_KEY")
        mdl = model or _first(e, "EVAL_GEN_MODEL", "VITE_TEST_LLM_MODEL")
        names = ("EVAL_GEN_BASE_URL", "EVAL_GEN_API_KEY", "EVAL_GEN_MODEL")
        api = "openai-chat"
    elif role == "judge":
        base = _first(e, "EVAL_JUDGE_BASE_URL", "EVAL_GEN_BASE_URL", "VITE_TEST_LLM_BASE_URL")
        key = _first(e, "EVAL_JUDGE_API_KEY", "EVAL_GEN_API_KEY", "VITE_TEST_LLM_API_KEY")
        mdl = model or _first(e, "EVAL_JUDGE_MODEL")
        names = ("EVAL_JUDGE_BASE_URL", "EVAL_JUDGE_API_KEY", "EVAL_JUDGE_MODEL")
        api = _first(e, "EVAL_JUDGE_API") or "openai-chat"
    else:
        raise ValueError(role)
    missing = [n for n, v in zip(names, (base, key, mdl)) if not v]
    if missing:
        raise MissingEnv(missing)
    return Gateway(base, key, mdl, api)


def optional_price(env: dict | None = None) -> tuple[float | None, float | None]:
    """每百万 token 的美元单价（EVAL_PRICE_IN_PER_M / EVAL_PRICE_OUT_PER_M）；缺省为 None，估价时只给 token"""
    e = os.environ if env is None else env

    def f(name: str) -> float | None:
        try:
            return float(e[name]) if e.get(name) else None
        except ValueError:
            return None

    return f("EVAL_PRICE_IN_PER_M"), f("EVAL_PRICE_OUT_PER_M")
