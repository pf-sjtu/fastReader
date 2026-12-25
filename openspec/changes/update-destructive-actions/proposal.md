# Change: 删除要么能撤销，要么先确认

## Why

「清除缓存」点一下就清掉整本书已付费的结果，没有确认；实测如此。笔记右下角的垃圾桶点一下就永久删除手写批注。批量队列「停止」「清空」同样没有确认。与此同时，另外 4 处用浏览器原生弹窗确认，样式不一致，用户勾了「不再显示」后就再也删不掉。

## What Changes

- 删除类操作分两级：能还原的立即执行并可撤销；不能还原或要重新付费的先确认。
- 确认框写明后果，涉及重新付费时给出范围。
- 去掉原生 `window.confirm`，加静态检查。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 清除整书缓存没有确认 | 2026-12-25 实测：点击后直接提示「已清除本书缓存」，`role=alertdialog` 数量为 0；入口在 `src/components/sections/FileUploadCard.tsx:164`，实现在 `src/hooks/useBookProcessing.ts:278` |
| 单章与图表缓存没有确认 | `src/hooks/useBookProcessing.ts:224`、`:248` |
| 删除笔记没有确认与撤销 | `src/components/notes/NotesPanel.tsx:159` |
| 停止与清空队列没有确认 | `src/components/project/batch/useBatchQueueControls.ts:114-127` |
| 原生确认框 4 处 | `src/components/library/LibraryView.tsx:128`、`ListView.tsx:100`、`:119`、`TagManageDialog.tsx:67` |

## Impact

- Affected specs：`design-system`（新增需求）
- Affected code：上表各文件，新增共用的确认与撤销封装
- 优先级：P1
- 已处理的书：减少误清导致的重新付费
- 非目标：回收站；撤销历史列表
