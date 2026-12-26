"""单书本轮的请求用量。断点历史只用于展示，不参与计价。"""
from contextvars import ContextVar
from threading import Lock


# 每个并发任务单独收集底层响应。分段、降级和备用模型可能让一次业务调用发出多次请求。
_responses: ContextVar[list[tuple[object, int, int]] | None] = ContextVar("responses", default=None)


def record_response(client, input_tokens: int, output_tokens: int) -> None:
    responses = _responses.get()
    if responses is not None:
        responses.append((client, input_tokens, output_tokens))


class RunUsage:
    def __init__(self):
        self._lock = Lock()
        self._by_client = {}
        self.input_tokens = self.output_tokens = 0
        self.reused_tokens: int | None = 0

    def call(self, method, *args, **kwargs):
        """优先按请求计量。仅返回汇总的客户端用业务结果补记，两种来源互斥。"""
        responses = []
        token = _responses.set(responses)
        try:
            result = method(*args, **kwargs)
            if not responses:
                if isinstance(result, tuple):  # 富内容块修复返回 (fixes, in, out)
                    responses.append((None, *result[1:]))
                else:
                    responses.append((None, result.input_tokens, result.output_tokens))
            return result
        finally:
            _responses.reset(token)
            with self._lock:
                for client, inp, out in responses:
                    self.input_tokens += inp
                    self.output_tokens += out
                    if inp or out:
                        counts = self._by_client.setdefault(client, [0, 0])
                        counts[0] += inp
                        counts[1] += out

    def reuse(self, entries: dict[str, dict]) -> None:
        """并发开始前按唯一断点键统计，任一章缺用量则无法给出准确合计。"""
        for entry in entries.values():
            inp, out = entry.get("input_tokens"), entry.get("output_tokens")
            if not all(type(v) is int and v >= 0 for v in (inp, out)) or inp + out == 0:
                self.reused_tokens = None
                return
            self.reused_tokens += inp + out

    def totals(self, client) -> dict:
        # 备用模型在完整返回前被中断时，兜底链尚无汇总。按实际响应方分组后各结算一次。
        usd = cny = 0.0
        for provider, counts in self._by_client.items():
            u, c = (provider if provider is not None else client).calculate_cost(*counts)
            usd += u
            cny += c
        return dict(input_tokens=self.input_tokens, output_tokens=self.output_tokens,
                    reused_tokens=self.reused_tokens, cost_usd=round(usd, 5), cost_cny=round(cny, 5))
