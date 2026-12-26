## 1. 基线与实现

- [ ] 1.1 记录四段与二级合并的请求序列、结算和故障注入基线。
- [ ] 1.2 实现分段检查点身份，补充边界回归并验证「四段中前两段已落盘，第三段被额度拦截，用户提高上限并确认继续」。
- [ ] 1.3 实现失效与清理，补充边界回归并验证「本机写满或刷新时存在未确认成功的在途段」。

## 2. 验收

- [ ] 2.1 在ai/summaryCalls.ts、runRecovery、runBudget、localData相关路径逐项验证场景，记录输入、操作、实际结果与未测范围。涉及交互时覆盖桌面、390px 和键盘操作。
- [ ] 2.2 运行 `pnpm test`、`pnpm build` 和 `openspec validate add-segment-checkpoints --strict`，同步使用说明及验收证据。
