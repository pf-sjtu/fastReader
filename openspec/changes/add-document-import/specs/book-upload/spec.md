## ADDED Requirements

### Requirement: 文档导入转为 Markdown 书

系统 SHALL 支持从三种来源导入文档：本地 `.html` / `.htm`、本地 `.docx`、一个 https 网址。每种来源 MUST 先转换为 Markdown，再作为一本 `.md` 书走既有纯文本管线（解码、按一二级标题切章、处理）；系统 MUST NOT 为导入物另写切章或处理逻辑。转换得到的标题层级 MUST 映射为 Markdown 一二级标题，使切章与普通 `.md` 一致。

#### Scenario: DOCX 按标题切章

- **GIVEN** 一个脚本生成的 `.docx`（夹具生成脚本 `tests/fixtures/doc-import/make-docx.ts`），含「标题 1」样式的 3 个段落及其正文
- **WHEN** 用户导入该文件
- **THEN** 生成的 Markdown 含 3 个一级标题
- **AND** 纯文本管线切出 3 章，章名与标题逐字相同

#### Scenario: 本地 HTML 抽取正文

- **GIVEN** 夹具 `tests/fixtures/doc-import/article.html`：含导航栏、正文 `<article>`（2 个 `<h2>`）、页脚与评论区
- **WHEN** 用户导入该文件
- **THEN** 生成的 Markdown 只包含正文部分，导航、页脚、评论区的文字都不出现
- **AND** 与 `tests/fixtures/doc-import/article.expected.md` 逐字相同

#### Scenario: 不支持的格式

- **WHEN** 用户选择 `.doc`、`.mobi` 或 `.azw3` 文件导入
- **THEN** 系统提示该格式不支持，不发起任何转换

### Requirement: 网页抓取经受限的服务端端点

网页导入 SHALL 经服务端端点 `POST /api/fetch-page` 取回页面，浏览器 MUST NOT 直连目标站点。该端点 MUST 要求已登录，并 MUST 执行与 `proxy-security` 一致的上游约束：只接受 `https:` 且端口为 443 或缺省、URL 不带用户名密码、主机名不属于本机 / 私网 / 链路本地 / CGNAT 及其 IPv6 等价地址。重定向 MUST 手动处理、最多 3 跳、每跳目标重新校验；响应 MUST 限定为 `text/html` 或 `application/xhtml+xml`，正文超过 5MB 或总耗时超过 15 秒 MUST 中止并返回错误；端点 MUST NOT 向上游转发客户端的 Cookie、Authorization 或其它自定义头。

#### Scenario: 私网地址

- **WHEN** 请求的 url 为 `https://192.168.1.10/a`、`https://localhost/a`、`https://[::1]/a` 或 `https://169.254.169.254/latest`
- **THEN** 端点返回 400，不发起上游请求

#### Scenario: 非 https 或非标准端口

- **WHEN** url 为 `http://example.com/a` 或 `https://example.com:8443/a`
- **THEN** 端点返回 400

#### Scenario: 重定向到私网

- **GIVEN** 上游对 `https://example.com/a` 返回 302，`Location: https://10.0.0.5/x`
- **WHEN** 端点处理该请求
- **THEN** 不跟随该跳，返回错误，且没有对 `10.0.0.5` 的请求

#### Scenario: 超出大小上限

- **GIVEN** 上游返回 8MB 的 HTML
- **WHEN** 端点读取响应体
- **THEN** 读到 5MB 时中止并返回 413

#### Scenario: 未登录

- **WHEN** 未带有效会话 Cookie 调用该端点
- **THEN** 返回 401

#### Scenario: 非 HTML 响应

- **WHEN** 上游返回 `application/pdf`
- **THEN** 端点返回 415，界面提示「这个网址不是网页，请下载后按文件导入」

### Requirement: 导入物留存于书目录

转换得到的 Markdown SHALL 以 `<标题>.md` 写入 WebDAV 书目录（未单独配置书目录时用同步目录），并以该路径作为这本书的源文件打开，使后续打开能从 WebDAV 补回原文。目标文件已存在时系统 MUST 询问「打开已有的」或「另存为 `<标题> (2).md`」，MUST NOT 覆盖已有文件。书目录里已有同主干名的其他格式书（`.epub` / `.pdf` / `.txt` / `.markdown`）时，系统 MUST 自动改名为「标题（网页）」或「标题（导入）」并提示原因，避免与那本书共用书 id 与云端摘要。存在性检查结果不确定时 MUST NOT 写入，并提示稍后重试。WebDAV 未配置或写入失败时，系统 MAY 继续在本机处理，但 MUST 明确提示原文没有留存；此后打开这本书时原文状态为 `add-source-locator` 定义的「不可用」，原因为「没有源文件路径」。

#### Scenario: 正常导入后再次打开

- **GIVEN** 用户导入一个网页并处理完成
- **WHEN** 第二天从书库打开这本书
- **THEN** 总结直接显示，原文状态经「加载中」变为「就绪」
- **AND** 没有章节被重新送去模型（「不重新付费」）

#### Scenario: 同名文件已存在

- **GIVEN** 书目录里已有 `人工智能简史.md`
- **WHEN** 用户导入一个标题同为「人工智能简史」的网页
- **THEN** 系统询问打开已有还是另存为 `人工智能简史 (2).md`
- **AND** 已有文件的内容与修改时间不变

#### Scenario: 未配置 WebDAV

- **GIVEN** WebDAV 未配置
- **WHEN** 用户导入一个 DOCX 并处理
- **THEN** 处理照常进行，界面显示「原文没有留存」提示
- **AND** 之后从历史打开这本书时，原文页签显示「原文不可用：没有源文件路径」

### Requirement: 导入物的书名与身份

导入物的书名 SHALL 等于保存的文件名主干：网页取正文抽取得到的标题，DOCX 取文档属性标题，均缺失时取原文件名主干或网址最后一段；标题经文件名净化（去掉 `\ / : * ? " < > |` 与控制字符，截到 80 个码点）。作者与来源（网址或原文件名）SHALL 写成正文开头的一段引用，MUST NOT 编码进文件名。导入时间 MUST NOT 写进正文（同一来源重新导入时内容必须逐字相同，否则首章缓存失效），以文件在 WebDAV 上的修改时间为准。导入后正文 MUST NOT 再被改写，以保证书身份与章节缓存键稳定。

#### Scenario: 同一网页重新导入

- **GIVEN** 某网页已导入并处理完成，网页内容没有变化
- **WHEN** 用户再次导入同一网址并选择覆盖后重新处理
- **THEN** 生成的 Markdown 与上次逐字相同，各章命中原缓存，不重新付费

#### Scenario: 网页标题含非法字符

- **WHEN** 抽取到的标题为 `AI: 过去/现在？`
- **THEN** 保存为 `AI- 过去-现在？.md`（全角问号不在非法字符集内，保留），书名为 `AI- 过去-现在？`
- **AND** 净化规则的其余边界用例见夹具 `tests/fixtures/doc-import/titles.json`

#### Scenario: 作者写在正文头部

- **GIVEN** 网页署名为「张三」，网址为 `https://example.com/post/1`
- **WHEN** 导入完成
- **THEN** Markdown 第一段是引用块，含「张三」与该网址，不含导入时间
- **AND** 文件名中不含「张三」

#### Scenario: 产物目录稳定

- **GIVEN** 一本导入物已生成速读包
- **WHEN** 在另一台设备从书库打开它
- **THEN** 产物目录的书身份与第一台设备相同，速读包直接读到，不重新生成

### Requirement: 导入转换的安全与体积约束

导入过程中任何要写入 DOM 的 HTML（含导入预览）SHALL 先经 `sanitizeBookHtml`；转换用的第三方库（正文抽取、HTML 转 Markdown、DOCX 转换）MUST 仅在用户打开导入流程时动态加载，MUST NOT 进入首屏代码。保存前系统 SHALL 预览转换结果的前 2000 字与切出的章数，由用户确认后才写入书目录。

#### Scenario: 页面含脚本

- **GIVEN** 抓取的 HTML 正文里含 `<img src=x onerror=alert(1)>` 与 `<script>`
- **WHEN** 系统显示导入预览
- **THEN** 预览 DOM 中不含 `onerror` 属性与 `<script>` 元素，脚本不执行

#### Scenario: 首屏不含转换库

- **WHEN** 执行 `pnpm build` 并检查入口 chunk
- **THEN** 入口 chunk 不包含 Readability、turndown、mammoth 的代码

#### Scenario: 用户放弃

- **WHEN** 用户在预览后点「取消」
- **THEN** 书目录里没有新文件，也没有发起任何模型调用
