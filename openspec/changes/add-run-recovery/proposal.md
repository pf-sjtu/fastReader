# Change: 处理被打断后能接着跑

## Why

单书处理常要几分钟。处理中刷新页面，不会有任何提醒，之后回到空白首页：书、选章、阅读目的都没了，需要重新找文件、重新勾选。已完成的章有缓存，但用户并不知道能省多少。网络断开时系统还会继续取新章，把整本书都标成失败。

## What Changes

- 处理中离开页面前由浏览器确认；标签页标题显示进度。
- 本机记录未完成的任务，下次打开时可继续，并先说明剩余章数与预估。
- 网络请求连续失败时暂停派发，由用户继续。
- 通知权限在点击时申请，批量完成与暂停也会通知。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 处理中刷新无提醒，回到空白首页 | 2026-12-25 在生产构建实测（自动化浏览器，24 章，两个视口）：没有离开确认，刷新后没有恢复入口 |
| 章节成功后立即写缓存，重跑可复用 | `src/services/pipeline/bookPipeline.ts:265-288`；既有冒烟用例断言刷新重跑后模型请求数不变 |
| 刷新时在途的章会再请求一次 | 上述实测中桌面共 27 次章节请求（24 章），多出 3 次与并发数一致；未逐章核对 |
| 没有相关平台能力 | 在 `src/` 中检索 `beforeunload`、`document.title` 均为 0 处 |
| 批量已有恢复与接管 | `src/stores/batchQueueState.ts:184-198`、`src/components/project/BatchQueuePanel.tsx:42-57` |
| 失败后继续取新章 | `src/utils/async.ts:189-203` |
| 通知权限在任务结束时才申请 | `src/services/notificationService.ts:36-37`、`src/hooks/useProcessingRun.ts:311-312` |

推断 / 未验证：浏览器会拒绝非点击触发的通知申请，各浏览器表现未实测；手机切后台后的行为未实测。

## Impact

- Affected specs：`run-recovery`（新能力）
- Affected code：`src/hooks/useProcessingRun.ts`、`src/hooks/useBookFile.ts`、`src/services/notificationService.ts`、新增 `src/services/runRecovery/`
- 优先级：P1
- 依赖：`add-failure-path-safety`（未处理章与停止信号）、`update-run-config-snapshot`（配置核对）；设有上限时承接 `update-run-budget-and-estimate` 的已花费
- 已处理的书：不改缓存键；中断时在途的请求可能已由服务商计费，继续时会再付一次，界面须说明
- 非目标：关闭页面后在服务端继续；系统休眠时继续；屏幕常亮（先看恢复入口是否够用）
