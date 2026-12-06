# Chromium 端到端冒烟测试

使用 Node 22.13 或更新版本。在仓库根目录安装依赖并构建，然后运行冒烟测试。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build
pnpm test:e2e
```

已有对应版本的 Chromium 时可直接使用缓存。`pnpm test:e2e --project=narrow` 只跑 390×844 视口。完整命令还会运行 1440×900 视口。每个用例都有独立的本机端口、内存数据库和浏览器上下文。三章 EPUB 在系统临时目录生成，测试后清除。

HTML 报告在 `tmp/e2e-report/index.html`，trace 在 `tmp/e2e-results/`。CI 最多重试一次，报告会标记重试后才通过的用例，保留失败和重试的 trace。报告中的「模型调用计数」附件记录首次处理和刷新重开后的各步骤计数。

## 零模型费用

1. 浏览器上下文拦截同源 `/api/ai`，按提示词应答固定数据。同时中止并记录发往非 `localhost`、`127.0.0.1` 的请求。用例结束时要求外发记录为空。
2. 测试服务商指向 `https://stub.invalid/v1`。共享状态只提供界面所需的凭据状态标记。服务器没有配置可用密钥或上游代理，模型路由漏拦时会收到本机 404。

## 与 Cloudflare Pages 的差异

服务器以 `dist/` 提供页面，按 `public/_headers` 加静态响应头，并运行真实 `_middleware.js`、登录和共享状态处理器。KV 是即时读写的内存适配器，D1 用 Node 内置 SQLite 执行 SQL。普通请求通过 Node HTTP 转为 Fetch `Request`。这里验证真实 Chromium 中的 Cookie、IndexedDB、CSP 和布局，Cloudflare 的 workerd 打包、平台注入请求头和云端存储一致性仍由对应的构建与联调流程覆盖。
