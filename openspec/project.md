# Project Context

> 最后订正：2026-12-06。架构细节以仓库根目录的 `AGENTS.md` 为准，本文件只给写规格时需要的背景；路线图与差距见 `docs/roadmap.md`。

## Purpose

**咀华 Juhua**（仓库名 fastReader）是一个 AI 电子书精读工具：把 EPUB / PDF / TXT / Markdown 转成章节总结、思维导图与全书综述，并提供阅读工作台、实体图谱与时间线、速读包、自测、问书、划线笔记与离线学习包。

**产品定位：提炼器为主，阅读器只用来查阅原文。** 写规格时的优先级：

1. 提炼质量与溯源
2. 原文查阅（查得到、跳得准、对得上）
3. 跨书知识库
4. 学习闭环

个人或小圈子自用，共享密码登录，不做多用户。任何会让已处理的书重新付费的方案都要先说明成本并寻找零成本替代。

## Tech Stack

- **前端**：React 19 + TypeScript + Vite，单页应用
- **界面**：Tailwind CSS 4 + shadcn/ui（Radix）+ lucide-react
- **状态**：Zustand；配置类数据来自服务端共享状态，本机只留界面偏好与 IndexedDB 缓存
- **服务端**：Cloudflare Pages Functions（`functions/`）+ Workers KV + D1
- **文件处理**：epubjs（EPUB）、pdfjs-dist（PDF）、JSZip
- **模型接入**：服务商化配置（OpenAI 兼容 / Gemini / Anthropic / Ollama），请求经同源代理 `/api/ai`，模型元数据来自公开目录
- **云存储**：WebDAV（经同源代理 `/api/dav`）
- **图与导图**：mind-elixir、mermaid、cytoscape
- **命令行**：Python（`src/cli/`，uv 管理依赖），只做批量总结
- **国际化**：i18next（中文、英文）

具体版本以 `package.json` 与 `pyproject.toml` 为准。

## Project Conventions

### 代码

- TypeScript 严格模式；函数组件 + hooks
- 样式只用语义 token 与文字角色类，由 `tests/designSystem.test.ts` 守卫
- 业务逻辑在 `src/services/`，单书与批量共用 `src/services/pipeline/bookPipeline.ts`
- 前端与命令行的共享契约以 `tests/fixtures/` 下的样例为准，两端测试都读
- 单文件不超过 400 行

### 测试

- 前端：vitest + jsdom，文件在 `tests/`
- 命令行：pytest，文件在 `tests/python/`
- 需要真实服务或真实浏览器的实测放 `tests/tour/`，不进 CI
- CI：类型检查、lint、测试、构建，以及分包循环、样式顺序、Functions 构建三项检查

### Git

- 主分支 `master`，提交信息用中文
- 改动按「修改 → 测试 → 提交 → 推送」收尾（见 `AGENTS.md`）

## Domain Context

- **切章**：EPUB 按目录锚点精确切片并可还原扁平目录的层级；PDF 按目录或备用规则；纯文本按标题
- **提示词**：默认 v3（章节输出「正文 + 结构化旁路」），v2 保留；用户自定义以相对默认的覆盖项保存
- **缓存**：章节缓存键含文件指纹、章节内容、模型、提示词与语言；改提示词或改切章都会让旧缓存失效
- **原文不落本机**：结果缓存与云端缓存只存总结；打开已精读的书时原书按需从 WebDAV 重新下载
- **产物**：速读、自测、答题、笔记以信封形式存 WebDAV，本机 IndexedDB 是缓存

## Important Constraints

- 有服务端：登录、共享状态、模型与 WebDAV 代理、封面库都在 Cloudflare 上
- 秘密字段（API Key、WebDAV 密码）只存在于服务端，浏览器拿不到明文
- 本地开发只能用 `wrangler pages dev`（见 `docs/deploy.md`）
- 模型接口依赖在线服务；Ollama 例外，由浏览器直连本机
- 全站内容安全策略在 `public/_headers`；书籍 HTML 入 DOM 前必经净化

## External Dependencies

- **模型服务商**：任何 OpenAI 兼容服务、Google Gemini、Anthropic、本机 Ollama
- **模型目录**：models.dev、OpenRouter、LiteLLM 的公开数据
- **云存储**：WebDAV（坚果云、Nextcloud、ownCloud 等）
- **托管**：Cloudflare Pages、Workers KV、D1
