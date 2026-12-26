# Design: 文档导入

## Context

纯文本管线把「文件本身」当正文，书名取文件名主干，`.md` 按标题切章。原文按需从 WebDAV 书目录重新下载；没有源文件路径，`add-source-locator` 的原文状态就是「不可用」。所以导入要解决的不只是「转换」，还有「转换结果作为一本书长期存在」。

## Goals / Non-Goals

- Goals：三种来源 → 一个确定的 `.md` 文件 → 既有管线；同一导入物反复打开不重新付费；网页抓取不打开 SSRF 口子。
- Non-Goals：保真排版（表格、脚注只做尽力转换）、图片、需要登录的页面、抓取历史 / 订阅。

## Decisions

### 1. 统一中间形态：Markdown 文件，存进书目录

导入 = 转换 + 写一个 `<标题>.md` 到书目录（`booksPath`，未单设时用同步目录）+ 以该路径打开。之后它与手工放进去的 `.md` 没有区别：书库可见、原文可补、批量可选。

- 为什么必须存：不存的话，内存里的 Markdown 只活到关页面；再次打开时缓存里的总结能显示，原文却是「不可用」，溯源、问书、书内搜索全部退化。
- 重名不覆盖：目标已存在时询问「打开已有的 / 另存为 `<标题> (2).md`」，绝不静默覆盖——覆盖会改变正文哈希，让已处理的结果对不上原文。
- WebDAV 未配置或写入失败：仍可在本机处理，界面明确提示「原文没有留存，下次打开只能看总结」。

### 2. 书的身份由文件名决定，作者写进正文头部

`bookKey = 书名|作者`，而 md/txt 不从文件名推断作者，管线里作者为空。所以导入物的身份就是 `<标题>|`，只要文件名不变就稳定。作者、来源网址 / 原文件名、抓取时间写成正文最前面的一段引用块；它属于第一章正文，导入后不再变化，因此不影响缓存复用。**不在文件名里编码作者**（`标题 - 作者.md` 的拆分规则只对 epub/pdf 生效，改它会影响既有书）。

### 3. 网页：服务端只抓字节，浏览器做抽取

`POST /api/fetch-page {url}` 返回原始 HTML 字节与上游 `Content-Type`。规则：只收 `https:`、端口 443 或缺省、不带用户名密码、主机名过 `isBlockedUpstreamHostname`；`redirect: 'manual'`，最多 3 跳，每跳目标重新做同样校验；只接受 `text/html` 与 `application/xhtml+xml`；响应体流式计数，超过 5MB 中止；总超时 15 秒；不转发任何客户端头与 Cookie，固定 `User-Agent`；Origin 校验与 DAV 代理一致；登录由全局中间件保证。

- 为什么抽取不放 Worker：Workers 没有 DOM，要引 linkedom 一类库进函数包；浏览器有原生 `DOMParser`，Readability 直接可用。
- 已知局限：主机名校验是字面量判断，挡不住解析到私网的公网域名（既有代码注释已写明）；本端点只发 GET、不带凭据、只回 HTML，风险面小于 DAV 代理。

### 4. 转换库与懒加载

| 来源 | 流程 | 库 |
|---|---|---|
| 网页 / 本地 HTML | 字符集解码 → `DOMParser` → Readability 抽正文与标题 / 署名 → `sanitizeBookHtml` → HTML 转 Markdown | `@mozilla/readability`、`turndown` |
| DOCX | DOCX → 语义 HTML（标题样式映射为 h1–h3）→ `sanitizeBookHtml` → HTML 转 Markdown | `mammoth` + 上同 |

三者只在导入对话框里按需 `import()`，各自独立 chunk。任务 2.4 记录 gzip 体积；mammoth 若超过 200KB（gzip），改为基于 jszip 读 `word/document.xml` 的最小转换（只取段落、标题样式、列表）。

### 实施记录（2026-12-06）

- 网页用 `@mozilla/readability` 0.6 + `turndown` 7.2（顺序：解码 → `sanitizeBookHtml` → Readability → 再净化 → turndown）。
  净化会丢掉 `<head>`，所以标题 / 署名 / og:title 先从原文档读出再拼回给 Readability。
- **不引 mammoth / jszip**：DOCX 复用书库的极简 ZIP 读取读 `word/document.xml`（按样式**名**认标题，中文 Word 的样式 id 是 "1"/"2"），
  生成语义 HTML 后走同一个 turndown 后半段（`domToMarkdown.ts`：标题级别规整、丢图片、非 http 链接只留文字、代码围栏里行首 `#` 补空格）。
- 全部在导入对话框里按需加载（`FileUploadCard` 对 `ImportDialog` 用 `lazy`，对话框再 `import()` 转换模块），首屏不含。
- Readability 的已知行为：正文少于默认阈值（500 字符）时会退回不剔除噪音区块的宽松模式；短小装饰块（如「分享到」）可能保留。
- 2.4 的 gzip 体积未记录（构建由主代理统一跑）。
- 端点的 SSRF 防护在设计之外加了 DoH 解析校验（A/AAAA 任一落在禁用网段即拒，解析失败按拒绝处理）与常见重绑定域名后缀；
  仍有「解析与连接之间换值」的窗口，Workers 出站不进内网是另一道屏障。

## Risks / Trade-offs

- Readability 对导航密集、评论多的页面可能抽错：转换后先预览前 2000 字，用户确认再保存。
- 同一网址再次导入会得到新的正文（页面变了），这是新书而不是旧书的更新；重名询问会提示已有同名文件。

## Open Questions

- 预览里是否允许用户手动修改标题（即文件名）？倾向允许，因为它决定书的身份。

本地生产构建实测 gzip 体积为 ImportDialog 3.99 kB、importDocument 18.33 kB（Readability 与 turndown 合包）。DOCX 复用已有 ZIP 读取，未引入 mammoth。共享 files 分块为 93.55 kB，不能全部计作导入增量。
