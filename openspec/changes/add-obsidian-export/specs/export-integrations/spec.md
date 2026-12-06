## ADDED Requirements

### Requirement: Obsidian 导出的文件组织

系统 SHALL 提供「导出到 Obsidian」，产出一个 zip；解压后是以书名命名的单个文件夹，内含书首页 `<书名>.md`、子目录 `章节/` 下每个总结章一个文件、子目录 `实体/` 下每个实体一个文件。章节文件名 MUST 以按原书顺序的零填充序号开头。生成逻辑 MUST 是不依赖 React、store 与 i18n 的纯函数：给定结构化输入返回「路径 → 文本」清单，打包与下载由接线层完成。

#### Scenario: 标准书的文件清单

- **GIVEN** 夹具 `tests/fixtures/obsidian-export/basic.input.json`：书名「人类简史」、3 个已处理章、旁路共 4 个实体、2 条笔记
- **WHEN** 调用纯函数生成清单
- **THEN** 结果与 `tests/fixtures/obsidian-export/basic.expected.json` 的路径列表逐项相同：`人类简史/人类简史.md`、`人类简史/章节/01 …md` 至 `03 …md`、`人类简史/实体/` 下 4 个文件
- **AND** 每个文件内容与快照逐字相同

#### Scenario: 未处理或失败的章

- **GIVEN** 结果里有一章 `processed: false`
- **WHEN** 生成清单
- **THEN** 该章不生成章节文件，书首页目录里也不列出它

#### Scenario: 导出不调用模型

- **WHEN** 用户导出一本已处理的书
- **THEN** 过程中没有任何 `/api/ai` 请求，用量统计不变

### Requirement: Obsidian frontmatter 字段

每个导出文件 SHALL 以 YAML frontmatter 开头，字段名固定如下；值为空的字段 MUST 省略而不是写空值。书首页：`title`、`author`、`source`（原文件名）、`model`、`processed_at`（ISO 8601 带时区偏移）、`chapters`（已导出章数）、`exported_at`、`tags`（含 `juhua/book`）。章节页：`title`、`book`（指向书首页的 wikilink 字符串）、`chapter_index`（从 1 起）、`one_line`（旁路一句话）、`tags`（含 `juhua/chapter`）。实体页：`title`、`aliases`（旁路别名）、`type`、`book`、`tags`（含 `juhua/entity`）。字符串值 MUST 转义为合法 YAML，标题里的冒号、引号、`#` 不得破坏解析。

#### Scenario: 书首页字段齐全

- **GIVEN** 输入带模型 `deepseek-chat` 与处理时间 `2026-12-04T00:52:00+08:00`
- **WHEN** 生成书首页
- **THEN** frontmatter 含 `model: "deepseek-chat"` 与 `processed_at: "2026-12-04T00:52:00+08:00"`

#### Scenario: 缺少处理信息

- **GIVEN** 结果从历史记录打开，拿不到模型与处理时间
- **WHEN** 生成书首页
- **THEN** frontmatter 中不出现 `model` 与 `processed_at` 两个键

#### Scenario: 标题含特殊字符

- **GIVEN** 章节标题为 `第一章: "开端" #1`
- **WHEN** 用 YAML 解析器读取生成的章节页 frontmatter
- **THEN** 解析成功且 `title` 的值与原标题逐字相同

### Requirement: Obsidian 双向链接

章节页 SHALL 在正文后追加「出场实体」列表，每项是指向实体页的 wikilink；实体页 SHALL 列出出现过该实体的章节 wikilink；书首页 SHALL 按顺序列出全部章节 wikilink。系统 MUST NOT 改写总结正文来插入链接。实体 MUST 按规范名（去首尾空白、大小写不敏感）合并旁路实体与图表实体。

#### Scenario: 实体在两章出现

- **GIVEN** 实体「智人」在第 1、3 章的旁路中出现
- **WHEN** 生成清单
- **THEN** `实体/智人.md` 的「出现章节」依次链接第 1、3 章文件
- **AND** 第 1、3 章文件的「出场实体」里都有 `[[智人]]`

#### Scenario: 只在图表里的实体

- **GIVEN** 图表实体「农业革命」没有出现在任何章的旁路里
- **WHEN** 生成清单
- **THEN** 生成 `实体/农业革命.md`，含图表描述，没有「出现章节」小节

#### Scenario: 正文不被改写

- **WHEN** 比较章节页的总结正文部分与原 `summary`（富内容块处理之外）
- **THEN** 两者逐字相同

### Requirement: Obsidian 中的划线与批注

可见笔记（排除墓碑）SHALL 按与离线学习包相同的规则归位到当前章节，以 `> [!quote]` callout 写在所在章节页的「笔记」小节，引文作 callout 正文，批注紧随其后；颜色写成 callout 标题里的文字标签。归不了位的笔记 MUST 写进书首页的「未归位的笔记」小节，MUST NOT 丢弃。

#### Scenario: 笔记归位

- **GIVEN** 一条笔记记录的章节标题已因重新生成而变化，但章节 id 仍能对上
- **WHEN** 生成清单
- **THEN** 该笔记出现在当前对应章的章节页里

#### Scenario: 已删除的笔记

- **GIVEN** 一条笔记 `deleted: true`
- **WHEN** 生成清单
- **THEN** 任何文件里都不出现该笔记的引文

#### Scenario: 无法归位

- **GIVEN** 一条笔记的章节 id、标题、序号都对不上当前章节
- **WHEN** 生成清单
- **THEN** 它出现在书首页的「未归位的笔记」小节

### Requirement: Obsidian 导出的富内容块

导出时富内容块 SHALL 与离线学习包同口径处理：完整的 mermaid 围栏原样保留；genui 块 MUST 静态化为 Markdown（列表、表格或引用），解析失败的 genui 与 html 块 MUST 替换为一行「交互内容，仅在线可用」；未闭合（截断）的块 MUST 以代码围栏保留原文，不静默丢弃。

#### Scenario: 三种块混排

- **GIVEN** 夹具 `tests/fixtures/obsidian-export/rich.input.json` 的某章含 mermaid、genui `steps`、html 各一块
- **WHEN** 生成该章节页
- **THEN** mermaid 围栏与原文逐字相同
- **AND** genui 变成有序列表，html 块变成说明文字，与快照一致

#### Scenario: 截断的块

- **GIVEN** 某章最后一个 ```genui 围栏没有闭合
- **WHEN** 生成章节页
- **THEN** 该块原文出现在一个代码围栏里，后续正文不丢失

### Requirement: Obsidian 文件名净化与去重

文件名 SHALL 经过统一净化：`\ / : * ? " < > | # ^ [ ]` 与控制字符替换为 `-`，折叠连续空白与 `-`，去掉首尾空白与 `.`，按码点截断到 80，清洗后为空时用 `untitled`。同一目录内大小写不敏感重名时 MUST 依次追加 ` (2)`、` (3)`。wikilink MUST 指向净化后的文件名，显示文字不同时使用 `[[目标|显示]]` 形式。

#### Scenario: 净化夹具

- **WHEN** 对 `tests/fixtures/obsidian-export/filenames.json` 中的每个输入执行净化
- **THEN** 输出与期望逐条相同，覆盖：含 `/` 与 `:` 的标题、`[注]`、emoji 截断边界、全为非法字符、前导 `.`

#### Scenario: 净化后重名

- **GIVEN** 两个不同实体，规范名分别为 `A/B` 与 `A:B`，净化后都是 `A-B`
- **WHEN** 生成清单
- **THEN** 文件为 `实体/A-B.md` 与 `实体/A-B (2).md`
- **AND** 各自的 wikilink 指向正确文件，显示文字保留原名

### Requirement: Obsidian 导出下载

点击导出 SHALL 下载单个 zip，文件名为「净化后的书名-obsidian.zip」。打包库 MUST 在点击时动态加载，不进入首屏代码。zip 内中文路径 MUST 以 UTF-8 编码。

#### Scenario: 首屏不含打包库

- **WHEN** 执行 `pnpm build` 并检查入口 chunk
- **THEN** 入口 chunk 不包含 jszip 的代码，jszip 只出现在独立的异步 chunk 中

#### Scenario: 中文路径

- **WHEN** 用 jszip 读回导出的 zip
- **THEN** 全部条目路径与清单中的中文路径逐字相同
