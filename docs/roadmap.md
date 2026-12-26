# 路线图与差距

> 最后更新：2026-12-25 11:22 +08:00。实时进度用 `openspec list` 看，本文只记不会被工具自动维护的内容：定位、取舍、依赖与理由。

## 定位

**提炼器为主，阅读器只用来查阅原文。** 个人或小圈子自用，共享密码，不做多用户。

优先级：提炼质量与溯源 > 原文查阅（查得到、跳得准、对得上）> 跨书知识库 > 学习闭环。

硬约束：**避免让已处理的书重新付费。** 章节缓存键 = 书指纹（目前含文件修改时间）+ 章节 id + 标题与正文哈希 + 模型 + 提示词哈希 + 语言 + 书籍类型（`src/services/pipeline/persistence.ts:84-92`、`cacheKeys.ts:68-75`）。改章节提示词、改切章结果、书指纹变化都会让旧缓存失效。会改变这些输入的 change 必须写明旧书如何沿用原结果（版本化、旧键兜底或默认关闭）。

## 现状（2026-12-06 评估，估计值）

| 维度 | 完成度 | 最大短板 |
|---|---|---|
| 提炼管线 | 约 85% | 书指纹不稳定导致续跑重新付费；补充提示词会替换模板；无单章重生成、无付费前预检；PDF 文本无段落边界 |
| 总结工作台 | 约 85% | 溯源只到章，不到原文段落 |
| 原文查阅 | 约 35% | 无书内搜索、无脚注与内链、PDF 不能选字；总结章与原文章没有身份映射 |
| 学习闭环 | 约 50% | 问书只检索总结；无复习调度 |
| 书库 | 约 75% | 无用户标签与书单、无跨书能力；批量没有费用上限 |
| 工程面 | 约 70% | 无覆盖率门禁与端到端测试，15 个文件超 400 行且无守卫 |

## OpenSpec 进度

2026-12-26（UTC+08:00）更新。第六波 15 项已接入。旧规格补测了批量 PDF 逐页检查、扫描件多模态转写、文档导入、书库刷新与续跑、原文选区及工作台窄屏交互。[验收记录](spec-acceptance.md) 列出证据与未核项目。下方按日期保留历史快照。

- 2026-12-06 归档 6 个 change，`openspec/specs/` 由 14 个 capability 增至 37 个。归档前逐条对照代码核实约 130 条需求，订正近 50 处与实现不符的描述，未实现的需求移入下表；归档后又经独立复核抽查约 50 条，再订正 6 处。
- 当时在途 31 个 change。2026-12-06 已实现（代码 + 单测，均**未做浏览器实测**，故未归档）：
  - 第一波：`update-cache-identity`、`update-cli-chapter-parity`、`add-batch-cost-guard`、`add-source-locator`（缺 PDF 按页定位）；
  - 第二波：`add-extraction-preflight`（批量 PDF 未接逐页报告）、`add-summary-traceback`、`add-reading-purpose`（预设措辞待 `add-extraction-eval` 真模型复测，需付费）；
  - 第三波：`add-chapter-regeneration`、`update-pdf-extraction-quality`、`update-extraction-fidelity`、`update-ask-book-grounding`、`update-security-hardening`（全部）、`add-usage-insights`、`update-batch-plain-text`、`add-extraction-eval`（框架；首轮基线需真模型、需批准）。
    遗留：单章写回会重新序列化云端 MD（手工加的非标准内容可能丢失）；整书同步 / 图表写回仍整文件覆盖，多设备可能互相盖掉；批量用量的书身份只有书名，与单书同一本书分成两条；单书写进云端头部的 token 仍为 0；
    PDF 提取阈值未用真书校准；问书「〔原n〕」引用是否稳定需真模型验证；`bookPipeline.ts` 越过 400 行。
  - 第四波：`add-in-book-search`、`add-selection-ask`、`add-streaming-output`、`update-epub-source-navigation`、`add-pdf-text-layer`、`add-source-highlights`、`add-book-context-snapshot`（默认关闭，开不开等评测）、`add-library-collections`、`add-obsidian-export`、`add-document-import`、`add-scanned-pdf-ocr`。
    遗留：书级快照开启时进度条在种子章阶段停在 0；脚注浮层定位可能偏移（需浏览器实测）；PDF 文本层只支持横排；网页导入保留 Readability 留下的短装饰块与重复署名；
    OCR 单页 token 经验系数（1500 / 900）未用真视觉模型验证；开书前用量预估不含快照的种子章调用；导入的作者 / 来源只写在正文引用块、不进元数据头；
    `batchProcessingEngine.ts`、`ChapterSelectionSection.tsx`、`bookPipeline.ts` 超 400 行（并入 `update-quality-gates`）；子代理多次用 `sed -i` 绕过编辑门禁（内容无害，考虑加 PreToolUse 拦截）。
- 第四波独立复核（付费与安全 / 数据完整性两路，无阻断级可利用漏洞）已修：快照三入口书名作者不一（开快照会全书重付费）、种子章失败也冻结、补跑预估漏算种子章；
  第三波旧钉选（无配置指纹）被静默忽略；OCR 本机结果进 LRU、同键合并会改写本机、超支暂停离开丢已付费页、清理工具无付费警示；
  标签书单「清理失效引用」不看书库扫描、并发删除复活、写入失败无声丢失；书内搜索原文笔记跳错面、换书残留；原文笔记导出分组口径不一、重名章回退画错；预览跨书认领；移动端抽屉缺原文入口；导入与已有书同主干名。
  记录不修：OCR 信封书目录在 `dad2632` 写死「未知作者」，之后改按书库规则取身份，那一小时内写的旧信封不再被读取；导入只查 WebDAV 书目录、不查云端书目的重名；标签书单的 id 漂移后旧标签不自动迁移（表现为「不见了」）；
  清理确认用 `window.confirm`（手机表现未验）；并发首跑快照时后写方最多 3 个种子章下次不命中。
- **第五波（2026-12-07 已全部实现并经三轮独立 Sol 严苛审计迭代闭环，未归档等待线上与付费评测）**：
  - 第 1 批（`2b93e04` + 审计修复 `f4e0c13`、`731bc02`）：`add-cross-book-search`（646 本合成书库 P95 57.6ms，390px 零溢出）、`add-review-scheduling`（Leitner 六盒 + 条件写回 `reviewSummary` + 复习入口只读零计费 + 按 WebDAV 目标分区）、`add-e2e-smoke`（Playwright Chromium 桌面 + 390px 双视口、`--no-proxy-server` + `--host-resolver-rules` 防外发、真实 Enter→Escape 焦点归还）。
  - 第 2 批（`2afe6fd` + 审计修复 `b2f3f1a`）：`add-cross-book-study`（书单/标签/手选范围、跨书问答、多书对比 `.juhua/cross/`、完整请求窗口复核、确认前重读云端防重、Anthropic 默认 8192 输出报价对齐、引用实质标题核对、6 书 390px 横滚 E2E 通过）。
  - 第 3 批（`d438e75`、`7e965c5` + 审计加固）：`update-quality-gates`（全部 20 个超 400 行文件按行为不变拆分清零，0 例外；覆盖率门槛前端 84/74/80/82 + CLI 93%；`check-ratchets.mjs` 抗绕过解析 + `master` push 前置基线；`check-orphans.mjs` 删 6 个真实孤儿、余 15 个纯类型/再导出例外；`a11ySmoke.test.tsx` 4 视图 0 严重违规；`lint:css` 入 CI；`vite.config.ts` 取消 `@radix-ui/*` 强制合包将登录首屏从 208.5 KiB 压回 190.0 KiB gzip）。
  - 至此全部 31 个在途 OpenSpec change 的离线可实现代码与自动化测试均已落地；仅余需用户参与的真实 WebDAV / 线上部署手验与付费模型评测（`add-extraction-eval` 4.1–4.2、`add-book-context-snapshot` 5.1、`add-cross-book-study` 3.4、`add-reading-purpose` 实测）。
- **网安审计专项（2026-12-07 4 项均已完成离线实现并经多轮独立 Sol 严苛审计迭代闭环，未归档等待受控预览与线上迁移核验）**：
  - P1 `update-proxy-trust-boundaries`（`ec9d609` + 审计修复 `ff073ce`、`c0f78d3`）：Functions 响应 5 项独立隔离头（含全中间件异常兜底）、活动文档降级附件、DAV 多段 206 boundary 与文本/XML 字符集保留、收回 POST/COPY 与白名单请求头、拒 DAV `If` 与局部 PUT 501、`Destination` / `Location` 作用域分离校验、4 入口统一 DoH `manual` 公网预检（保留 Pages 平台连接时 TOCTOU 边界待受控预览验收）。
  - P1 `update-upstream-credential-binding`（`c29c08c` + 审计修复 `ff073ce`、`c0f78d3`）：AI（id+基址+协议）与 WebDAV（基址+用户名，`syncPath` 独立）统一规范化（拒绝多重斜线与 C1/ASCII 控制符 ID）与条件写入作用域绑定（隐式复用返回脱敏 `422 credential_reentry_required`）、模型列表探测身份一致性、1.0.0 零原型重导入唯一作用域匹配与显式 `null` 保留、AI 向导 422/409 安全回滚不覆写远端新值。
  - P2 `update-shared-state-write-integrity`（`f5f6bc2` + 审计修复 `46536ce`）：普通 PUT 强制十进制非负安全整数 `If-Match`（`0` 原子创建、`428`/`400`/`409`、`rev_overflow` 保护）、写入强依赖 D1 原子后端（仅 KV 时 GET 只读并返 `503 storage_readonly`）、合并后 UTF-8 行大小 1,800,000B 预算（`413 state_row_too_large`）、轮询禁对追加分区发 PUT、批量租约确认后再启动心跳、空分区初始化恢复保留 `force`、重置配置等落盘确认、`docs/deploy.md` 升级/迁移/停写/回滚文档。
  - P2 `update-functions-resource-budgets`（`333f95e` + 审计修复）：`bodyBudget.js` 按实际字节逐块计数覆盖 9 入口与共用 DoH；DAV 50 MiB 流式上传与提前 412/307 稳定响应；AI 20 MiB 请求预算 + 流式响应三段超时与 SSE `juhua_proxy_error` 帧防截断片段被当成功；`wrangler.toml` 启用 `enable_request_signal` 客户端断开即时中止上游。
- 第一波独立复核修掉的问题：云端续跑只比模型名（改比配置指纹）、`.meta.json` 序号含失败章导致错指、序号回退在部分处理时错指、失败书花费不计入上限、价格未知时队列卡死。
  遗留：开书前预估不扣缓存命中（偏保守、只会多拦）；共享切章夹具缺「部/篇边界截断上一章」的端到端用例。
- 第二波独立复核（`a97579d`）无阻断级问题；已修：换书不重置选章页的阅读目的（会让已处理的书重新付费）、引文不唯一时仍回链、停止后仍弹费用暂停。
  记录不修：
  - 云端续跑不采信 v1 `.hash.json`：v1 只在 2026-12-06 第一波到复核修复之间写过，换设备续跑这几本时会重付一次；
  - 预检默认去掉乱码 / 空章后，含这类章的书重跑时关联分析与全书综述的书级缓存不命中（两次书级调用）；
  - 实体锚点会把对齐窗口略微扩宽（包含正确块，只是范围偏宽）；
  - 批量里显式选过章的书遇到整书阻断也整本跳过（偏保守）；
  - CLI 预检不排除乱码章、网页批量会排除；溯源的内存 memo 没有上限。
- 第二波后越过 400 行、需并入 `update-quality-gates` 拆分清单：`src/services/batchProcessingEngine.ts`（约 460 行）；`src/cli/batch_processor.py` 又增约 70 行。
- 溯源实测（合成夹具）：对齐精确率 100%（22/22）、覆盖率 81.5%；10.18 的 11 个编造项确定性核验命中 0——零成本核验抓得到编出来的数字 / 名字 / 引文，抓不到替作者补的解读。

## 在途 change

| 优先级 | change | 做什么 | 依赖 |
|---|---|---|---|
| P0 | `update-cache-identity` | 书指纹只由内容决定、旧键兜底、以云端已有结果续跑 | 无 |
| P0 | `add-source-locator` | 总结章与原文章的身份映射、原文三态、块级定位符、跳到原文位置 | cache-identity（不重新付费的前提） |
| P0 | `add-summary-traceback` | 本机对齐总结与原文段落、点回原文、引文与数字的零成本核验 | source-locator |
| P0 | `add-extraction-preflight` | 调用模型前拦住乱码、空章、空格化文本等 | 无 |
| P0 | `add-extraction-eval` | 版权干净的样本、跨家族评判、回归门槛 | traceback 为软依赖（核验计数后接） |
| P0 | `add-chapter-regeneration` | 单章重生成、保留上一版、逐章来源、下游过期标记、云端按章合并 | source-locator、cache-identity |
| P1 | `add-reading-purpose` | 修「补充提示词替换模板」；速览 / 论证 / 实操 / 批判四个目的预设 | 验收用 extraction-eval |
| P1 | `add-batch-cost-guard` | 批量粗估与费用上限，超限暂停队列 | 无 |
| P1 | `update-pdf-extraction-quality` | 行与段落重建、页眉页脚、双栏、断词、脚注 | 验收用 extraction-eval |
| P1 | `update-extraction-fidelity` | EPUB 表格转 Markdown、图片说明、公式文本 | 验收用 extraction-eval |
| P1 | `add-book-context-snapshot` | 章节调用带书级上下文，默认关闭，以评测结果决定 | extraction-eval |
| P1 | `update-cli-chapter-parity` | 命令行按锚点切章、还原扁平目录，与网页共用夹具 | 无 |
| P1 | `update-ask-book-grounding` | 问书检索原文段落，引用可点回原文 | source-locator |
| P1 | `add-in-book-search` | 书内搜索原文、总结、笔记；定义共用的匹配函数 | ask-book-grounding、source-locator |
| P1 | `update-epub-source-navigation` | 脚注弹窗、内链跳转；定义 `source-reader` | source-locator |
| P1 | `update-quality-gates` | 覆盖率棘轮、行数守卫与超限文件拆分、孤儿检测 | 无（拆分见下方串行说明） |
| P1 | `add-usage-insights` 的用量记账部分 | 每次调用记录真实的输入 / 输出 token 与费用 | 无 |
| P1 | [绑定服务端凭据与上游身份](../openspec/changes/update-upstream-credential-binding/proposal.md) | 更换服务商端点或 WebDAV 身份时重新核定凭据，统一模型探测 | 无 |
| P1 | [收紧代理目标与响应的信任边界](../openspec/changes/update-proxy-trust-boundaries/proposal.md) | 隔离上游响应，约束 DAV 资源引用与出站目的地 | 出站平台能力待核实 |
| P2 | `add-usage-insights` 的面板部分 | 按书、模型、天查看用量与费用 | 记账部分 |
| P2 | `add-selection-ask` | 划词问 AI、解释 | ask-book-grounding、source-locator |
| P2 | `add-cross-book-search` | 跨书检索总结、笔记、实体；全部笔记视图 | in-book-search 的匹配函数 |
| P2 | `add-pdf-text-layer` | PDF 可选字、复制、命中高亮 | epub-source-navigation、source-locator |
| P2 | `add-source-highlights` | 原文上划线与批注 | source-locator、epub-source-navigation、pdf-text-layer |
| P2 | `add-streaming-output` | 问书逐步呈现（单章预览可后置） | ask-book-grounding；单章预览另需 chapter-regeneration |
| P2 | `add-library-collections` | 用户标签与书单（可先只做标签） | 无 |
| P2 | `add-cross-book-study` | 多书对比（跨书问答可后置） | cross-book-search；书单范围另需 library-collections |
| P2 | `add-obsidian-export` | 带 frontmatter 与 wikilink 的 Markdown 导出 | 无 |
| P2 | `update-batch-plain-text` | 批量支持 txt 与 md | 无 |
| P2 | `add-document-import` | 网页文章、HTML、DOCX 导入 | source-locator（三态） |
| P2 | `add-e2e-smoke` | 真实浏览器的关键路径冒烟 | 无 |
| P2 | `update-security-hardening` | 已登录接口限速、安全响应头（第 1 组会话修复已完成） | 无 |
| P2 | [为 Functions 设置资源预算](../openspec/changes/update-functions-resource-budgets/proposal.md) | 限制请求及缓冲响应的实际读取字节数 | 与持久化预算联合验收 |
| P2 | [统一共享状态写入约束](../openspec/changes/update-shared-state-write-integrity/proposal.md) | 原子版本检查和容量控制，收紧 KV 兼容写入 | 部署能力与历史数据体积待核实 |
| P3 | `add-scanned-pdf-ocr` | 扫描版 PDF 按页识别 | pdf-extraction-quality；指纹改用 cache-identity |
| 待拍板 | `add-review-scheduling` | 复习卡片与间隔调度（学习闭环未被选为优先方向，未承诺） | 无 |

可并行起步：`update-cache-identity`、`add-extraction-preflight`、`add-extraction-eval`（先不接核验）、`update-cli-chapter-parity`、`add-batch-cost-guard`、`add-reading-purpose` 的修复部分。

### 第七波提案（2026-12-26，UTC+08:00）

以下均待审批。先做 1–5 的数据和费用保护，再做 6–8 的交互改进，最后评估 9–12 的质量与性能。旧版尚缺的真实评测、设备和云端验收继续按[验收记录](spec-acceptance.md)追踪。

| 顺序 | 提案与范围 | 首要验收点 |
|---|---|---|
| 1 | [完整摘要降级保护](../openspec/changes/protect-complete-results/proposal.md) | 覆盖前核对完整度 |
| 2 | [长章分段断点](../openspec/changes/add-segment-checkpoints/proposal.md) | 分段检查点身份 |
| 3 | [弱条件写入与目录请求优化](../openspec/changes/update-webdav-compatibility/proposal.md) | 按目标展示写入能力 |
| 4 | [跨设备队列合并](../openspec/changes/update-batch-queue-merge/proposal.md) | 同轮独立新增 |
| 5 | [速读与自测付费选择](../openspec/changes/update-study-cost-consent/proposal.md) | 本机偏好迁移 |
| 6 | [书库处理中心](../openspec/changes/update-library-dashboard/proposal.md) | 状态与可执行入口 |
| 7 | [专注阅读与原文对照](../openspec/changes/update-reading-focus/proposal.md) | 可退出的专注模式 |
| 8 | [等待阶段与剩余时间](../openspec/changes/update-processing-visibility/proposal.md) | 分阶段反馈 |
| 9 | [可选择的章节提炼深度](../openspec/changes/add-adaptive-extraction/proposal.md) | 本机推荐与覆盖 |
| 10 | [全书论证与跨章去重](../openspec/changes/add-argument-analysis/proposal.md) | 可回查的论证卡 |
| 11 | [可解释的本机总结质检](../openspec/changes/update-extraction-quality-checks/proposal.md) | 分层提示与复核 |
| 12 | [大书解析与长结果性能](../openspec/changes/update-large-book-performance/proposal.md) | 浏览器性能基准 |

1 和 3 共用上传路径，先明确完整度，再接服务器能力。2 和 9 共用生成输入，先固定分段身份。4 完成后再接 6 的批量操作。7 与 8 串行修改工作台，11 可先提供 9 和 10 所需的离线对照。12 可提前采集基准。涉及付费的实验须核对剩余预算与费率，提案本身不触发生成。

### 第六波提案（2026-12-25 探索后新建）

来源：真实浏览器走查（桌面与 390px，模型用替身，零费用）加机制、界面两路代码取证。每条提案写明了证据与未验证项。

| 优先级 | change | 解决什么 | 依赖 |
|---|---|---|---|
| **P0** | `add-failure-path-safety` | 已实施 · 有失败章时整页崩溃；失败不说原因；密钥失效仍继续派发 | 无，第 1 组是缺陷修复，可先行 |
| **P0** | `update-compact-workspace-actions` | 已实施 · 手机上点「批注」「问 AI」没有反应；搜索没有按钮；热区过小 | 无，第 1 组是缺陷修复，可先行 |
| **P0** | `update-cloud-write-consistency` | 已接入条件提交、旁路指纹校验、目标固定与本机待传，待归档 | chapter-regeneration、cache-identity 先归档 |
| P1 | `update-run-budget-and-estimate` | 已实施 · 单书费用上限；预估计入重复提示词并扣除缓存；补跑清零已花费用 | 第 1 组是缺陷修复，可先行；上限部分用 failure-path-safety、run-config-snapshot |
| P1 | `update-run-config-snapshot` | 已实施 · 处理或排队期间改模型、提示词、上游地址造成混用与误发 | 无 |
| P1 | `add-run-recovery` | 已实施 · 处理中刷新后继续；断网暂停；离开确认与通知 | failure-path-safety、run-config-snapshot |
| P1 | `update-run-setup-flow` | 已实施 · 主按钮与预估常驻；缺前提时直达设置；新用户默认总结 | 预估内容用 run-budget-and-estimate |
| P1 | `add-view-navigation` | 已实施 · 后退离开应用；刷新丢失位置；书库筛选清空 | 无 |
| P1 | `update-destructive-actions` | 已实施 · 一键清掉付费结果与手写笔记；原生确认框 | 无 |
| P1 | `add-local-data-safety` | 已实施 · 本机写失败无提示；笔记等没有整体备份 | 无 |
| P1 | `update-source-file-identity` | 已实施 · 同名不同书误读、误跳过、互相覆盖（只拦截与询问，不自动另存） | cloud-write-consistency；batch-plain-text 先归档；实际书库同名规模待核 |
| P2 | `update-workspace-status-feedback` | 已实施 · 当前步骤、页签文字、导出分组、无障碍 | 无 |
| P2 | `update-pdf-page-rendering` | 已实施 · PDF 先画完整章才显示 | pdf-text-layer |
| P2 | `update-cli-run-accounting` | 已实施 · CLI 续跑把旧用量算进本轮 | 无 |
| P2 | `add-step-model-choice` | 已实施 · 重做综述或图表时临时选模型 | chapter-regeneration |

第六波实现与验收分开记录，详见[验收记录](spec-acceptance.md)。单书入口由 `useProcessingRun.ts` 组织，网络恢复与额度控制在 `singleRun.ts`，本机恢复记录与跨标签页互斥在 `runRecovery/`。

### 实施时要串行的地方

- **超限文件拆分**：`update-quality-gates` 要拆的 `EpubReader.tsx`、`pdfProcessor.ts`、`epubProcessor.ts` 也是 source-locator、traceback、PDF 提取等 change 的改动对象。要么先拆再做这些 change，要么首批拆分不碰这几个文件。
- **提取版本**：`update-pdf-extraction-quality` 与 `update-extraction-fidelity` 共用「提取版本 + 沿用原提取的确认框」，先落地的实现、后者复用。原文阅读、核验、单章重生成都应按该书记录的提取版本取原文；两个 change 都需要「旧版提取输出快照」回归测试，防止依赖升级悄悄改变旧版输出。
- **原文选区**：`add-selection-ask` 与 `add-source-highlights` 都要读 Shadow DOM 里的选区并改造选区工具条，前者先做。
- **搜索匹配**：`add-in-book-search` 定义唯一的规范化与匹配函数及夹具，`add-cross-book-search` 引用它（实施时把两边的夹具路径统一）。
- **同一条既有需求只允许一个 change 改写**：`study-tools`「问书」归 `update-ask-book-grounding`；`notes`「划线与批注」归 `add-source-highlights`；`artifact-store`「产物信封」（种类可扩展、`inputsFp` 按种类定义）归 `add-chapter-regeneration`。
- **共享状态安全整改**：`shared-state`「秘密字段不离开服务端」归 `update-upstream-credential-binding`，「分节乐观锁与冲突处理」归 `update-shared-state-write-integrity`。端到端验收用同一套共享状态、代理和设置夹具；先落地凭据与响应隔离，再验收出站约束、资源预算和存储迁移。
- **新的产物种类**各自在 `artifact-store` 下登记：`revisions`、`compare`、`ocr`、`review`。在 `add-chapter-regeneration` 归档之前，基线里的种类仍是封闭的三种，其余三个须排在它之后归档。
- 多个 change 向同一个新 capability 新增需求时，定义方先归档：`source-reader`（EPUB 导航先于 PDF 文本层）、`pdf-extraction`（提取质量先于扫描件识别）。

## 已知缺陷与偏差

归档核实与撰写过程中发现。除第一条外，本轮未改代码。

- **已修**：未配置 `APP_PASSWORD` 的公网部署可用源码常量离线伪造会话、调用 `/api/ai` 与 `/api/dav`。现在中间件与 `isAuthenticated` 在「未配置且非本机」时一律拒绝（`update-security-hardening` 第 1 组，带回归测试）。

**待实测（代码证据强，未在浏览器复现）**

1. 从书库打开的书续跑时，已完成的章会重新付费：下载构造的 `File` 修改时间取下载时刻，书指纹随之变化（`src/services/webdav/sync.ts:83`）。归 `update-cache-identity`（2026-12-06 已按内容指纹 + 旧键兜底 + 云端续跑实现，单测证明同内容不同修改时间得同一书 id；浏览器复现与复测仍待做）。
2. 从云端或历史打开的书点「读原文」可能无反应：结果章 id 是 `history-N`，原文章是 `chapter-N`，按 id 精确查找（`src/App.tsx:138`）。归 `add-source-locator`（2026-12-06 已改为经章节映射 + 原文三态，单测覆盖；浏览器复现与复测仍待做）。
3. **已修**：折叠目录条上悬停圆点不显示章节标题（`NavRail.tsx` 展开按钮置底层、圆点 `li` 可悬停并触发 `onExpand`）。
4. **已修**：总结正文里的一级、三级标题超过正文字号的 1.2 倍（`src/index.css` 统一约束 `h1`/`h2` ≤ `1.2em`、`h3` ≤ `1.08em`）。

**已确认**

5. 「补充提示词」整个替换章节模板，与界面说明「拼接」相反，旁路与质量闸随之失效（`src/services/ai/aiService.ts:342`）。**已修**（`add-reading-purpose`：改为附加，旧键兜底不重新付费）。
6. **已修**：问书的「取消」会连带中断后台生成的速读与自测（`src/study/studyStore.ts:494`，与同文件 `:135` 的注释矛盾）。
7. 速读与自测的过期判断只看章 id 与总结长度（`src/study/persistence.ts:55-60`）。归 `add-chapter-regeneration`。
8. 用量只记 token 总数，按模型的费用从未填过；单书写进云端摘要头部的 token 为 0，批量按 7:3 猜输入输出（`src/services/autoSyncService.ts:306-318`、`src/services/pipeline/batchItem.ts:144`）。归 `add-usage-insights`。
9. 云端摘要头部的模型取同步那一刻的配置，不是生成内容时的模型（`src/services/autoSyncService.ts:303-309`）。归 `add-chapter-regeneration`。
10. 云端摘要文件名去掉扩展名，同目录的 `甲.txt` 与 `甲.md` 会写到同一个文件、互相覆盖已付费的结果（`src/services/cloudCacheService.ts:75-85`）。`update-batch-plain-text` 只做提示，残余风险仍在。
11. 批量处理的书名正则漏了 md 与 markdown（`src/services/batchProcessingEngine.ts:267`）。归 `update-batch-plain-text`。
12. 命令行无条件跳过致谢类章节，并忽略 `epubTocRestructure`（`src/cli/chapter_extractor.py:208`、`config.py:361-372`）。归 `update-cli-chapter-parity`。
13. 实体标注的开关没有界面入口（`setAnnotateEntities` 无调用方）；实体卡的前后文摘录已生成未展示；事件卡没有「在图谱中查看」；章节卡未做。
14. 「已选择文件」提示与随后出现的配置卡重复（`src/hooks/useBookProcessing.ts:136`）。
15. 设计守卫漏网：`rounded-t-xl`（`ReaderWorkspace.tsx:522`）、`rounded-[3px]`（`EntitySwatch.tsx:20`）、12px 图标（`ProcessingModePicker.tsx:73`、`PersonGraphChart.tsx:362`）、EPUB 阅读面板样式里的硬编码色（`EpubReader.tsx:143-317`）、`.dark` 规则副本（`src/index.css:381`）。
16. 中性轻提示写法不统一：裸 `toast()` 与 `toast.info` 并存（`useBatchQueueControls.ts`、`batchQueueRunner.ts:169`）。
17. 孤儿代码：**已删除** `src/services/epub/textExtractor.ts`（违反现行 `lint-quality-gates`）、`src/services/epub/anchorExtractor.ts`；`library.connectingCached` 等 4 个文案键无人引用。归 `update-quality-gates`。
18. **已修**：前端把 v1 提示词声明归一到 v2，命令行改用 v3，两端不一致（`promptLoader.ts:36-38`、`src/cli/prompts.py:194-201`）。
19. 评测脚本直接解析 `.env`（`tests/tour/eval_*.py`）。归 `add-extraction-eval`。
20. 打开 PDF 的一章会先把整章所有页渲染成画布（`src/services/pdfProcessor.ts:194-208`）。归 `update-pdf-page-rendering`。
21. **已修**：过时注释：`src/stores/prompts/index.ts:2`、`src/services/epubProcessor.ts:755`。

**2026-12-25 新增**

22. **P0，已修**。原文就绪且有失败章时，补跑预估不再触发无限更新。桌面与窄屏均已回归单章 404 和全部 401。归 `add-failure-path-safety` 第 1 组。
23. **P0，已修**。紧凑布局下批注、问书、命令面板及图表跳转会打开对应的对照页签。390px 触屏模拟已验证批注与问书。归 `update-compact-workspace-actions` 第 1 组。
24. **已修**。批量补跑和移除队列项保留本轮已结算的费用与 token，清空后再次入队才重新计费。归 `update-run-budget-and-estimate` 第 1 组。
25. 单书写进云端头部的 token 仍为 0：`src/services/autoSyncService.ts:313-329` 没有传入用量（第 8 条的残余，仅代码推断）。
26. 富内容块等处有硬编码中文，英文界面会露出（`src/components/markdown/RichBlock.tsx`、`genui/GenUi.tsx:182-183`、`NotesPanel.tsx:70`）；关键图表失败态没有就地重试按钮（`src/charts/ChartsPanel.tsx:139-151`）。
27. 两台设备同时改批量队列时，整个队列以先写到服务端的一份为准，另一台刚加入的书会丢失（`src/services/shared/mergeThreeWay.ts` 的数组规则，脚本复现；费用账目不受影响）。无归属。
28. 手机上从原文预览抽屉点「批注」「问 AI」，对照抽屉会叠在原文抽屉之上（仅代码推断，待真机确认）。归 `update-compact-workspace-actions`。
29. 局部更新（单章或单步）刚保存的待传副本，在转到同步目录后发现目标没有结果或没有强 ETag 时，会留下一条不会自动上传的副本（不丢数据，可在 WebDAV 设置的待传列表删除）。见 `src/services/regeneration/cloudWriteback.ts` 的 `attemptLocal`，第三轮审计 S2。
30. 长章分段途中达单书上限，提高上限后已付费的分段会重发（费用计入额度、不绕上限，界面暂无提示）。终审建议 7。
31. 单书设限或停派后的部分结果在带强 ETag 条件写时可能覆盖云端已有完整摘要（HEAD 既有行为，引入单书上限后更常见；后续可在「就此结束」且云端原为完整时加确认）。终审建议 9。
32. 补齐链路边缘体验：用章节卡「重新生成」补齐最后一章时不自动清理 `stopReason` / `runRecordId`；含「已跳过」章手动上传未写 `isPartial: true`；云端旧结果章数多于本次选章时，补跑条仍把未选章计入失败数（HEAD 既有行为）。终审与复审建议。

第 25、26 条是小修，可直接处理。

第 3、4、6、13–16、18、21 条没有归属的 change，都是小修，可作为普通缺陷直接处理。

## 待定产品选择

- **速读与自测的「自动补齐」默认开启**：打开一本还没有速读或自测的书会自动调用模型产生费用（可在界面关闭）。是否改为默认关闭。
- **提炼结果的自由编辑**：目前只规划了「带一句指示的单章重写」与「阅读目的预设」。
- **分步模型** 已支持重做章节关联、全书综述或图表时临时选择。常驻的书级模型设置未立项。
- **Readwise 导出**：未立项。

## 不建议做

| 项 | 理由 |
|---|---|
| 分页、双栏、自定义字体、行高与边距设置、朗读 | 沉浸阅读功能，与「阅读器只用来查阅原文」的定位不符 |
| 以段落为单位的续读位置、阅读时长统计、阅读目标 | 同上；现有按章续读保留 |
| 书签 | 划线笔记可以代替 |
| 多用户与账号 | 自用工具，共享密码足够 |
| 离线应用壳 | 原文不落本机，登录与共享状态都要联网；断网可读已由离线学习包覆盖 |
| mobi、azw3 直读 | 用 Calibre 转成 EPUB 即可，转出的扁平目录已有还原逻辑 |
| Anki 导出、打印样式 | 前者依附学习闭环；后者离线学习包已可打印 |
| 客户端错误上报 | 自用场景价值低 |
| 命令行思维导图 | 命令行只做批量总结 |
| 向量数据库、在线多模型交叉核验 | 词法检索已够用；核验由零成本的确定性检查与离线评测承担，在线交叉会成倍增加费用 |

## 探查项

- **大书性能**：千章或 50MB 的书在主线程解析是否卡顿、646 本书架是否需要虚拟滚动。先跑基准，有数据再决定是否立项。2026-12-25 在 Node 上测得 50MB、千章 Markdown 的解码加切章中位数为 351 与 555 毫秒（两轮，不含读取、预检与渲染）；浏览器内是否卡顿未测；EPUB、PDF 与浏览器内的表现仍未测。书架已按 24 本起、每次 48 本追加，暂不做虚拟滚动。

## 待用户

- 登录线上实测：云端书架、条件请求、元数据补全、打开虚拟条目、新页签、清理产物。
- 两本改过分类的书的 Readest 同步。
- `.env` 里 `FASTREADER_MAX_FILES` 与 `FASTREADER_SOURCE_PATH` 的取舍。
- 确认线上部署已配置 `APP_PASSWORD`（会话修复上线前，漏配的部署可被伪造会话）。
- 上面「待实测」的四条缺陷。
