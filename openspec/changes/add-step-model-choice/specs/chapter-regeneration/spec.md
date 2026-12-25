## ADDED Requirements

### Requirement: 书级步骤可临时选择模型

重新生成关联、综述或关键图表时，确认框 SHALL 允许选择本次使用的模型，默认为当前模型，并按所选模型更新预估。选择 MUST 只对这一次有效，MUST NOT 改变全局模型或章节缓存。来源与用量 MUST 记录实际使用的模型。所选模型失败时 MUST NOT 自动改用其他模型。

#### Scenario: 用更强的模型重做综述

- **GIVEN** 24 章由模型 A 生成，当前模型为 A
- **WHEN** 重新生成综述时选择模型 B 并确认
- **THEN** 只有综述请求发往 B，综述来源记为 B，当前模型仍为 A

#### Scenario: 所选模型价格未知

- **WHEN** 选择查不到价格的模型
- **THEN** 预估只显示 token
