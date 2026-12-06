"""模型客户端：真实网关（标准库 urllib）与确定性 Mock。

Mock 用于验证整条管线而不产生任何请求或费用：生成回复从提示词里取原句拼成（再掺一个原文没有的数字，
让「未找到」核验有东西可数），评判回复按提示词哈希给出带位置偏好的胜负。
"""
from __future__ import annotations

import hashlib
import json
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass

from src.cli.chapter_meta import META_MARK

from .budget import estimate_tokens
from .env import Gateway


@dataclass
class Reply:
    text: str
    tokens_in: int
    tokens_out: int


def strip_thinking(text: str) -> str:
    return re.sub(r"<think>[\s\S]*?</think>", "", text or "", flags=re.IGNORECASE).strip()


class ChatModel:
    """OpenAI 兼容 chat / Anthropic messages / OpenAI responses 三种协议（评判模型可能走后两种）"""

    def __init__(self, gw: Gateway, reasoning_effort: str | None = None, max_output: int | None = None, timeout: int = 900):
        self.gw, self.name = gw, gw.model
        self.reasoning_effort, self.max_output, self.timeout = reasoning_effort, max_output, timeout

    def _request(self, prompt: str) -> tuple[str, dict, dict]:
        base, key, api = self.gw.base_url.rstrip("/"), self.gw.api_key, self.gw.api
        if api == "anthropic-messages":
            payload = {"model": self.name, "max_tokens": self.max_output or 8000, "messages": [{"role": "user", "content": prompt}]}
            headers = {"x-api-key": key, "authorization": "Bearer " + key, "anthropic-version": "2023-06-01"}
            return base + "/v1/messages", payload, headers
        if api == "openai-responses":
            payload = {"model": self.name, "input": prompt, "max_output_tokens": self.max_output or 8000}
            return base + "/responses", payload, {"authorization": "Bearer " + key}
        payload = {"model": self.name, "messages": [{"role": "user", "content": prompt}], "temperature": 0.3}
        if self.max_output:
            payload["max_tokens"] = self.max_output
        if self.reasoning_effort:
            payload["reasoning_effort"] = self.reasoning_effort
        return base + "/chat/completions", payload, {"authorization": "Bearer " + key}

    def _parse(self, body: dict) -> tuple[str, int, int]:
        api = self.gw.api
        u = body.get("usage") or {}
        if api == "anthropic-messages":
            text = "".join(b.get("text", "") for b in body.get("content", []) if b.get("type") == "text")
            return text, u.get("input_tokens", 0) or 0, u.get("output_tokens", 0) or 0
        if api == "openai-responses":
            text = "".join(c.get("text", "") for o in body.get("output", []) for c in (o.get("content") or []) if c.get("type") == "output_text")
            return text, u.get("input_tokens", 0) or 0, u.get("output_tokens", 0) or 0
        msg = body["choices"][0]["message"].get("content") or ""
        total = u.get("total_tokens", 0) or 0
        tin = u.get("prompt_tokens", 0) or 0
        return msg, tin, (u.get("completion_tokens") or max(total - tin, 0))

    def ask(self, prompt: str) -> Reply:
        url, payload, extra = self._request(prompt)
        headers = {"Content-Type": "application/json", **extra}
        data = json.dumps(payload).encode("utf-8")
        last: Exception | None = None
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, data=data, headers=headers)
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    text, tin, tout = self._parse(json.loads(resp.read().decode("utf-8")))
                text = strip_thinking(text)
                if not text:  # 推理模型思考吃满输出上限时正文为空：不能当成「模型给了空答案」
                    raise RuntimeError("返回空内容")
                return Reply(text, tin or estimate_tokens(prompt), tout or estimate_tokens(text))
            except urllib.error.HTTPError as e:
                last = RuntimeError(f"HTTP {e.code}")
                if e.code in (408, 429, 500, 502, 503, 504):
                    time.sleep(20 * (attempt + 1))
                else:
                    break
            except Exception as e:  # noqa: BLE001 - 重试后仍失败再抛
                last = e
                time.sleep(2 * (attempt + 1))
        raise RuntimeError(f"模型调用失败: {last}")


_SENT = re.compile(r"[^。！？.!?\n]{20,140}[。！？.!?]")


class MockModel:
    """确定性假模型：name 形如 mock-a-gen / mock-b-judge（家族取 mock-a / mock-b）"""

    def __init__(self, name: str):
        self.name = name

    @staticmethod
    def _h(s: str) -> int:
        return int(hashlib.sha256(s.encode("utf-8")).hexdigest()[:8], 16)

    def ask(self, prompt: str) -> Reply:
        text = self._judge(prompt) if "盲评" in prompt[:200] or '"winner"' in prompt[:600] else self._summary(prompt)
        return Reply(text, estimate_tokens(prompt), estimate_tokens(text))

    def _judge(self, prompt: str) -> str:
        h = self._h(prompt)
        # 位置偏向：约六成选 B，剩下按哈希在 A / B / tie 里分
        w = "B" if h % 10 < 6 else ("A" if h % 10 < 9 else "tie")
        return json.dumps({"winner": w, "reason": "mock 评判"}, ensure_ascii=False)

    def _summary(self, prompt: str) -> str:
        h = self._h(prompt)
        sents = _SENT.findall(prompt[len(prompt) // 2 :]) or _SENT.findall(prompt) or ["这是一段占位原句，用来让核验有东西可对。"]
        n = 8 + h % 3  # 够长，才不会被评判当成「退化输出」跳过
        body = "\n\n".join(sents[i % len(sents)].strip() for i in range(n))
        body += f"\n\n本章共涉及 {7000 + h % 900} 处细节。"  # 原文里没有的数字：核验应计为未找到
        if h % 4 == 0:  # 偶发格式违规，覆盖违规计数路径
            body = "## 总结\n\n" + body
        if "juhua:meta" in prompt:
            body += f"\n\n{META_MARK}\n" + json.dumps({"entities": [{"name": "占位实体", "aliases": []}]}, ensure_ascii=False)
        return body
