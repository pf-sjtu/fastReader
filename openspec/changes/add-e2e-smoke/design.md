# Design: 关键路径的真实浏览器冒烟测试

## Context

jsdom 测不出的问题在这个项目里真实发生过（CSP 拦内联脚本、iframe 高度回报只增不缩）。`tests/tour/` 里已有两套手动方案：`richDemo` 的「生产构建 + 静态服务 + Playwright 路由桩」，和 `pagesEmulator.ts` 的「把 Functions 包成本机 http 端点」。前者跳过了登录与共享状态，后者没有中间件、静态文件与存储绑定。冒烟要把两者拼起来，并且能在 CI 的 ubuntu 上几分钟内跑完。

## Goals / Non-Goals

- Goals：一条进 CI 的主路径冒烟；登录与共享状态走真实处理函数；模型调用零费用且可证明零费用；桌面与 390px 两个视口。
- Non-Goals：替代 jsdom 单测；覆盖所有功能；跨浏览器。

## Decisions

### 1. 不用 wrangler，自建一个小服务器

`tests/e2e/server.ts`：一个 Node http 服务，按路径分派——

- `/api/*`：先经真实的 `functions/_middleware.js`（以 `next` 调用对应的处理函数），再到 `functions/api/auth/[[action]].js`、`functions/api/state/[[section]].js`；`env` 为 `createEnv({ APP_PASSWORD: 'e2e-pass', FASTREADER_DB: createSqliteD1() })`。其它 `/api/*`（`covers`、`catalog`、`dav`）返回空结果或 404，书架以空状态呈现。
- 其余路径：服务 `dist/`，响应头按 `public/_headers` 规则计算；规则解析从 `serve.mjs` 抽成共用模块，`serve.mjs` 行为不变。

为什么不复用 `pagesEmulator.ts` 原样：它不经过中间件、没有 `next()`、`env` 只有 `ALLOWED_ORIGINS`。抽出其中「Node 请求 → `Request`」的转换复用即可。为什么不用 `wrangler pages dev`：CI 要装 wrangler 并起 workerd，启动慢、在 Windows ARM64 上走 x64 仿真；而这里要测的是前端行为，Functions 的打包正确性已由 `check-functions-build.mjs` 守着。

### 2. 模型替身放在浏览器层，并加双保险

- 主拦截：`page.route('**/api/ai**')`，按请求体里的提示词类型（章节 / 关联 / 综述 / 图表 / 目录层级）返回固定的 OpenAI 形状响应，并计数。服务端代理没法指向本机替身（上游必须 https 且非本机）。
- 保险一：种子共享状态里的服务商 `baseUrl` 为 `https://stub.invalid/v1`，没有密钥；即使浏览器层漏拦，请求也只会在服务端解析失败。
- 保险二：`page.route('**/*')` 拦下所有非 `localhost` 主机的请求并记录，用例结束时断言记录为空。

### 3. 「刷新后仍在」的含义

刷新后应用回到入口页，本机上传的书不会自动重开（书库条目依赖 WebDAV）。所以断言是：刷新 → 重新上传同一文件 → 打开结果 → 划线仍高亮、笔记页签里仍有这条；同时替身计数不增加——这顺带验证了「已处理的书不重新付费」。

### 4. 时长预算与重试

- 单个用例超时 90 秒，整个 `e2e` 任务 `timeout-minutes: 10`；目标是两视口合计 3 分钟内。
- CI 上 `retries: 1`，第一次重试时保留 trace；本地 `retries: 0`。
- 「重试后才通过」在报告里标为 flaky；连续两次 CI 出现同一 flaky 用例必须修，不得通过加重试次数掩盖。
- Chromium 安装用 `playwright install --with-deps chromium` 并缓存浏览器目录。

### 5. 为什么是 Playwright

需要真实 Chromium、多视口、网络拦截、IndexedDB 跨刷新保留、trace 排错，且项目的手动走查已在用 Playwright（MCP）。`@playwright/test` 是唯一新增依赖，只装 Chromium。

## Risks / Trade-offs

- 替身响应是固定文本，测不到真实模型输出的多样性。接受：那是 `tests/tour/eval_*.py` 的职责。
- 服务器不是 workerd，Functions 运行时差异（如 `cf-connecting-ip`）测不到。接受，并在 README 写明。

## Open Questions

- 选区在 Playwright 里用鼠标拖选还是 `page.evaluate` 设 Range 后派发 `mouseup` 更稳，任务 3.3 实测后定。
