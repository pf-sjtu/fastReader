## ADDED Requirements

### Requirement: 续跑分开统计本轮与历史用量

命令行报告 SHALL 分别列出本轮实际发出的请求用量与复用章节的历史用量。本轮费用 MUST NOT 包含复用章节，MUST 包含本轮的重写、富内容块修复与书级步骤；书处理失败或上传失败时，已发生的用量 MUST 仍计入。历史用量未知时 MUST 标为未知，MUST NOT 写 0。

#### Scenario: 从断点续跑

- **GIVEN** 断点中有 2 章，历史共 6,000 token
- **WHEN** 续跑新生成 1 章用 3,000 token，修复一个图块用 200 token，书级步骤用 1,000 token
- **THEN** 本轮为 4,200 token，复用为 6,000 token

#### Scenario: 章节全部复用

- **WHEN** 所有章节来自断点，书级步骤重新执行
- **THEN** 本轮只含书级步骤与可能的修复用量

#### Scenario: 上传失败

- **WHEN** 处理完成但写往 WebDAV 失败
- **THEN** 该书记为失败，本轮费用仍包含已发生的调用

### Requirement: 断点识别实际提示词

断点 SHALL 为每章记录实际所用提示词的摘要。提示词已变时，系统 MUST NOT 静默混用新旧章节：默认停止该书并说明，用户可用参数选择沿用旧章节或重新生成。旧断点没有摘要时 SHALL 沿用，并给出告警。

#### Scenario: 改了自定义模板

- **GIVEN** 提示词版本仍为 v3，但模板内容已改
- **WHEN** 续跑
- **THEN** 该书停止，提示可用 `--checkpoint reuse` 或 `--checkpoint restart`，其他书继续

#### Scenario: 旧断点

- **WHEN** 断点由变更前的版本写入
- **THEN** 沿用已完成的章节并告警，不重新付费

#### Scenario: 沿用后再次续跑

- **GIVEN** 用户曾用 `reuse` 混合了两种模板的章节
- **WHEN** 再次续跑
- **THEN** 每章仍能查到各自的模板来源
