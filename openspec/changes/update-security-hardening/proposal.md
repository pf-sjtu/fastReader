# Change: 与自用规模相称的安全加固——堵住漏配密码时的会话伪造、代理限速、传输与权限响应头

## Why

咀华是个人 / 小圈子自用、共享密码登录，不做多用户，加固只针对三个实际缺口：一是漏配 `APP_PASSWORD` 时公网登录虽然返回 503，但会话签名密钥退回到源码里公开的缺省值，任何人都能离线伪造会话 Cookie，进而用 `/api/ai` 花用户的 API 额度、用 `/api/dav` 读写书库；二是已登录接口没有任何限速，客户端缺陷造成的重试风暴会直接打到服务商与 WebDAV；三是静态响应缺 HSTS 与 Permissions-Policy。

## What Changes

- **漏配密码时拒绝一切会话**：非本机请求在 `APP_PASSWORD` 未配置时，中间件对受保护的 `/api/*` 一律返回 503 `password_not_configured`，`/api/auth/me` 不再承认任何会话，不论 Cookie 签名是否有效。
- **代理限速**：`/api/ai` 与 `/api/dav` 按来源 IP 做固定窗口计数，**只用 isolate 内存，不写 KV**；超限返回 429 + `Retry-After` + `X-Proxy-Error: 1`。默认阈值高于合法批量处理的峰值，可用环境变量调整或关闭。
- **响应头**：`public/_headers` 全站加 `Strict-Transport-Security`（不带 `preload` 与 `includeSubDomains`）与 `Permissions-Policy`（只放行应用实际用到的全屏与剪贴板写入）；中间件给 Functions 响应补同样两个头。
- **文档订正**：`docs/deploy.md`、`wrangler.toml`、`session.js` 注释与 `docs/optimization-notes.md` 里「缺省 `123456a`」的说法补上「仅本机开发」的限定，与 `AGENTS.md` 现有说法一致。

不做：配额、按用户计费、IP 黑名单、验证码、多因素登录。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 漏配时登录对非本机请求返回 503，本机（localhost / 127.0.0.1 / ::1 / `*.local`）可用缺省 `123456a` | `functions/api/auth/[[action]].js:137-140`、`functions/_lib/session.js:28-35` |
| 漏配时密码回落为缺省值，HMAC 密钥在没有 `SESSION_SECRET` 时为 `fastreader-session:<密码>`，即源码可见的常量 | `functions/_lib/session.js:7`、`:12-15`、`:43-55` |
| 会话校验与中间件都不检查「密码是否已配置」，只验签名、过期与密码指纹 | `functions/_lib/session.js:113-151`、`:174-178`；`functions/_middleware.js:42-48` |
| 现有测试正是在未配置密码、非本机域名下用 `createSessionToken(env)` 自造会话并断言「已登录放行」 | `tests/securitySharedState.test.ts:222-234`、`:47-49` |
| 部分文档与注释仍写「缺省 `123456a`」而不说明只限本机；`AGENTS.md:106`、`:190` 与 `docs/deploy.md:46` 已是正确说法 | `docs/deploy.md:7`、`wrangler.toml:7`、`functions/_lib/session.js:2`、`docs/optimization-notes.md:77` |
| 只有登录失败限速，且已采用「isolate 内存兜底、仅失败时写 KV」的模式 | `functions/api/auth/[[action]].js:14-17`、`:39-61` |
| `/api/ai` 与 `/api/dav` 无任何限速逻辑 | `functions/api/ai/[[path]].js:81-140`、`functions/api/dav/[[path]].js`（全文 206 行，无计数） |
| 章节并发与文件并发都被夹在 1–10，批量时同时在途的模型请求最多约 10×10 | `src/stores/processing/index.ts:65-67`、`src/services/batchProcessingEngine.ts:133-135`、`:291` |
| 前端把 429 归为限流并读 `Retry-After` 头，且有服务商级冷却；WebDAV 客户端对 429 退避重试 | `src/services/ai/retry.ts:185`、`src/services/ai/baseProvider.ts:192-199`；`src/services/webdav/errors.ts:64` |
| `public/_headers` 只有 CSP、nosniff、Referrer-Policy；中间件只补 nosniff 与 Referrer-Policy | `public/_headers:3-6`；`functions/_middleware.js:8-13` |
| 应用用到全屏与剪贴板写入 | `src/hooks/useReaderPanel.ts:70`、`src/components/EpubReader.tsx:92-93`、`src/components/MarkdownCard.tsx:143` |
| 已有直接解析 `_headers` 的测试写法 | `tests/richSandbox.test.ts:10`、`:26` |

推断 / 未验证：Cloudflare 把同一客户端的请求分到多个 isolate，内存计数只是「每个 isolate 各算各的」的软上限，实际放行量可能是阈值的数倍——它防的是失控的重试风暴，不是有预谋的攻击者；`.dev` 顶级域整体在浏览器 HSTS 预载列表里，HSTS 头对 `*.pages.dev` 是冗余的，只对自定义域名（如 `read-app.navira.blog`）有实际作用；Pages 的 `_headers` 是否作用于经中间件 `next()` 返回的静态响应未实测，所以两处都加；Workers 的 Rate Limiting 绑定能否用于 Pages Functions 未核实。合法批量的实际请求峰值未测，任务 2.1 从一次真实批量的日志统计后回填。

## Impact

- Affected specs：`access-control`、`proxy-security`（都只加 ADDED）
- Affected code：`functions/_middleware.js`、`functions/_lib/session.js`、`functions/api/auth/[[action]].js`、`functions/api/ai/[[path]].js`、`functions/api/dav/[[path]].js`、新增 `functions/_lib/rateLimit.js`、`public/_headers`；测试 `tests/securitySharedState.test.ts`（调整 222-234 行用例的前提）、新增 `tests/securityRateLimit.test.ts`、`tests/securityHeaders.test.ts`；文档 `docs/deploy.md`、`docs/optimization-notes.md`、`wrangler.toml` 注释，`AGENTS.md` 补限速与响应头约定
- 优先级：P2（会话伪造一项建议提前单独修，见交付报告）
- 依赖与被依赖：无
- 非目标：配额与预算告警（见 `add-usage-insights` 的非目标）、多用户、按会话区分用户、`includeSubDomains` / `preload`、改动 CSP、改动登录失败限速的既有行为
