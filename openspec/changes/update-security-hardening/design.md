# Design: 与自用规模相称的安全加固

## Context

威胁模型很窄：一个共享密码、几个人用；服务端握着 AI 服务商密钥与 WebDAV 凭据。真正值钱的是这两样凭据被代用。登录失败已限速（内存兜底 + 仅失败写 KV），这次补的是登录以外的三个口子。KV 免费额度约每天 1000 次写入、同一 key 每秒 1 次，任何「每个请求写一次存储」的方案都不可行。

## Goals / Non-Goals

- Goals：漏配密码的部署不再可被伪造会话进入；失控的请求风暴在代理处被截住且不误伤合法批量；响应头补齐。
- Non-Goals：抵御有预谋、分布式的攻击者；任何配额或计费；多用户隔离。

## Decisions

### 1. 漏配密码 = 服务不可用，而不是「换一个密钥」

在中间件里，若 `!isPasswordConfigured(env) && !isLocalRequest(request)`，受保护的 `/api/*` 直接返回 503 `password_not_configured`，不看 Cookie；`/api/auth/me` 同样不承认会话。

- 备选：漏配时用随机密钥签名。否决——每个 isolate 各自随机，会话随机失效，问题被掩盖而不是暴露。
- 备选：只要求 `SESSION_SECRET`。否决——漏配 `APP_PASSWORD` 本身就意味着部署未完成，登录也是 503，没有合法用户会受影响。
- 本机开发（localhost 等）保持现状，`wrangler pages dev` 不需要配密码也能用。

### 2. 限速只用 isolate 内存，固定窗口

`functions/_lib/rateLimit.js` 导出 `hit(bucket, key, limit, windowMs, now)`：`Map` 存 `{count, resetAt}`，过期即重置；表项超过 10 000 时先清过期项，仍超则清空（宁可漏放，不可无界增长）。键为 `cf-connecting-ip`（同登录限速的取法）。

- 为什么不写 KV：每次请求写一次，十几本书的批量一天就能用完免费额度；按秒聚合再写也会撞上同 key 每秒 1 次。
- 为什么不按会话区分：所有人共用一个密码，会话里没有用户身份，IP 已足够区分「哪台机器在失控」。
- 代价：多 isolate 时实际上限是阈值的若干倍。这是有意的取舍——目标是截住重试风暴（同一 isolate 上的高频请求），而不是精确计量。
- 备选：Cloudflare 的 Rate Limiting 绑定或 WAF 规则。前者能否用于 Pages Functions 未核实，后者只对自定义域名生效，都作为后续可选项写进文档，不在本变更实现。

### 3. 阈值高于合法峰值，并可调

默认 `/api/ai` 与 `/api/dav` 各 3000 次 / 60 秒 / IP（约每秒 50 次）；环境变量 `RATE_LIMIT_AI_PER_MIN`、`RATE_LIMIT_DAV_PER_MIN` 覆盖，`0` 关闭。依据：批量最多约 100 个模型请求同时在途（文件并发 ≤10 × 章节并发 ≤10），若每个请求只要 4 秒，合法流量约每分钟 1500 次，3000 正好留出 2 倍余量；章节总结实际多为数秒到数十秒，真实峰值应更低。这个阈值截不住「慢速但持续」的滥用，只截得住每秒数十次以上的失控循环——与自用规模相称，不追求更多；任务 2.1 用一次真实批量的请求日志统计每分钟峰值，默认值 MUST 不低于该峰值的 2 倍，否则上调。超限时返回 429 + `Retry-After`（窗口剩余秒数）+ `X-Proxy-Error: 1`；前端已把 429 当限流并触发服务商级冷却，WebDAV 客户端对 429 退避重试，所以误触发的后果是变慢而不是失败。

### 4. 响应头两处都加

`public/_headers` 的 `/*` 加 `Strict-Transport-Security: max-age=31536000` 与 `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), fullscreen=(self), clipboard-write=(self)`；中间件的 `securityHeaders` 补同样两项，覆盖 Functions 响应。不加 `includeSubDomains`：自定义域名的其它子域不归本项目管。

## Risks / Trade-offs

- 改完后，现有测试 `tests/securitySharedState.test.ts:222-234` 的前提（未配置密码、公网域名下会话放行）不再成立，需改为配置了密码的 env；这是预期内的行为变化。
- 漏配密码的线上部署在上线后立即变为全部 503。这正是目的；部署文档写明。

## Open Questions

- 合法批量的每分钟请求峰值，任务 2.1 回填。
