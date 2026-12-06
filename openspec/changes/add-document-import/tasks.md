## 1. 服务端抓取端点

- [ ] 1.1 `functions/api/fetch-page.js`：Origin 校验、URL 校验（复用 `isBlockedUpstreamHostname`）、手动重定向 ≤3 跳逐跳校验、Content-Type 白名单、5MB 流式计数、15 秒超时、固定 UA、不转发客户端头
- [ ] 1.2 单测覆盖 spec 中私网、端口、重定向、超限、非 HTML 各场景（mock 上游 fetch）
- [ ] 1.3 `pnpm check:functions` 通过

## 2. 转换（`src/services/import/`）

- [ ] 2.1 `htmlToMarkdown.ts`：字符集嗅探解码 → `DOMParser` → Readability → `sanitizeBookHtml` → turndown；标题层级规整为一二级
- [ ] 2.2 `docxToMarkdown.ts`：mammoth 标题样式映射 → 复用 2.1 的后半段
- [ ] 2.3 夹具：`article.html` / `article.expected.md`、`titles.json`；`make-docx.ts` 用 jszip 现场造 DOCX（不入库二进制）
- [ ] 2.4 三个库全部动态 import；构建后记录各 chunk 的 gzip 体积写进 design；mammoth 超过 200KB 则改用 jszip 最小转换

## 3. 留存与打开

- [ ] 3.1 `saveImported.ts`：标题净化、正文头部引用块（作者 / 来源；不写导入时间）、重名检测（`If-None-Match: *`）、写入书目录
- [ ] 3.2 导入对话框：三个来源页签、预览前 2000 字与章数、确认 / 取消、重名询问、未配置 WebDAV 的提示
- [ ] 3.3 保存后以新路径走既有「打开书」流程；书库索引登记该文件
- [ ] 3.4 未留存时原文状态落到 `add-source-locator` 的「不可用：没有源文件路径」

## 4. 验证

- [ ] 4.1 端到端（真实 WebDAV 或 `wrangler pages dev`）：导入网页 → 处理 → 重新打开不重新付费、原文就绪
- [ ] 4.2 预览净化用例：含 `onerror` 与 `<script>` 的 HTML

## 5. 收尾

- [ ] 5.1 `pnpm test`、`pnpm build`、`pnpm check:functions` 通过
- [ ] 5.2 导入对话框在 390px 下检查：`dialog.scrollWidth === clientWidth`，长网址不撑出（保留 `grid-cols-1`）
- [ ] 5.3 更新项目 `AGENTS.md`：Overview 的支持格式、新端点的安全规则；`docs/deploy.md` 补端点说明
