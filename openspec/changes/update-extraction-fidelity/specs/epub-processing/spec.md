## ADDED Requirements

### Requirement: 数据表格转为 Markdown 表格

EPUB 正文转文本时，系统 SHALL 把至少 2 行且至少 2 列的 `table` 输出为 GFM 表格：表头取 `thead` 或全部由 `th` 组成的首行，没有时以首行充当表头；单元格内的换行折叠为空格，`|` 转义为 `\|`。合并单元格 MUST 按以下规则展开成矩形网格：`colspan=n` 时内容放在第一格、其后补 n−1 个空格；`rowspan=n` 时内容放在首行、其下 n−1 行同列为空格；行长不足的补空格。只有 1 行或 1 列的表格视为排版用表格，MUST 按原有块级规则逐格输出。嵌套在单元格里的表格 MUST 退化为单行文本：单元格之间用 ` / `、行之间用 `；` 连接。

#### Scenario: 普通数据表

- **GIVEN** 夹具 `tests/fixtures/epub-fidelity/cases.json` 的 `table-basic`：3 行 3 列，首行为 `th`
- **WHEN** 系统提取该章
- **THEN** 输出为表头 + 分隔行 + 2 行数据的 GFM 表格，3 列对齐

#### Scenario: 合并单元格

- **GIVEN** 夹具 `table-span`：表头一格 `colspan=2`，第二列有一格 `rowspan=2`
- **WHEN** 系统提取该章
- **THEN** 每行列数相同，被合并覆盖的位置为空格，内容只出现一次

#### Scenario: 排版用表格

- **GIVEN** 夹具 `table-layout`：单列表格，每格是一段正文
- **WHEN** 系统提取该章
- **THEN** 输出为普通段落，不含 `|`

#### Scenario: 嵌套表格

- **GIVEN** 夹具 `table-nested`：外表某格里有一个 2×2 内表
- **WHEN** 系统提取该章
- **THEN** 外表仍是 GFM 表格，该格内容为 `a / b；c / d`

### Requirement: 图片保留替代文本与图题

系统 SHALL 为图片在原位输出文字占位 `[图：说明]`：在 `figure` 内且有 `figcaption` 时说明取图题，图题本身不再单独输出；否则取 `img` 的 `alt`。`alt` 为空、只有空白、或形如文件名（以常见图片扩展名结尾或匹配 `image\d+` / `img\d+`）时 MUST NOT 输出占位。

#### Scenario: 带图题的图

- **GIVEN** 夹具 `figure-caption`：`figure` 内含 `img alt="示意图"` 与 `figcaption`「图 3 供需曲线」
- **WHEN** 系统提取该章
- **THEN** 原位输出一行 `[图：图 3 供需曲线]`，「图 3 供需曲线」在正文中只出现一次

#### Scenario: 只有替代文本

- **GIVEN** 夹具 `img-alt`：段落间一张 `img alt="1900—2000 年人口变化"`
- **WHEN** 系统提取该章
- **THEN** 两段之间输出 `[图：1900—2000 年人口变化]`

#### Scenario: 装饰图与文件名

- **GIVEN** 夹具 `img-noise`：`alt=""` 的分隔花饰与 `alt="image00012.jpg"` 的图
- **WHEN** 系统提取该章
- **THEN** 两者都不产生任何输出

### Requirement: 数学公式保留文本表示

系统 SHALL 把 MathML `math` 元素输出为一段公式文本，来源优先级为：`annotation encoding="application/x-tex"` 的内容；`math` 的 `alttext` 属性；元素的逐字文本。`display="block"` 的公式 MUST 以 `$$…$$` 独占一行，其余以 `$…$` 行内输出。

#### Scenario: 带 TeX 注解

- **GIVEN** 夹具 `math-tex`：`math` 内含 `semantics` 与 TeX 注解 `E=mc^2`
- **WHEN** 系统提取该章
- **THEN** 原位输出 `$E=mc^2$`，不重复输出 MathML 的逐字符号

#### Scenario: 只有 alttext 的块级公式

- **GIVEN** 夹具 `math-alttext`：`<math display="block" alttext="a^2+b^2=c^2">`
- **WHEN** 系统提取该章
- **THEN** 独占一行输出 `$$a^2+b^2=c^2$$`

### Requirement: 保真规则只影响送给模型的文本

本需求涉及的转换 SHALL 只作用于章节纯文本（送给模型的输入）。阅读面板由 `planSpineParts` 给出同一区间后经 `fragmentToHtml` 输出的 HTML MUST 与本变更前逐字节相同。图片、公式占位的文字 MUST NOT 计入近空页（20 字）与成章（100 字）的长度判断。

#### Scenario: 阅读面板 HTML 不变

- **GIVEN** 夹具 `table-basic`、`figure-caption`、`math-tex` 组成的一本书
- **WHEN** 分别用本变更前后的代码调用 `getChapterHTML`
- **THEN** 两次输出完全相同

#### Scenario: 插图页不因占位文字变成正文

- **GIVEN** 夹具 `illustration-page`：一个 spine 页只有一张 `alt` 为 30 字说明的图
- **WHEN** 系统按 `epub-toc` 聚合该章区间
- **THEN** 该页的文本部分仍按近空页跳过，章节正文与本变更前相同

### Requirement: EPUB 提取版本与不重新付费

系统 SHALL 在处理元数据中记录 EPUB 正文转换规则的版本（变更前为 1，本变更为 2）。已有处理结果（含部分结果）且记录版本低于 2 或没有记录的书，续跑与批量重跑 MUST 沿用版本 1，使已完成章节的缓存键不变；只有用户在确认框中明确选择「按新规则重新提取」才使用版本 2，确认框 MUST 写明「重新处理会重新计费」并给出预估。打开已处理的书 MUST NOT 触发任何处理。

#### Scenario: 打开已处理的 EPUB

- **WHEN** 本变更上线后从书库打开一本已精读、含表格的 EPUB
- **THEN** 总结直接显示，没有任何章节被送去模型

#### Scenario: 批量续跑

- **GIVEN** 一本 EPUB 的云端缓存 `isPartial: true`，元数据没有提取版本
- **WHEN** 批量处理再次选中这本书
- **THEN** 系统用版本 1 转文本，已完成章节全部命中本机缓存

#### Scenario: 不含表格、图片、公式的书

- **GIVEN** 一本只有段落文字的 EPUB
- **WHEN** 分别以版本 1 与版本 2 提取
- **THEN** 两者章节正文完全相同，缓存键不变
