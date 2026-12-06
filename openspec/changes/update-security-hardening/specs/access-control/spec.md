## ADDED Requirements

### Requirement: 未配置密码时不承认任何会话

当部署未配置 `APP_PASSWORD` 且请求不是本机请求（localhost / 127.0.0.1 / ::1 / `*.local`）时，系统 SHALL 对除 `/api/auth/*` 与 OPTIONS 预检以外的全部 `/api/*` 请求返回 503 `password_not_configured`，且 MUST NOT 依据会话 Cookie 放行——即使该 Cookie 的签名、过期时间与密码指纹都校验通过。`/api/auth/me` 在同样条件下 MUST 返回未登录。本机请求的行为 MUST 保持不变。

#### Scenario: 用源码可见的缺省密钥伪造会话

- **GIVEN** 环境没有 `APP_PASSWORD` 与 `SESSION_SECRET`
- **AND** 测试用 `createSessionToken(env)` 生成一个签名有效的会话
- **WHEN** 携带该会话请求 `GET https://app.example/api/state`
- **THEN** 返回 503，响应体为 `{"error":"password_not_configured"}`，不含任何共享状态

#### Scenario: 伪造会话调用模型代理

- **GIVEN** 同上的环境与伪造会话
- **WHEN** 请求 `POST https://app.example/api/ai`
- **THEN** 返回 503，且上游 `fetch` 未被调用

#### Scenario: 伪造会话查询登录态

- **WHEN** 同上条件下请求 `GET https://app.example/api/auth/me`
- **THEN** 返回 `authed: false`

#### Scenario: 本机开发不受影响

- **GIVEN** 环境没有 `APP_PASSWORD`
- **WHEN** 在 `http://localhost:8788` 用缺省密码登录后请求 `GET /api/state`
- **THEN** 登录返回 200，`/api/state` 返回 200

#### Scenario: 已配置密码的部署不受影响

- **GIVEN** 环境配置了 `APP_PASSWORD`
- **WHEN** 用该密码登录后在公网域名请求 `GET /api/state`
- **THEN** 返回 200

#### Scenario: OPTIONS 预检不受影响

- **GIVEN** 环境没有 `APP_PASSWORD`
- **WHEN** 公网域名对 `/api/state` 发 OPTIONS 预检
- **THEN** 响应与本变更前相同，由处理函数给出 CORS 头
