## 1. 依赖与配置

- [x] 1.1 加开发依赖 `@playwright/test`，`package.json` 增加 `test:e2e`；`playwright.config.ts` 定义桌面与 390×844 两个项目、超时 90 秒、CI 重试 1 次、首次重试保留 trace
- [x] 1.2 确认 vitest 默认匹配不会收进 `tests/e2e/*.e2e.ts`

## 2. 本机测试服务器

- [x] 2.1 从 `tests/tour/richDemo/serve.mjs` 抽出 `_headers` 规则解析为共用模块，`serve.mjs` 改为调用它（行为不变）
- [x] 2.2 编写 `tests/e2e/server.ts`：静态 `dist/` + `_headers`；`/api/*` 经真实 `_middleware` 分派到 `auth`、`state` 处理函数；`env` 用 `createEnv` 与 `createSqliteD1`；其余 API 返回空结果
- [x] 2.3 实测 Chromium 在 `http://localhost` 上保存带 `Secure` 的会话 Cookie；不行则改用 `https` 自签或在服务器层改写，并记录结论
- [x] 2.4 种子共享状态：一个 `openai` 类型服务商（`https://stub.invalid/v1`，无密钥）与一个模型

## 3. 替身、样本与用例

- [x] 3.1 `tests/e2e/fixtures/makeEpub.ts`：用 jszip 现场生成 3 章 EPUB，每章含可断言的标记句，写到临时目录
- [x] 3.2 `tests/e2e/aiStub.ts`：按请求体区分章节 / 书级 / 图表请求，返回 OpenAI 形状响应并计数；拦截所有非 `localhost` 请求并记录
- [x] 3.3 `tests/e2e/smoke.e2e.ts`：登录 → 上传 → 处理 → 读总结 → 读原文 → 划线（确定选区的稳定做法）
- [x] 3.4 刷新 → 重新上传 → 断言划线与笔记仍在、替身章节请求计数不变；实测书级步骤是否也命中缓存并记录
- [x] 3.5 390px 项目追加横向溢出与设置弹窗的出界断言

## 4. CI

- [x] 4.1 `.github/workflows/ci.yml` 新增 `e2e` 任务（Node 22、`timeout-minutes: 10`、缓存 Playwright 浏览器、先 `pnpm build`）
- [x] 4.2 失败时上传 trace 与报告为 artifact
- [x] 4.3 连续跑 5 次记录耗时与是否出现 flaky，回填 `design.md`

## 5. 收尾

- [x] 5.1 `pnpm test`、`pnpm build`、`pnpm test:e2e` 通过；390px 项目通过
- [ ] 5.2 `tests/e2e/README.md` 写明运行方式与「零费用」的两道保险；更新项目 `AGENTS.md` 的测试段落

2026-12-07 +08:00 实测两视口连续五轮全绿，命令耗时分别为 20.31、21.62、17.83、18.90、26.37 秒，未出现 flaky。Cookie 与刷新缓存证据见 [设计记录](design.md#浏览器实测)。

5.2 的运行说明已写入 `tests/e2e/README.md`。项目 `AGENTS.md` 测试段落由主线程统一更新，更新后勾选 5.2。
