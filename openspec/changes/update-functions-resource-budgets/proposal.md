# 为 Functions 请求和上游响应设置资源预算

## Why

优先级 P2。AI 代理整块读取请求，部分写入接口直接解析 JSON，DAV 未知长度上传先缓冲再量大小，模型列表也先完整读取上游正文。在内存有限的运行环境里，请求频率限制与单请求实际字节数是两套约束。源码可确认读取方式，实际内存余量和合法大请求分布需测量。

## What Changes

- 用实际字节数为请求入口和受控缓冲的上游响应设置有界读取。覆盖登录、配置写入及追加、封面、模型目录查询、AI 和 DAV 请求。
- 为需缓冲的正文设置中止和稳定的错误契约。DAV 文件上传按能力保留流式处理，AI 端保持下游流式体验。
- 数值上限按入口用途与合法业务规模配置。共享状态还需与存储行预算分别核验。

## Impact

- 涉及 `proxy-security`、`access-control`、`shared-state` 的共用 HTTP 入口。
- 涉及 Functions 的正文读取及模型列表解析。请求预算可独立落地，共享状态入口与 `update-shared-state-write-integrity` 的持久化预算联合验收。
- 已处理书籍的切章、提示词和缓存键不变。

参考 [Cloudflare Workers 资源限制](https://developers.cloudflare.com/workers/platform/limits/) 与 [Workers 流式处理建议](https://developers.cloudflare.com/workers/best-practices/)。
