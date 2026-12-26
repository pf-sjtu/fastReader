"""
AI 客户端
负责与 AI API 交互，处理章节内容

Prompt 组装统一走 prompts.PromptTemplates（与前端共享 YAML），
各 provider 只实现一次底层调用 _call；重试/超时/错误归一在基类完成。
"""

import json
import re
from typing import Optional
from dataclasses import dataclass

from .chapter_meta import split_chapter_meta
from .rich_blocks import strip_rich_blocks
from .models import ChapterInfo
from .logger import Logger
from .model_budget import (  # noqa: F401  parse_max_tokens_cap / resolve_max_output_tokens 供旧调用方从此处导入
    MAX_CAP_BACKOFFS, MIN_OUTPUT_TOKENS, estimate_prompt_tokens, is_max_tokens_param_error,
    is_temperature_param_error, next_output_cap, parse_max_tokens_cap, resolve_input_budget,
    resolve_max_output_tokens, resolve_post_process_limits, split_by_budget,
)
from .structured import RICH_REPAIR_FORMAT, initial_tier, is_structured_format_error
from .model_quirks import QuirkStore, quirk_key
from .prompts import (
    PromptTemplates,
    RESULT_PREFIX,
    CONNECTIONS_NOT_ENOUGH,
    OVERALL_NO_CHAPTERS,
    get_language_instruction,
    prepare_post_process_chapters,
)
from .retry import RetryPolicy, call_with_retry
from .run_usage import record_response

__all__ = [
    "AIResponse", "AIClient", "GeminiClient", "OpenAIClient", "PromptTemplates",
    "create_ai_client", "calculate_cost", "MODEL_PRICING",
]

# AI 模型定价（每百万 Token 美元），与前端 metadataFormatter.ts MODEL_PRICING 保持一致
MODEL_PRICING = {
    # Gemini models
    'gemini-1.5-pro': {'input': 1.25, 'output': 18.75},
    'gemini-1.5-flash': {'input': 0.075, 'output': 1.125},
    'gemini-1.0-pro': {'input': 0.5, 'output': 1.5},
    # OpenAI models
    'gpt-4o': {'input': 5.0, 'output': 15.0},
    'gpt-4o-mini': {'input': 0.15, 'output': 0.6},
    'gpt-4': {'input': 30.0, 'output': 60.0},
    'gpt-3.5-turbo': {'input': 0.5, 'output': 1.5},
    # Ollama（本地模型，通常免费）
    'llama3': {'input': 0, 'output': 0},
    'llama3.1': {'input': 0, 'output': 0},
    'qwen2': {'input': 0, 'output': 0},
    # 302.ai（OpenAI 兼容定价）
    'openai/gpt-4o': {'input': 5.0, 'output': 15.0},
    'openai/gpt-4o-mini': {'input': 0.15, 'output': 0.6},
}
# 未登记模型不再拿别的模型估价（曾按 gemini-1.5-pro，系统性失真）：费用记 0，由 is_priced() 区分。
# 需要准确费用时在配置里用 ai.pricing 显式给单价。
FALLBACK_PRICING_MODEL = None

DEFAULT_TIMEOUT = 120.0
DEFAULT_EXCHANGE_RATE = 7.0
# 模型元数据缺失时的单次输出上限。推理模型的「思考」也算输出 token：4096 对长章节偏紧
DEFAULT_MAX_OUTPUT_TOKENS = 8192
# 输出上限 / 报错上限解析规则在 model_budget.py（与前端 services/ai/outputBudget.ts 同语义）
# 前端 aiService.summarizeChapter：内容不足 100 字视为非实质章节，直接跳过不调用 AI
MIN_CHAPTER_CHARS = 100
SKIPPED_SHORT_TEXT = f"{RESULT_PREFIX['chapterSkipped']}内容太短，可能是非实质性章节"


_LEADING_THINK = re.compile(r"^\s*<(think|thinking|reasoning)>[\s\S]*?</\1>\s*", re.I)
_UNCLOSED_THINK = re.compile(r"^\s*<(think|thinking|reasoning)>", re.I)


def strip_thinking(content: str) -> str:
    """剥掉开头混进正文的 <think>…</think>（语义与前端 services/ai/stripThinking.ts 一致）。

    未闭合的开头思考块视为整段都是思考，返回空串，由上层按「AI 返回空内容」失败重试。
    """
    if not content:
        return content
    out = content
    for _ in range(5):
        if not _LEADING_THINK.match(out):
            break
        out = _LEADING_THINK.sub("", out, count=1)
    if _UNCLOSED_THINK.match(out):
        return ""
    return out


def is_priced(model: str) -> bool:
    """模型是否有登记单价（无单价时费用记 0，报告里应标「未计价」）"""
    return model in MODEL_PRICING


def calculate_cost(model: str, input_tokens: int, output_tokens: int,
                   exchange_rate: float = DEFAULT_EXCHANGE_RATE) -> tuple[float, float]:
    """计算费用 (USD, CNY)，保留 5 位小数（与前端一致）；未登记单价的模型返回 (0, 0)"""
    pricing = MODEL_PRICING.get(model)
    if not pricing:
        return 0.0, 0.0
    cost_usd = (pricing['input'] / 1_000_000) * input_tokens + \
               (pricing['output'] / 1_000_000) * output_tokens
    cost_cny = cost_usd * exchange_rate
    return round(cost_usd, 5), round(cost_cny, 5)


@dataclass
class AIResponse:
    """AI 响应"""
    success: bool
    content: str
    input_tokens: int = 0
    output_tokens: int = 0
    error: Optional[str] = None
    skipped: bool = False


class AIClient:
    """AI 客户端基类：子类只需实现 _call"""

    MODEL_PRICING = MODEL_PRICING

    def __init__(self, config, logger: Logger, prompt_templates: PromptTemplates = None,
                 retry_policy: Optional[RetryPolicy] = None,
                 timeout: float = DEFAULT_TIMEOUT,
                 exchange_rate: float = DEFAULT_EXCHANGE_RATE,
                 quirks: Optional[QuirkStore] = None):
        self.config = config
        self.logger = logger
        self.model = config.model
        self.temperature = config.temperature
        self.prompts = prompt_templates or PromptTemplates()
        self.retry_policy = retry_policy or RetryPolicy()
        self.timeout = timeout
        self.exchange_rate = exchange_rate
        # 运行中学到并「验证成功」的服务商参数怪癖（真实上限 / 参数名 / 不支持温度 / 不支持思考）：
        # 整批复用；配置了 FASTREADER_SERVER_URL 时与浏览器共用后端 state:modelQuirks 存档
        self.quirks = quirks or QuirkStore()
        self.quirk_key = quirk_key(getattr(config, 'providerId', '') or '', getattr(config, 'apiUrl', '') or '', self.model)
        learned = self.quirks.get(self.quirk_key)
        # 目录明确不支持 / 已验证不支持 则不发
        self.send_temperature = getattr(config, 'supportsTemperature', None) is not False and not learned.get('noTemperature')
        self.supports_reasoning = getattr(config, 'supportsReasoning', None) is not False and not learned.get('noReasoning')
        self.learned_output_cap: Optional[int] = learned.get('outputCap')
        # OpenAI 推理模型只认 max_completion_tokens；None 表示不发该参数
        self.token_param: Optional[str] = learned.get('tokenParam', 'max_tokens')
        # 结构化输出档位：schema 被拒 → 只用 json 模式；json 也被拒 → 不带（与前端同策略，浏览器学到的也能用）
        self.no_json_schema = bool(learned.get('noJsonSchema'))
        self.no_structured = bool(learned.get('noStructured'))

    def _remember(self, patch: dict) -> None:
        """记住一条已验证成功的经验（本批生效；配置了后端则上报，服务端单调合并）"""
        if 'outputCap' in patch:
            self.learned_output_cap = min(self.learned_output_cap or patch['outputCap'], patch['outputCap'])
        if 'tokenParam' in patch:
            self.token_param = patch['tokenParam']
        if patch.get('noTemperature'):
            self.send_temperature = False
        if patch.get('noReasoning'):
            self.supports_reasoning = False
        if patch.get('noJsonSchema'):
            self.no_json_schema = True
        if patch.get('noStructured'):
            self.no_structured = True
        self.quirks.remember(self.quirk_key, patch)

    def get_pricing(self) -> Optional[dict]:
        """获取模型定价：配置里的单价（2.0.0 的 models[].meta）优先，其次内置表；未登记返回 None"""
        inp = getattr(self.config, 'inputCost', None)
        out = getattr(self.config, 'outputCost', None)
        if isinstance(inp, (int, float)) and isinstance(out, (int, float)):
            return {'input': float(inp), 'output': float(out)}
        return MODEL_PRICING.get(self.model)

    def calculate_cost(self, input_tokens: int, output_tokens: int) -> tuple:
        """计算处理费用（使用配置的汇率）；优先用配置里的单价"""
        pricing = self.get_pricing()
        if not pricing:
            return 0.0, 0.0
        usd = (pricing['input'] / 1_000_000) * input_tokens + (pricing['output'] / 1_000_000) * output_tokens
        return round(usd, 5), round(usd * self.exchange_rate, 5)

    # ---- 底层调用 ----

    def _call(self, prompt: str, system: str, max_tokens: int, low_reasoning: bool = False,
              fmt: Optional[dict] = None) -> tuple[str, int, int]:
        """返回 (content, input_tokens, output_tokens)；失败直接抛 SDK 异常。

        fmt：格式化请求的结构化输出声明 {name, schema?}（见 structured.py）；不带 = 普通文本请求。

        low_reasoning：请求服务商少花推理 token（OpenAI 兼容端点用 reasoning_effort=low，
        不支持的服务商由实现自行忽略）。只在「推理把输出预算吃光」后的补救重试里用。
        """
        raise NotImplementedError

    def _call_once(self, prompt: str, system: str, max_tokens: int, low_reasoning: bool,
                   fmt: Optional[dict] = None) -> tuple[str, int, int]:
        extra = {'fmt': fmt} if fmt else {}  # 只在需要时传，保持旧子类 / 测试替身的签名可用

        def attempt():
            tokens = min(max_tokens, self.learned_output_cap) if self.learned_output_cap else max_tokens
            backoffs = 0
            while True:
                try:
                    result = self._call(prompt, system, tokens, low_reasoning, **extra)
                except Exception as e:
                    # 输出上限被拒：报错里有可信上限用它，否则 ×0.8 退避；单次请求最多 3 次
                    status = getattr(e, 'status_code', None)
                    cap = next_output_cap(status, str(e), tokens) if backoffs < MAX_CAP_BACKOFFS else None
                    if not cap:
                        # 退避后仍报同类错误 / 非上限类错误：按失败处理，本次试探值不存档
                        raise
                    backoffs += 1
                    self.logger.warning(
                        f"{type(self).__name__}: 输出上限 {tokens} 被拒，改用 {cap} 重试（第 {backoffs}/{MAX_CAP_BACKOFFS} 次）")
                    tokens = cap
                    continue
                record_response(self, result[1], result[2])
                if backoffs:
                    # 降级后成功：经验已验证，记住并存档
                    self._remember({'outputCap': tokens})
                return result
        return call_with_retry(
            attempt,
            self.retry_policy,
            operation=f"{type(self).__name__} 调用",
            on_retry=self.logger.warning,
        )

    def max_output_tokens(self, prompt: str, system: str = '') -> tuple[int, bool]:
        """本次请求的输出上限，以及它是否已是模型最大值（是则补救重试不再翻倍）"""
        resolved = resolve_max_output_tokens(
            getattr(self.config, 'maxOutputTokens', None),
            getattr(self.config, 'contextWindow', None),
            estimate_prompt_tokens(prompt, system),
        )
        return (resolved, True) if resolved else (DEFAULT_MAX_OUTPUT_TOKENS, False)

    def _generate(self, prompt: str, language: str, max_tokens: Optional[int] = None,
                  fmt: Optional[dict] = None) -> AIResponse:
        system = get_language_instruction(language)
        at_model_max = False
        if max_tokens is None:
            max_tokens, at_model_max = self.max_output_tokens(prompt, system)
        in_tok = out_tok = 0
        try:
            content, in_tok, out_tok = self._call_once(prompt, system, max_tokens, False, fmt)
            # 推理模型可能把整个输出预算都花在思考上：内容为空、输出 token 顶满上限。
            # 实测 MiniMax-M3.1-Flash 对 4.8 万字单章：reasoning=4095/4096、content 为空。
            # 补救一次：降低推理强度；预算未到模型上限时再翻倍。token 两次都计入（都已计费）。
            if not (content or '').strip() and out_tok >= max_tokens * 0.95:
                retry_tokens = max_tokens if at_model_max else max_tokens * 2
                self.logger.warning(
                    f"{type(self).__name__}: 输出预算 {max_tokens} 被推理耗尽，以 {retry_tokens} 并降低推理强度重试"
                )
                content, in2, out2 = self._call_once(prompt, system, retry_tokens, True, fmt)
                in_tok, out_tok = in_tok + in2, out_tok + out2
        except Exception as e:
            self.logger.error(f"{type(self).__name__} API 调用失败: {e}")
            return AIResponse(success=False, content='', error=str(e),
                              input_tokens=in_tok, output_tokens=out_tok)
        if not (content or '').strip():
            return AIResponse(success=False, content='', error="AI 返回空内容",
                              input_tokens=in_tok, output_tokens=out_tok)
        return AIResponse(success=True, content=content, input_tokens=in_tok, output_tokens=out_tok)

    # ---- 业务方法 ----

    # 超长章节分段的最大递归层数（与前端 aiService MAX_SEGMENT_DEPTH 一致）
    MAX_SEGMENT_DEPTH = 3

    def _input_budget(self) -> Optional[int]:
        return resolve_input_budget(getattr(self.config, 'contextWindow', None),
                                    getattr(self.config, 'maxOutputTokens', None))

    def _post_process_limits(self) -> dict:
        return resolve_post_process_limits(getattr(self.config, 'contextWindow', None),
                                           getattr(self.config, 'maxOutputTokens', None))

    def _summarize_long(self, title: str, content: str, book_type: str, language: str,
                        depth: int = 0, hint: Optional[str] = None) -> AIResponse:
        """正文超出模型输入预算：按段落切分 → 每段同一提示词总结 → 再用同一提示词合并（与前端同语义）"""
        budget = self._input_budget()
        template_len = len(self.prompts.build_chapter_prompt('', '', book_type, hint))
        room = max(budget - template_len, 1000) if budget else None
        if not room or len(content) <= room or depth >= self.MAX_SEGMENT_DEPTH:
            return self._generate(self.prompts.build_chapter_prompt(title, content, book_type, hint), language)

        parts = split_by_budget(content, room)
        self.logger.info(f"「{title}」{len(content)} 字超出模型输入预算 {room}，分 {len(parts)} 段总结后合并")
        partials: list[str] = []
        in_tok = out_tok = 0
        for i, part in enumerate(parts, 1):
            r = self._generate(self.prompts.build_chapter_prompt(f"{title}（第 {i}/{len(parts)} 部分）", part, book_type, hint),
                               language)
            in_tok += r.input_tokens
            out_tok += r.output_tokens
            if not r.success:
                # 任一段失败即整章失败（与普通章节一致，由上层计入失败章节、可续跑）
                return AIResponse(success=False, content='', error=f"分段 {i}/{len(parts)} 失败: {r.error}",
                                  input_tokens=in_tok, output_tokens=out_tok)
            # 分段总结的 JSON 旁路不能混进「章节内容」再喂给合并那一轮
            partials.append(f"【第 {i}/{len(parts)} 部分总结】\n{strip_rich_blocks(split_chapter_meta(r.content)[0])}")
        merged = self._summarize_long(f"{title}（由 {len(parts)} 段分段总结合并）", "\n\n".join(partials),
                                      book_type, language, depth + 1, hint)
        merged.input_tokens += in_tok
        merged.output_tokens += out_tok
        return merged

    def summarize_chapter(self, chapter: ChapterInfo, book_type: str, language: str,
                          hint: Optional[str] = None) -> AIResponse:
        """总结章节（原文过短则直接标记跳过；超出模型输入预算则自动分段总结再合并）。
        hint：定向重写时的「上一次输出的问题说明」"""
        if len((chapter.content or '').strip()) < MIN_CHAPTER_CHARS:
            return AIResponse(success=True, content=SKIPPED_SHORT_TEXT, skipped=True)
        return self._summarize_long(chapter.title, chapter.content, book_type, language, hint=hint)

    def analyze_connections(self, chapters: list[tuple[str, str]], language: str) -> AIResponse:
        """分析章节关联；chapters 为 (标题, 章节摘要)，只使用可用摘要"""
        items = prepare_post_process_chapters(chapters, self._post_process_limits()['chapters'])
        if len(items) < 2:
            return AIResponse(success=True, content=CONNECTIONS_NOT_ENOUGH)
        return self._generate(self.prompts.build_connections_prompt(items), language)

    def generate_overall_summary(self, title: str, chapters: list[tuple[str, str]],
                                 connections: str, language: str) -> AIResponse:
        """生成全书总结；chapters 为 (标题, 章节摘要)"""
        limits = self._post_process_limits()
        items = prepare_post_process_chapters(chapters, limits['chapters'])
        if not items:
            return AIResponse(success=True, content=OVERALL_NO_CHAPTERS)
        prompt = self.prompts.build_overall_prompt(title, items, connections, limits['connections'])
        return self._generate(prompt, language)

    def repair_rich_blocks(self, items: list[dict], language: str) -> tuple[list[dict], int, int]:
        """富内容块统一修复：一批坏块一次调用，只回传 {id, code}（与前端 aiService.repairRichBlocks 同语义）。
        返回 (fixes, input_tokens, output_tokens)；解析不出来返回空列表，调用失败抛异常由上层吞掉。"""
        r = self._generate(self.prompts.build_rich_repair_prompt(items), language, fmt=RICH_REPAIR_FORMAT)
        if not r.success:
            raise RuntimeError(r.error or '坏块修复失败')
        raw = r.content
        m = re.search(r"\{[\s\S]*\}", raw)
        fixes: list[dict] = []
        try:
            data = json.loads(m.group(0)) if m else {}
            for f in data.get('fixes') or []:
                if isinstance(f, dict) and isinstance(f.get('id'), int) and not isinstance(f.get('id'), bool):
                    fixes.append({'id': f['id'], 'code': f['code'] if isinstance(f.get('code'), str) else None})
        except ValueError:
            fixes = []
        return fixes, r.input_tokens, r.output_tokens


class GeminiClient(AIClient):
    """Gemini API 客户端"""

    def __init__(self, config, logger: Logger, prompt_templates: PromptTemplates = None, **kwargs):
        super().__init__(config, logger, prompt_templates, **kwargs)
        self.api_key = config.apiKey
        self._client = None

    def _get_client(self):
        if self._client is None:
            try:
                from google import genai
            except ImportError as e:
                raise RuntimeError("未安装 google-genai 库") from e
            # http_options.timeout 单位为毫秒
            self._client = genai.Client(
                api_key=self.api_key,
                http_options={'timeout': int(self.timeout * 1000)},
            )
        return self._client

    def _call(self, prompt: str, system: str, max_tokens: int, low_reasoning: bool = False,
              fmt: Optional[dict] = None) -> tuple[str, int, int]:
        # Gemini 无对应的推理强度参数：low_reasoning 只靠调用方翻倍的 max_tokens 生效
        # 格式化请求：response_mime_type + response_json_schema → 仅 response_mime_type → 不带（与前端 geminiProvider 同策略）
        tier = initial_tier(fmt, self.no_json_schema, self.no_structured)
        tentative: dict = {}
        response = None
        for _ in range(3):
            config = {
                **({'temperature': self.temperature} if self.send_temperature else {}),
                'max_output_tokens': max_tokens,
                'system_instruction': system,
                **({'response_mime_type': 'application/json'} if tier else {}),
                **({'response_json_schema': fmt['schema']} if tier == 'schema' and fmt else {}),
            }
            try:
                response = self._get_client().models.generate_content(model=self.model, contents=prompt, config=config)
                break
            except Exception as e:  # noqa: BLE001 —— SDK 异常类型随版本变化，按状态码 + 正文判断
                status = getattr(e, 'code', None) or getattr(e, 'status_code', None)
                if not (tier and is_structured_format_error(status, str(e))):
                    raise
                if tier == 'schema':
                    tier = 'json'
                    tentative['noJsonSchema'] = True
                    self.logger.warning(f"{self.model} 不支持 response_json_schema，退回仅 JSON MIME 重试")
                else:
                    tier = None
                    tentative['noStructured'] = True
                    self.logger.warning(f"{self.model} 不支持 JSON 输出参数，退回纯提示词约束重试")
        if response is None:
            raise RuntimeError("结构化输出降级重试耗尽")
        if tentative:
            self._remember(tentative)
        content = getattr(response, 'text', None) or ''
        usage = getattr(response, 'usage_metadata', None)
        in_tok = getattr(usage, 'prompt_token_count', 0) or 0
        out_tok = getattr(usage, 'candidates_token_count', 0) or 0
        return content, in_tok, out_tok


class OpenAIClient(AIClient):
    """OpenAI 兼容 API 客户端（包括自定义端点和 302.ai）"""

    def __init__(self, config, logger: Logger, prompt_templates: PromptTemplates = None, **kwargs):
        super().__init__(config, logger, prompt_templates, **kwargs)
        self.api_key = config.apiKey
        self.api_url = config.apiUrl.rstrip('/') if config.apiUrl else 'https://api.openai.com/v1'
        self._client = None

    def _get_client(self):
        if self._client is None:
            try:
                from openai import OpenAI
            except ImportError as e:
                raise RuntimeError("未安装 openai 库") from e
            # 重试由统一 helper 负责，SDK 内置重试关闭以免叠加
            self._client = OpenAI(
                api_key=self.api_key,
                base_url=self.api_url,
                timeout=self.timeout,
                max_retries=0,
            )
        return self._client

    def _call(self, prompt: str, system: str, max_tokens: int, low_reasoning: bool = False,
              fmt: Optional[dict] = None) -> tuple[str, int, int]:
        # 格式化请求：json_schema(strict) → json_object → 不带（与前端 openaiProvider 同策略）
        tier = initial_tier(fmt, self.no_json_schema, self.no_structured)

        def build(with_reasoning: bool) -> dict:
            kwargs = dict(
                model=self.model,
                messages=[
                    {"role": "system", "content": system},
                    {"role": "user", "content": prompt},
                ],
            )
            if self.token_param:
                kwargs[self.token_param] = max_tokens
            if self.send_temperature:
                kwargs["temperature"] = self.temperature
            if with_reasoning:
                kwargs["reasoning_effort"] = "low"
            if tier == 'schema' and fmt:
                kwargs["response_format"] = {"type": "json_schema",
                                             "json_schema": {"name": fmt["name"], "strict": True, "schema": fmt["schema"]}}
            elif tier == 'json':
                kwargs["response_format"] = {"type": "json_object"}
            return kwargs

        with_reasoning = low_reasoning and self.supports_reasoning
        token_param, send_temperature = self.token_param, self.send_temperature
        tentative: dict = {}
        response = None

        def build_now() -> dict:
            saved = (self.token_param, self.send_temperature)
            self.token_param, self.send_temperature = token_param, send_temperature
            try:
                return build(with_reasoning)
            finally:
                self.token_param, self.send_temperature = saved

        # 参数被拒时逐个降级（与前端 openaiProvider 同策略）；降级只是试探，成功后才记住并存档：
        # max_tokens → max_completion_tokens（OpenAI 推理模型）→ 省略；temperature → 省略；reasoning_effort → 省略
        for _ in range(7):
            try:
                response = self._get_client().chat.completions.create(**build_now())
                break
            except Exception as e:
                status = getattr(e, 'status_code', None)
                text = str(e)
                if token_param and is_max_tokens_param_error(status, text):
                    token_param = 'max_completion_tokens' if token_param == 'max_tokens' else None
                    tentative['tokenParam'] = token_param
                    self.logger.warning(f"{self.model} 不接受当前输出上限参数，改用 {token_param or '服务商默认'} 重试")
                elif send_temperature and is_temperature_param_error(status, text):
                    send_temperature = False
                    tentative['noTemperature'] = True
                    self.logger.warning(f"{self.model} 不支持自定义温度，已按服务商默认重试")
                elif tier and is_structured_format_error(status, text):
                    # 放在思考参数之前：「unsupported」之类的宽泛提示不能把这类 400 误判成不支持思考
                    if tier == 'schema':
                        tier = 'json'
                        tentative['noJsonSchema'] = True
                        self.logger.warning(f"{self.model} 不支持 json_schema，退回 json_object 重试")
                    else:
                        tier = None
                        tentative['noStructured'] = True
                        self.logger.warning(f"{self.model} 不支持结构化输出参数，退回纯提示词约束重试")
                elif with_reasoning and status in (400, 422) and re.search(r"reasoning", text, re.I):
                    with_reasoning = False
                    tentative['noReasoning'] = True
                else:
                    raise
        if response is None:
            raise RuntimeError("参数降级重试耗尽")
        if tentative:
            self._remember(tentative)
        content = strip_thinking(response.choices[0].message.content or "")
        usage = getattr(response, 'usage', None)
        in_tok = getattr(usage, 'prompt_tokens', 0) or 0
        out_tok = getattr(usage, 'completion_tokens', 0) or 0
        return content, in_tok, out_tok


def create_ai_client(config, logger: Logger, prompt_templates: PromptTemplates = None,
                     **client_kwargs) -> Optional[AIClient]:
    """创建 AI 客户端（支持多提供商）。client_kwargs: retry_policy / timeout / exchange_rate"""
    if hasattr(config, 'providers') and config.providers:
        if 0 <= config.currentProviderIndex < len(config.providers):
            provider_config = config.providers[config.currentProviderIndex]
            logger.info(f"使用多提供商配置，当前提供商: {provider_config.provider}, 模型: {provider_config.model}")
        else:
            logger.warning(f"提供商索引 {config.currentProviderIndex} 超出范围，使用第一个提供商")
            provider_config = config.providers[0]
        return _create_client_for_provider(provider_config, config, logger, prompt_templates, **client_kwargs)

    # 单提供商模式
    return _create_client_for_provider(config, config, logger, prompt_templates, **client_kwargs)


def create_ai_client_for_provider(provider_config, logger: Logger,
                                  prompt_templates: PromptTemplates = None, **client_kwargs) -> Optional[AIClient]:
    """按指定的提供商配置创建客户端（内容审核兜底模型用）"""
    return _create_client_for_provider(provider_config, None, logger, prompt_templates, **client_kwargs)


def _create_client_for_provider(provider_config, full_config, logger: Logger,
                                prompt_templates: PromptTemplates = None,
                                **client_kwargs) -> Optional[AIClient]:
    """根据提供商配置创建客户端"""
    provider = provider_config.provider.lower()
    if full_config is not None:
        provider_config.model = getattr(provider_config, 'model', '') or full_config.model

    if provider == 'gemini':
        return GeminiClient(provider_config, logger, prompt_templates, **client_kwargs)
    if provider in ('openai', '302.ai'):
        # OpenAI 兼容 API（包括自定义端点如 302.ai）
        return OpenAIClient(provider_config, logger, prompt_templates, **client_kwargs)
    if provider == 'ollama':
        logger.warning("Ollama 客户端待实现")
        return None
    logger.error(f"不支持的 AI 提供商: {provider}")
    return None
