## 决策

代理响应作为应用数据处理。区分 AI 的 JSON 和事件流、DAV 目录协议与文件传输，审计 PDF、ZIP 和 MD 读取入口的元数据依赖。Functions 直接设置文档隔离策略，例如限制文档源、禁止脚本和嵌入，并对可解释为活动文档的媒体类型采用安全数据类型或下载语义。认证上游内容由应用定义缓存策略。保留 DAV 客户端需要的 ETag、Range、Last-Modified 等元数据，保留 AI 的 Retry-After 和流式响应。

DAV 出站先盘点项目用到的方法。继续支持的复合操作逐一验证所有资源引用，按方法定义允许的扩展头，与现有主路径和重定向校验共用边界。将合法中文路径、相对路径和同作用域的标准 DAV 客户端表示加入兼容夹具。

## 响应与客户端兼容

Pages 的静态 `_headers` 适用于静态资源。AI、DAV、模型列表和网页导入由 Functions 强制设置 `default-src 'none'; sandbox`、`nosniff`、`DENY`、`Cross-Origin-Resource-Policy: same-origin` 和 `Cache-Control: no-store`，中间件覆盖会话拒绝及未捕获异常响应。CORP 限制跨源 `no-cors` 载入；会话 Cookie 为 `SameSite=Strict` 且接口不返回 `Access-Control-Allow-Credentials`，因此 `ALLOWED_ORIGINS` 仅覆盖预检与非凭据 CORS 校验，不打通跨源登录态读取。 [Cloudflare Pages 响应头](https://developers.cloudflare.com/pages/configuration/headers/)

AI 白名单保留 JSON、SSE、普通文本和二进制等数据类型，其他类型按二进制附件交付。上游响应体原样流式传给客户端，保留 `Retry-After` 和 `x-ratelimit-*`。模型列表由 Functions 重建 JSON。网页导入的 HTML 仍以附件交付，浏览器导入器继续按字节读取并提取正文。

DAV 响应均带附件语义。仅 `PROPFIND` 保留目录 XML 媒体类型；`206` 多段响应保留经校验 `boundary` 的 `multipart/byteranges`；允许的 DAV 文本数据类型保留经校验的上游 `charset`。DAV 文件下载使用字节流、`arrayBuffer()` 或 `text()`，PDF 和 EPUB 按书名及字节进入各自解析器，MD、TXT、JSON 和产物信封由调用方解析。封面由书籍字节提取，再走独立的封面接口。保留范围和条件读写需要的长度、范围、ETag 与修改时间，上游编码已由 Fetch 解码时丢弃压缩长度。

## DAV 方法和资源引用

`src/services/webdavService.ts` 和 `src/services/webdav/` 的直接请求与 `webdav` 库调用使用 `GET`、`PROPFIND`、`PUT`、`DELETE`、`MKCOL`。`OPTIONS` 在代理本地处理，`HEAD` 和 `MOVE` 保留为已有文档列出的兼容入口。已盘点 `src/`、`functions/` 以及库调用，`POST` 和 `COPY` 无一方调用或具体兼容约定，代理返回 405。CLI 的 DAV 客户端直接连接上游。

按方法转发条件头、缓存指令和对应的内容、深度、范围或覆盖选项。使用 DAV `If` 的请求整体拒绝，避免丢失客户端前置条件；带 `Content-Range` 的局部 PUT 明确返回 501 拒绝，避免剥离范围头后变成整文件覆盖。必需的 `MOVE Destination` 接受同作用域的完整 URL、以上游源为根的路径和以当前请求 URI 为基准的相对路径（禁止逗号防重复头拼接）；`Location` 校验放行合法路径逗号。资源引用逐段验证后转为标准 URL，禁止父级段、二次编码和解码后改变路径层级的地址。同源且同 base 的跳转最多跟随一次，每次重新解析。无法重放的流式 PUT 遇到跳转时返回明确错误。

## 公网预检与平台边界

AI、DAV、模型列表和网页导入统一检查 HTTPS URL、主机字面量以及 DoH A/AAAA 和别名记录。任一地址进入受限网段就拒绝，解析失败同样停止业务上游请求。网页导入维持 443 端口限制，AI 与 DAV 保留自定义 HTTPS 端口，Ollama 继续由浏览器直连。AI 和模型列表拒绝上游重定向。DAV 与网页导入每个允许跟随的地址都重新预检。

Cloudflare Pages Functions 对任意用户配置的上游没有可将预检 IP 钉扎到下一次 `fetch()` 的通用连接原语。`resolveOverride` 受 zone 约束。DoH 预检与实际连接分别解析，低 TTL DNS 变化仍有 TOCTOU 窗口。当前实现以预检作为应用层边界，实际连接的地址约束尚待验证。 [Cloudflare Workers Request](https://developers.cloudflare.com/workers/runtime-apis/request/#requestinitcfproperties)

生产如需约束实际连接，应采用已验证的 Workers 出站策略、在拨号时校验并钉扎地址的受控出口网关，或固定身份的转发层，并确认无直接出口绕行。在受控 Pages 预览中验证 DNS 在预检与拨号间改变时的拒绝行为，以及真实 HTTPS 上游的 AI SSE、DAV 目录、范围读取和浏览器导航隔离。连接时约束及受控预览保持待验收。
