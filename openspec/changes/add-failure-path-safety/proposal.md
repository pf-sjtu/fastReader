# Change: 失败时页面不崩、原因说得清、不再白白重试

## Why

原文已就绪的书只要有一章失败并可补跑（实测为 401 与 404），整个页面会变成「页面发生错误」，已完成的章节也看不到。临时修掉崩溃后，界面仍只写「有 3 章失败 / 只补跑失败章」，不说是密钥失效，用户照着点只会再失败一次。

现有端到端冒烟的模型替身只返回成功，所以 CI 全绿也没有发现。

## What Changes

- 修复失败章触发的无限渲染（缺陷修复，作为第一项任务）。
- 失败汇总条按原因归类，给出原因和对应的下一步。
- 先区分错误来自登录、代理还是上游，再给原因；确认对整轮都成立时停止所有新请求，剩余章记为「未处理」。
- 云端同步失败必须可见，并区分「未启用」「失败」「部分写入」。
- 端到端冒烟增加失败路径用例。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 单章失败即整页崩溃 | 2026-12-25 在 `dist` 生产构建（20261207.b25）、桌面视口实测：3 / 12 / 24 章全部 404，3 章全部 401，3 章中仅一章 404，均复现；全部成功不崩，429 在 9 秒观察期内（仍在重试）不崩。首次在 24 章书上发现时，两个视口都崩 |
| 根因是预估 effect 的依赖每次渲染都变 | `src/hooks/useChapterRegeneration.ts:156` 的 `[deps]` 是每次渲染新建的对象，`:181` 的 effect 依赖它并写入新对象；在同源码的未压缩临时构建上，仅去掉这一处依赖后不再崩溃 |
| 引入时间 | `c928037`（2026-12-07） |
| 失败原因没有显示在汇总条 | `src/components/regeneration/RegenerationBar.tsx:13-16` 只有数量；原因只写进章节占位文本 `src/utils/resultStatus.ts:15-17` |
| 单章失败后继续派发其余章 | `src/services/pipeline/bookPipeline.ts:297-301` 转为占位后返回，`src/utils/async.ts:189-203` 继续取下一项 |
| 自动同步失败可能不提示 | `src/services/autoSyncService.ts:82-109` 对「未启用」「初始化失败」「上传失败」都返回 false；`src/services/pipeline/cloudResultSync.ts:25-34` 未当作失败（用替身复现） |

推断 / 未验证：线上部署的版本是否包含该缺陷未检查；部分服务商用 403 表示内容审核拒绝，404 也可能表示不支持流式协议，因此不能只看状态码。

## Impact

- Affected specs：`error-observability`、`lint-quality-gates`（新增需求）、`processing-v3`、`rich-blocks`（各 1 条修改：停派后不再重写与修复）
- Affected code：`src/hooks/useChapterRegeneration.ts`、`src/services/pipeline/bookPipeline.ts`、`src/utils/async.ts`、`src/components/regeneration/RegenerationBar.tsx`、`src/services/autoSyncService.ts`、`tests/e2e/`
- 优先级：**P0**。第 1 组任务是缺陷修复，可先行单独提交，不必等整个 change 批准
- 已处理的书：不改提示词与缓存键，不会重新付费
- 非目标：自动切换备用模型；客户端错误上报
