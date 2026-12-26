## 1. 抽屉联动（缺陷，可先行）

- [x] 1.1 先写 390px 用例：点「批注」「问 AI」后抽屉打开并停在对应页签
- [x] 1.2 `openNotes`、`openAsk`、`openTab` 的条件由 `narrow` 改为 `compact`
- [x] 1.3 图谱、时间线、事件跳转在紧凑布局下同样打开抽屉
- [x] 1.4 `SourceSelectionToolbar` 补 `onPointerDown` 拦截，避免触屏丢选区

## 2. 可见入口

- [x] 2.1 正文列顶部增加搜索按钮；「更多」菜单增加命令面板与快捷键

## 3. 尺寸

- [x] 3.1 `pointer: coarse` 下共用按钮、页签与筛选胶囊的实际盒子不小于 40px；放不下时折叠进菜单，不缩小
- [x] 3.2 弹窗与抽屉的关闭按钮同样处理
- [x] 3.3 e2e 窄屏用例量测：选区工具条、章节卡操作、对照栏页签、弹窗关闭

## 4. 遮挡

- [x] 4.1 紧凑布局下调整提示条位置与同时显示数量
- [x] 4.2 浮层定位改读 `visualViewport`；`index.html` 增加 `interactive-widget=resizes-content`
- [ ] 4.3 iOS Safari 与 Android Chrome 真机检查问书输入与笔记编辑

## 5. 收尾

- [x] 5.1 `pnpm test`、`pnpm build`、`pnpm test:e2e` 通过
