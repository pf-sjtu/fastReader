## 1. 复现与夹具

- [ ] 1.1 在浏览器里复现：原文面板点相对路径链接、`#锚点` 链接、外链时的实际行为（是否改地址栏、是否重载），记录结果（需浏览器实测）
- [x] 1.2 用 jszip 现场造夹具 EPUB（参考 `tests/services/epubProcessor.mobiAnchors.test.ts`）：同文件 noteref、跨文件 noteref、书末注释文件（不足 100 字）、Mobi 风格上标编号（空 `span` 锚点）、`role="doc-noteref"` 五种脚注写法，外加跨章内链、单文件多章内链、指向版权页的内链、外链与 `mailto:`；确认 epubjs `section.render()` 是否改写 `href`
- [x] 1.3 用例清单写进 `tests/fixtures/source-reader/footnote-cases.json` 与 `link-cases.json`（输入链接 → 期望类别与目标）；`tests/securitySanitizeHtml.test.ts` 补「`epub:type`、`target` 仍被删除」的断言

## 2. 链接表（纯函数）

- [x] 2.1 新增 `src/services/epub/bookLinks.ts`：在惰性文档里按 `<a>` 文档顺序求规范化目标（按片段所属文件解析相对路径）与类别，实现 design 的脚注判定规则
- [x] 2.2 `getChapterHTML` 返回章节 HTML 的同时返回链接表；多片段章节各自按自己的文件解析（新增 `getChapterHTMLWithLinks`，`getChapterHTML` 委托它，旧签名不变）
- [x] 2.3 「目标落在哪个已提取原文章」的区间判定，复用 `planSpineParts` 与章节的 `endSpineIndex / endAnchor`（`bookTarget.locateChapter` + `EpubProcessor.linkAccess`）
- [x] 2.4 读取脚注片段：按目标载入 spine 文件、取锚点所在块（空锚点取后继兄弟到下一锚点）、截断 2000 字

## 3. 原文面板

- [x] 3.1 在 Shadow root 上做事件委托拦截所有 `<a>` 点击；内容重建后重新对齐链接表，数量不一致时降级（监听挂在 Shadow 宿主上，用 composedPath 找 `<a>`；jsdom 组件测试覆盖，浏览器内的真实导航阻止见 1.1 / 4.2）
- [x] 3.2 脚注浮层：独立 Shadow root 渲染净化后的内容，Esc / 点外部 / 再点引用关闭，「跳到该处」（定位与 390px 不溢出另见 4.2，需浏览器实测）
- [x] 3.3 书内跳转接 `add-source-locator` 的「跳到原文位置」，返回栈上限 20（`jumpToSource` 现返回 boolean；原文三态闸门拦下时不记返回栈）
- [x] 3.4 外链 `window.open(url, '_blank', 'noopener,noreferrer')`，非 http(s) 只显示可复制地址
- [x] 3.5 新逻辑放新文件，`EpubReader.tsx` 不再增长；浮层与提示样式用语义 token（EpubReader 只加了约 20 行接线：状态、加载、挂载 `EpubLinkLayer`）

## 4. 收尾

- [ ] 4.1 `pnpm test` 与 `pnpm build` 通过（相关定向测试已过；全量由主代理跑）
- [ ] 4.2 390px 下检查脚注浮层不溢出视口（浮层 `right ≤ 视口宽`）、「返回」不遮挡正文（需浏览器实测）
- [x] 4.3 更新项目 `AGENTS.md` 的 EPUB 段落：链接表在净化前生成、交互只作用于净化后的节点（条目已写在 `.tmp/wave4-agents-update-epub-source-navigation.md`，待主代理合并）
