## 1. 夹具与合并规则

- [x] 1.1 夹具 `tests/fixtures/usage-insights/merge-cases.json`：旧数据首次升级、旧客户端补丁、重复 `operationId`、`byDay` 400 天淘汰、`byBook` 500 本淘汰、`lastRun` 取较新
- [x] 1.2 `functions/api/state/[[section]].js` 的 `usage` 合并规则按夹具实现（`since` / `legacy` 冻结在同一次条件写入里）
- [x] 1.3 `tests/securitySharedState.test.ts` 风格的服务端用例：并发两笔首次升级只冻结一次

## 2. 记对每次调用

- [x] 2.1 夹具 `tests/fixtures/usage-insights/provider-usage-cases.json`：四个服务商的流式与非流式 usage 样例
- [x] 2.2 `baseProvider` 的上报改为 `{ input, output, total, model }`；四个服务商从已解析的 usage 取分项，核实 Gemini 非流式与 Ollama 的字段
- [x] 2.3 `configStore.addTokenUsage` 与四个调用点（`useProcessingRun`、`useBookSteps`、`useKeyCharts`、`studyStore`）传入书身份；记录时按 `calculateCost` 计价，未知记入 `unpricedTokens`

## 3. 节流

- [x] 3.1 合并间隔改 120 秒；书处理结束调用 `flushUsage`；`pagehide` 用 `keepalive` 提交
- [x] 3.2 假时钟用例：写入次数上限、失败重试复用 `operationId`

## 4. 估算对比

- [x] 4.1 开始处理时保存 `estimateRun` 结果，结束时提交 `lastRun`
- [x] 4.2 核实流水线能给出命中缓存的章数，不能则从结果状态推出并记录口径

## 5. 面板

- [x] 5.1 `src/components/usage/`：按书 / 按模型 / 按天三视图、上线前用量与旧客户端用量两行、未计价行；入口接在模型切换器旁的 token 数
- [x] 5.2 文案走 i18n（zh / en），样式只用语义 token，弹窗保留 `grid-cols-1`
- [x] 5.3 组件用例：只有旧数据、混合计价、估算无价格、无外发请求

## 6. 收尾

- [ ] 6.1 `pnpm test`、`pnpm check:functions`、`pnpm build` 通过；390px 下面板无横向溢出（`check:functions` 与相关定向测试已过；全量 test / build 需主代理，390px 需浏览器实测）
- [x] 6.2 更新项目 `AGENTS.md`（用量分区结构、计价口径、节流时机）
