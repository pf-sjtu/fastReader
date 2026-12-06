## ADDED Requirements

### Requirement: 已登录代理接口的请求限速

`/api/ai` 与 `/api/dav` SHALL 按来源 IP（`cf-connecting-ip`，缺失时取 `x-forwarded-for` 首项）在 60 秒固定窗口内计数，超过阈值后 MUST 返回 429，并带 `Retry-After`（窗口剩余秒数，向上取整）、`X-Proxy-Error: 1` 与 JSON `{"error":"rate_limited"}`，且 MUST NOT 向上游发出请求。计数 MUST 只存于 isolate 内存，MUST NOT 为计数写入 KV 或 D1。默认阈值为 `/api/ai` 与 `/api/dav` 各每分钟 3000 次，可由环境变量 `RATE_LIMIT_AI_PER_MIN`、`RATE_LIMIT_DAV_PER_MIN` 覆盖，值为 `0` 时关闭对应限速。默认阈值 MUST 不低于实测合法批量处理每分钟峰值的 2 倍。计数表 MUST 有上限，超过 10 000 个键时先清除已过期项。

#### Scenario: 超过阈值

- **GIVEN** `RATE_LIMIT_AI_PER_MIN=5`，同一 IP 在同一窗口内已有 5 次 `/api/ai` 请求
- **WHEN** 第 6 次请求到达
- **THEN** 返回 429，`Retry-After` 为 1 到 60 之间的整数，带 `X-Proxy-Error: 1`
- **AND** 上游 `fetch` 未被调用

#### Scenario: 窗口过后恢复

- **GIVEN** 上一场景中的 IP 已被限速
- **WHEN** 注入的时钟前进 60 秒后再次请求
- **THEN** 请求被转发到上游

#### Scenario: 不同 IP 互不影响

- **GIVEN** IP A 已被限速
- **WHEN** IP B 在同一窗口内首次请求 `/api/ai`
- **THEN** 请求被转发到上游

#### Scenario: 计数不写存储

- **WHEN** 同一 IP 连续发出 100 次 `/api/ai` 与 100 次 `/api/dav` 请求
- **THEN** 测试用内存 KV 的键集合与 D1 的行数都与请求前相同

#### Scenario: 合法批量不被限速

- **GIVEN** 默认阈值，按 10 个文件并发 × 10 个章节并发模拟一轮批量，每个模型请求耗时 4 秒（约每分钟 1500 次），持续 3 分钟
- **WHEN** 统计该轮请求的结果
- **THEN** 没有任何请求返回 429

#### Scenario: 关闭限速

- **GIVEN** `RATE_LIMIT_DAV_PER_MIN=0`
- **WHEN** 同一 IP 在一个窗口内发出 5000 次 `/api/dav` 请求
- **THEN** 没有请求返回 429

#### Scenario: 前端把限速当限流处理

- **WHEN** 章节总结请求收到代理返回的 429 与 `Retry-After: 30`
- **THEN** 错误被归类为限流，等待不少于 30 秒后重试，该章最终不标为失败

#### Scenario: 计数表有界

- **WHEN** 在一个窗口内以 20 000 个不同 IP 各请求一次
- **THEN** 计数表的键数不超过 10 000

### Requirement: 传输安全与权限策略响应头

`public/_headers` 的全站规则 SHALL 包含 `Strict-Transport-Security: max-age=31536000`（MUST NOT 带 `includeSubDomains` 或 `preload`）与 `Permissions-Policy`；`Permissions-Policy` MUST 禁用 `camera`、`microphone`、`geolocation`、`payment`、`usb`，并只对本站放行应用实际使用的 `fullscreen` 与 `clipboard-write`。`functions/_middleware.js` 给 Functions 响应补的安全头 MUST 包含同样两项，取值与 `_headers` 一致。

#### Scenario: 静态资源的响应头

- **WHEN** 测试解析 `public/_headers` 的 `/*` 规则
- **THEN** 存在 `Strict-Transport-Security`，`max-age` 不小于 31536000，且不含 `includeSubDomains` 与 `preload`
- **AND** 存在 `Permissions-Policy`，含 `camera=()`、`microphone=()`、`geolocation=()`、`fullscreen=(self)`、`clipboard-write=(self)`

#### Scenario: Functions 响应的头

- **WHEN** 已登录请求经中间件到达 `/api/state`
- **THEN** 响应带 `Strict-Transport-Security` 与 `Permissions-Policy`，取值与 `_headers` 中的相同

#### Scenario: 富内容沙箱页保持原有 CSP 规则

- **WHEN** 测试解析 `/rich-sandbox/*` 规则
- **THEN** 其 CSP 摘除与替换与本变更前一致，`tests/richSandbox.test.ts` 不改断言通过

#### Scenario: 全屏与复制仍可用

- **WHEN** 在真实浏览器中按生产响应头加载应用，点阅读面板的全屏按钮与总结卡的复制按钮
- **THEN** 页面进入全屏，剪贴板写入成功，控制台没有 Permissions-Policy 违规
