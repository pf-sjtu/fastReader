## 1. 模型能力

- [x] 1.1 核对三个元数据源的图片输入字段名（目录快照抽样），回填 proposal 的「未验证」
- [x] 1.2 `functions/_lib/catalog.js` 增加 `v`；`catalog.ts` / `ProviderModelMeta` 增加 `vision`；夹具 `tests/fixtures/catalog/vision-sources.json`
- [x] 1.3 `GenerateContentRequest` 增加可选图片输入；openai / gemini / anthropic / ollama 四个 provider 各自编码，单测断言请求体结构

## 2. 渲染与识别

- [x] 2.1 `src/services/ocr/renderPage.ts`：按档位渲染 JPEG，超限降档，返回字节与档位标识（降档逻辑有单测；pdfjs → canvas 编码需浏览器实测）
- [x] 2.2 识别提示词 `src/services/prompts/config/ocr-page.md`（逐字转写、去页眉页脚、合并断行、不总结）
- [x] 2.3 `src/services/ocr/runOcr.ts`：并发受既有并发设置约束、逐页进度、取消、失败原因

## 3. 预估与确认

- [x] 3.1 `estimateOcr(页数, 模型)`：复用 `calculateCost`，价格未知只给 token
- [x] 3.2 前 3 页后按真实用量校准；超 1.5 倍暂停再确认
- [ ] 3.3 确认框：页范围、预估、「先试 1 页」（能力未知时）（`OcrPanel.tsx` 已实现；需浏览器实测）

## 4. 缓存与云端

- [x] 4.1 页键（内容指纹直接复用 `update-cache-identity` 已实现的 `cacheKeys.ts#bookIdentity`，不再另写）
- [x] 4.2 产物信封新增种类 `ocr`；按页合并、同键不改写；遵守三种不覆盖情形（另：`inputsFp` 不符的同名不同文件不采用、不覆盖）
- [x] 4.3 用例：换设备命中、换模型并存、云端 503 不写、`schema` 更高只读

## 5. 接回管线与界面

- [x] 5.1 `pdfProcessor` 接受「页码 → 识别文本」补丁后重新划分章节
- [ ] 5.2 `PdfImportStatus`：入口、进度、失败页列表、重试 / 忽略（`OcrPanel.tsx` 已接在 `PdfImportStatus` 下方；需浏览器实测）
- [ ] 5.3 夹具：脚本用 pdfjs 无关的方式生成「纯图片页」PDF（如 canvas 画字后嵌图），不入库真书（单测改用无文字层的 mock 页；真图片页渲染需浏览器 canvas）

## 6. 收尾

- [ ] 6.1 `pnpm test`、`pnpm build`、`pnpm check:functions` 通过（check:functions 与定向测试已过；全量由主代理跑）
- [ ] 6.2 用一个真实视觉模型对合成扫描页做一次端到端识别，记录单页 token 与耗时，回填 design 的经验系数（需真模型）
- [ ] 6.3 确认框与进度区在 390px 下检查（需浏览器实测）
- [x] 6.4 更新项目 `AGENTS.md`（扫描件识别、`ocr` 产物种类）与 `docs/artifact-store.md`
