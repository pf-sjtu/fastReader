## 1. 夹具与基础

- [x] 1.1 用 jszip 现场造一本 EPUB（参考 `tests/services/epubProcessor.mobiAnchors.test.ts`），配假 AI 计数调用次数，作为本变更的端到端夹具
- [x] 1.2 回归用例：不带指示时章节缓存键与本变更前逐字相同（对旧键快照断言）

## 2. 单章与指示

- [x] 2.1 `persistence.ts` 章节键在指示非空时追加指示哈希；钉选表与上一版存独立 IndexedDB 存储（实现为：指示与阅读目的同一拼法接在附加说明后，键按实际模板文本计算——非空才变、为空逐字不变）
- [x] 2.2 `src/services/regeneration/`：单章调用（经 `source-locator` 映射取原文章）、指示经 `rewriteHint`、写钉选表（指示按主代理要求走 `applyChapterExtra` 通道，不走 `rewriteHint`）
- [x] 2.3 流水线读章节缓存时先查钉选表；断言整书重跑不回退已采用版本（复核后：钉选只在配置指纹一致时生效，不一致走正常缓存并在结束后提示；取消钉选写墓碑并同步）
- [x] 2.4 章节卡入口、指示输入（≤200 字）、原文三态与未映射的禁用说明

## 3. 预估、上一版与来源

- [x] 3.1 确认框复用 `estimateRun`，含该章划线数；价格未知只显示 token
- [x] 3.2 上一版对比视图与回退；`revisions` 信封读写复用 `src/services/artifacts/`
- [x] 3.3 旁路条目增加 `provenance` 与顶层 `steps`；旧旁路兼容测试
- [x] 3.4 MD 头部模型在单章写回时保留云端原值

## 4. 补跑失败章与书级步骤

- [x] 4.1 「只补跑失败章」：只跑失败章、按 id 合并，不重置 `bookSummary`，不跑书级阶段
- [x] 4.2 `useBookSteps` / `StepRetryNote`：过期时也露出入口，并接入费用确认

## 5. 过期与并发

- [x] 5.1 书级产物生成时记录章节总结指纹；过期判定与「基于旧版章节」标记
- [x] 5.2 速读 / 自测指纹改为内容哈希并使用映射后的原文章标识；用例覆盖字数相同与 `history-N` / `chapter-N`（实现为「标题 + 总结内容哈希」、不含 id；旧 `study:` 指纹迁移兜底）
- [x] 5.3 `autoSyncService` / `cloudCacheService` 单章写回：带 ETag 读、按章合并、`If-Match` 写、412 重试 3 次、无 ETag 不写（实现于 `regeneration/cloudWriteback.ts`，不改两者的整书同步路径；复核后改为按章文本级替换，解析器改用围栏感知的 `unifiedMdScan`，旁路写回状态单独上报）
- [x] 5.4 双设备并发用例（假 WebDAV 返回 ETag 与 412）

## 6. 划线

- [x] 6.1 重生成与回退后重新定位并提示失去定位条数；回退后恢复的用例

## 7. 收尾

- [ ] 7.1 `pnpm test` 与 `pnpm build` 通过（由主代理统一跑全量；定向测试已通过）
- [ ] 7.2 390px 下检查确认框与对比视图无横向溢出（弹窗保留 `grid-cols-1`）（需浏览器 390px 实测）
- [x] 7.3 更新项目 `AGENTS.md`：钉选表、指示进键规则、条件写回、`revisions` 信封
