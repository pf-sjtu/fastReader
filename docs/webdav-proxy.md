# WebDAV 同源代理（Cloudflare Pages Functions）

> **2026-11 起行为变更**：上游 `serverUrl` 与 WebDAV 凭据**只从服务端共享状态（KV `state:webdav`）读取**，
> 客户端只提供路径（`X-WebDAV-Path`）。客户端自带的 `Authorization` 与 `X-WebDAV-Base` 会被丢弃。
> 同时 `/api/*` 需要登录会话（见 `docs/deploy.md`）。以下文档保留原有设计与校验规则说明。

## 目的

浏览器直接访问 WebDAV（例如 PROPFIND）会触发 CORS 预检，部分 WebDAV 服务未允许 PROPFIND，导致请求被拦截。本方案通过同源代理绕过浏览器跨域限制。

## 总体架构

- 浏览器仅请求同源 `/api/dav`（需登录会话）
- Pages Functions 从共享状态取 WebDAV base 与凭据，转发请求并返回上游响应
- WebDAV URL/用户名/密码 由全员共享的配置提供，明文只在服务端

## 与需求的对应关系

- 用户配置 WebDAV URL / 用户名 / 密码 / 文件夹：写入共享状态；其中密码只有服务端可见
- 代理泛化：代理端不硬编码任何 WebDAV 信息，仅转发并校验
- 流程清晰：本手册包含代码路径、配置步骤、部署与本地开发说明

## 当前实现说明

- 浏览器只传 `X-WebDAV-Path`（相对 serverUrl 的绝对路径）与 `X-Request-Origin`
- 上游 base（`state:webdav.serverUrl`）与 Basic 凭据由代理从 KV 读取并注入
- 客户端自带的 `Authorization` / `X-WebDAV-Base` 一律丢弃（防止被当作任意上游的开放中继）
- query 形式 `?path=` 仍被接受（curl/调试用）；`?base=` 已失效，base 只认服务端配置

## 代码位置（必读）

- 代理函数：`functions/api/dav/[[path]].js`
- 前端服务层：`src/services/webdavService.ts`
- 代理工具：`src/services/webdavProxyUtils.ts`
- WebDAV UI：`src/components/project/WebDAVConfig.tsx`
- 文档：`docs/webdav-proxy.md`

## 环境变量配置（关键）

在 Cloudflare Dashboard 中配置 `ALLOWED_ORIGINS` 环境变量，无需修改代码即可调整 CORS 白名单。

### 配置步骤

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com)
2. 进入 **Pages** → 你的项目
3. 点击 **Settings** → **Environment variables**
4. 添加变量：
   - **Name**: `ALLOWED_ORIGINS`
   - **Value**: 逗号分隔的域名列表，例如：
     ```
     https://your-domain.pages.dev, https://custom-domain.com, http://localhost:5173
     ```
5. 选择环境：**Production** / **Preview**
6. 点击 **Save** 并重新部署

### 格式说明

- 多个域名用 **英文逗号** 分隔
- 支持 `http://` 和 `https://`
- 支持端口，如 `http://localhost:5173`
- 如果不设置此变量，将使用默认白名单

### 默认白名单

未设置环境变量时的默认值：

```
https://fast-read.pages.dev
https://read-app.navira.blog
http://localhost:3000
http://localhost:5173
http://127.0.0.1:5173
```

---

## 代理实现要点

### 1) 允许的请求方法
代理本地处理 `OPTIONS`，转发 `PROPFIND`、`GET`、`HEAD`、`PUT`、`DELETE`、`MKCOL` 和 `MOVE`。`src/services/webdavService.ts` 与 `src/services/webdav/` 使用目录、读写、删除和建目录方法，`HEAD` 与 `MOVE` 继续用于兼容调用。`POST` 与 `COPY` 无应用调用或具体兼容约定，返回 405。

### 2) Origin 白名单
仅允许指定来源调用代理。默认白名单：

- `https://fast-read.pages.dev`
- `https://read-app.navira.blog`
- `http://localhost:3000`
- `http://localhost:5173`
- `http://127.0.0.1:5173`

优先通过环境变量 `ALLOWED_ORIGINS` 配置（见上文）；未设置时使用 `functions/api/dav/[[path]].js` 中的默认值。
判定规则：请求带 `Origin` 头时只看它（此时伪造的 `X-Request-Origin` 无效）；浏览器的同源 GET/HEAD 不带 `Origin`，此时才回退到 `X-Request-Origin`。AI 代理（`functions/api/ai`）使用同一规则。

### 3) base URL 校验（防 SSRF）

- 必须为 HTTPS。拒绝 URL 用户信息、非公网 IP、单标签主机和已知重绑定域名。DoH 检查 A、AAAA 和别名，命中受限地址或解析失败时停止外连。
- **最终上游 URL** 必须与 base 同源且路径位于 base 之下。请求路径中的绝对 URL、协议相对地址、反斜杠、父级段和二次编码返回 400。
- **`MOVE Destination`** 必须提供合法 URL 引用。上游站点根路径、完整 URL 或从请求 URI 解析的相对路径均须留在 base 内，经校验后以完整 URL 转发。中文文件名按 URI 百分号编码。
- 跳转最多跟随一次，目标同样检查作用域和公网解析。跨源、越界或不能安全重发请求体时返回代理错误。
- 请求体上限 50MB（`MAX_BODY_BYTES`），超限 413

对应函数：`isValidUpstreamBase`、`resolveScopedUpstreamUrl`、`isWithinUpstreamScope`（`src/services/webdavProxyUtils.ts`，两个代理共用）

DoH 预检与 Pages 实际连接之间仍可能发生 DNS 变化。若部署需要连接时地址约束，须在受控预览验证出站策略或使用受控出口网关。

### 4) 预检处理（OPTIONS）

代理对 `OPTIONS` 返回 204，并带完整 CORS headers：

- `Access-Control-Allow-Origin`
- `Access-Control-Allow-Methods`
- `Access-Control-Allow-Headers`
- `Access-Control-Max-Age`

### 5) 透传 headers 与 body

- 请求头按方法白名单转发，包括 `Accept`、缓存指令和 HTTP 条件头。目录检查转发 `Depth`，文件读取转发 `Range` 和 `If-Range`，写入转发适用的内容类型或覆盖选项。Basic 凭据由 Functions 生成，DAV `If` 及其锁条件不受支持。
- 响应保留 `Content-Length`（内容编码转换时省略）、`ETag`、`Last-Modified`、`DAV`、`Content-Range`、`Accept-Ranges` 及 201 响应中同作用域的 `Location`。
- 代理响应采用 `no-store`、CSP 沙箱、`nosniff` 和附件语义。`PROPFIND` 保留目录 XML 类型，活动文件和未知类型作为二进制数据返回。
- 代理**自身**产生的错误（405 / 403 Origin / 400 / 413 / 502 上游不可达）带 `X-Proxy-Error: 1`，前端据此与上游错误区分，不会把代理拒绝误判为文件不存在

## 前端改造说明

### 用户配置（设置页）

- Server URL：`https://example.com/dav/`
- Username / Password
- Folder（同步路径）：默认 `/fastReader`

### 关键请求逻辑

- 前端统一访问 `/api/dav`
- 通过 `X-WebDAV-Path` 发送编码后的路径，例如 `/Books/My%20File.txt`

内部工具：`buildWebdavPath` 与 `buildWebdavProxyUrl`

## Cloudflare Pages 配置手册（详尽版）

### 1) 准备代码

确认仓库已包含文件：

- `functions/api/dav/[[path]].js`

Cloudflare Pages 会自动识别该目录并部署 Functions。

### 2) 绑定 Pages 项目（从 0 开始）

1. 登录 Cloudflare Dashboard
2. 左侧菜单进入 Pages → Create a project
3. 选择 Git 仓库并授权
4. 构建设置：
   - Build command：`pnpm build:pages`（类型检查由 CI 负责）
   - Build output directory：`dist`
   - Framework preset：选择你项目实际框架（Vite 通常可自动识别）
5. 点击 Save and Deploy
6. 部署完成后打开项目详情页，记录生产域名（如 `https://<name>.pages.dev`）

### 3) 启用 Functions（无需额外开关）

Pages 会自动识别 `functions/` 目录并启用 Functions。
确认方式：

- 在部署日志中看到 Functions 构建步骤
- 访问 `https://<your-pages-domain>/api/dav` 返回 405（Method not allowed）而不是 404

### 4) 配置 CORS 白名单（关键步骤）

通过上文「环境变量配置」设置 `ALLOWED_ORIGINS`（推荐）；也可修改函数中的默认值后重新部署。白名单应包含：
   - 生产域名（Pages 默认域名 + 你绑定的自定义域名）
   - 本地开发域名（如 `http://localhost:5173`）
3. 保存后重新部署（推送代码即可触发）

建议白名单示例：

- `https://<your-pages-domain>`
- `https://<your-custom-domain>`
- `http://localhost:5173`

### 5) 配置自定义域名（可选但推荐）

1. Pages → Custom domains
2. Add custom domain
3. 按提示完成 DNS 解析
4. 将新域名加入 `ALLOWED_ORIGINS`

### 6) 代理开关与调试

除可选的 `ALLOWED_ORIGINS` 外不需要其他环境变量或 Secrets。

常见错误定位：

- 403：Origin 不在白名单
- 400：Server URL 非 https / 含凭证 / 指向私网，或 path 逃出 base
- 405：方法未在白名单
- 413：请求体超过 50MB
- 502：上游不可达
（以上均带 `X-Proxy-Error: 1`）

### 7) 部署后验证

1. 打开站点
2. Settings → WebDAV
3. 填写 Server URL / Username / Password / Folder
4. 点击 Test Connection
5. 期待结果：207 Multi-Status 或目录列表

## 本地开发（推荐流程）

### 方案 A：使用 Pages 本地开发（推荐）

```bash
npx wrangler pages dev ./dist
```

- 默认端口：`http://localhost:8788`
- 可加 HTTPS：

```bash
npx wrangler pages dev --local-protocol=https ./dist
```

### 方案 B：前端开发服务器 + 远端 Pages

- 直接请求 `https://<your-pages-domain>/api/dav`
- 需要确保 `Origin` 在白名单

## 常见错误排查

- `403 Origin not allowed`
  - Origin 不在白名单
- `400 Invalid upstream base URL`
  - Server URL 非 https、含凭证或指向私网 / 本机
- `400` path 校验失败
  - 目标路径逃出 base（绝对 URL、`//host`、`../`）
- `413 Payload too large`
  - 请求体超过 50MB
- `405 Method not allowed`
  - 请求方法不在白名单
- `401/403 Unauthorized`
  - WebDAV 凭证错误或权限不足

## 安全提醒

- 浏览器凭会话调用同源接口。WebDAV 凭据由 Functions 向作用域内的上游发送。
- 代理不应记录敏感 headers
- 如果需要进一步限制，可新增 host 白名单校验

## 参考链接

- Cloudflare Pages Functions CORS 示例：https://developers.cloudflare.com/pages/functions/examples/cors-headers/
- Pages 本地开发：https://developers.cloudflare.com/pages/functions/local-development/
- Wrangler 配置：https://developers.cloudflare.com/pages/functions/wrangler-configuration/
