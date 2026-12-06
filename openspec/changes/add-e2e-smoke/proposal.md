# Change: 关键路径的真实浏览器冒烟测试

## Why

现在所有 UI 测试都跑在 jsdom 里，CSP、iframe 沙箱、IndexedDB 持久化、真实布局与 Cookie 这类问题只能靠 `tests/tour/` 手动走查发现（html 块曾因 CSP 在线上整体失效，演示页 README 记录了这段经历）。手动走查不进 CI，回退要等用户撞上。本变更加一条进 CI 的端到端冒烟：覆盖从登录到「划线刷新后仍在」的主路径，模型接口一律被替身拦截，不产生任何真实费用。

## What Changes

- 新增开发依赖 `@playwright/test`，只装 Chromium，用例放 `tests/e2e/`，文件后缀 `.e2e.ts`（不被 vitest 默认匹配）。
- 新增**本机测试服务器**：生产构建产物 + 按 `public/_headers` 加响应头（复用 `tests/tour/richDemo/serve.mjs` 的规则解析）+ 真实的 `functions/_middleware.js`、`/api/auth`、`/api/state` 处理函数（内存 KV 与 `node:sqlite` 版 D1），不依赖 wrangler。
- 新增**模型替身**：浏览器层拦截 `/api/ai`，按请求体返回固定的 OpenAI 形状响应；任何发往非本机主机的请求被拦下并使用例失败。
- 冒烟路径：登录 → 上传脚本生成的小 EPUB → 处理 → 读总结 → 打开原文 → 在总结上划一条线 → 刷新并重新打开同一本书后划线仍在、且没有新的模型请求。
- 桌面（1440×900）与 390×844 两个视口各跑一遍；390px 检查沿用项目口径。
- CI 新增独立的 `e2e` 任务，带时长预算与有限重试。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| vitest 全局跑在 jsdom，仓库里没有 Playwright 依赖 | `vitest.config.ts:20-21`、`package.json:71-95` |
| CI 没有端到端步骤 | `.github/workflows/ci.yml:8-33` |
| 已有「生产构建 + 静态服务 + Playwright 路由桩」的手动走查流程，但不进 CI，且把 `/api/auth/me`、`/api/state` 也打了桩（跳过了真实登录） | `tests/tour/richDemo/README.md:28-37` |
| `serve.mjs` 能按 `public/_headers` 的规则（含 `!` 摘除语法）给静态文件加头，并模拟 Pages 的 `.html` 308 | `tests/tour/richDemo/serve.mjs:9-23`、`:24-25` |
| `pagesEmulator.ts` 只按前缀直连单个 `onRequest`：不经过 `_middleware`、不提供 `next()`、不服务静态文件，`env` 只有 `ALLOWED_ORIGINS`（没有 KV / D1 / `APP_PASSWORD`） | `tests/tour/pagesEmulator.ts:25-31`、`:47` |
| 已有内存 KV 与基于 `node:sqlite` 的 D1 适配器，后者要求 Node ≥ 22.13 | `tests/__mocks__/memoryKv.ts:1-20`、`tests/__mocks__/sqliteD1.ts:1-9` |
| `/api/ai` 的上游必须是 https 且不能是本机地址，无法把服务端代理指向本机替身 | `src/services/webdavProxyUtils.ts:159-175`、`:120-132` |
| 共享状态里任一非 `modelQuirks` 分区存在即视为已初始化（跳过初始化向导） | `functions/api/state/[[section]].js:123` |
| 会话 Cookie 带 `Secure` | `functions/_lib/session.js:166` |
| 笔记本机存在 IndexedDB 库 `juhua-notes`；划线只能画在总结卡上 | `src/notes/notesStore.ts:163`、`src/components/notes/SelectionToolbar.tsx:9`、`:34` |
| 用 jszip 现场造 EPUB 的先例 | `tests/services/epubProcessor.mobiAnchors.test.ts:2`、`:32` |
| 本地开发只能用 `wrangler pages dev` | `docs/deploy.md:66-73` |

推断 / 未验证：Chromium 在 `http://localhost` 上接受 `Secure` Cookie（按浏览器「localhost 视为安全上下文」的行为推断，任务 2.3 实测）；重新上传同一文件后，书级步骤（关联 / 综述）也命中本机缓存、不再发模型请求（章节级已知有缓存键，书级未核实，任务 3.4 实测，不命中则改为只断言章节请求数为零并记录）；CI 上单次冒烟的实际时长未测。

## Impact

- Affected specs：`lint-quality-gates`（只加 ADDED）
- Affected code：新增 `tests/e2e/`（服务器、替身、EPUB 生成脚本、用例）、`playwright.config.ts`；`package.json`（`test:e2e` 脚本与开发依赖）、`.github/workflows/ci.yml`（新任务）；`tests/tour/richDemo/serve.mjs` 抽出规则解析供复用（行为不变）
- 优先级：P2。无前置依赖；与 `update-quality-gates` 无冲突，可并行
- 依赖与被依赖：`add-source-locator`、`add-source-highlights` 落地后，在本冒烟里追加「跳到原文位置」「原文划线」断言
- 非目标：跨浏览器矩阵（Firefox / WebKit）；视觉回归截图比对；真实模型或真实 WebDAV 的联调（仍由 `tests/tour/liveAI.test.ts`、`liveWebdav.test.ts` 手动跑）；PDF 路径；批量处理路径；性能测量
