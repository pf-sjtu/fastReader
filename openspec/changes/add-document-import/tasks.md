## 1. 服务端抓取端点

- [x] 1.1 `functions/api/fetch-page.js`：Origin 校验、URL 校验（复用 `isBlockedUpstreamHostname`）、手动重定向 ≤3 跳逐跳校验、Content-Type 白名单、5MB 流式计数、15 秒超时、固定 UA、不转发客户端头（另加 DoH 解析校验，守卫在 `functions/_lib/pageGuard.js`）
- [x] 1.2 单测覆盖 spec 中私网、端口、重定向、超限、非 HTML 各场景（mock 上游 fetch）（`tests/securityFetchPage.test.ts`）
- [x] 1.3 `pnpm check:functions` 通过

## 2. 转换（`src/services/import/`）

- [x] 2.1 `htmlToMarkdown.ts`：字符集嗅探解码 → `DOMParser` → Readability → `sanitizeBookHtml` → turndown；标题层级规整为一二级（turndown 封装在 `domToMarkdown.ts`）
- [x] 2.2 `docxToMarkdown.ts`：mammoth 标题样式映射 → 复用 2.1 的后半段（直接走 jszip 式最小转换，复用 `bookMeta.ts` 的 ZIP 读取）
- [x] 2.3 夹具：`article.html` / `article.expected.md`、`titles.json`；`make-docx.ts` 用 jszip 现场造 DOCX（不入库二进制）
- [ ] 2.4 三个库全部动态 import；构建后记录各 chunk 的 gzip 体积写进 design；mammoth 超过 200KB 则改用 jszip 最小转换（Readability / turndown 已懒加载，未引 mammoth；gzip 体积需主代理 `pnpm build` 后记录）

## 3. 留存与打开

- [x] 3.1 `saveImported.ts`：标题净化、正文头部引用块（作者 / 来源；不写导入时间）、重名检测（`If-None-Match: *`）、写入书目录
- [ ] 3.2 导入对话框：三个来源页签、预览前 2000 字与章数、确认 / 取消、重名询问、未配置 WebDAV 的提示（已实现为「网页 / 本地 HTML·DOCX」两个来源；需浏览器实测）
- [x] 3.3 保存后以新路径走既有「打开书」流程；书库索引登记该文件（打开转换后的 File，书库经 `refresh()` 扫描登记）
- [x] 3.4 未留存时原文状态落到 `add-source-locator` 的「不可用：没有源文件路径」（书库查不到路径时既有 `fetchSource(null)` 即为此态）

## 4. 验证

- [ ] 4.1 端到端（真实 WebDAV 或 `wrangler pages dev`）：导入网页 → 处理 → 重新打开不重新付费、原文就绪（需浏览器实测 + 真 WebDAV）
- [x] 4.2 预览净化用例：含 `onerror` 与 `<script>` 的 HTML

## 5. 收尾

- [ ] 5.1 `pnpm test`、`pnpm build`、`pnpm check:functions` 通过（check:functions 已过；全量由主代理跑）
- [ ] 5.2 导入对话框在 390px 下检查：`dialog.scrollWidth === clientWidth`，长网址不撑出（保留 `grid-cols-1`）（需浏览器实测）
- [x] 5.3 更新项目 `AGENTS.md`：Overview 的支持格式、新端点的安全规则；`docs/deploy.md` 补端点说明（条目在 `.tmp/wave4-agents-add-document-import.md`，需主代理合并）
