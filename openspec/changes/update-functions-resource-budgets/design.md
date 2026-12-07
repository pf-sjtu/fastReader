## 决策

`functions/_lib/bodyBudget.js` 提供按字节读取 JSON、文本和二进制的入口。合法十进制 `Content-Length` 可提前拒绝超限，读取时仍累计实际字节。空值、负数、小数和合并后的多值声明均判无效；缺失声明时照常读取。计数先于 UTF‑8 解码及 JSON 解析，多字节字符跨块时保持完整。缓冲按收到的字节扩容，最多增长到对应上限。超限或超时立即发起取消并释放 reader，错误响应无需等待底层取消完成。

## 入口预算

MiB 和 KiB 均以 1024 为基数。带正文的入口先处理实际字节超限 `413 payload_too_large`、读取超时 `408 request_timeout` 和声明非法 `400 invalid_content_length`。表中列出各入口的上游预算及特有行为。

| Functions 入口 | 客户端正文 | 上游正文 | 时间预算与错误 |
| --- | --- | --- | --- |
| `POST /api/auth/login` | JSON 16 KiB | — | 入站 15 秒；保留密码校验与限速契约 |
| `PUT /api/state/:section` | JSON 2 MiB | — | 入站 15 秒；坏 JSON `400 invalid_json`，通过正文与输入校验后才访问写入层 |
| `POST /api/state/:section/append` | JSON 512 KiB | — | 入站 15 秒；同上，保留既有追加与幂等校验 |
| `PUT /api/covers/:id` | WebP 48 KiB | — | 入站 15 秒；允许带元数据的空正文更新，仍检查 WebP 格式 |
| `POST /api/covers/bulk` | JSON 1.5 MiB，最多 40 项 | — | 入站 15 秒；保留每张图 48 KiB 限制 |
| `POST /api/covers/delete` | JSON 16 KiB，最多 200 个 id | — | 入站 15 秒；坏 JSON `400 invalid_json` |
| `POST /api/providers/models` | JSON 32 KiB | JSON 2 MiB；最多返回 1000 个去重模型 id | 入站 15 秒，上游自发起请求到读完共 15 秒；上游超限 `502 upstream_response_too_large`，超时 `504 upstream_timeout`；保留凭据校验、状态映射与隔离头 |
| `GET /api/catalog`、`POST /api/catalog/lookup` | GET 无正文；lookup JSON 128 KiB，最多查 500 个 id | 三个公开源各 16 MiB；合并目录的 Cache API 正文 4 MiB | 入站 15 秒，每个源共 20 秒，缓存读取 15 秒；源失败按现有降级逻辑处理，全部失败且无 KV 兜底时 `503 catalog_unavailable` |
| `GET/POST /api/ai/*` | GET 无正文；POST 20 MiB | SSE、JSON 等协议数据均按下游速率流式转发 | 入站 60 秒；上游响应头 180 秒，读流单次等待 180 秒，自发起上游请求起总计 30 分钟。头部提交前超时返回 `504 upstream_timeout`；SSE 提交后超时先注入 `event: juhua_proxy_error` 帧再关闭并中止上游，客户端解析器抛出带 `status: 504` 的错误进入 `retryable` 重试。`wrangler.toml` 启用 `enable_request_signal`，SSE 有界缓存未完成行（单行协议上限 2 MiB，超限在最后完整行边界发 `upstream_line_too_long` 错误帧并中止上游）以保证已转发流恒停在行边界，等待静默上游期间每 2 秒写入合法注释 `: keepalive\n`（不重置空闲计时）以在客户端断开时主动触发 `workerd` 下游取消并中止上游 |
| `PUT /api/dav/*` | 50 MiB，按流计数 | 流式 | 自发起上传起，到上传及收到上游响应头共 10 分钟；未完成上传时超时返回 `408 request_timeout`，上传已完成而仍无上游响应头则 `504 upstream_timeout` |
| `PROPFIND /api/dav/*` | XML 64 KiB，可在限定范围内重放 | 流式 | 入站 15 秒；每次上游响应头 60 秒，超时 `504 upstream_timeout` |
| DAV `GET` / `HEAD` / `DELETE` / `MKCOL` / `MOVE` | 禁止正文；保留长度声明超过 50 MiB 时先回 413 的契约 | 流式 | 每次上游响应头 60 秒，超时 `504 upstream_timeout` |
| `POST /api/fetch-page` | JSON 4 KiB | HTML 5 MiB | 入站 15 秒；出站含 DNS、最多 3 次重定向、下载，共 15 秒；上游超限 `502 upstream_response_too_large`，超时 504 |
| AI、DAV、模型探测、抓页共用 DoH | — | A、AAAA 各 64 KiB | 默认 5 秒；抓页受该路由的总时限约束，正文每次读取最多 5 秒；异常关闭出站访问并保留原 DNS 错误契约 |
| `OPTIONS`、`/api/auth/me`、`/api/auth/logout`、状态和封面读接口、单条封面删除、全局中间件 | 无正文读取 | — | 沿用现有会话、存储和响应处理 |

正文预算依据来自现有业务限制与离线夹具。仓库的两份配置导出样本实测 24,555 和 9,643 字节，DAV 协议夹具实测 1,726 字节。单张封面和封面批量写入沿用 48 KiB、1.5 MiB 上限。200 个最长封面 id 的 JSON 约 4.4 kB。公开目录代码估计三份原始 JSON 合计约 10 MB，合并后约 1 MB。OCR 每次识别发送一张图片，渲染器限制每张 JPEG 1.5 MiB，base64 占约 2 MiB。离线验收按这个最大单页图片负载构造 JSON，另用 50 MiB 分块上传、64 MiB SSE 和超过 2 MiB 的模型列表覆盖边界。正文上限与共享状态 D1 行上限独立，HTTP 校验通过后仍由 `update-shared-state-write-integrity` 负责持久化校验。

## DAV 上传中止

PUT 中 ≤ 1 MiB 且声明了明确 `Content-Length` 的条件请求（带 `If-Match` / `If-None-Match` / `If-Modified-Since` / `If-Unmodified-Since`，覆盖全部业务条件写回）先按有界预算缓冲并核对长度再发送，并在代理内有界读完上游提前返回的非 2xx 错误正文后再提交给客户端（传输失败统一返回结构化 `502 Upstream unreachable`，避免转发半截响应流引发 `socket hang up`）。其余 PUT（> 1 MiB 或分块流式）经过 0 缓冲背压 `TransformStream`，每次只向上游送出仍在预算内的块。Workers 对已知非零长度使用 `FixedLengthStream` 生成出站 `Content-Length`，实际长度不符即中止。未知长度经 `IdentityTransformStream` 分块传输。超限、长度不符或超时时，代理取消客户端源流，以标准 `AbortError` 中止上游 fetch，并把对应的 HTTP 错误回给客户端。上游即使提前回了成功状态，代理也要等到该次上传校验完才确认成功。流式上传收到提前非 2xx 错误响应时，先在 5 秒短时限与有界预算内读完错误正文再停止上传流（若上游未消费完请求体即强制销毁套接字，受 RFC 9112 §9.6 HTTP/1.1 TCP Reset 语义限制，底层仍可能重置为 `502 Upstream unreachable`，绝不误判为上传成功；上游分阶段关闭连接可降低 `412` 正文丢失风险）；代理在收到提前 3xx 重定向响应头、跳转 `Location` 仍在原 DAV 范围内且通过公网预检时，先取消上游响应体与上传流并稳定返回 `502 upstream_redirect_body_not_replayable`（`Location` 越界返回 `502 upstream_redirect_not_allowed`，公网预检失败按出站策略返回对应 403/502，未收到响应头时归入通用 `502 Upstream unreachable`，以上均绝不重放）。PUT 正文无法重放，因此只允许 `PROPFIND` 等有可重放正文的请求在原 DAV 范围内按既有规则重发。

线上需核验配置中的 DAV 服务对分块上传、取消后的部分文件及条件重试的行为，以及合法大请求和慢推理的耗时分布。离线测试覆盖本地 HTTP 传输和取消信号，远端是否原子写入由 DAV 服务决定。

Workers 根据正文来源生成长度标头。 [Workers Request](https://developers.cloudflare.com/workers/runtime-apis/request/)
