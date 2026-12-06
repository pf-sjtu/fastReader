## ADDED Requirements

### Requirement: 关键路径端到端冒烟

项目 SHALL 提供一条在真实 Chromium 中运行的端到端冒烟测试，覆盖：登录 → 上传脚本生成的小 EPUB → 处理 → 阅读总结 → 打开原文 → 在总结上划一条线 → 刷新并重新上传同一文件后划线仍在。测试 MUST 进入 CI，失败 MUST 使 CI 标红。书籍样本 MUST 由脚本现场生成，仓库中 MUST NOT 存放真实书籍。

#### Scenario: 主路径通过

- **GIVEN** 本机测试服务器已启动，共享状态已种入一个服务商与一个模型
- **WHEN** 冒烟用例依次执行登录、上传 `tests/e2e/fixtures/makeEpub.ts` 生成的 3 章 EPUB、选择全部章节并开始处理
- **THEN** 结果页出现 3 张章节总结卡，内容与替身返回的文本一致
- **AND** 点第 2 章的「读原文」后，原文面板显示第 2 章正文里的标记句

#### Scenario: 划线跨刷新保留

- **GIVEN** 用户在第 1 章总结上选中一段文字并保存为划线
- **WHEN** 页面刷新（会话 Cookie 保持）后重新上传同一文件并打开结果
- **THEN** 该段文字仍以 `.note-mark` 高亮，笔记页签列出这一条

#### Scenario: 样本不入库

- **WHEN** 检查 `tests/e2e/` 与 `tests/fixtures/`
- **THEN** 不存在 `.epub` 或 `.pdf` 文件，样本只在运行时生成到临时目录

### Requirement: 冒烟测试零模型费用

端到端冒烟中的所有模型请求 SHALL 被测试替身拦截并返回固定响应；测试 MUST 断言没有任何请求发往本机以外的主机。共享状态中的服务商 MUST 使用不可解析的地址且不带密钥，使替身失效时请求也只会失败而不会计费。

#### Scenario: 外发请求被拦下

- **WHEN** 冒烟过程中页面试图请求任何非 `localhost` 主机
- **THEN** 请求被中止并记录，用例结束时因记录非空而失败

#### Scenario: 重新打开不再调用模型

- **GIVEN** 第一次处理完成时替身记录了 K 次 `/api/ai` 请求
- **WHEN** 刷新后重新上传同一文件并打开结果
- **THEN** 替身的章节总结请求计数仍为第一次处理时的值，没有任何章节被重新送去模型处理

### Requirement: 冒烟覆盖窄屏视口

端到端冒烟 SHALL 在桌面视口（1440×900）与窄屏视口（390×844）各运行一遍主路径。窄屏运行 MUST 在结果页与打开的弹窗上断言：`document.scrollingElement.scrollWidth === clientWidth`，且弹窗内没有子元素的 `getBoundingClientRect().right` 大于视口宽度。

#### Scenario: 窄屏结果页无横向溢出

- **WHEN** 390×844 视口下结果页渲染完成
- **THEN** 页面 `scrollWidth` 等于 `clientWidth`

#### Scenario: 窄屏弹窗不出界

- **WHEN** 390×844 视口下打开设置弹窗
- **THEN** 弹窗的 `scrollWidth` 等于 `clientWidth`，且没有子元素右边界超过 390

### Requirement: 冒烟测试的运行方式与时长预算

端到端冒烟 SHALL 能在本机用单条命令运行（`pnpm test:e2e`），且 MUST NOT 依赖 wrangler 或任何云端账号：服务器以生产构建产物加真实的 `functions/_middleware.js`、`/api/auth`、`/api/state` 处理函数运行，存储使用内存 KV 与 `node:sqlite` 版 D1。CI 中冒烟 MUST 作为独立任务运行，任务超时 MUST 为 10 分钟以内，单个用例超时 MUST 为 90 秒以内；CI 上失败重试 MUST 至多 1 次，本机 MUST 不重试；重试后才通过的用例 MUST 在报告中标为 flaky。

#### Scenario: 本机运行

- **GIVEN** 已执行 `pnpm build`
- **WHEN** 在没有安装 wrangler、没有任何 Cloudflare 凭据的机器上执行 `pnpm test:e2e`
- **THEN** 冒烟在两个视口下运行并给出通过或失败结果

#### Scenario: 真实登录被执行

- **WHEN** 冒烟开始时页面未带会话 Cookie
- **THEN** 页面显示登录页，输入测试密码后 `/api/auth/login` 返回 200，后续 `/api/state` 请求返回 200 而非 401

#### Scenario: 单次失败后重试

- **WHEN** CI 上某用例第一次失败、重试通过
- **THEN** CI 任务通过，报告中该用例标为 flaky 并附第一次失败的 trace

#### Scenario: 用例卡住

- **WHEN** 某一步等待超过 90 秒
- **THEN** 该用例失败并保留 trace，不拖到任务超时
