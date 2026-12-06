## ADDED Requirements

### Requirement: 逐次调用的用量分项

系统 SHALL 在每次模型调用完成时记录：模型 id、输入 token、输出 token、所属书（稳定书身份 `书名|作者`，无书上下文时为空）与调用发生的本地日期（`YYYY-MM-DD`）。服务商响应提供输入 / 输出分项时 MUST 使用响应值；只提供总数时，该次调用 MUST 整笔计入「未计价」，MUST NOT 按固定比例拆分。

#### Scenario: OpenAI 流式响应带分项

- **GIVEN** 流式响应的末块 `usage` 为 `prompt_tokens: 1200`、`completion_tokens: 300`
- **WHEN** 处理《示例书》时这次章节调用完成
- **THEN** 记录为输入 1200、输出 300、模型为当前模型、书为 `示例书|作者`、日期为当天

#### Scenario: 只有总数

- **GIVEN** 某服务商响应只给出 `total: 1500`
- **WHEN** 调用完成
- **THEN** 该次 1500 token 计入「未计价」，不产生费用，也不出现 1050 / 450 之类的拆分值

#### Scenario: 无书上下文

- **WHEN** 不在任何书的上下文中发生一次模型调用
- **THEN** 它计入按天与按模型的统计，在按书视图中归入「未归属到书」

#### Scenario: 夹具

- **WHEN** 运行 `tests/fixtures/usage-insights/provider-usage-cases.json` 中四个服务商的流式与非流式响应样例
- **THEN** 每个样例解析出的输入、输出与「是否只有总数」与夹具期望一致

### Requirement: 未知价格不估算

费用 SHALL 在记录时按当时的模型价格计算；价格未知（`pricingKnown:false`）时 MUST 只记 token 并计入该格的 `unpricedTokens`，MUST NOT 用其它模型的价格或任何默认值估算。界面上 MUST 把未计价部分显示为「未计价」并给出 token 数，MUST NOT 显示为 0 元。

#### Scenario: 混合计价

- **GIVEN** 当天用了模型 A（有价格）50 000 token 与模型 B（无价格）20 000 token
- **WHEN** 打开按天视图
- **THEN** 当天费用只含模型 A 的金额，并另起一行「未计价 20 000 tokens」

#### Scenario: 价格后来补上

- **GIVEN** 模型 B 的调用记录时无价格
- **WHEN** 之后模型目录补上了 B 的价格
- **THEN** 已有记录仍为未计价，只有补上价格之后的调用产生费用

### Requirement: 用量分区的向后兼容扩展

`usage` 共享分区 SHALL 在保留 `tokenUsage`、`totalCostUSD`、`byModel` 原语义的前提下，增加按天（`byDay`）与按书（`byBook`）两个维度、开始分维度记录的时间 `since`、上线前累计 `legacy.tokenUsage` 与带维度补丁的累计 `trackedTokens`。服务端合并 MUST 满足：当前数据没有 `since` 时，在同一次条件写入中把当前 `tokenUsage` 冻结为 `legacy.tokenUsage` 并写入 `since`；不带新维度的补丁（旧客户端）MUST 照常累加原字段；`byDay` MUST 最多保留最近 400 天，`byBook` MUST 最多保留按最后使用时间排序的 500 本。合并规则 MUST 以夹具 `tests/fixtures/usage-insights/merge-cases.json` 为契约。

#### Scenario: 首次新格式写入

- **GIVEN** 分区现有数据为 `{tokenUsage: 900000, totalCostUSD: 0, byModel: {}}`，没有 `since`
- **WHEN** 新客户端提交一笔带按天与按书维度、共 3000 token 的补丁
- **THEN** 合并后 `legacy.tokenUsage` 为 900000，`since` 为本次写入时间，`tokenUsage` 为 903000，`trackedTokens` 为 3000

#### Scenario: 旧客户端继续写入

- **GIVEN** 分区已是新格式
- **WHEN** 旧客户端提交 `{tokenUsage: 500}`
- **THEN** `tokenUsage` 增加 500，`byDay`、`byBook`、`trackedTokens` 不变，且新字段没有被丢弃

#### Scenario: 重复投递

- **WHEN** 同一 `operationId` 的补丁被提交两次
- **THEN** 各维度只累加一次

#### Scenario: 淘汰

- **GIVEN** `byBook` 已有 500 本
- **WHEN** 一本新书的用量被合并
- **THEN** 最后使用时间最早的一本被移出 `byBook`，`tokenUsage` 与 `byDay` 不受影响

### Requirement: 用量面板

系统 SHALL 提供用量面板，入口为状态栏模型切换器旁的 token 数，并 MUST 提供按书、按模型、按天三个视图；每行显示输入 token、输出 token、已计价费用（按共享配置的汇率同时显示美元与人民币）与未计价 token。`since` 之前的用量 MUST 单独显示为「上线前用量」，只给 token 数并注明「未按书 / 按天记录，费用未知」；旧版本客户端写入的、无维度的 token MUST 单独显示，不并入任何书或日期。

#### Scenario: 按书查看

- **GIVEN** 《示例书》累计输入 80 000、输出 12 000 token，已计价 0.31 美元
- **WHEN** 打开按书视图
- **THEN** 该书一行显示上述数字与按当前汇率换算的人民币金额

#### Scenario: 只有旧数据

- **GIVEN** 分区只有 `tokenUsage: 900000`，没有新维度
- **WHEN** 打开面板
- **THEN** 显示「上线前用量 900 000 tokens，未按书 / 按天记录，费用未知」，三个视图为空状态，不显示「0 元」

#### Scenario: 窄屏

- **WHEN** 在 390px 视口打开面板
- **THEN** 弹窗 `scrollWidth` 等于 `clientWidth`，没有子元素右边界超过视口宽度

### Requirement: 运行前估算与实际花费对比

系统 SHALL 在一本书开始处理时记下运行前估算（输入 / 输出 token 与金额，价格未知时金额为空），在处理结束时记下本轮实际值与命中缓存的章数，并在按书视图中该书条目上并列显示「预估 / 实际 / 偏差百分比 / 命中缓存 N 章」。只保留每本书最近一轮的对比。估算或实际任一侧有未计价部分时，金额偏差 MUST 不显示，只比较 token。

#### Scenario: 正常对比

- **GIVEN** 估算 100 000 token、0.40 美元，实际 92 000 token、0.37 美元，0 章命中缓存
- **WHEN** 查看该书条目
- **THEN** 显示 token 偏差 −8% 与金额偏差 −7.5%

#### Scenario: 全部命中缓存

- **GIVEN** 重新处理一本已处理过的书，所有章节命中缓存
- **WHEN** 处理结束后查看该书条目
- **THEN** 显示实际 0 token（或仅书级步骤的用量）与「命中缓存 12 / 12 章」，没有任何章节被重新送去模型处理

#### Scenario: 估算无价格

- **WHEN** 估算时模型价格未知
- **THEN** 对比只显示 token 偏差，金额一栏为「未计价」

### Requirement: 用量写入节流

客户端 SHALL 在本地累加用量，只在以下时机合并提交：距上次提交满 120 秒且有待提交增量、一本书处理结束、页面隐藏（`pagehide`，以 `keepalive` 请求发送）。单次模型调用 MUST NOT 单独触发存储写入。提交失败的增量 MUST 保留并在下次时机重试，重试 MUST 复用原 `operationId`。

#### Scenario: 批量处理中的写入次数

- **GIVEN** 注入假时钟，10 分钟内完成 300 次模型调用，其间有 2 本书处理结束
- **WHEN** 统计对 `/api/state/usage/append` 的请求
- **THEN** 请求次数不超过 7（5 次定时 + 2 次书结束）

#### Scenario: 提交失败后重试

- **GIVEN** 一次提交因网络错误失败
- **WHEN** 下一个时机到来
- **THEN** 重新提交的补丁含失败那次的增量，`operationId` 与失败那次相同

### Requirement: 用量数据不外发

用量数据 SHALL 只写入本部署自己的共享状态（`/api/state/usage`）。系统 MUST NOT 为用量功能向任何第三方地址发送请求。

#### Scenario: 打开面板与提交用量

- **WHEN** 在测试中打开用量面板并触发一次用量提交，记录全部 `fetch` 调用
- **THEN** 所有请求的地址都以 `/api/state` 开头
