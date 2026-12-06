# Design: 关键路径的真实浏览器冒烟测试

## Context

jsdom 测不出的问题在这个项目里真实发生过（CSP 拦内联脚本、iframe 高度回报只增不缩）。`tests/tour/` 里已有两套手动方案：`richDemo` 的「生产构建 + 静态服务 + Playwright 路由桩」，和 `pagesEmulator.ts` 的「把 Functions 包成本机 http 端点」。前者跳过了登录与共享状态，后者没有中间件、静态文件与存储绑定。冒烟要把两者拼起来，并且能在 CI 的 ubuntu 上几分钟内跑完。

## Goals / Non-Goals

- Goals：一条进 CI 的主路径冒烟；登录与共享状态走真实处理函数；模型调用零费用且可证明零费用；桌面与 390px 两个视口。
- Non-Goals：替代 jsdom 单测；覆盖所有功能；跨浏览器。

## Decisions

### 1. 不用 wrangler，自建一个小服务器

`tests/e2e/server.ts` 在每个用例的夹具中启动 Node HTTP 服务，绑定本机随机端口并在用例后关闭。

- `/api/*` 先经真实的 `functions/_middleware.js`，再由 `next` 调用 `functions/api/auth/[[action]].js`、`functions/api/state/[[section]].js` 或测试路由。`createEnv` 提供内存 KV、测试密码和 `createSqliteD1()`。书库和模型目录返回空结果，其余未注册的 API 返回 404。
- 其余路径：服务 `dist/`，响应头按 `public/_headers` 规则计算；规则解析从 `serve.mjs` 抽成共用模块，`serve.mjs` 行为不变。

为什么不复用 `pagesEmulator.ts` 原样：它不经过中间件、没有 `next()`、`env` 只有 `ALLOWED_ORIGINS`。抽出其中「Node 请求 → `Request`」的转换复用即可。为什么不用 `wrangler pages dev`：CI 要装 wrangler 并起 workerd，启动慢、在 Windows ARM64 上走 x64 仿真；而这里要测的是前端行为，Functions 的打包正确性已由 `check-functions-build.mjs` 守着。

### 2. 模型替身放在浏览器层，并加双保险

- `context.route('**/*')` 先校验目标主机，再为 `/api/ai` 按提示词返回固定 OpenAI 响应。章节、关联、综述、图表、目录层级和当前版本自动生成的速读、自测分别计数。
- 种子服务商的 `baseUrl` 为 `https://stub.invalid/v1`。`{ hasSecret: true }` 是界面允许开始处理所需的状态标记，夹具没有可用的密钥。服务器也没有注册模型代理，浏览器漏拦时收到本机 404。
- 同一浏览器路由中止对 `localhost` 和 `127.0.0.1` 以外主机的请求，WebSocket 也使用同样的主机限制。用例结束时断言外发记录为空。

### 3. 「刷新后仍在」的含义

刷新后应用回到入口页，本机上传的书不会自动重开（书库条目依赖 WebDAV）。所以断言是：刷新 → 重新上传同一文件 → 打开结果 → 划线仍高亮、笔记页签里仍有这条；同时替身计数不增加——这顺带验证了「已处理的书不重新付费」。

### 4. 时长预算与重试

- 单个用例超时 90 秒，整个 `e2e` 任务 `timeout-minutes: 10`；目标是两视口合计 3 分钟内。
- CI 上 `retries: 1`，本地 `retries: 0`。失败的初次运行与重试均保留 trace。
- 「重试后才通过」在报告里标为 flaky；连续两次 CI 出现同一 flaky 用例必须修，不得通过加重试次数掩盖。
- Chromium 安装用 `playwright install --with-deps chromium` 并缓存浏览器目录。

### 5. 为什么是 Playwright

需要真实 Chromium、多视口、网络拦截、IndexedDB 跨刷新保留、trace 排错，且项目的手动走查已在用 Playwright（MCP）。`@playwright/test` 是唯一新增依赖，只装 Chromium。

## Risks / Trade-offs

- 替身响应是固定文本，测不到真实模型输出的多样性。接受：那是 `tests/tour/eval_*.py` 的职责。
- 服务器不是 workerd，Functions 运行时差异（如 `cf-connecting-ip`）测不到。接受，并在 README 写明。

## 浏览器实测

- 使用 DOM `Range` 选中第一章总结的一句，派发 `mouseup` 打开实际工具条，再点击「划线」。实体链接可能把同一条划线拆成多个 `.note-mark`，断言按 DOM 顺序拼回的文本等于选文，并在刷新后从笔记页签核对只有一条记录。
- Chromium 148 在 `http://localhost` 保存了真实登录响应设置的 `Secure; HttpOnly` 会话 Cookie。两个视口的登录接口均返回 200，刷新前后的 `GET /api/state` 均返回 200。测试服务原样转发 Cookie。
- 两个视口首次处理各请求 8 次，章节 3 次、关联 1 次、综述 1 次、图表 1 次、速读 1 次、自测 1 次。三章目录没有触发模型判级。连续五轮的十份用例报告均显示重新上传并打开结果后各项计数不变，章节和书级产物都命中本机缓存。所有用例的外发记录均为空。
- 窄屏先用 Enter 展开默认折叠的章节，避免鼠标停在底部通知所在位置造成遮挡。随后按正常界面操作打开原文与设置弹窗。

2026-12-07 在 Windows ARM64、Node 24.22.1、Playwright 1.60.0 下串行执行五次 `pnpm test:e2e`。每次命令并行运行两个视口，本地重试关闭。命令耗时含 pnpm 启动与报告写入。

| 轮次 | 开始时间 | 命令耗时 | 桌面用例 | 窄屏用例 | 通过 | Flaky |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 01:37:37 +08:00 | 20.31 秒 | 11.1 秒 | 10.2 秒 | 2/2 | 0 |
| 2 | 01:37:58 +08:00 | 21.62 秒 | 11.3 秒 | 14.5 秒 | 2/2 | 0 |
| 3 | 01:38:19 +08:00 | 17.83 秒 | 11.3 秒 | 12.8 秒 | 2/2 | 0 |
| 4 | 01:38:37 +08:00 | 18.90 秒 | 11.9 秒 | 12.5 秒 | 2/2 | 0 |
| 5 | 01:38:56 +08:00 | 26.37 秒 | 13.8 秒 | 13.4 秒 | 2/2 | 0 |

同一工作树通过 `pnpm build`、`pnpm typecheck`、文件级 ESLint 和全量 `pnpm test`（3607 通过、27 跳过）。设计系统测试单独运行 18 项通过，Vitest 文件清单未包含 `tests/e2e/*.e2e.ts`。Ubuntu CI 实际运行时长待合并后由流水线记录。
