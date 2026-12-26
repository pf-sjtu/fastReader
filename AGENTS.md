<!-- OPENSPEC:START -->
# OpenSpec Instructions

These instructions are for AI assistants working in this project.

Always open `@/openspec/AGENTS.md` when the request:
- Mentions planning or proposals (words like proposal, spec, change, plan)
- Introduces new capabilities, breaking changes, architecture shifts, or big performance/security work
- Sounds ambiguous and you need the authoritative spec before coding

Use `@/openspec/AGENTS.md` to learn:
- How to create and apply change proposals
- Spec format and conventions
- Project structure and guidelines

Keep this managed block so 'openspec update' can refresh the instructions.

<!-- OPENSPEC:END -->
# 操作守则
- 使用中文回复和撰写文档，特别是openspec文档
- 有实质代码/配置改动时，**必须**按下方「修改 → 测试 → 提交 → 推送」流程收尾，不得只改代码不验证、不落地版本库

## 修改 → 测试 → 提交 → 推送（强制流程）

完成可交付改动后，按顺序执行；任一步失败则先修复再继续，不得跳过。

### 1. 修改（Modify）
- 先读相关实现与本文件约束，沿用现有模式，只改必要范围
- 不碰无关文件；工作树已有他人/用户改动不擅自回滚
- 禁止直接编辑 `.env`；密钥不入库

### 2. 测试（Test）
改动涉及前端/逻辑时，至少跑通与改动相关的检查（按改动面取子集，**有测试体系时优先真实测试**）：

| 改动类型 | 最低要求 |
|---------|----------|
| 业务逻辑 / store / services | `pnpm test`（或针对相关文件的 vitest） |
| UI / 样式 / 布局 | `pnpm build` 或等价 Vite 构建通过；能本地 dev 时说明关键路径已自测 |
| 类型 / 接口变更 | 构建含类型检查通过（`pnpm build` 内含 `tsc`） |
| 仅文档 / AGENTS 文案 | 可跳过自动化测试，仍须 commit |

- 测试失败必须先修再提交；无法跑通时在回复中标明 **未验证项与风险**
- 长期/关键链路测试放 `tests/`（含 `tests/circuit/` 若有）

### 3. 提交（Commit）
测试通过后：

```bash
git status
git diff
git log -5 --oneline   # 对齐既有 message 风格
git add <相关文件>     # 不 stage 无关改动、密钥、大体积产物
git commit -m "..."    # 中文或项目既有风格；写清动机与主要改动
```

- **构建号**：`src/buildInfo.ts` 的 `BUILD_VERSION`（`YYYYMMDD.bN`）由 `pre-commit` hook 自动 bump；首次 clone 后执行 `pnpm hooks:install`（或 `pnpm install` 触发 `prepare`）。若 hook 未生效，提交前手动 `node scripts/bump-build.mjs` 并 `git add src/buildInfo.ts`
- 提交信息聚焦「为什么」与关键改动，避免空泛 `update` / `fix`
- 不使用 `git commit --amend` 改写已推送历史，除非用户明确要求

### 4. 推送（Push）
提交成功后推送到远程跟踪分支：

```bash
git push -u origin HEAD
```

- **默认执行 push**（本项目约定：改动闭环含远程同步）
- 禁止 force-push 到 `master` / `main` 等共享分支
- push 失败（冲突/权限）须报告并协助解决，不得假装已推送
- 若用户当轮明确说「先不要 push」，可停在 commit，并在回复中注明

### 5. 收尾汇报
回复中简要写明：改了什么、跑了哪些测试、commit hash、是否已 push。


# Project Context (Architecture)

## Overview
**咀华 Juhua**（原名 fastReader）- AI 电子书精读工具，EPUB / PDF / TXT / Markdown 转章节总结、思维导图与全书综述。
**产品定位：提炼器为主，阅读器只用来查阅原文**（个人 / 小圈子自用，不做多用户）。差距、优先级、在途的 OpenSpec change 与「不做」清单见 `docs/roadmap.md`；会让已处理的书重新付费的方案（改章节提示词、改切章结果）要先说明成本。
纯文本（`.txt` / `.md` / `.markdown`）没有解析器，正文就是文件本身；`.md` 按一二级标题切章，没有标题就整篇一章。
前端（`src/services/pipeline/plainText.ts`）与 CLI（`src/cli/plain_text.py`）同语义，夹具 `tests/fixtures/plain-text-cases.json`；
编码回退到 GB18030 与 UTF-16（带 BOM）——解码逻辑两端镜像，`.txt` 乱码先看这里。
品牌：朱砂印章 logo（`public/logo.svg`，小尺寸用 `favicon.svg`）、宣纸/松烟墨/朱砂配色（`src/index.css` 的 token）、
标题衬线 `.font-brand`。仓库名、Pages 项目 `fast-read`、存储键与 `FASTREADER_*` 环境变量为兼容保留原名，不要改。
样式一律用语义 token（`bg-muted`/`text-muted-foreground`/`text-success|warning|info|destructive`…），不要写 `gray-*`/`slate-*`/`green-500` 这类调色板硬编码；
标题只用文字角色类 `t-display/t-title/t-section/t-label/t-caption`（`index.css`），圆角只用 `rounded-md|lg|full`；
正文里的说明小字用 `t-note`（**相对正文**的 0.875em，跟随「字体大小」缩放），不要写 `text-[0.8em]` 这类零散值；
`tests/designSystem.test.ts` 会拦截违规（例外要登记理由）。字体全是系统字体栈（`--font-sans/serif/mono`），不下载字体，设置→「字体」可检测是否已安装。
弹窗用 `DialogContent` / `AlertDialogContent` 基础组件时**保留 `grid-cols-1` 单列轨道**：隐式 auto 轨道按子项 max-content 定宽，页签条/长模型 id/长 URL 会把整卡撑出视口（390px 实测 371 → 653）。
页签条允许换行时，触发器高度必须写死（基类 `h-[calc(100%-1px)]` 在折行容器里按整条高度算，第二行会压住内容区、吞掉点击）；长内容的页签条放在滚动区外，否则滚到底部就没法切页签。
新增或大改弹窗在 390px 过一遍：`dialog.scrollWidth === clientWidth`、没有子元素 `right > 视口宽`。
`CardHeader` 也**保留 `grid-cols-1`**：卡片是固定宽度（`w-80/w-96`），隐式 auto 轨道会被「长标题 + `shrink-0` 控件」的 max-content 撑破，按钮直接溢到卡外。
顶栏（`src/components/app/AppHeader.tsx` 的 `compact` 分支）是 `@container`：内部降级一律按**顶栏自身宽度**判断，不要用视口断点——窗口宽但工具组占得多时照样会挤。
降级顺序是硬约定（用户定）：品牌字标（<512px 只留印章）→ 模型选择器 icon 化（<992px 只留图标，靠 `title`/`aria-label` 说明）→ 其它控件 icon 化（<736px）→ 收进「更多操作」菜单（<512px）→ 书名最后才隐藏（<288px），且书名单行截断、不换行。守卫 `tests/components/workspaceHeaderAdaptive.test.tsx`。
阅读工作台的目录（`ChapterSummaryNavigation` / 折叠态 `NavRail`）**数据源按阶段切换**：处理中用 `extractedChapters`（整本书的目录）+ 结果里的 `processed` 按 id 合并，处理结束才回 `bookSummary.chapters`（标题以结果为准）。不要把「结果里还没有章节」当成「目录应该消失」——那会让处理一开始左栏整块消失，只剩已完成章。处理中的视觉：标题比未处理更淡（`/25` vs `/35`）、节点保留旋转 + 行内扫动条、折叠竖条上处理段用 `bg-info` 呼吸；守卫 `tests/components/workspaceChapterNavProcessing.test.tsx`。骨架类呼吸动画（`rail-processing-pulse*`）写在 `index.css`，组件里不要手写 `animate-pulse`，`designSystem` 守卫会拦。
**图（mermaid / html 沙箱 / 离线包 / 自绘 SVG）另有一套守卫**：它们脱离宿主 CSS、读不到变量，所以字体栈与字号只能写具体值——
具体值唯一来源是 `src/lib/figureType.ts` 的 `FIGURE_FONT_STACK`（与 `--font-sans` 逐字一致）与 `readFigureType()`（`--base-font-size` × `--font-scale`）；
缩放策略用 `figureFit()`：**不放大**、缩到不低于 11px、再宽就横滚（mermaid 必须 `useMaxWidth: false`，它默认会把小图拉满容器，实测文字会从 15px 变 54px）；
改「字体大小」后由 `FontSizeControl` 派发 `juhua:font-scale` 事件，`useFigureTextPx()` 据此重渲（写在产物里的字号不会自动跟随）。守卫 `tests/figureType.test.ts`。

## Architecture
- **SPA**: React 19 + TypeScript + Vite
- **Server**: Cloudflare Pages Functions（`functions/`）+ Workers KV（绑定名 `FASTREADER_KV`）
- **State**: Zustand，数据来自服务端共享状态；本地只留 UI 偏好与 IndexedDB 章节缓存
- **Auth**: 共享密码登录（`APP_PASSWORD`；未配置时只有本机请求可用缺省 `123456a`，公网登录返回 503），HttpOnly 签名 Cookie
- **UI**: shadcn/ui + Tailwind CSS
- **Files**: epubjs (EPUB) + pdfjs-dist (PDF)
- **AI**: 服务商化配置（OpenAI 兼容 / Gemini REST / Ollama 直连）+ models.dev 元数据
- **Cloud**: WebDAV (nutz, Nextcloud, ownCloud)
- **MindMap**: mind-elixir

## Key Patterns
- WebDAV 写入先核对目标目录的创建与替换能力。摘要提交必须检查原书身份和旧版完整度，不能凭书名、章节数量或未核实的旁路授权。书库扫描仅按文件名命中时标为待核对。
- 分段恢复记录与任务同寿命。额度停派时仍有未合并段就保留关联。章节提炼档位用 extractionDepth，目录层级仍用 depth。标准档保留旧键。
- 速读与自测无偏好时关闭自动生成。论证需单独确认，本机质检不请求模型。用法与实测边界见 docs/wave7.md。
- 原书身份核对使用完整文件摘要，不能用前 64KB 的章节缓存键授权覆盖。旧头部的 `source: WebDAV` 不作为身份凭据。单步模型写入 `stepModels`，不改变全书模型和已完成章节的缓存键。
- CLI 续跑按请求累计本轮用量，复用的历史用量另列。模板改变时由用户选择 `--checkpoint reuse` 或 `--checkpoint restart`，后者可能重新付费。
- 删除或中断操作走 `confirmAction` 与可撤销提示，异步确认后必须核对原目标。配置导出不包含笔记等用户数据，新增本机库须登记备份和清理策略。
- 单书运行由 `useProcessingRun` 组合 `services/singleRun.ts`。整轮请求、模板、缓存键和来源使用 `captureRunConfig` 冻结的配置，密钥仍由服务端注入。批量必须在列目录前核对来源与入队配置，禁止把已有来源绑定到新目标。
- `RunControl` 负责停止新请求，保留在途结果。新 provider 每次实际发送均走 `sendGeneration`（含参数降级），预算按尝试号先预留并保存、后结算。总量不拆分，预留扣减不记入用量账本。预估读缓存不得更新 LRU 或迁移旧键。
- `services/runRecovery/` 只在本机记录最近一项，原文件完整摘要与章节缓存键分离。核对阶段禁调模型，用户确认后持有任务锁直至处理和结算结束，按任务 id 更新与清除。回归见 `tests/singleRun.test.ts`、`tests/runRecovery/`、`tests/runBudget/`。
- Service layer (`services/`) handles business logic；单书与批量共用 `services/pipeline/bookPipeline.ts`
- `useBookProcessing` 只做组合，逻辑在 `useBookFile` / `useProcessingRun` / `useKeyCharts` / `useReaderPanel`
- **共享状态**：每类数据对应一个分区（`ai|processing|webdav|prompts|history|batch|usage|collections`），子 store 用 `registerSection()` 绑定；
  写入经 `markDirty()` 防抖、`POST /api/state/:section/append` 处理追加型数据（历史/用量）。子 store **不再使用** zustand `persist`。
  共享写入需要 `FASTREADER_DB`，PUT 必须携带具体版本（0 为原子创建）。KV 仅供历史读取与迁移，最终 D1 行按 UTF-8 执行容量预算。批量启动等待服务端确认租约。
- **秘密字段**（`apiKey`/`password`）只存在于服务端：客户端状态是 `{ hasSecret: true }`，新输入经 `setProviderSecret` /
  `setWebDAVPassword` 暂存于内存 pending，随写回提交后被清掉。服务端 `functions/_lib/secrets.js` 负责脱敏与合并。
  条件写入时，AI 凭据绑定服务商 id、基址和鉴权协议，WebDAV 凭据绑定基址和用户名（目录可独立修改）。改身份必须同次提交新凭据或显式 `null`。迁移失败返回 `credential_reentry_required`，旧配置与版本保留。已保存模型探测按服务端的身份和凭据发请求。
- **AI 请求**一律走 `/api/ai`（`services/ai/utils.ts#proxyFetch`）：客户端只传 `X-Provider-Id` 与相对 baseUrl 的端点路径，
  base 与凭据由服务端注入。Ollama 例外（本机地址，浏览器直连）。
- Prompts 默认 v3（`services/prompts/config/v3-prompts.yaml`，v2 保留）：章节输出「正文 + `<!--juhua:meta-->` JSON 旁路」，
  拆分/清理见 `services/prompts/chapterMeta.ts` ↔ CLI `chapter_meta.py`（契约 `tests/fixtures/prompts-v3/meta-cases.json`）；
  旧导出配置按 v2 基线求覆盖项；用户自定义以「相对默认的覆盖项」存于 `prompts` 分区，
  前端 `renderPrompt` 与 CLI `render_prompt` 同语义（见该目录 README）
- 章节缓存：IndexedDB，键含书 id/内容/模型/prompt/语言（`services/pipeline/cacheKeys.ts`）。书 id 是**内容指纹**（`bookIdentity`：大小 + 前 64KB，不含修改时间——WebDAV 下载的 `File` 每次修改时间都不同）；
  旧算法 id 由 `legacyBookIdsOf` 给出，`persistence.ts` 读时兜底并补写新键、清缓存时新旧一并删。本机未命中再用云端 `{名}-完整摘要.hash.json`（章节哈希 + 模型）续跑（`pipeline/cloudResume.ts`，模型一致才采用；目前只接了单书路径）。
  任何新的「按书缓存」（如 OCR）都用 `bookIdentity`，不要再拿文件修改时间做键，否则从书库打开就会重新付费。夹具 `tests/fixtures/cache-identity/`
- **总结章 ↔ 原文章映射**（`services/source/mapping.ts`）：云端 / 历史加载的章 id 是 `cloud-N`/`history-N`，与原文 `chapter-N` 不通用，一律经映射：内容哈希（`.meta.json` 旁路里的 `source`）→ 唯一标题 → 序号且标题兼容，都不中报「未映射」不猜。
  原文三态 `sourceState`（就绪 / 加载中 / 不可用+原因，`useSourceFetch`），「读原文」/ 跳转在非就绪时显示 `SourceStatusPanel` 而不是静默无反应（`useSourceReader`）。夹具 `tests/fixtures/source-locator/`
- EPUB 按目录切章（epub-toc）：一个 spine 文件常塞多章（Mobi 转 EPUB 典型：5 个文件 55 章，锚点是**空 `<span id>`**、标题在后继兄弟里）。
  切片是纯 DOM 函数 `services/epub/sectionSlice.ts`（Range 按文档顺序切 `[本章锚点, 下一目录项锚点)`，精确匹配 id/name，不做子串模糊）；
  `epubProcessor.planSpineParts` 是提取（文本）与阅读面板（`getChapterHTML`）**共用**的区间计划，章节上的 `endSpineIndex`/`endAnchor` 就是它的输入——
  两边必须看到同一段内容，别再各写一套。epubjs `render()` 的输出常带重复 `xmlns`，XHTML 解析会整体失败，所以 `parseSectionDoc` 先去重再解析、失败退宽松 HTML 解析，不要再加正则兜底。
  回归测试 `tests/services/epubProcessor.mobiAnchors.test.ts`（jszip 现场造 Mobi 风格书，真 epubjs）与 `sectionSlice.test.ts`
- **扁平目录还原层级**（`services/epub/tocOutline.ts`）：Mobi 转出的 NCX 几乎全是一层（646 本里 225 本扁平：`第N章` + `N.M` 节 + 无编号小标题混排）。
  `epubProcessor.restructureFlatToc` 在 epub-toc 模式下先判 `isFlatToc`（全 0 层且 ≥10 条），再 `classifyLabel` 把标题归类（部/章/节/中文序号/裸数字/罗马/括号/多级小数/其他）、`inferOutline` 按种类排序推层级：
  **有把握（≥2 种编号体系且夹在中间的无编号条目 ≤15%）直接用算法，零成本**；没把握或完全没编号但 ≥30 条（`llmCandidate`）才走 LLM（`tocLevelResolver.ts`，**与处理阶段同一份 AI 配置**，
  提示词 `prompts/config/toc-levels.md` + `toc-levels.schema.json`，只回 `{levels:[{id,level}]}`；覆盖率 ≥90% 且 ≥2 个一级才采信，结果按「模型 + 提示词 + 标题序列」缓存，无凭据 / 失败静默退回算法或保持扁平）。
  **LLM 只给层级，不碰 href/锚点**：`buildOutlineTree` 按下标把层级挂回原 `NavItem`，区间仍由 `planSpineParts` 的锚点算，所以内容边界永远确定。
  「部/篇」(level 0) 是**仅边界节点**（`isBoundaryNode`，不输出成章，但会截断上一章右边界，否则下篇扉页会被并进上一章最后一节）。
  `epubTocDepth` 在还原后的书里 1 = 章、2 = 节；比目标层级浅的条目不输出但留作区间边界（`emitOnly`），章节 id 按**输出序号**编号。开关 `processingOptions.epubTocRestructure`（默认开，ChapterSection 里的「还原层级」）。
  测试 `tocOutline.test.ts`、`epubProcessor.flatToc.test.ts`；CLI 的 epub-toc 已与网页对齐（`src/cli/epub_toc.py` 锚点切片与区间计划、`toc_outline.py` 层级算法），LLM 层级判定除外（拿不准的书 CLI 按算法/扁平处理并告警，不镜像该提示词）；两端共用夹具 `tests/fixtures/epub-toc/` 与 `tests/fixtures/toc-outline/`（网页 `epubTocParity.test.ts`、CLI `test_cli_epub_toc_parity.py`），改切章规则必须同步夹具。CLI 旧断点（无 `splitVersion`）续跑时沿用旧切章，免重复付费。
- 模型参数全部由目录元数据（models.dev / OpenRouter / 网关，`meta.*`）自动驱动，规则在 `services/ai/outputBudget.ts` ↔ CLI `src/cli/model_budget.py`，契约 `tests/fixtures/model-budget-cases.json`：
  输出上限 = `meta.output`（不超窗口，超限按报错重发）；输入超预算的章节按段落分段总结再合并；后处理压缩阈值按窗口计算；
  `meta.temperature/reasoning === false` 时不发对应参数，未知照常发、被拒降级重试。不要再写死 token / 字数上限
- 输出上限被拒：报错有可信上限用它，否则（仅输出上限 / 上下文超限类报错）×0.8 退避，单次请求最多 3 次；
  降级后**成功**的经验（上限 / 参数名 / 不支持温度 / 不支持思考）才写入 KV `state:modelQuirks`（append，服务端单调合并：
  上限只降、旗标只开），前端启动时导入、CLI 设 `FASTREADER_SERVER_URL` 后共用；失败的试探值一律不存档
- 结果状态统一用 `utils/resultStatus.ts`（失败/跳过前缀），书籍 HTML 入 DOM 前必经 `utils/sanitizeHtml.ts`
- 价格：`services/ai/catalog.ts` 用 models.dev 元数据匹配，`services/metadataFormatter.ts` 通过 `setPricingProvider` /
  `setExchangeRateProvider` 注入（`services/pricingBridge.ts` 在启动时接好）；查不到价格时标 `pricingKnown:false`，不估价
- 前端与 CLI 的共享契约以 `tests/fixtures/` 下的样例为准（两端测试都读）。1.0.0 与 2.0.0 配置都能读：
  `tests/fixtures/config/legacy-export-2026-08.yaml`（1.0.0）与 `export-v2.sample.yaml`（2.0.0）

- **提取预检**（付费前拦垃圾文本，`services/preflight/`：规则与阈值常量表 `rules.ts`、汇总 `report.ts`、文案 `describe.ts`、批量 `batch.ts`；CLI 镜像 `src/cli/preflight.py`）：乱码 / 空章与过短 / CJK 字间空格化 / 重复页眉页脚 / 切章异常 / 疑似扫描件，不调模型。
  **只判断、不改文本**——改文本就改了章节缓存键，已处理的书会重新付费；去空格、去页眉、OCR 属于别的 change。整书阻断：单书需确认「忽略并继续」，批量跳过并记 `skipReason`；章级只有空章 / 乱码默认不勾选。预检自身出错返回 null（界面说「预检未完成」），绝不挡路。
  两端读同一份夹具 `tests/fixtures/extraction-preflight/cases.json`（`scripts/gen_preflight_fixtures.py` 生成，勿手改）；CLI 的 PDF 来自 pypdf（按行），不触发扫描件规则。阈值只在合成夹具上校准过，真书误报率未测。
- **补充提示词是「附加」不是「替换」**（`services/prompts/readingPurpose.ts#applyChapterExtra`）：说明接在默认章节模板之后，v3 旁路、富内容块指南与质量闸照常生效；没有说明时模板与缓存哈希逐字节不变（`tests/readingPurpose.test.ts` 锁死）。
  **阅读目的**四个预设（文案只在 `config/reading-purposes.json`，改措辞会让按该目的处理过的章节缓存失效）= 预设在前、用户补充在后。缓存读取先查新键，再按旧「替换」语义的键查（仅没选预设且填了补充时），命中补写新键。
  状态在 `stores/readingPurposeStore`（会话级、默认「不指定」）：`purpose` 是选章页的选择，`activePurpose` 是当前结果实际所用，写进云端摘要头 `readingPurpose:` 行（未指定不写）。

## 总结溯源（看原文 / 未在原文中找到）
- 纯本机、不调模型、**不改提示词**（改提示词 = 全部旧书重新付费）：`src/services/traceback/` 事后把总结单元（段落 / 引用块 / 列表项，`units.ts`）对齐到 `splitBlocks(原文)` 的块窗口——idf 加权 bigram 覆盖率 + 硬锚点（引文、斜体短语、独有数字、稀有实体名）+ 保序 DP。
  **精确率优先**：低于 `ALIGN_PARAMS.minScore` 或与别处拉不开差距一律不给链接（错指比不指更伤信任）；夹具 `tests/fixtures/summary-traceback/`，`align.test.ts` 守精确率 ≥ 90%。
- 入口由 remark 插件 `remarkTraceLink` 挂（放插件链最后）：段落加 `data-trace-unit`、末尾追加无文字子节点的 `<button data-trace-link>`，不碰文字节点，笔记划线不受影响；插件与渲染树按单元文字指纹 `fp` 对号，点击在正文容器统一代理（`useSummaryTraceback`）。
- 核验只说「未在原文中找到」，不说错误 / 编造：引文、数字（`numbers.ts` 规范化全角 / 千分位 / 中文数字 / 百分比与万亿）、实体名（含别名）。**跨语言**（英文原书 + 中文总结）只核阿拉伯数字与别名里的原名，否则全是译名噪声。抓不到「替作者补的解读」。
- 结果缓存在独立 IndexedDB 库 `juhua-traceback`（不占结果缓存配额、不上云），键 = `TRACE_VERSION` + 总结哈希 + 原文章哈希 + 实体哈希；**改算法口径要加版本号**。原文非就绪 / 处理中 / 章未映射时不出入口。
- 反查（原文选区 →「看这段的总结」）经窗口事件 `juhua:trace-find-summary`，目前只接 EPUB 阅读器；PDF 只在页数对得上时按页对齐。

## 提取版本 / 单章重生成 / 问书检索 / 用量
- **提取版本**（`src/services/extraction/`，PDF 与 EPUB 共用 `extractionVersion`：1 = 规则变更前，2 = 当前）：`resolveExtractionVersion` 云端明确记录 > 本机标记 > 云端有结果没记 / 状态不明 / 本机有旧缓存 → 1 > 新书 → 2。**批量从不升级旧书**；单书只有用户在 `ExtractionVersionDialog` 选「按新规则重新提取」才升级。解析器缺省版本 1，漏传不会悄悄重付费；元数据头只在有版本时写 `extractionVersion:`。回归锁 `tests/extractionVersion.test.ts`。
  PDF 版本 2：`pdf/textLayout.ts`（行、双栏）→ `pdf/paragraphs.ts`（全书去页眉页脚、脚注外移、分段断词）→ `pdf/chapters.ts`，`pdfProcessor.ts` 只接线、版本 1 分支原样保留。EPUB 版本 2 只改送模型的纯文本（表格转 GFM `epub/tableText.ts`、`[图：alt]`、MathML 留 TeX），`getChapterHTML` 与切片区间不变。CLI 不镜像。
- **单章重生成**（`src/services/regeneration/`，`useChapterRegeneration`）：只把选中的章送进章节阶段（`runBookPipeline({ chaptersOnly: true })`），其它章键与结果不动（锁 `tests/regeneration/regenerationE2e.test.ts`）。指示（≤200 字）与阅读目的同一拼法接在附加说明后；**指示为空时缓存键逐字不变**（`cacheKeyCompat.test.ts`）。
  不带指示的重生成既不读也不写默认键（新版只进钉选表）；带指示时不查旧语义键。
  上一版与用户采用版存独立库 `juhua-revisions`（不进 LRU），按 `书名|作者` + 原文章哈希分章；`LocalCacheContext.pins(ch, configFp)` **只在采用版记录的配置指纹与本轮一致时**生效（不一致走正常缓存、结束后提示），回退不发请求；取消钉选写**墓碑**并推送。
  单章与书级单步由 `cloudWriteback.ts` 按强 ETag 合并目标段，412 最多重读合并 3 轮。整书、批量、手动上传与局部更新共用 `cloudWrite/commit.ts`，固定目标，先条件提交带 `parts` 登记的 MD，再按「读旁路版本 → 核对 MD 登记 → 条件写」补传。待传副本保存在本机，兼容规则见 `docs/artifact-store.md`。
  统一摘要 MD 解析一律走 `src/services/unifiedMdScan.ts`（跳过闭合围栏、只认已知二级标题、章节按 `## 章节摘要` 内恰好三个 `#` 切分），改规则跑 `tests/regeneration/unifiedMdParse.test.ts`。旁路可选 `provenance` / `steps`（书级产物的章节指纹，用于过期判定）。速读 / 自测指纹改 `study2:`（标题 + 总结哈希），旧 `study:` 按旧算法比对后迁移。
- **原文词法索引**（`src/services/textIndex/`）：CJK 二元组 + 拉丁词（截 8 字），与问书总结检索共用分词；只存「排序后的词项 → 块号 + 词频」，不直接存正文与位置——这只是为了不重复存一份正文，**不是保密手段**（按块收集二元组走欧拉路径仍能拼回大部分原句）。改分词或格式就把 `TOKENIZER_VERSION` 加一（整本重建，零成本）。独立库 `juhua-text-index`（64MB 按书 LRU、单书 >16MB 只留内存），Worker 构建、无 Worker 退主线程。书内 / 跨书搜索复用 `queryBookIndex`。
  问书材料（`study/askMaterials.ts`）按原文片段 50% / 总结 30% / 综述 15% / 历史 5% 分配；回答里「〔原n〕」点击走 `jumpToSource`，无片段时标「仅依据总结」。问书不走章节缓存，改 `ask-book.md` 不会让旧书重新付费。
- **用量**：服务商经 `onUsage(UsageReport)` 上报真实输入 / 输出（`services/ai/usageReport.ts`；Anthropic 输入含提示缓存读写），只有总数的整笔记 `blindTokens` 不拆分；调用点用 `services/usage/recorder.ts#createUsageHandler`，不要再用只带总数的 `onTokenUsage` 记账。`usage` 分区合并规则 `functions/_lib/usageMerge.js` ↔ `services/usage/ledger.ts`（契约 `tests/fixtures/usage-insights/merge-cases.json`）。价格未知只记 token，不估价、不回填历史；写入本地累加、120 秒或一本书结束时提交。
- **批量纯文本**：与单书同一份 `BOOK_EXTENSIONS` 和 `decodePlainText` / `splitPlainText`；主干名相同的书共用摘要路径，按路径串行，核对完整来源指纹。不同来源禁止自动覆盖，旧结果授权仅对当前目标和版本生效。
- **评测**（`tests/tour/eval_run.py`，见 `docs/eval/README.md`）：公版样本下载到 `.tmp/eval-corpus/`（不入库）；真实运行有费用、不进 CI、须用户批准，`--mock` 零成本验证管线。凭据只读进程环境（`envctl run -- ...`，`EVAL_GEN_*` / `EVAL_JUDGE_*`），脚本不得解析 `.env`；生成与评判模型必须不同厂商。
- **代理限速与响应头**：`/api/ai`、`/api/dav` 按 IP 60 秒窗口计数（`functions/_lib/rateLimit.js`，只用 isolate 内存、软上限，默认 3000 次/分，`RATE_LIMIT_*_PER_MIN` 覆盖、`0` 关闭），超限 429 + `Retry-After`。HSTS 与 Permissions-Policy 在 `public/_headers` 与 `_middleware.js` 两处，`tests/securityHeaders.test.ts` 守一致。

## 原文查阅（书内搜索 / 链接脚注 / PDF 文本层 / 原文划线）
- **书内搜索**（`src/services/search/` 纯逻辑，界面 `workspace/BookSearchDialog.tsx` + `useBookSearch.tsx`，落点 `bookSearchReveal.ts`）：原文（原文三态与文本索引都就绪才搜）/ 总结（剔除旁路与富内容块）/ 笔记三类，不调模型不联网。NFKC + 小写 + 空白折叠的子串匹配，≥2 有效字符，多词须同块；纯 CJK 用原文索引预筛。每范围最多 200 条。入口 `/` 与命令面板，**不拦截 Ctrl/Cmd+F**；总结高亮用 CSS Custom Highlight（`::highlight(book-search)`），不改文本节点。
- **EPUB 链接与脚注**（`services/epub/bookLinks.ts` / `bookTarget.ts` / `linkResolve.ts` / `linkBackStack.ts`，UI `components/epub/EpubLinkLayer.tsx` + `FootnotePopover.tsx`）：链接表在**净化前**的惰性文档里按片段自身文件求出（`getChapterHTMLWithLinks`），点击时在净化后节点上按 `<a>` 顺序对齐，数量对不上整章降级为只拦截；**不改 `sanitizeBookHtml`**。书内跳转用 `planSpineParts` 区间判目标章、走 `jumpToSource`（返回 false = 被原文三态拦下）；返回栈按 Book 实例隔离、≤20 项。
- **PDF 文本层**（`src/components/pdf/`）：`getPageContent` 另返回 `pdfPage / pdfText / viewport`（正文字符串不变，缓存键不受影响）；`PdfTextLayer` 只为当前页创建，翻页卸载并 cancel；对齐靠 `--total-scale-factor`（**升级 pdfjs-dist 要核对变量名**），样式 `index.css` 的 `.textLayer`。页内高亮 `pageText.ts` 复用 `createNoteResolver`，找不到只提示「只定位到页」。夹具 PDF 由 `tests/fixtures/source-reader/make-pdf.mjs` 运行时生成。目前只支持横排。
- **原文划线**：`Note.surface?: 'source'`（缺省 = 总结，旧笔记原样可读）+ `block`（EPUB 章内块序号 / PDF 章内页序号）；含原文笔记的载荷 `NotesFile.version` 写 3，否则仍 2，信封 `schema` 不变（旧客户端走「更新版本只读」，不抹字段）。纯函数 `src/notes/sourceNote.ts`（块序号只是提示，对不上整章重定位；原文未就绪不判「失去定位」；同句多处按前后文唯一确定，定不出拒绝建笔记），DOM 侧 `services/source/sourceMarks.ts`。**总结面划线与重生成影响统计必须跳过原文笔记（`isSourceNote`）**；新增读笔记的地方先想原文笔记要不要进来；原文笔记归到哪一章一律用 `notes.ts#resolveNoteChapter`（经原文↔总结映射，`notes/sourceGrouping.ts`），映射由工作台写入内存 store `useSourceMapStore` 供导出按钮读取。夹具 `tests/fixtures/notes/source-notes-cases.json`。

## 提炼输入与交互扩展（快照 / 导入 / 扫描件 / 选区提问 / 流式）
- **书级上下文快照**（`pipeline/bookContext.ts`，`processingOptions.bookContextSnapshot`，**默认关闭**，评测达标前不开）：书名作者 + 目录（≈1500 token 截断）+ 整本书前 3 个正文种子章的实体（≤40）；**每本书只冻结一次**（`book_context` 键只含书 id 与配置），冻结的是**渲染好的整段快照 + 位置表**，单书 / 批量 / 重生成 / 补跑都只读这一份（各入口的书名作者来源不同，重新拼就会全书重付费）；种子章全部成功才冻结，有失败时其余章不送模型、记可补跑的失败占位；已有冻结记录不覆盖（先写者胜）。模板不改：`renderChapterPrompt` 渲染后插在 `{{title}}` 小节前。关闭时章节键与 `configFp` 逐字不变（`tests/bookContextPipeline.test.ts`）；开启时键追加快照哈希、`configFp` 加 `bookContext:v1`，已处理的书会重新计费，由 `BookContextRebillDialog` 确认。CLI 不镜像（启动告警后按关闭处理）。
- **文档导入**（`src/services/import/` + `components/import/ImportDialog.tsx`，懒加载）：网页 / `.html` / `.docx` → `sanitizeBookHtml` → Readability → turndown（DOCX 复用 `bookMeta.ts` 的 ZIP 读取，不引 mammoth）→ 以 `<标题>.md` 写进书目录（`If-None-Match: *`，重名不覆盖）→ 按普通 `.md` 打开。**不写导入时间**，同一来源重新导入逐字相同。夹具 `tests/fixtures/doc-import/`。
  抓取 `POST /api/fetch-page`（守卫 `functions/_lib/pageGuard.js`）：只 https/443、无 userinfo，字面量拦私网与 IPv6 等价写法、重绑定域名后缀，DoH 解析任一私网即拒（失败也拒）；重定向 ≤3 跳逐跳复检；仅 HTML；5MB / 15 秒；限速 `RATE_LIMIT_FETCH_PER_MIN`（缺省 60）。渲染链不得启用原始 HTML（`tests/importRenderSafety.test.tsx`）。守卫 `tests/securityFetchPage.test.ts`。
- **扫描版 PDF 识别**（`src/services/ocr/`、`useScannedPdfOcr`、`OcrPanel`）：能力看目录 `v`（vision）；强制确认 + 前 3 页校准，超 1.5 倍暂停。页键 = `bookIdentity` + 页码 + 模型 + 提示词哈希（**先统一换行**，否则 CRLF 检出换设备重付费）+ 档位；同键文本永不改写（合并本机优先、云端只补缺，写回只追加）。本机存独立库 `juhua-ocr`（不进 LRU，清书缓存不删）。产物种类 `ocr`（`ocr.json.gz`，`inputsFp` = 内容指纹，不符即不采用不覆盖）。带补丁时 `pdfProcessor` 只填空页，不传补丁行为不变。`GenerateContentRequest.images` 四个 provider 各自编码。
- **选区提问**（`study/selectionAsk.ts`）：总结 / 原文选区工具条的「问 AI / 解释」经 `juhua:selection-ask` 预填问书（**只预填不发请求**），选区截 ≤1000 字到句末；发送时强带材料（总结章，或原文所在块 ±1 块 + 映射总结章），先从问书预算扣除。
- **流式预览**（`services/ai/streamPreview.ts`）：`onDelta`（累积原文）/ `onRetry` 只用于呈现，不改请求、返回值、重试与用量，回调抛错吞掉；`cleanStreamPreview` 去思考块、藏旁路、富块换占位；110ms 节流。只接问书与单章重生成，落库与不传回调时逐字节一致（`tests/regeneration/streamingPreview.test.ts`）。

## Library Covers (Cloudflare KV)
- 书库封面与元数据放 KV（`/api/covers`，实现 `functions/_lib/covers.js`）：`id = bookIdOf(书名主干)`，前端 `bookId.ts` ↔ 脚本 `scripts/covers_prepare.py` 同一算法，契约 `tests/fixtures/book-id-cases.json`
- **云端书目是书架的主数据**：书架 = `buildShelf(WebDAV 书库索引, 云端目录)`（`cloudCatalog.ts`，仅内存叠加，不写 library.json）；云端有而 WebDAV 暂无记录的书是**虚拟条目**（`cloud://<id>/<文件名>`）。进入书库只读云端目录 + 本地镜像，**不扫描 WebDAV**；WebDAV 只在打开书 / 处理 / 手动刷新时才访问
- 打开虚拟条目前 `resolveEntry`：连接正常且扫描成功却找不到 → 询问是否删云端 metadata；连不上 / 扫描失败 / 扫到 0 本书（多半目录配错）→ 只报错，**绝不提示删除**。点开时按 `size` / 完整度补传或 `?replace=1` 覆盖。细节与全生命周期见 `docs/covers-kv.md`
- **索引存 D1，封面图存 KV**：绑定 `FASTREADER_DB`（库 `fastreader-index`，每书一行、逐书 CAS，`functions/_lib/coversStore.js`）；没绑定回退 KV 的 `covers:index`；首次使用自动把 KV 旧索引复制进 D1（KV 里的旧索引留作回退、绑定后不再读写）。改索引读写只动 `coversStore.js` 与 `covers.js`，D1 路径测试见 `tests/coversD1.test.ts`（真 SQLite 适配器）
- 预处理脚本 `scripts/covers_prepare.py --upload` 封面直写 KV、索引在声明了 D1 时写 D1（Cloudflare REST，token 取 `CLOUDFLARE_API_TOKEN` 或 cloudflare-cli skill 的 .env），项目 `.env` 不需要任何变量；D1 迁移 / 核对 `python scripts/covers_d1.py migrate|verify`
- **标签与书单**存共享状态分区 `collections`（非追加型，乐观锁 + 三方合并；白名单 `functions/_lib/kv.js` 与 `sharedState.ts` 各一份），**不写** `library.json` 与云端书目。全用「键 → 对象」+ 分数位置 `pos` 以便逐键合并（纯函数 `services/library/collections.ts`，夹具 `tests/fixtures/collections/merge-cases.json`）。书 id 一律 `bookIdOfEntry(entry)`；标签 id 由归一名哈希得到。失效引用只在云端书目成功加载且非空时判定，**不自动移除**；「清理全部失效引用」另需 WebDAV 书库本轮扫描成功并经确认，在书架判定同时认 `catalogId` 与路径 id（`collectionsSafety.ts`）。删除标签 / 书单留墓碑 `deleted`（30 天）；未提交的改动存 localStorage 待写槽 `juhua:collections:pending`，重启后并入重提；远端版本更高时 `sharedState` 只采纳不合并（`isReadOnlyData`）。

## Cloud Cache Reading
- 检查 WebDAV 上 `{syncPath}/{sanitizedName}-完整摘要.md` 是否存在
- 发现缓存后提示用户可直接查看或重新处理
- 缓存元数据以 HTML 注释格式存储在文件头部

## Artifacts (速读 / 自测 / 笔记的跨设备持久化)
- 花钱生成或用户亲手写的东西不能只在本机：速读 / 自测 / 答题 / 笔记都写 WebDAV 信封 `{syncPath}/.juhua/books/<bookFolder>/<kind>.json.gz`（`src/services/artifacts/`，`schema: 2`），本机 IndexedDB 仍是缓存；目录用稳定书身份 `书名|作者`，上游指纹记在 `inputsFp`（速读与自测各记各的 `kitFp`/`quizFp`），契约 `openspec/specs/artifact-store/spec.md`
- **绝不覆盖云端**的三种情形：信封 `schema` 更高（界面说明只读）、结构读不懂、这一轮读取失败；只有确知「云端还没有存档」才把本机内容推上去。写入失败留在待写队列，下次改动或换书补推
- 笔记按条目 `id + updatedAt` 合并、删除写墓碑（30 天），`{名}-笔记.json` 只是人可读副本；`review`（`.juhua/books/<bookFolder>/review.json.gz`，`inputsFp = ''`，不判过时，孤儿包清理带 `hasReview` 警示）与 `compare`（`.juhua/cross/compare-<id>.json.gz`，单书清理跳过，显式重生成允许带 `If-Match` 替换健康旧版）同遵守绝不覆盖云端规则；细节见 `docs/artifact-store.md`

## 跨书检索 / 跨书学习 / 最小复习调度
- **跨书检索**（`src/services/crossBook/`、`CrossBookPanel`）：本机独立库 `juhua-crossbook` 按 WebDAV 目标与目录分区（不进 50MB LRU，**绝不存原文**），仅用户显式点击构建/更新才访问 WebDAV（每次只放一个请求进 `runExclusive`，列目录失败绝不删记录）；单书/批量处理完成、云端打开、笔记变更与后台合并时仅用内存顺带更新。与单书搜索共用 `src/services/search/fold.ts`；点击结果走云端缓存打开并关自动学习与付费目录判级。
- **跨书学习**（`src/study/crossBook/`、`CrossBookStudy`）：问答（≤50 本，全局前 8 章/单书 ≤3）与对比（2–6 本，每书前 3 章 + 综述首段）只取跨书索引，**不读原文**；报价前计入固定模板/schema 开销并校验上下文窗口（Anthropic 缺输出上限按 8192 计），确认前零模型调用、确认后发请求前重读云端复用同键结果；引用仅在本次材料内匹配（带实质标题冲突拒配）；对比以 `compare` 信封存 `.juhua/cross/`，书内容哈希变后只标过期不自动重做。
- **最小复习调度**（`src/study/review/`、`ReviewEntry` / `ReviewSession` / `ReviewDueBar`）：零模型调用，卡片仅派生自速读术语、错题、非空批注划线（快照保存、Leitner 六盒 `[1,2,4,8,16,32]` 天、每日新卡上限 20 跨天保持）；本机 `juhua-review` 按 WebDAV 目标分区；书库「今日待复习」只读索引 `reviewSummary`（条件 `If-Match` 写回、只改摘要不碰远端其它字段），从复习入口打开书走只读模式零自动计费。

## 质量门禁与端到端冒烟
- **端到端冒烟**（`tests/e2e/`，`pnpm test:e2e`，见 `tests/e2e/README.md`）：Chromium 桌面（1440×900）与窄屏（390×844）双视口，自建本机服务器接真实 `_middleware` / `auth` / `state`（内存 KV + SQLite D1），浏览器层 `/api/ai` 替身 + `--no-proxy-server` / `--host-resolver-rules` 双保险零外发、零费用；CI 独立 `e2e` 任务。
- **可执行门禁**（全部进 `.github/workflows/ci.yml`）：前端 v8 覆盖率门槛（`vitest.config.ts`：84/74/80/82）与 CLI `pytest-cov`（`pyproject.toml`：`fail_under = 93`）；`scripts/check-ratchets.mjs`（比对 PR `origin/master` 与 `master` push 的 `GITHUB_EVENT_BEFORE`，禁放宽阈值/分母/`LIMIT` 或扩张/篡改 `EXEMPT`）；`tests/fileSize.test.ts`（`src/**/*.{ts,tsx}` ≤400 行，含无末尾换行末行，当前 0 例外）；`pnpm lint:css`；`scripts/check-orphans.mjs`（Vite + Functions 模块图，纯类型/生产入口再导出才可登记例外，当前 15 项）；`tests/a11ySmoke.test.tsx`（`axe-core` 4 视图 0 严重违规 + 键盘守卫）；`scripts/check-chunk-cycles.mjs`（无静态环、登录首屏 ≤200 KiB gzip，当前 190.0 KiB）。

## 离线学习包（笔记与总结的导出）
- 结果页标题栏「HTML」按钮（`src/components/study/ExportPackButton.tsx`，与「MD」并列）导出单文件、断网可读、可打印的学习包：总结 / 关联 / 综述 / 人物志 / 图谱与时间线 / 笔记 / 自测与作答
- 纯渲染在 `src/study/pack/**`（无 React / store / i18n 依赖），接线在 `src/study/exportPack.ts`（笔记按当前章节归位、`var(--entity-N)` 解析成具体色值、文案走 i18n `study.pack.*`）
- 图谱与时间线是**自绘 SVG**（`src/study/exportFigures.ts`）：时间线复用 `layoutEntityTimeline` 的几何，人物关系图用圆环布局；不引新依赖、不改图表组件。图里只能用十六进制色（SVG 在 data URI 里读不到 CSS 变量）。细节见 `docs/study-pack.md`
- **Obsidian 导出**（纯渲染 `src/study/obsidian/`，接线 `src/study/exportObsidian.ts`，见 `docs/obsidian-export.md`）：一书一文件夹（首页 / `章节/` / `实体/`），链接只追加不改写正文；`jszip` 只在 `obsidian/zip.ts` 动态 import，别处不要静态引入。

## 富内容块（总结里的 mermaid / genui / html）
- 总结可含围栏块：```mermaid（懒加载，strict，`<img data:>`；指南放行的图型为 graph LR/TD、sequenceDiagram、timeline、mindmap、stateDiagram-v2、quadrantChart（收窄是给模型选型用，解析器本身不限））/ ```genui（JSON → 九种原生组件：steps / compare / timeline / hierarchy / concept / cards / callout / tabs / quiz）/ ```html（独立沙箱页）；**不计字数**，下游 prompt / 图表 / 综述只喂剔除块后的正文（`src/lib/richBlocks.ts` ↔ `src/cli/rich_blocks.py`，夹具 `tests/fixtures/rich-blocks/cases.json`）
- html 块**不能用 srcdoc**：srcdoc iframe 继承全站 CSP（`script-src 'self'`），内联脚本被拦。现为 `<iframe sandbox="allow-scripts" src="/rich-sandbox/">` + `postMessage` 握手；沙箱页脚本必须内联（opaque origin 下 `'self'` 匹配不到外链），其专属 CSP 在 `public/_headers`（用 `!` 摘除全站 CSP；无网络）。守卫 `tests/richSandbox.test.ts`；改动后用 `tests/tour/richDemo/`（真实浏览器 + 生产 CSP）验收，jsdom 测不出
- 渲染入口都经 `richMarkdownComponents`（`tests/richEntries.test.ts` 守卫）；离线学习包把 genui 静态化、mermaid 以源码呈现、html 注明仅在线可用（`src/study/pack/richStatic.ts`）
- 坏块生成后统一修复：只发坏块 + 80 字前文，结构化输出 `{fixes:[…]}`，修好复检才写回、仍坏则删（`pipeline/richRepair.ts` ↔ `rich_repair.py`）。CLI 的 mermaid 校验是结构启发式，网页用真解析器
- **图内配色跟随品牌**：mermaid 自带的 `default`/`dark` 是蓝灰体系，与宣纸/松烟墨/朱砂不是一回事。图是图片文档读不到宿主 CSS，所以配色在渲染时以字面量写进 SVG——`src/lib/mermaidTheme.ts` 把主题 token 解析成 hex 交给 `themeVariables`（`readThemeTokens` 读 CSS 变量，读不到用 `FALLBACK_TOKENS_*`；`src/lib/cssColor.ts` 负责 oklch/color-mix → hex）。**mermaid 有几个不跟主色走的独立变量**：`arrowheadColor`（箭头）、`border2`（tooltip 边框）、`errorBkgColor`/`errorTextColor`、`gradientStart`/`gradientStop`（节点渐变）、`dropShadow`——不覆盖就会留下默认的 `#333333`/`#aaaa33`/`#552222`。改配色要连这些一起改；`tests/mermaidTheme.test.ts` 守着「不留 mermaid 默认色」。主题切换会重新渲染图（`useIsDarkMode` 驱动）。放行的图型只有 graph / sequence / timeline / mindmap / state / quadrant 六种——pie / xyChart / arch 等仍有各自的私有变量（如 `pieStrokeColor`），不在放行范围内，不用跟着改
- 「模型知道有这些块」是独立的上下文模块 `services/prompts/config/rich-blocks-guide.md`：**决策层**（能力 / 何时用与不用 / 选型 / 硬规则）在标题 `## 各块写法（参考）` 之前，**参考层**（每种块的语法骨架 + 示例）在其后；`{{richBlocksGuide}}` 展开全文，`{{richBlocksGuideBrief}}` 只展开决策层（渐进披露，前后端同语义）；提示词编辑器里两个占位符都列出来了，删掉就不注入。改措辞后跑 `tests/mermaidGuide.test.ts`（真解析器）+ `tests/tour/eval_rich_guide.py` 真模型复测（出块率 / 误画率 / **选型合适率** / 正文长度；`--only` 定向复测、`--rescore` 用当前解析器重打分已存产物）；产物里的 mermaid 块再用 `EVAL_MERMAID_JSON=… pnpm exec vitest run tests/tour/evalMermaid.test.ts` 复核

## 笔记划线高亮（阅读工作台）
- 锚点定位是纯函数：`src/notes/anchor.ts` 的 exact → tolerant（折叠掉标点空白）→ fuzzy（bigram Dice ≥ 0.6）三级，`resolveNote` 与批量复用的 `createNoteResolver` 同语义；fuzzy 先反查 rare bigram 得候选窗口，再用「多重集交集上限」预筛把注定找不到的引文挡在全篇扫描之前
- 正文高亮是 remark 插件 `src/notes/remarkNoteMark.ts`：把整章各块拼成一段**一次**定位（与笔记页签同口径），每条笔记只画一处、只画起点所在的块级单元；同段内跨行内格式逐段切开，引文确实覆盖行内代码时整段包住 `<code>`，围栏代码块不参与
- 页签判「还能不能定位」必须用 `noteText.ts` 的 `noteSearchText()` 取可定位正文——它用**与正文渲染同一条 unified 链**解析后走同一个「不可定位块」判定（`NOTE_SKIP_TYPES`：围栏/缩进代码块、原始 HTML 与注释、图片、定义），因此页签与正文的块集合逐字一致；否则会出现「页签说已定位、正文一处都画不出来」
- `.note-mark`（`src/index.css`）用 `data-color` 选语义色槽位；**不要给它水平内边距**——重叠笔记是嵌套的 mark，每层内边距会把文字推开。行为契约见 `openspec/specs/notes/spec.md` 的「划线与批注」

## Deployment
- `wrangler.toml` 声明 `pages_build_output_dir = "dist"` 与 KV 绑定 `FASTREADER_KV`
- 环境变量：`APP_PASSWORD`（正式环境必填，未配置时公网登录返回 503；本机缺省 `123456a`）、`SESSION_SECRET`（可选，缺省由密码派生）、`ALLOWED_ORIGINS`（可选）
- 本地开发只能用 `wrangler pages dev`（见 `docs/deploy.md`）；`vite.config.ts` 不再有 dev proxy
- 改密码会让所有已签发的会话立即失效（Cookie 签名里带密码指纹）
- 改 `functions/` 后跑 `pnpm check:functions`：单测不经过打包器，相对 import 写错只有它能提前发现
- Functions 正文按实际字节经过 `functions/_lib/bodyBudget.js`。DAV PUT 边转发边计数，AI 响应按块转发并独立控制等待时限。各入口预算见 `openspec/changes/update-functions-resource-budgets/design.md`。

## Processing Metadata
- 保存处理结果时在文件头部添加 HTML 注释格式的元数据
- 包含：来源、文件名、处理时间、模型、章节信息、Token 使用情况、费用等
- 汇率来自共享处理配置（`exchangeRateUsdToCny`，默认 7.0），不再读 `process.env`

## CLI Tool (src/cli/)
- 命令：`uv run python -m src.cli.main batch -c config.yaml`（依赖见 `pyproject.toml`，测试 `uv run pytest -q`）
- 配置：YAML 格式，支持环境变量替换 `${VAR_NAME}`
- 输出：`output/` 目录生成处理结果
- 日志：`log/` 目录记录处理过程和错误
- 错误处理：仅 408/429/5xx/网络错误按配置重试并遵循 Retry-After；仅支持 summary 模式

## Constraints
- 有服务端：Cloudflare Pages Functions + KV + D1（登录、共享状态、AI / WebDAV 代理、封面库）；原书与结果文件在用户自己的 WebDAV 上
- AI APIs require online access
- Environment variables: `VITE_*` prefix (browser), `*` prefix (CLI)
- Tests: `tests/` directory

## WebDAV CORS 代理
- 前端 WebDAV 请求走同源 `/api/dav`，只传路径（`X-WebDAV-Path`）
- **上游 base（serverUrl）与凭据从共享状态 `state:webdav` 取**，客户端自带的 `Authorization` / `X-WebDAV-Base` 一律丢弃
- 代理校验 Origin、公网 HTTPS 与 DoH A/AAAA，DAV 请求路径、MOVE Destination 和跳转都限定在上游 base 内；代理自身错误带 `X-Proxy-Error: 1`
- 客户端侧 `webdavService` 因此不再拼 Basic Auth，也不再需要明文密码
- 静态 CSP 在 `public/_headers`，Functions 代理数据通过 `proxyResponse.js` 单独隔离。DAV 方法、请求头和出站边界见 `docs/webdav-proxy.md`。
