# Change: 后退能返回、刷新还在原处

## Why

应用没有任何地址状态。在工作台按浏览器后退或手机侧滑返回，会直接离开网站；刷新后回到首页，要重新找书。从书库打开一本书再返回，搜索词、筛选、排序和正在看的书单也全部清空。

## What Changes

- 书库、书单、设置、工作台各有地址，后退与前进在应用内切换。
- 刷新已处理的书时恢复到同一本书、同一章、同一页签，不调用模型。
- 书库的浏览状态在会话内保留。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 后退直接离开应用 | 2026-12-25 实测：结果页后退后地址变为 `about:blank`（进入应用前的页面） |
| 没有任何地址或历史操作 | 在 `src/` 中检索 `pushState`、`replaceState`、`popstate`、`location.hash` 均为 0 处 |
| 步骤与分段是内存状态 | `src/hooks/useAppBookFlow.tsx:35`、`:45` |
| 书库浏览状态是组件局部状态 | `src/components/library/LibraryView.tsx:56-60`、`:82-83`、`:113` |
| 离开书库会卸载该组件 | `src/components/app/ConfigStep.tsx:66-74` |
| 已有只读打开路径，不触发自动计费 | `src/hooks/useAppBookFlow.tsx:131-150` 的 `readOnly` |

## Impact

- Affected specs：`app-navigation`（新能力）、`library`（新增需求）
- Affected code：`src/hooks/useAppBookFlow.tsx`、`src/components/library/LibraryView.tsx`、新增 `src/lib/appLocation.ts`
- 优先级：P1
- 相关：处理中刷新由 `add-run-recovery` 负责，本变更只恢复已有结果
- 已处理的书：恢复走只读打开，不会重新付费
- 非目标：公开分享链接；引入路由库；弹窗与每次滚动都写入历史
