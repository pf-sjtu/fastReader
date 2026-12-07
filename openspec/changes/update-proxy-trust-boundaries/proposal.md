# 收紧代理目标与响应的信任边界

## Why

优先级 P1。AI 和 WebDAV 同源代理消费外部上游的内容类型，Functions 的响应策略需要独立保护浏览器文档上下文。外连路径也需要覆盖 WebDAV 操作引用的资源地址，以及公网域名解析后的目的地。源码可见这些校验范围与现有代理规格的目标有差距。线上是否存在可达的受限网络、哪些 WebDAV 提供方支持相关扩展，须在实施时查证。

## What Changes

- 为代理数据响应设定由 Functions 控制的内容类型、浏览器隔离和缓存策略。
- 对 WebDAV 写操作涉及的全部资源校验作用域，限制代理能转发的方法与头字段。
- 对 AI、WebDAV、模型列表的外连统一执行目的地址策略。复用网页导入已有的校验经验，核对 DNS 预检与连接时约束之间的差异。
- 保持正常模型流式输出、WebDAV 文件与范围读取、目录 XML 解析、自定义公网服务商与浏览器直连 Ollama 的使用方式。

## Impact

- 涉及 `proxy-security`，与 `update-upstream-credential-binding` 可独立验收。
- 涉及 `functions/_middleware.js`、AI 与 WebDAV 代理、模型列表、`pageGuard.js` 和上游 URL 工具。
- 如需收回未使用的 DAV 方法，实施前核对一方调用与已记录的外部兼容需求。

参考 [Cloudflare Pages 响应头](https://developers.cloudflare.com/pages/configuration/headers/)、[MDN CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox)、[RFC 4918](https://www.rfc-editor.org/rfc/rfc4918.html)、[OWASP 服务端请求安全指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。
