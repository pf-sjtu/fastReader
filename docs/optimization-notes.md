# 优化说明（2026-08）

## 章节并行

- 配置项：`processingOptions.chapterConcurrency`（默认 **3**，范围 1–10）
- UI：配置对话框 →「章节并行数」
- 实现：`mapPoolOrdered`（`src/utils/async.ts`）
  - 任务可并行执行
  - **结果数组与 UI 提交严格按章节输入顺序**，完成先后不影响呈现顺序
- 单书：`useBookProcessing.processBook`
- 批量：文件级并行 + 单文件内章节并行，完成回调按队列/章节顺序触发

## 日志

- `src/lib/logger.ts`：生产默认不输出 debug/info；`import.meta.env.DEV` 或 `VITE_DEBUG=1` 开启

## WebDAV 代理

- `isValidUpstreamBase` 拒绝：非 https、内嵌凭据、localhost/私网/链路本地主机
- Cloudflare Function：Origin 优先于可伪造的 `X-Request-Origin`

## 首屏

- `ResultsSection` / `WebDAVFileBrowser` / `BatchQueuePanel` 使用 `React.lazy`

## 子项目边界

| 路径 | 角色 |
|------|------|
| `src/` SPA | **权威前端** |
| `src/cli/` Python | 批量 CLI；prompt/元数据需与前端约定对齐 |
| `md_reader/` | 历史/独立 Markdown 阅读器，**非主产品路径**；勿与 fastReader 业务耦合 |

## 包管理

- 统一使用 **pnpm**（`packageManager` 字段锁定版本），只提交 `pnpm-lock.yaml`；`package-lock.json` 已忽略
- `pnpm build` = `tsc -b`（真实类型检查）+ `vite build`；`pnpm typecheck` 单独跑类型检查
- vite 配置只保留根目录 `vite.config.ts` 一份

## 2026-10 全量整改（详见 openspec/changes/update-audit-remediation-2026-10、refactor-unified-book-pipeline）

### 首屏分包
- Rollup 的两个 CJS 虚拟模块 `\0commonjsHelpers.js` 与 `\0commonjs-dynamic-modules` 必须单独成 `cjs-helpers` 块：
  它们不含 `node_modules`，`manualChunks` 返回 undefined 时会被并入第一个依赖它们的手动块（曾先后把 cytoscape、epubjs 拖进首屏）
- 解析器（pdfjs / epubjs）一律按格式动态 import；首屏 JS 2.43MB → 1.19MB
- 排查方法：`dist/index.html` 的 modulepreload 列表；sourcemap 不含 `\0` 模块，需临时插件在 `generateBundle` 中打印 `chunk.modules`

### 取消与重试
- `AICallOptions.signal` 贯穿到 fetch 与重试等待；Gemini SDK 仅客户端放弃等待，服务端可能仍计费
- 只重试 408/429/5xx/网络错误，上下文超长优先判定；Retry-After 优先，否则指数退避 + 抖动；同一服务商 429 共享冷却

### 结果可信度
- 失败章节 `processed:false` + `utils/resultStatus.ts` 前缀；有失败即元数据 `isPartial`
- 云端存在性三态（exists / missing / unknown），unknown 时批量中止，避免网络抖动触发整库重跑覆盖

### 缓存
- IndexedDB，键见 `services/pipeline/cacheKeys.ts`；书级结果同样缓存，强制重跑需先清缓存
- 批量拿不到可靠修改时间，指纹的 lastModified 记 0（仅按大小 + 前 64KB 区分）
- 无 `crypto.subtle`（非安全上下文）或无 IndexedDB 时缓存静默停用

### 已知取舍
- CSP `connect-src` 只放行 https 与本机 http：局域网 http Ollama（如 `192.168.x.x:11434`）会被拦截，需改用 https 反代或本机地址
- AI 代理只接受 https 公网 base：公网 IP 上的 http 自建服务商会被拒
- 默认 prompt 版本为 v2（v2 结构更完整）：前端 `DEFAULT_PROMPT_VERSION` 与 CLI `DEFAULT_PROMPT_VERSION` 必须一致；已持久化为 v1 的用户保持 v1（无法区分「主动选择」与「沿用旧默认」，不擅自改动）
- 旧版导出配置（`tests/fixtures/config/legacy-export-2026-08.yaml`，由真实导出脱敏）前端 `importConfig` 与 CLI `ConfigLoader` 均可直接读取；导入时 `connectionStatus` 重置为 `disconnected`（运行时状态不随备份迁移），`customFields` 空值归一化为对象
- 真实 WebDAV 联调（`tests/tour/liveWebdav.test.ts`，设置 `E2E_CONFIG` 才运行，只写专用沙盒目录）发现两类 mock 测试永远发现不了的问题：（1）代理响应头白名单保留了 `content-length` 却丢了 `content-encoding`——上游 gzip 时 fetch 已解压，长度头是压缩后的，正文被截断；现在上游有内容编码时丢弃 `content-length`。（2）上传前只创建最后一级目录，`{书名}/mindmaps/` 这类两级新目录在标准 WebDAV 服务器（MKCOL 缺上级返回 409）上必然失败；现在自顶向下逐级创建，并缓存已确认存在的目录
- 输出语言 auto：前端跟随界面语言，CLI 跟随原书语言（CLI 无界面）
- 真实 AI 联调（`tests/tour/liveAI.test.ts`，同样需 `E2E_CONFIG`）发现：（1）`AIService` 请求去重处 `promise.finally(...)` 派生出无人处理的 promise，每次请求失败都会触发 unhandledRejection，已吞掉派生链（错误仍经本体抛给调用方）；（2）思维导图 JSON 提取原先只做贪婪 `{…}` 匹配，模型在 JSON 后附带含花括号的说明时必然失败，现回退为括号配平逐段尝试。网关对某模型返回 `model_not_found` 属配置问题，联调只告警不判失败
- 浏览器端到端发现并修复的 UI 问题：mindmap 模式整书导图页签永远「生成中」、全章节失败仍显示成功、375px 提示词编辑器溢出、输出语言默认 `en` 与「auto 跟随界面」文案不符、主题首次点击无反应、设置标题不随页签变化、toast 堆积
- CLI 对真实 WebDAV（InfiniCLOUD）整链路联调（沙盒小书 → 处理 → 同步 → 二次运行跳过 → 前端读回，`tests/tour/cliOutputContract.test.ts`）发现三处 mock 测试发现不了的问题：（1）webdav4 的 `propfind` 默认 `follow_redirects=False` 且不带 `Depth`，服务器对不带尾斜杠的目录返回 301、缺省 Depth 返回 403，`exists()` 直接失败、CLI 连接不上——现对实例补上跟随重定向与 `Depth: 0` 默认值；（2）Windows 上 `write_text` 把产物写成 CRLF，前端 `parseUnifiedMarkdown` 依赖 `\n\n` 导致章节全部丢失——CLI 固定写 LF，前端解析也先归一化换行；（3）`batch.sourcePath` 是服务器根下的绝对路径（示例注释曾误写「相对 syncPath」）。另注意：项目 `.env` 里的 `FASTREADER_*` 优先于 YAML。CLI 对未登记模型按 gemini-1.5-pro 价格估算费用（`FALLBACK_PRICING_MODEL`），自定义模型的费用显示会偏高
- 线上白屏（`Cannot access 'b' before initialization`，radix 块）：`manualChunks` 用 `id.includes("react-dom")` 匹配完整路径，而 pnpm 目录名带 peer 依赖后缀（`@radix-ui+react-dismissable-layer@…_@types+react-dom@…`），Cloudflare/Linux 上 radix 原语被误分进 react-vendor，形成 react-vendor ↔ radix 循环依赖；本机 Windows 的目录名被哈希缩短，复现不了。现在只按包名匹配，并用 `scripts/check-chunk-cycles.mjs` 在 `build:pages` 与 CI 中检查产物的静态循环依赖（构建失败比部署白屏好）

## 2026-11 共享服务端状态重构

### 架构变更
- 配置与状态从 localStorage 迁到 Cloudflare KV（分节 + `rev` 乐观锁 + 409 三方合并），见 `docs/deploy.md`
- 共享密码登录；`APP_PASSWORD` 正式环境必填（未配置时只有本机请求可用缺省 `123456a`，公网登录返回 503），会话签名绑定密码指纹 → 改密码全端失效
- API Key / WebDAV 密码只在服务端，`/api/ai`、`/api/dav` 按 id 注入；客户端状态里只有 `{hasSecret}`
- 章节缓存仍在浏览器 IndexedDB（体积大，且不属于「配置」）

### 写入节流（KV 免费额度 1000 写/天）
| 分区 | 触发 | 节流 |
|------|------|------|
| ai / processing / webdav / prompts | store 变更 | 800ms 防抖 + 无变化不写 |
| batch | 队列/状态变更 | 15s 防抖 |
| history / usage | 完成或 30s | 服务端 `append` 合并 |

### 服务商化模型配置
- `AIState = { providers: ProviderEntry[], active, defaultTemperature }`，运行时派生扁平 `aiConfig`（无 apiKey）
- 1.0.0 → 2.0.0 迁移按 `(协议, 规范化 baseUrl, apiKey)` 折叠；服务商 id 由内容哈希得到，导入可重复执行
- models.dev 目录由 `/api/catalog` 精简下发（5.9MB → ~960KB，gzip ~140KB），Cache API 缓存 24h，
  上游失败回退 KV 副本；价格匹配顺序：catalogId → baseUrl 主机 → 归一化 model id（官方 provider 优先）

### 提示词
- 只保留 v2；用户自定义存「相对默认的覆盖项」，内置模板升级能触达未改动的条目
- 导入 1.0.0 时取 `promptVersionConfig.v2` 与默认求差集；v1 丢弃并提示

### 网关与代理
- `proxyFetch` 只传 `X-Provider-Id` + 相对 baseUrl 的端点路径；客户端无法指定任意上游
- Gemini 从 SDK 直连改为 REST 经代理，移除 `@google/generative-ai`（首屏也更瘦）
- `vite.config.ts` 的重复开发代理已删除，本地开发用 `wrangler pages dev`

### 本轮顺手修掉的缺陷
见 `BUG.md`（PDF 翻页、导图导出格式、历史入口、i18n 缺键、移动端溢出、键盘可选、
cacheService 索引漂移与 LRU 落盘、WebDAV 自动连接依赖等）。
