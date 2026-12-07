# 统一共享状态写入的版本与持久化约束

## Why

优先级 P2。共享状态的公网写入、历史与用量累加、批量租约都依赖可比较的版本。D1 分支已有原子条件更新，缺少 D1 绑定时的 KV 兼容写入只做应用层读后写，部署文档已明确其一致性限制。另需收紧初始化写入语义，并让最终序列化记录的体积约束与 D1 行上限一致。已核实代码和平台限制，未查阅线上 D1 绑定和各分区实际体积。

## What Changes

- 普通 PUT 要求具体版本。初始化只接受空版本的原子创建或受控迁移。
- 多客户端共享写入要求原子后端。KV 保留用作旧状态读取与迁移，缺少可靠写入后端时给出明确降级状态。
- 按 UTF-8 字节限制合并后的存储记录，包含幂等记录及行开销，超限提供结构化诊断并保留既有数据。

## Impact

- 涉及 `shared-state`。持久化约束可独立落地，共享状态入口与 `update-functions-resource-budgets` 的请求预算联合验收。
- 涉及共享状态 API、浏览器与 CLI 迁移调用、D1/KV 兼容路径及部署文档。
- 接口行为变化。仅配置 KV 的旧部署升级前需配置原子写入后端，或明确启用可识别的只读模式。

参考 [Cloudflare KV 写入一致性](https://developers.cloudflare.com/kv/api/write-key-value-pairs/) 与 [D1 容量限制](https://developers.cloudflare.com/d1/platform/limits/)。
