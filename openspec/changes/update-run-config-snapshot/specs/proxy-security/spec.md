## ADDED Requirements

### Requirement: 模型请求核对预期上游

客户端 SHALL 随模型请求发送开始处理时的上游标识，标识由服务商 id、规范化基址与协议得出，MUST NOT 含密钥。服务端 MUST 在转发前与当前配置比较，不符时 MUST NOT 向任何上游发送内容，并返回稳定错误码 `provider_changed`。没有携带标识的旧客户端 SHALL 按原行为处理。

#### Scenario: 处理途中同一服务商换了地址

- **GIVEN** 一本书正在处理
- **WHEN** 另一个标签页把同一服务商 id 改到新地址并填入新密钥
- **THEN** 后续章节请求被拒绝，新地址没有收到这本书的任何内容
- **AND** 任务停止派发，并说明服务商设置已改变

#### Scenario: 只更换密钥

- **WHEN** 基址与协议不变，只更新密钥
- **THEN** 任务继续
