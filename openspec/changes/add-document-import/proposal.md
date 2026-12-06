# Change: 导入非电子书文档（本地 HTML、DOCX、网页文章）

## Why

长文章、报告、Word 文档同样需要提炼，但现在只能先手工转成 `.txt` / `.md` 再上传。纯文本管线已经完整（解码、按标题切章、与 CLI 同语义），缺的只是「把文档转成 Markdown 并像一本书那样留存」这一步。

## What Changes

- 新增三种导入来源，统一转成 Markdown 后走既有纯文本管线：本地 `.html` / `.htm`、本地 `.docx`、输入一个 https 网址抓取网页文章。
- 网页抓取经新的服务端端点 `POST /api/fetch-page`：只收 https 公网地址、拦截私网、逐跳校验重定向、限大小与超时、需登录；端点只取回 HTML 字节，**正文抽取与转换在浏览器端做**。
- 转换库（正文抽取、HTML→Markdown、DOCX→HTML）全部懒加载，只在用户真的导入时下载。
- 转换得到的 Markdown **存进 WebDAV 书目录**成为一本普通 `.md` 书，此后打开、原文查阅、批量处理都与其它纯文本书一致；WebDAV 未配置时仍可处理，但明确提示原文不会留存。
- 书名由文件名决定（与既有 `.md` 规则一致）：导入时以「抽取到的标题」作文件名，作者与来源写在正文头部，保证缓存键与产物目录稳定。
- 转换过程中任何要入 DOM 的 HTML（预览）先经 `sanitizeBookHtml`。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 纯文本书识别只认 `.txt .md .markdown` 与 text/plain、markdown MIME，刻意排除 `text/html` | `src/utils/file.ts:24-36` |
| 纯文本书名 = 文件名主干；`.md` 按一二级标题切章 | `src/services/pipeline/plainText.ts:22-26`、`:108` |
| 书库扫描书目录，认 `.txt .md .markdown`；md/txt 不从文件名推断作者 | `src/services/library/libraryService.ts:60`、`openspec/specs/library/spec.md:137-138` |
| 书库可向 WebDAV 写二进制文件 | `src/services/library/libraryIO.ts:84-87` |
| 打开已处理的书时按书库里的路径从 WebDAV 补原文；没有路径就补不了 | `src/App.tsx:171-176`、`src/hooks/useBookProcessing.ts:313-322` |
| 产物目录的书身份是 `书名|作者` | `src/services/artifacts/envelope.ts:60-61` |
| 章节缓存键含「标题 + 正文」哈希，正文变了缓存失效 | `src/services/pipeline/persistence.ts:87-92` |
| 上游主机拦截是字面量判断（本机 / 私网 / 链路本地 / CGNAT / IPv6 等价），不防 DNS rebinding | `src/services/webdavProxyUtils.ts:115-157` |
| 上游必须 https、不得带用户名密码 | `src/services/webdavProxyUtils.ts:159-170` |
| DAV 代理：50MB 请求体上限、`redirect: 'manual'`、只在作用域内跟随一次重定向 | `functions/api/dav/[[path]].js:20`、`:171-196` |
| `/api/*`（除 `/api/auth/*`）由中间件强制登录 | `functions/_middleware.js:1`、`:38-48` |
| 全站 CSP `connect-src` 已放行 `https:`，浏览器直连外站被拦的是 CORS 而不是 CSP | `public/_headers:4` |
| 现有依赖有 `dompurify`、`jszip`（dev）、`yaml`；没有 Readability、turndown、mammoth | `package.json:46`、`:67`、`:88` |

推断 / 未验证：三个候选库的体积（`@mozilla/readability`、`turndown`、`mammoth` 浏览器构建）未在本仓库实测，任务 2.4 构建后记录 gzip 体积；mammoth 的浏览器包预计是三者中最大的。Readability 对中文资讯站、公众号文章的正文识别率未测；Cloudflare Workers 的出站 `fetch` 能否访问私网地址未核实（主机名校验仍按既有规则做，不依赖平台行为）。

## Impact

- Affected specs：`book-upload`（ADDED）
- Affected code：新增 `functions/api/fetch-page.js`、`src/services/import/`（`htmlToMarkdown.ts`、`docxToMarkdown.ts`、`fetchPage.ts`、`saveImported.ts`）、上传区的导入入口；复用 `src/services/webdavProxyUtils.ts`、`src/utils/sanitizeHtml.ts`、`src/services/pipeline/plainText.ts`
- 优先级：P2。依赖 `add-source-locator` 的原文三态（未留存时的「不可用」原因）；不被依赖
- 非目标：mobi / azw3（明确不做）；需要登录或付费墙后的网页；整站 / 多页抓取与 RSS；图片与附件导入；批量导入网址；`.doc`（旧二进制格式）、`.odt`、`.rtf`；CLI 侧导入
