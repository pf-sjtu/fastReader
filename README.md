<p align="center"><img src="public/logo.svg" width="88" alt="咀华"></p>

<h1 align="center">咀华 · Juhua</h1>

<p align="center">把一本书，咀嚼成一页知识</p>

<p align="center">[English](README.en.md) | 中文</p>

咀华是一个 AI 电子书精读工具：把 EPUB / PDF / TXT / Markdown 拆成章节，逐章总结、生成思维导图，再串起章节关联与全书综述。
配置与阅读记录全员共享，适合小团队共建一个「读过的书都有笔记」的书库。

> 项目原名 fastReader；仓库、Cloudflare Pages 项目名（`fast-read`）、存储键与 CLI 环境变量（`FASTREADER_*`）为兼容保留原名。
>
> 产品定位、当前差距与在途规划见 [`docs/roadmap.md`](docs/roadmap.md)。

## ✨ 功能特性

### 📚 多格式支持

- **EPUB 文件**：完整支持 EPUB 格式电子书的解析和处理
- **PDF 文件**：智能解析 PDF 文档，支持基于目录和智能检测的章节提取
- **TXT / Markdown**：纯文本也能当书处理；`.md` 按一二级标题切章，没有标题就整篇一章（前端与 CLI 同语义）

### 🔐 共享配置与登录

- **一份配置全员共用**：AI 服务商、处理选项、WebDAV、提示词、处理历史、批量队列、Token 用量都存在服务端（Cloudflare D1），换设备不用重配
- **密码登录**：输入共享密码即可使用，浏览器记住登录状态 30 天
- **密钥不进浏览器**：API Key 与 WebDAV 密码只保存在服务端，由同源代理注入；前端只看到「已配置」
- **更换连接时确认凭据**：更改 AI 服务商的端点或鉴权协议、WebDAV 的端点或用户名后，保存时需输入新凭据或明确清除旧凭据。YAML / JSON 导入可用 `null` 显式清除凭据。
- **乐观锁 + 冲突合并**：多人同时改配置不会互相覆盖；顶栏实时显示同步状态

### 🤖 AI 驱动的内容处理

- **服务商化模型配置**：一条配置 = 一个服务商（地址 + 密钥）+ 多个模型；填好地址和密钥后一键拉取模型列表，并用 [models.dev](https://models.dev) 元数据自动补全上下文长度与价格
- **多种 AI 协议**：OpenAI 兼容、Google Gemini、本地 Ollama（浏览器直连）
- **三种处理模式**：
  - 📝 **文字总结模式**：生成章节总结、分析章节关联、输出全书总结
  - 🧠 **章节思维导图模式**：为每个章节生成独立的思维导图
  - 🌐 **整书思维导图模式**：将整本书内容整合为一个完整的思维导图

### 🎯 智能章节处理

- **智能章节检测**：自动识别和提取书籍章节结构
- **章节筛选**：支持跳过前言、目录、致谢等非核心内容
- **灵活选择**：用户可自由选择需要处理的章节
- **子章节支持**：可配置子章节提取深度

### 💾 高效缓存机制

- **章节级缓存**：结果存于 IndexedDB，键包含文件指纹、章节内容、模型、prompt 版本与输出语言，换模型或改 prompt 不会命中旧结果
- **只重跑失败章节**：重新处理时命中缓存的章节不再调用 AI；可清除单章或整书缓存强制重跑
- **离线查看**：已处理的内容可离线查看

### 🎨 现代化界面

- **响应式设计**：适配各种屏幕尺寸
- **实时进度**：处理过程可视化，实时显示当前步骤
- **交互式思维导图**：支持缩放、拖拽、节点展开/折叠
- **内容预览**：支持查看原始章节内容
- **阅读控制**：字体大小调节和全屏模式，提供更好的阅读体验
- **主题支持**：完整的深色/浅色主题支持，自动跟随系统主题
- **富内容块**：总结里可直接出现 mermaid 图、GenUI 组件与 HTML 片段；图与正文同字体同字号，配色跟随品牌（宣纸 / 松烟墨 / 朱砂），深浅主题各一套

### 🌐 增强阅读体验

- **字体控制**：EPUB 内容预览支持字体大小调节（12px-24px）
- **全屏模式**：沉浸式阅读体验，支持全屏切换
- **自适应布局**：全屏模式下内容区域自动调整到屏幕高度
- **主题一致性**：预览内容跟随选择的主题（浅色/深色/系统）
- **划线批注**：正文选中即可划线（4 色）或写批注，总结重新生成后按内容做模糊重定位（找不到时保留笔记并标注「已失去定位」）
- **笔记高亮**：划线在正文里按颜色标出，与笔记页签同源同色
- **跨书搜索和全部笔记**：从书库显式构建或更新本机索引，随后可离线搜索章节总结、实体和批注。全部笔记可按书、颜色和创建日期筛选。

### ☁️ 云端同步与存储

- **WebDAV 支持**：在设置中分别验证书籍目录与结果目录的创建、覆盖能力
- **多云支持**：支持坚果云、Nextcloud、ownCloud 等 WebDAV 服务
- **覆盖保护**：智能文件存在性检查，支持覆盖确认
- **自动同步**：仅在已验证支持所需条件写入时自动上传，受阻时保留本机待传副本
- **同源代理**：AI 与 WebDAV 请求走 Pages Functions，公网目的地经过 DNS 预检，凭据由服务端注入，代理响应采用独立文档隔离。WebDAV 上传按实际字节限额 50 MiB 并流式转发，AI 响应保持流式。WebDAV 支持的方法和部署边界见 `docs/webdav-proxy.md`，本机 Ollama 由浏览器直连。
- **学习数据同步**：速读包、自测与作答、笔记都同步到 WebDAV 的 `.juhua/books/` 信封，换设备直接续用（见 `docs/artifact-store.md`）


## 🚀 快速开始

### 环境要求

- Node.js 20.19+（Vite 7 要求）
- pnpm（版本由 `package.json` 的 `packageManager` 锁定，仓库只维护 `pnpm-lock.yaml`）

### 安装依赖

```bash
# 克隆项目
git clone https://github.com/SSShooter/ebook-to-mindmap
cd ebook-to-mindmap

# 安装依赖
pnpm install
```

### 部署 / 本地开发

配置与状态使用 Cloudflare D1，`/api/*` 由 Pages Functions 提供：

```bash
# 本地开发（本地 KV 和 D1，不需要真账号）
pnpm build:pages
pnpm dlx wrangler pages dev dist --kv FASTREADER_KV --d1 FASTREADER_DB --binding APP_PASSWORD=123456a
```

首次部署需要创建 KV namespace 和 D1 数据库，并配置 `APP_PASSWORD` 等环境变量。共享状态写入需要 `FASTREADER_DB`，仅绑定 KV 时共享状态只读。详见 [部署文档](docs/deploy.md)。

默认密码 `123456a`，正式环境务必在 Cloudflare Dashboard 修改；改密码会让所有已登录浏览器立即失效。

### 开发检查

```bash
pnpm typecheck   # tsc -b，真实类型检查
pnpm lint
pnpm test        # vitest
uv run pytest -q # CLI 测试
pnpm build       # typecheck + vite build
```

CI（`.github/workflows/ci.yml`）在每次推送执行以上全部检查。

### 💻 命令行工具（CLI）

项目提供了命令行工具，支持批量处理电子书。

**快速开始：**

```bash
# 安装 Python 依赖（uv，依赖见 pyproject.toml）
uv sync

# 查看帮助
uv run python -m src.cli.main --help

# 运行批量处理（需要配置文件，示例见 config.example.yaml）
uv run python -m src.cli.main batch -c config.yaml
```

**配置文件示例：**

```yaml
webdav:
  serverUrl: "https://dav.jianguoyun.com/dav/"
  username: "your-email@example.com"
  password: "${JIANGUOYUN_PASSWORD}"  # 支持环境变量
  syncPath: "/fastReader"

ai:
  provider: "gemini"  # 或 openai, 302.ai
  apiKey: "${GEMINI_API_KEY}"
  model: "gemini-1.5-pro"

processing:
  mode: "summary"        # CLI 仅支持 summary；导图模式请用 Web 端批量处理
  bookType: "non-fiction"  # fiction, non-fiction
  outputLanguage: "zh"

batch:
  sourcePath: "/books"
  skipProcessed: true
  maxFiles: 0  # 0 表示处理全部

output:
  localDir: "output/"
  syncToWebDAV: true
```

**使用真实场景配置：**

可以直接使用 Web UI 导出的配置文件：

```bash
uv run python -m src.cli.main batch -c ebook-to-mindmap-config-v2.yaml --dry-run
```

CLI 会自动：
- 解析嵌套的配置结构
- 支持多 AI 提供商配置
- 从配置获取 Prompt 模板（默认 v3，v2 仍可用）
- 同时读取 1.0.0（`aiConfigManager.providers[]`，一模型一条）与 2.0.0（`ai.providers[].models[]`，服务商化）两种结构

## 📁 项目结构

```
ebook-to-mindmap/
├── 📄 package.json              # 项目依赖和脚本
├── 📄 index.html                 # 入口 HTML 文件
├── 📄 .env                       # 环境变量配置
├── 📄 .gitignore                 # Git 忽略规则
├── 📄 config.example.yaml        # CLI 配置文件示例
├── 📁 src/                       # 源代码目录
│   ├── 📁 components/            # React 组件
│   │   ├── 📁 ui/               # 基础 UI 组件
│   │   ├── 📁 project/          # 项目相关组件
│   │   └── 📄 *.tsx              # 其他功能组件
│   ├── 📁 services/             # 服务层（AI / 书籍 / 学习包 / WebDAV…）
│   ├── 📁 stores/               # 状态管理（zustand）
│   ├── 📁 hooks/                # 自定义 Hooks
│   ├── 📁 i18n/                 # 国际化配置
│   ├── 📁 lib/                  # 工具库
│   └── 📄 *.tsx                 # 页面组件
├── 📁 src/cli/                   # CLI 源代码（Python）
│   ├── 📄 main.py               # CLI 入口
│   ├── 📄 batch_processor.py    # 批量处理核心逻辑
│   ├── 📄 chapter_extractor.py  # EPUB/PDF 章节提取
│   ├── 📄 ai_client.py          # AI 客户端（多提供商支持）
│   ├── 📄 config.py             # 配置解析
│   ├── 📄 webdav_client.py      # WebDAV 客户端
│   ├── 📄 formatter.py          # 结果格式化
│   └── 📄 *.py                  # 其他工具模块
├── 📁 config/                    # 配置文件目录
│   ├── 📄 vite.config.ts        # Vite 构建配置
│   ├── 📄 tailwind.config.js    # Tailwind CSS 配置
│   ├── 📄 eslint.config.js      # ESLint 代码检查配置
│   ├── 📄 tsconfig*.json        # TypeScript 配置
│   └── 📄 components.json       # shadcn/ui 组件配置
├── 📁 docs/                      # 文档目录（部署 / 封面 KV / 学习包 / 离线存档…）
├── 📁 tests/                     # 测试目录（vitest + pytest）
├── 📁 functions/                 # Cloudflare Pages Functions（服务端代理与共享状态）
└── 📁 dist/                      # 构建输出目录
```

### 配置文件说明

- **config/**: 所有配置文件统一管理，提高项目可维护性
- **docs/**: 项目文档集中存放，包括说明文档和技术文档（含 WebDAV 同源代理）

- **src/**: 源代码按功能模块组织，遵循最佳实践

## 📖 使用指南

### 1. 配置 AI 服务商

首次部署后进入初始化向导，可导入配置文件、导入本浏览器旧配置或从空白开始。之后在「配置 → AI 服务商」里维护：

1. 点「添加服务商」，从 models.dev 预设里选一个（自动填好地址），或选「OpenAI 兼容 / Gemini / Ollama」
2. 填入 API Key
3. 点「获取模型」自动拉取该服务商的模型列表，勾选要用的模型
4. 在顶部「当前模型」里选一个作为默认模型；每个模型可单独设温度

模型的价格与上下文长度会自动从 models.dev 补全；查不到的模型价格显示为「未计价」，不会拿别的模型估价。

#### 获取 API Key

**Google Gemini API Key**：

1. 访问 [Google AI Studio](https://aistudio.google.com/)
2. 登录 Google 账号
3. 创建新的 API Key
4. 复制 API Key 到配置中

**OpenAI API Key**：

1. 访问 [OpenAI Platform](https://platform.openai.com/)
2. 登录并进入 API Keys 页面
3. 创建新的 API Key
4. 复制 API Key 到配置中

这里还有一些[免费方案](https://github.com/SSShooter/Video-Summary/blob/master/guide/index.md)可供参考。

### 2. 上传电子书文件

1. 点击「选择 EPUB、PDF、TXT 或 MD 文件」按钮
2. 选择要处理的文件（书库 / WebDAV 里也可以直接点开）
3. 支持的格式：`.epub`、`.pdf`、`.txt`、`.md`（纯文本没有解析器，正文就是文件本身；`.md` 按一二级标题切章，没有标题就整篇一章）

### 3. 配置处理选项

在配置对话框中设置处理参数：

#### 处理模式

- **文字总结模式**：适合需要文字总结的场景
- **章节思维导图模式**：为每个章节生成独立思维导图
- **整书思维导图模式**：生成整本书的统一思维导图

#### 书籍类型

- **小说类**：适用于小说、故事类书籍
- **非小说类**：适用于教材、工具书、技术书籍等

#### 高级选项

- **智能章节检测**：启用后会使用 AI 智能识别章节边界
- **跳过无关章节**：自动跳过前言、目录、致谢等内容
- **子章节深度**：设置提取子章节的层级深度（0-3）

### 4. 提取章节

1. 点击「提取章节」按钮
2. 系统会自动解析文件并提取章节结构
3. 提取完成后会显示章节列表
4. 可以选择需要处理的章节（默认全选）

### 5. 开始处理

选章页底部显示已选章数、预估和开始按钮。批量按文件大小粗估，达到费用上限后停止派发，已发请求仍可能产生费用。清空前保留本轮已结算的费用。重做章节关联、全书综述或图表可以单独选模型，全局设置不变。速读与自测首次使用需选择是否付费生成。分段续跑、提炼深度、专注阅读、论证和质检见[使用说明](docs/wave7.md)与[验收记录](docs/spec-acceptance.md)。

1. 确认选章，展开预估查看可复用章节和分项。可选单书费用上限，价格未知时改用 token。实际用量可能超过预估，详见[历史偏差](docs/run-estimate-calibration.md)。
2. 点击「开始处理」。本轮固定模型和提示词。批量排队期间配置变化会先暂停核对，来源目录改变时请切回原目录或重新选书。
3. 标签页标题显示进度。密钥失效或连续断网时停止新请求，已完成的章节可读。修正后「继续」处理失败和未处理章，「补跑失败章」只重试失败章。
4. 页面中断后，可从同一浏览器首页找回最近的未完成任务。本地文件需重选，核对剩余预估后才会继续。中断时在途的请求可能再次计费，未结算的额度预留按已花费处理。
5. 云端写入不完整时用「重试同步」补传，无需重新生成。恢复需要浏览器支持 Web Locks 和 IndexedDB，关闭页面后任务不会在后台继续。

### 6. 查看结果

根据选择的处理模式，可以查看不同类型的结果：

#### 文字总结模式

- **章节总结**：每个章节的详细总结
- **章节关联**：分析章节之间的逻辑关系
- **全书总结**：整本书的核心内容总结

#### 思维导图模式

- **交互式思维导图**：可缩放、拖拽的思维导图
- **节点详情**：点击节点查看详细内容
- **导出功能**：支持导出为图片或其他格式

## 🛠️ 技术架构

### 核心技术栈

- **前端框架**：React 19 + TypeScript
- **构建工具**：Vite
- **样式方案**：Tailwind CSS + shadcn/ui
- **状态管理**：Zustand（数据来自服务端共享状态，本地只留 UI 偏好）
- **服务端**：Cloudflare Pages Functions + D1 + Workers KV
- **文件解析**：
  - EPUB：@ssshooter/epubjs
  - PDF：pdfjs-dist
- **思维导图**：mind-elixir
- **AI 服务**：OpenAI 兼容 / Gemini REST / Ollama（均经服务端代理注入凭据）

## 🔧 高级功能

### 缓存管理

章节与书级结果（关联、全书总结、图表、整书导图）缓存在浏览器 IndexedDB：

- **版本化键**：文件指纹（大小 + 修改时间 + 前 64KB 哈希）+ 章节内容哈希 + 模型 + prompt 模板 + 输出语言 + 处理类型，任一变化即视为新结果
- **命中跳过**：重新处理只对失败或未缓存的章节调用 AI；需要强制重跑时先清除对应章节或整书缓存
- **容量**：约 50MB，按字节近似 LRU 淘汰；旧版 localStorage 缓存升级后自动清除（不含版本信息，不迁移）
- **云端**：处理结果可同步到 WebDAV；含失败章节的结果标记 `isPartial`，不会被当作完整缓存或在批量中被跳过

### 批量处理

- **章节选择**：支持批量选择/取消选择章节
- **并发处理**：章节并行数可配置（默认 3），结果按章节顺序呈现；遇 429 时同一服务商共享冷却期
- **断点续传**：处理中断后可从上次位置继续

### 导出功能

- **思维导图导出**：支持导出为 PNG、SVG 等格式
- **文字总结导出**：支持导出为 Markdown、TXT 格式
- **笔记导出**：划线与批注可复制或下载为 Markdown
- **离线学习包**：一键导出单文件 HTML（总结、章节关联、全书综述、人物志、图谱与时间线、笔记、自测题与作答），断网可打开、可直接打印，详见 [`docs/study-pack.md`](docs/study-pack.md)
- **数据备份**：支持导出处理结果数据

## 🔧 CLI 高级配置

续跑报告分列本轮调用与复用的历史用量。模板变更时先停下核对，`--checkpoint reuse` 沿用原结果，`--checkpoint restart` 重新生成并可能再次计费。详见 [CLI 说明](src/cli/README.md)。

### 命令行选项

```bash
# 查看完整帮助
python -m src.cli.main --help

# 查看 batch 子命令帮助
python -m src.cli.main batch --help

# 试运行模式（预览处理队列与总体积，不调 AI、不写文件）
python -m src.cli.main batch -c config.yaml --dry-run

# 无人值守（计划任务 / 后台）：跳过「按 Enter 开始」
python -m src.cli.main batch -c config.yaml --yes
```

### 内容审核兜底

国产服务商对政治、历史题材有内容审核（实测 MiniMax 返回 `422 new_sensitive`，整本书会因失败章节过半而不出结果）。
配置兜底链后，只有「被审核拦截」的章节会改用备用模型重跑，其它错误（限流、密钥）不换：

```yaml
config:
  ai:
    providers: [...]          # 备用模型也必须在这里列出（服务商 + 模型）
    active: { providerId: minimax, modelId: MiniMax-M3.1-Flash }
  batch:
    fallbackModels: ["navira/sensenova/deepseek-flash", "opendesign/gpt-6-luna"]
```

- 格式 `providerId/modelId`，也可用环境变量 `FASTREADER_FALLBACK_MODELS`（逗号分隔）
- 章节级与后处理（关联分析 / 全书总结）都走兜底，链上逐个尝试，全部被拦才算失败
- 费用按各模型单价分别计算后相加；产物元数据里记作 `主模型 + 备用模型`
- Web 端暂未接入兜底（被拦章节在浏览器里仍会失败）

### 模型参数自动化

输出上限、输入预算、温度、思考强度全部由模型目录元数据（models.dev / OpenRouter / 网关）驱动，不再写死：

- **输出上限**：`meta.output`，并按「上下文窗口 − 输入」收敛；被服务商拒绝时依次尝试报错里的真实上限、
  退避 0.8 倍（单次请求最多 3 次）
- **输入预算**：超预算的章节按段落 / 句末 / 硬切分段，每段用同一提示词总结再合并（最多 3 层），不截断丢内容
- **温度 / 思考强度**：目录明确标注不支持就不发，未知则照常发、被拒后去掉重试
- **记住已验证的经验**：降级后成功的参数（真实上限 / 参数名 / 不支持温度 / 不支持思考）写入共享状态
  `modelQuirks`，前端启动即导入；CLI 设 `FASTREADER_SERVER_URL` + `FASTREADER_APP_PASSWORD` 后共用。
  降级后仍失败的试探值一律不存档

### 多 AI 提供商配置

CLI 支持多提供商配置，与 Web UI 完全兼容：

```yaml
ai:
  providers:
    - provider: gemini
      apiKey: "${GEMINI_API_KEY}"
      model: gemini-1.5-pro
      temperature: 0.7
    - provider: openai
      apiKey: "${OPENAI_API_KEY}"
      model: gpt-4o
      apiUrl: "https://api.openai.com/v1"
    - provider: 302.ai
      apiKey: "${302_API_KEY}"
      model: glm-4
      apiUrl: "http://35.208.227.162:8317/v1"
  currentModelId: 2  # 1-based 索引，对应第二个提供商
```

### Prompt 模板配置

CLI 支持从配置文件加载自定义 Prompt 模板：

```yaml
promptVersionConfig:
  v2:
    chapterSummary:
      nonFiction: |
        # 角色
        你是...
    connectionAnalysis: |
      任务：分析...
    overallSummary: |
      任务：生成全书总结...
currentPromptVersion: v2
```

如未配置 Prompt，CLI 会使用内置的默认模板（默认 v3；读到旧配置声明的 `v1` 会告警并回退默认版本）。
旧配置里只存在 `v2` 条目的自定义提示词，在 v3 默认下仍然生效。
v3 的章节输出带 `<!--juhua:meta-->` JSON 旁路，CLI 会自动剥离并清理格式，输出文件里只有正文。

### 环境变量支持

配置文件中支持环境变量引用：

```yaml
webdav:
  password: "${JIANGUOYUN_PASSWORD}"  # 自动替换为环境变量值

ai:
  apiKey: "${GEMINI_API_KEY}"
```

### 处理模式

| 模式 | 说明 |
|------|------|
| `summary` | 文字总结模式：章节总结 + 章节关联 + 全书总结 |
| `mindmap` | 章节思维导图模式：为每个章节生成思维导图 |
| `combined-mindmap` | 综合思维导图模式：整书整合为一个思维导图 |

## 📄 许可证

本项目采用 MIT 许可证。详见 [LICENSE](LICENSE) 文件。

## 🙏 致谢

感谢以下开源项目：

- [React](https://reactjs.org/)
- [Vite](https://vitejs.dev/)
- [Tailwind CSS](https://tailwindcss.com/)
- [shadcn/ui](https://ui.shadcn.com/)
- [mind-elixir](https://github.com/ssshooter/mind-elixir-core)
- [PDF.js](https://mozilla.github.io/pdf.js/)
- [epub.js](https://github.com/futurepress/epub.js/)

---

如有问题或建议，欢迎提交 Issue 或联系开发者。
