# Change: EPUB 原文的脚注、内链与外链——查得到、跳得准、回得来

## Why

原文面板是查阅原文的唯一入口，但 EPUB 章节 HTML 写进 Shadow DOM 后没有任何链接处理：脚注点了要么没反应、要么让整个应用跳走，书内交叉引用无法跳到另一章，外链在当前页面导航会丢掉阅读状态。查阅原文时最常见的动作（看一眼脚注、跟一条「见第 5 章」）因此不可用。

## What Changes

- 新增 capability `source-reader`（原文面板的查阅行为）。本变更定义其中 EPUB 链接相关的需求；PDF 文本层由 `add-pdf-text-layer` 追加。
- 原文面板内**所有链接点击都被拦截**，不再让宿主页面导航。
- **脚注就地弹出**：识别脚注引用后在原位浮出脚注内容，不滚动、不换章；脚注在未被提取的文件里（书末注释页、被过滤的短文件）时从书内直接读取该文件。
- **书内跳转与返回**：目标落在已提取章节内时，经 `add-source-locator` 的章节映射与「跳到原文位置」跳过去，并提供「返回」；目标不在任何已提取章节里时给出说明，不跳。
- **外链新窗口打开**：只放行 `http(s)`，以 `noopener,noreferrer` 打开新窗口。
- **净化不放松**：不改 `sanitizeBookHtml` 的配置；链接语义只在净化前的惰性文档里读取，交互只作用于净化后的节点，脚注内容入 DOM 前同样经过净化。

不改提取、不改切章结果、不改章节缓存键，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 章节 HTML 净化后写进 open 模式的 Shadow DOM，一次一章 | `src/components/EpubReader.tsx:139`、`:326-331` |
| 原文面板没有任何链接点击处理（全文件只有全屏、resize 与按钮的事件） | `src/components/EpubReader.tsx:121-123`、`:424`、`:463-500` |
| 主题切换会清空并重建 Shadow DOM 内容（新增的交互必须在重建后重新生效） | `src/components/EpubReader.tsx:320`、`:346` |
| 净化配置：禁 script/iframe/form/base 等，禁 `data-*`，URI 白名单含 `blob:` | `src/utils/sanitizeHtml.ts:5-17` |
| 实测（项目内 DOMPurify 3.2.6 + jsdom）：`href`、`id`、`name`、`class`、`role` 保留；`epub:type`、`target` 被删；`javascript:` 的 `href` 被删；`id="location"` 这类与 DOM 属性同名的 id 被删 | `package.json:46`；撰写时用项目依赖临时实测，未入库，任务 1.3 固化为测试 |
| 一章 HTML 可由多个 spine 文件的片段拼接而成，各片段的相对 `href` 以各自文件为基准 | `src/services/epubProcessor.ts:740-769`、`:504-528` |
| 切片按锚点精确匹配（id 优先、其次 `name`，不做子串模糊） | `src/services/epub/sectionSlice.ts:84-85`、`:104-133` |
| 正文不足 100 字的目录项不输出为章节，书内链接可能指向未被提取的内容 | `src/services/epubProcessor.ts:270` |
| 任一 spine 文件都可按下标载入为惰性文档，不要求它属于某个已提取章节 | `src/services/epubProcessor.ts:580-596` |
| 原文面板嵌在对照栏 / 侧栏 / 抽屉里，EPUB 走 `EpubReader` | `src/components/sections/PreviewPanel.tsx:132-141` |
| 已有用 jszip 现场造 EPUB、跑真 epubjs 的测试范式 | `tests/services/epubProcessor.mobiAnchors.test.ts:1-40` |

推断 / 未验证：

- 「点了脚注整个应用跳走」只是按浏览器默认行为推断：相对 `href` 在宿主文档里按应用 URL 解析，会导航到 `/<文件名>.xhtml` 或改写地址栏 hash；没有在浏览器里复现。任务 1.1 先复现。
- 推断 epubjs 的 `section.render()` 不改写 `<a href>`（链接替换在 rendition 层）；以任务 1.2 的夹具实测为准。
- 真实书里脚注的写法分布（`epub:type`、`role="doc-noteref"`、只有上标数字）没有统计过；识别规则先覆盖夹具里的五种写法，实测再补。

## Impact

- Affected specs：新增 `source-reader`
- Affected code：`src/components/EpubReader.tsx`（链接拦截、脚注浮层、返回入口；文件已 538 行，新逻辑放新模块）、新增 `src/services/epub/bookLinks.ts`（纯函数：链接分类与目标解析）、`src/services/epubProcessor.ts`（为片段记录基准文件、按目标读取脚注片段）
- 优先级：P1
- 依赖：`add-source-locator`（章节映射、跳到原文位置、原文三态、「章未映射」）。被依赖：`add-pdf-text-layer`（向本 capability 追加需求）、`add-source-highlights`（原文 Shadow DOM 的重建时机）
- 非目标：整书连续滚动、分页 / 双栏、排版设置（字体、行高、边距）、书签、PDF 内链与注释层、目录页（nav）本身的交互改造
