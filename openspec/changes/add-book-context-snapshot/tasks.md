## 1. 夹具与快照构建

- [x] 1.1 `tests/fixtures/book-context/cases.json`：`basic`（8 章，前 3 章带旁路）、`no-meta`（种子章无旁路）、`long-toc`（300 章目录触发截断）、`custom-template`（无占位符的自定义模板）
- [x] 1.2 新建 `src/services/pipeline/bookContext.ts`：目录截断、种子实体归并（按章节顺序）、快照文本渲染、插入位置计算；纯函数

## 2. 流水线接入

- [x] 2.1 `runBookPipeline` 增加可选的快照输入：先跑种子章，冻结快照后再并发其余章节；关闭时调度与现在完全相同
- [x] 2.2 冻结快照按书写入本地流水线缓存，续跑读取
- [x] 2.3 `aiService.summarizeChapter` 接收快照与位置，渲染后插入；长章分段总结时每段都带同一快照
- [x] 2.4 `persistence.ts`：开启时章节键追加快照哈希，关闭时键数组不变
- [x] 2.5 测试：并发 1 与 5 快照相同；重跑 0 次调用；关闭时提示词与键与变更前快照用例相同

## 3. 选项、预估与确认

- [x] 3.1 处理选项新增开关（默认关闭），处理设置与批量对话框可切换，说明文字写明「会增加输入 token」
- [x] 3.2 `runEstimate.ts`：开启时单列「书级上下文」一项
- [x] 3.3 开启后对已有本机结果发起处理，确认框提示重新计费，取消不调用模型。见 `tests/e2e/runSetup.e2e.ts`。

## 4. CLI

- [x] 4.1 `src/cli/config.py` 读取该开关，开启时启动告警并按关闭运行；pytest 覆盖

## 5. 评测与收尾

- [ ] 5.1 在 `add-extraction-eval` 的评测集上跑开 / 关对比，按 spec 的四项条件出结论，写入 `docs/`（需真模型，未跑）
- [x] 5.2 `pnpm test`、`uv run pytest -q` 与 `pnpm build` 通过
- [x] 5.3 在 390px 下实测设置开关与确认框。
- [x] 5.4 更新项目 `AGENTS.md` 的提示词段落：快照规则、插入位置、缓存键扩展、默认关闭的理由
