## 1. 漏配密码时拒绝会话（建议最先做，可单独发布）

> 第 1 组已于 2026-12-06 作为缺陷提前修复（与本变更文档同一批提交）：`isAuthenticated` 与中间件在「未配置密码且非本机」时拒绝会话；新用例在旧代码上失败、在修复后通过。

- [x] 1.1 写失败用例：无 `APP_PASSWORD`、公网域名、`createSessionToken(env)` 自造会话访问 `/api/state`、`/api/ai`、`/api/dav`、`/api/auth/me`
- [x] 1.2 中间件与 `/api/auth/me` 加「未配置且非本机即 503 / 未登录」判断；本机与 OPTIONS 行为不变
- [x] 1.3 调整 `tests/securitySharedState.test.ts`、`tests/securityCovers.test.ts` 中以「无密码 + 公网域名」为前提的放行用例，改为配置了密码的 env
- [x] 1.4 订正 `docs/deploy.md:7`、`wrangler.toml:7`、`functions/_lib/session.js:2`、`docs/optimization-notes.md:77` 的缺省密码说法

## 2. 代理限速

- [ ] 2.1 从一次真实批量处理（浏览器网络面板或 Pages 日志）统计 `/api/ai` 与 `/api/dav` 每分钟峰值，回填 `design.md`；默认阈值不足峰值 2 倍则上调（需真实批量日志；默认值 3000 沿用 design 推算，未实测）
- [x] 2.2 新增 `functions/_lib/rateLimit.js`（固定窗口、可注入时钟、键数上限），单测覆盖窗口重置与有界
- [x] 2.3 `/api/ai`、`/api/dav` 接入；读取 `RATE_LIMIT_AI_PER_MIN` / `RATE_LIMIT_DAV_PER_MIN`
- [x] 2.4 `tests/securityRateLimit.test.ts`：超限、恢复、多 IP、零存储写入、关闭、合法批量模拟、计数表有界
- [x] 2.5 前端回归：代理 429 + `Retry-After` 被归为限流并重试（`tests/aiRetry.test.ts` 补一例）
- [x] 2.6 `docs/deploy.md` 写明限速是 isolate 级软上限，并列出可选的 Cloudflare 侧方案（自定义域名 WAF 规则）

## 3. 响应头

- [x] 3.1 `public/_headers` 加 HSTS 与 Permissions-Policy；中间件 `securityHeaders` 同步
- [x] 3.2 `tests/securityHeaders.test.ts`：解析 `_headers` 并断言取值；中间件响应断言
- [ ] 3.3 用 `tests/tour/richDemo/serve.mjs` 起生产构建，在真实浏览器验证全屏、复制与 html 沙箱块仍可用（需浏览器实测）

## 4. 收尾

- [ ] 4.1 `pnpm test`、`pnpm check:functions`、`pnpm build` 通过（全量由主代理统一跑）
- [x] 4.2 更新项目 `AGENTS.md` 的 Deployment / Auth 段落（漏配即 503、限速与环境变量、响应头）
