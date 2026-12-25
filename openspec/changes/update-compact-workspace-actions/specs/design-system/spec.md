## ADDED Requirements

### Requirement: 触控尺寸有统一实现与检查

指针为粗略类型（`pointer: coarse`）时，共用的按钮、页签、筛选胶囊与关闭按钮的实际盒子 SHALL 不小于 40×40px；空间不足时 MUST 折叠次要操作，MUST NOT 缩小尺寸。规则 MUST 在共用组件中实现，MUST 由窄屏端到端用例量测。行内文字链接与图表画布内的节点不在此列。

#### Scenario: 选区工具条

- **WHEN** 在触屏 390px 视口打开选区工具条
- **THEN** 每个按钮的高宽均不小于 40px，工具条不超出视口

#### Scenario: 桌面不受影响

- **WHEN** 指针为鼠标
- **THEN** 工具栏按钮高度与变更前相同

#### Scenario: 新增过小的按钮

- **WHEN** 受检视图中某个共用按钮在触屏下只有 28px
- **THEN** 窄屏用例失败并指出控件名称
