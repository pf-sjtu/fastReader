## ADDED Requirements

### Requirement: 减少动态效果全站生效

系统开启「减少动态效果」时，界面 SHALL 停止旋转、脉冲与滑入动画，程序触发的滚动 MUST 直接到达目标；加载状态 MUST 仍可通过静态图标或文字辨认。

#### Scenario: 处理中

- **GIVEN** `prefers-reduced-motion: reduce`
- **WHEN** 处理进行中
- **THEN** 加载图标不旋转，步骤文字仍说明正在处理

#### Scenario: 点击目录

- **WHEN** 同一设置下点击某章
- **THEN** 正文直接到达该章，没有滚动动画

### Requirement: 图形内容有文字说明

人物图谱、时间线、思维导图与总结中的图 SHALL 有描述内容的可访问名称，MUST NOT 使用「图示」一类没有信息的说明。人物图谱 MUST 提供到人物志列表的入口，作为等价的文字内容。

#### Scenario: 人物图谱

- **WHEN** 读屏软件聚焦图谱
- **THEN** 读出「人物关系图，12 个人物，18 条关系」一类说明，并能进入人物志

#### Scenario: 总结中的流程图

- **WHEN** mermaid 图有标题或前导文字
- **THEN** 图的说明包含图型与该标题，没有标题时给出图型与节点文字摘要
