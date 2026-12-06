## ADDED Requirements

### Requirement: 原文面板内的链接不导航宿主页面

系统 SHALL 拦截原文面板（EPUB 章节内容及其脚注浮层）里的全部链接点击，并按链接类别（脚注、书内、外部、无效）执行本 capability 规定的行为。任何链接点击 MUST NOT 改变应用页面的地址（含 hash），MUST NOT 让应用重新加载。主题切换、字号变化、换章导致原文内容重建后，拦截 MUST 仍然生效。

#### Scenario: 点一个相对路径的书内链接

- **GIVEN** 原文章里有 `<a href="ch05.xhtml#sec2">`
- **WHEN** 用户点击它
- **THEN** 应用页面的地址不变，没有发生页面导航
- **AND** 系统按「书内跳转」处理该链接

#### Scenario: 切换明暗主题后

- **GIVEN** 原文面板已显示某章，用户切换了明暗主题
- **WHEN** 用户点击章内的脚注引用
- **THEN** 行为与切换前相同（弹出脚注），页面地址不变

#### Scenario: 无效链接

- **GIVEN** 原文里一个 `<a>` 的 `href` 已被净化删除，或指向书内不存在的文件
- **WHEN** 用户点击它
- **THEN** 不发生任何导航
- **AND** 界面提示「链接目标不在本书中」

### Requirement: 脚注就地查看

系统 SHALL 识别原文里的脚注引用，点击后在引用位置旁浮出脚注内容，原文 MUST NOT 滚动或换章。识别 MUST 至少覆盖：`epub:type="noteref"`；`role="doc-noteref"`；目标元素标为脚注 / 尾注；位于上标内或文字为短编号（1–4 位数字、`[n]`、`*`、`†`）且目标锚点存在的链接。脚注内容 MUST 从书内目标文件读取，即使该文件不属于任何已提取章节。浮层 MUST 可用 Esc、点击浮层外或再次点击引用关闭，并提供「跳到该处」。

#### Scenario: 同一文件内的脚注

- **GIVEN** 夹具 `tests/fixtures/source-reader/footnote-cases.json` 中「同文件 noteref」用例：引用 `<a epub:type="noteref" href="#n1">1</a>`，脚注 `<aside epub:type="footnote" id="n1">`
- **WHEN** 用户点击引用「1」
- **THEN** 引用旁出现浮层，内容为该脚注文字
- **AND** 原文滚动位置与当前章不变

#### Scenario: 脚注在书末注释文件里

- **GIVEN** 引用指向 `notes.xhtml#n7`，而 `notes.xhtml` 正文不足 100 字或不在任何已提取章节的区间内
- **WHEN** 用户点击引用
- **THEN** 浮层显示 `notes.xhtml` 中 `n7` 的内容

#### Scenario: Mobi 转换书的上标编号

- **GIVEN** 源文档没有 `epub:type` 与 `role`，引用是 `<sup><a href="text00003.html#filepos12345">3</a></sup>`，目标锚点是空 `<span id>`、脚注文字在其后继兄弟里
- **WHEN** 用户点击「3」
- **THEN** 浮层显示锚点之后到下一个锚点之前的文字

#### Scenario: 脚注目标找不到

- **GIVEN** 引用指向的文件存在，但其中没有该锚点
- **WHEN** 用户点击引用
- **THEN** 浮层说明「找不到这条脚注的内容」，不显示其它段落的文字

#### Scenario: 超长脚注

- **WHEN** 脚注目标元素的文字超过 2000 字
- **THEN** 浮层只显示前 2000 字并提供「跳到该处」看全文

### Requirement: 书内跳转与返回

系统 SHALL 把指向书内其它位置的链接解析为「原文章 + 锚点」：目标位于某个已提取原文章的区间内时，MUST 通过 `add-source-locator` 的「跳到原文位置」跳过去（可能换章），并提供「返回」回到跳转前的「章 + 块」。返回记录 MUST 最多保留 20 次跳转。目标不在任何已提取原文章的区间内时，MUST 说明原因且不跳转。区间判定 MUST 与提取和阅读面板共用同一份区间计划（`planSpineParts`），同一文件内按文档顺序比较锚点。

#### Scenario: 跳到另一章并返回

- **GIVEN** 第 3 章第 12 块里有链接指向第 7 章中的锚点 `sec2`
- **WHEN** 用户点击该链接，再点「返回」
- **THEN** 原文先显示第 7 章，`sec2` 所在的块位于可视区并高亮，高亮在 2 秒内自行消失
- **AND** 「返回」后回到第 3 章第 12 块

#### Scenario: 一个文件里有多章

- **GIVEN** `text00000.html` 里依次是第 1、2、3 章的锚点，链接指向该文件里第 2 章与第 3 章锚点之间的某个 id
- **WHEN** 用户点击该链接
- **THEN** 原文跳到第 2 章，而不是第 1 章或第 3 章

#### Scenario: 目标在未提取的内容里

- **GIVEN** 链接目标位于版权页或被过滤掉的短文件中，不属于任何已提取原文章
- **WHEN** 用户点击该链接
- **THEN** 界面说明「目标位置不在已提取的章节里」
- **AND** 当前视图不发生跳转

#### Scenario: 原文在跳转前后变为不可用

- **GIVEN** 返回栈里有记录，此时 `add-source-locator` 定义的原文状态变为加载中或不可用（例如换书后原文重新下载）
- **WHEN** 用户点「返回」
- **THEN** 按「跳到原文位置」的三态规则提示「原文加载中」或不可用原因，不发生跳转
- **AND** 换书时返回栈被清空，不会跳进另一本书

### Requirement: 外链在新窗口打开

系统 SHALL 只对 `http:` 与 `https:` 的外部链接打开新窗口，打开方式 MUST 带 `noopener` 与 `noreferrer`；原文面板 MUST NOT 在当前页面导航到外部地址。其它协议（如 `mailto:`、`tel:`）MUST 不执行，只提示链接地址供用户复制。

#### Scenario: 普通外链

- **WHEN** 用户点击原文里的 `https://example.org/a`
- **THEN** 新窗口打开该地址，新窗口无法通过 `window.opener` 访问应用
- **AND** 应用页面保持原状

#### Scenario: 非 http 协议

- **WHEN** 用户点击 `mailto:a@example.org`
- **THEN** 不打开任何程序，界面显示该地址并可复制

### Requirement: 链接处理不放松净化

系统 SHALL 在不修改 `sanitizeBookHtml` 配置的前提下实现本 capability 的链接行为：链接类别与目标 MUST 只从净化前的惰性文档（不挂进活动 DOM）读取，点击行为 MUST 只绑定在净化后的节点上；脚注浮层显示的书籍内容 MUST 先经 `sanitizeBookHtml`。净化后的链接与链接表对不上时，该章 MUST 降级为「只拦截、不跳转」，不按猜测的目标跳转。

#### Scenario: 脚注里藏了脚本

- **GIVEN** 夹具书的脚注内容含 `<img src=x onerror=…>` 与 `<script>`
- **WHEN** 用户打开该脚注浮层
- **THEN** 浮层里没有任何事件属性与脚本元素，脚本未执行

#### Scenario: 净化配置未变

- **WHEN** 运行 `tests/securitySanitizeHtml.test.ts`
- **THEN** 既有断言全部通过，且新增断言确认 `epub:type` 与 `target` 仍被删除

#### Scenario: 链接数量对不上

- **GIVEN** 链接表记录 5 个 `<a>`，净化后的章节内容只有 4 个
- **WHEN** 用户点击其中任意链接
- **THEN** 不发生导航也不发生跳转，界面提示该章链接暂不可用
