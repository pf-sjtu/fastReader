# 部署与本地开发

咀华（原 fastReader）从「纯浏览器 SPA」改成了「Pages Functions + 共享状态」架构：

- **所有配置与状态**（AI 服务商、处理选项、WebDAV、提示词、处理历史、批量队列、Token 用量）保存在 Cloudflare D1，全员共用一份。
- **API Key / WebDAV 密码只存在于服务端**，由 `/api/ai` 与 `/api/dav` 代理在转发时注入；浏览器只拿得到 `{ hasSecret: true }`。
- **访问控制**：共享密码登录，密码来自环境变量 `APP_PASSWORD`（正式环境必填；未配置时只有本机请求可用缺省 `123456a`，公网登录返回 503），会话 Cookie 有效期 30 天。

> 只跑 `pnpm dev`（纯 vite）已经不能工作：`/api/*` 全部由 Pages Functions 提供。

## 1. 首次部署

### 1.1 创建 KV namespace

```bash
# Windows ARM64 下 wrangler 走 x64 仿真，能正常用
pnpm dlx wrangler kv namespace create FASTREADER_KV
```

把输出里的 `id` 填进 `wrangler.toml` 的 `kv_namespaces`（**必须填**：`wrangler.toml` 存在时，Pages 部署以它的绑定为准，
会覆盖 Dashboard 里的设置；占位符会导致部署报 `Invalid KV namespace ID`）。KV namespace id 不是密钥，可以提交：

```toml
kv_namespaces = [
  { binding = "FASTREADER_KV", id = "<上一步的 id>" }
]
```

### 1.1b 创建 D1 数据库（书库索引和共享状态）

```bash
pnpm dlx wrangler d1 create fastreader-index
```

把输出里的 `database_id` 填进 `wrangler.toml` 的 `[[d1_databases]]`（`binding = "FASTREADER_DB"`）。**不需要手动建表**：首次请求会自动建表，
并把 KV 里已有的 `covers:index` 和各个 `state:*` 分区导入 D1。首次访问分区时保留版本号和内容，导入成功后 D1 是权威来源，KV 原件保留。已有旧索引时可用 `python scripts/covers_d1.py migrate` 提前迁移并核对。

未绑定 D1 的实例仍能沿用 KV，但只有绑定 D1 才有原子条件写入。迁移后回滚部署应保留 D1 读写。早期版本只识别 KV，切回这类版本前要先暂停写入并核对回迁数据。

### 1.2 配置环境变量

Cloudflare Dashboard → **Workers & Pages** → 项目 → **Settings** → **Variables and Secrets**：

| 变量 | 必填 | 说明 |
|------|------|------|
| `APP_PASSWORD` | **必填** | 共享登录密码。正式环境留空时 `/api/auth/login` 直接返回 503（`password_not_configured`）——只在 `localhost`/`127.0.0.1`/`*.local` 这类本机开发环境才允许回落到缺省 `123456a` |
| `SESSION_SECRET` | 可选 | 会话签名密钥。留空时由 `APP_PASSWORD` 派生 |
| `RATE_LIMIT_AI_PER_MIN` / `RATE_LIMIT_DAV_PER_MIN` | 可选 | `/api/ai`、`/api/dav` 每 IP 每分钟请求上限，缺省 3000（约合法批量峰值的 2 倍），`0` 关闭。见下方「请求限速」 |
| `RATE_LIMIT_FETCH_PER_MIN` | 可选 | `/api/fetch-page`（网页导入的服务端抓取）每 IP 每分钟请求上限，缺省 **60**（抓网页是低频操作，不按批量峰值放宽）、`0` 关闭；计数规则同上 |
| `ALLOWED_ORIGINS` | 可选 | 额外的 CORS 白名单，逗号分隔（默认已含 `fast-read.pages.dev`、`read-app.navira.blog`、本机开发端口） |

**改密码 = 让所有已登录浏览器立刻失效**（会话签名里带密码指纹），无需额外操作。

> ⚠️ **密码即管理员**：这是一个单密码共享实例，任何拿到密码的人都能改 AI 服务商、WebDAV 地址与提示词，
> 等价于拿到 WebDAV 的读写权限。请当作内部工具使用，不要把密码发给不可信的人。

#### 请求限速与响应头

- **限速是 isolate 级软上限**：`/api/ai`、`/api/dav` 与 `/api/fetch-page` 按 `cf-connecting-ip` 做 60 秒固定窗口计数，计数只在 isolate 内存里，不写 KV/D1
  （KV 免费额度约 1000 写/天且最终一致，不适合逐请求计数）。Cloudflare 会把同一客户端分到多个 isolate，实际放行量可能是阈值的数倍，
  所以它只用来截住失控的重试风暴，不防有预谋的攻击者。超限返回 429 + `Retry-After` + `X-Proxy-Error: 1`，前端按限流退避重试。
- 需要更硬的限制时可在 Cloudflare 侧加：自定义域名的 WAF 速率限制规则（`*.pages.dev` 上不可用）；Workers Rate Limiting 绑定能否用于 Pages Functions 尚未核实。
- 响应头：`public/_headers` 与中间件都加了 `Strict-Transport-Security: max-age=31536000`（无 `includeSubDomains`/`preload`）与 `Permissions-Policy`
  （只对本站放行全屏与剪贴板写入）。`*.pages.dev` 本就在浏览器 HSTS 预载列表内，HSTS 对自定义域名才有实际作用。

### 1.3 部署

```bash
pnpm build:pages          # vite build + 首屏、chunk 循环和 Functions 检查
pnpm dlx wrangler pages deploy dist
```

CI（`.github/workflows/ci.yml`）会跑 typecheck / lint / test / build，并检查构建产物的静态 chunk 依赖。登录入口的 JS 按实际入口脚本、modulepreload 与静态传递依赖去重计算，逐文件 gzip 后合计不得超过 200 KiB。初始化向导、书库、处理表单和阅读工作台须独立加载，避开登录入口和主应用壳的静态依赖。CLI 侧另跑 `pytest`。

## 2. 本地开发

```bash
pnpm build:pages
pnpm dlx wrangler pages dev dist --kv FASTREADER_KV --d1 FASTREADER_DB --binding APP_PASSWORD=123456a
```

- 本地 KV 和 D1 持久化到 `.wrangler/state`，不需要真账号。
- 改前端代码时用两个终端：`pnpm build:pages --watch` 之类不方便，推荐直接 `pnpm dlx wrangler pages dev dist --kv FASTREADER_KV` + 需要时手动 build；或者用 `vite build --watch` 配合 `pages dev`。
- 本地默认密码也是 `123456a`；想验证「改密码使会话失效」，重启 dev server 时换 `--binding APP_PASSWORD=xxx`。

## 3. 首次访问（初始化向导）

服务端共享状态为空时，登录后会进入初始化向导，三种方式：

1. **导入配置文件** —— 选一个 `ebook-to-mindmap-config-*.yaml`（1.0.0 或 2.0.0 都支持）。
2. **导入本浏览器旧配置** —— 从 localStorage 读旧数据（拆分前的 `ebook-mindmap-config` 与拆分后的各子键），只在检测到数据时可点。
3. **从空白开始** —— 之后在设置里逐个添加服务商。

导入前会展示预览（新增几个服务商 / 几个模型 / 提示词覆盖项 / WebDAV），确认后才写入服务端。

## 4. 共享状态的写入行为

- 配置写入 **800ms 防抖**，只有数据真的变化才写。
- 批量队列 **15s 防抖**；Token 用量 **30s 或一本书结束**时合并提交。
- 处理历史 / 用量走 `POST /api/state/:section/append`。D1 冲突后重读再合并，用量保留最近 1024 个操作 ID 供客户端重试去重。
- 窗口重新聚焦 + 每 60s 轮询一次远端（只读）。
- 顶栏图标指示同步状态：已同步 / 同步中 / 冲突 / 离线。冲突时按字段三方合并，同字段双改则远端胜出并提示。

## 5. 已知限制

- 并发新增服务商时，数组按「原子值、远端胜出」合并，可能只保留一边。
- **代理限速**（`/api/ai`、`/api/dav`）只用 isolate 内存、不写 KV，多 isolate 时实际放行量可达阈值数倍，只防失控重试。
- **登录失败限速**用「isolate 内内存计数 + KV 兜底」：能挡住常规爆破，但多 isolate 并发仍可能超出阈值。
- **密钥导出**：`导出时包含密钥` 只能导出本次会话里新输入、尚未提交的密钥。服务端已保存的密钥浏览器读不到（这是设计目标），
  导出文件里其余密钥是 `${FASTREADER_...}` 占位符。
- **批量队列租约**靠 30s 心跳续期（页面被浏览器挂起超过 2 分钟才会被他人接管）。
- 服务端无法访问用户本机的 Ollama：`ollama` 类型的服务商走浏览器直连，不经过 `/api/ai`。
- UV 环境：Windows ARM64 上 `uv sync` 需要能编译 `cryptography`；如失败，可用系统 Python 跑 `python -m pytest`（`pyproject.toml` 的依赖不含已移除的 Gemini SDK）。
