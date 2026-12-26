## 1. 基线与实现

- [ ] 1.1 用无偏好、显式开关、损坏值和恢复入口验证请求计数。
- [ ] 1.2 实现本机偏好迁移，补充边界回归并验证「首次打开已有摘要且缺速读与自测，价格未知」。
- [ ] 1.3 实现补齐前复核，补充边界回归并验证「等待同步时切书或关闭自动补齐，或云端已有产物」。

## 2. 验收

- [ ] 2.1 在study/studyStore.ts、studySync.ts、useWorkspaceContent、学习设置相关路径逐项验证场景，记录输入、操作、实际结果与未测范围。涉及交互时覆盖桌面、390px 和键盘操作。
- [ ] 2.2 运行 `pnpm test`、`pnpm build` 和 `openspec validate update-study-cost-consent --strict`，同步使用说明及验收证据。
