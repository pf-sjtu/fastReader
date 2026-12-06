# markdown-rendering Specification

## Purpose
约束 AI 结果 Markdown 的渲染规则：中日韩文本与全角标点相邻时，加粗、斜体、行内代码等强调语法必须被正确识别并显示，不得退化为字面星号或反引号。

## Requirements

### Requirement: Markdown 标点符号预处理
The system SHALL 在渲染 Markdown 内容前，检测 Markdown 强调标记（`**`, `__`, `*`, `_`）内部是否包含标点符号，并在对应侧的作用域外添加空格：

- 标记**内部开头**有标点 → 在作用域**前**加空格
- 标记**内部末尾**有标点 → 在作用域**后**加空格

此函数作为渲染前的中间层，不影响原始 Markdown 内容本身。

#### Scenario: 内部末尾有标点（后加）
- **GIVEN** Markdown 内容为 `**文本。**`
- **WHEN** 调用 `normalizeMarkdownTypography` 预处理
- **THEN** 返回 `**文本。** `
- **AND** ReactMarkdown 能正确渲染加粗效果

#### Scenario: 内部开头和末尾都有标点（前后加）
- **GIVEN** Markdown 内容为 `**"引用"**`
- **WHEN** 调用 `normalizeMarkdownTypography` 预处理
- **THEN** 返回 ` **"引用"** `
- **AND** ReactMarkdown 能正确渲染加粗效果

#### Scenario: 内部开头有标点（前加）
- **GIVEN** Markdown 内容为 `**"一万种可能性之一"所说**`
- **WHEN** 调用 `normalizeMarkdownTypography` 预处理
- **THEN** 返回 ` **"一万种可能性之一"所说**`
- **AND** ReactMarkdown 能正确渲染加粗效果

#### Scenario: 内部无标点（不加）
- **GIVEN** Markdown 内容为 `**正常文本**`
- **WHEN** 调用 `normalizeMarkdownTypography` 预处理
- **THEN** 返回 `**正常文本**`（保持不变）

#### Scenario: 斜体标记处理
- **GIVEN** Markdown 内容为 `*这是"引用"*`
- **WHEN** 调用 `normalizeMarkdownTypography` 预处理
- **THEN** 返回 `*这是"引用"* `（内部末尾有引号，后加空格）

#### Scenario: 不影响原始内容
- **GIVEN** 用户从 WebDAV 加载的原始 Markdown 内容
- **WHEN** 在渲染流程中调用 `normalizeMarkdownTypography`
- **THEN** 仅影响渲染时的临时输出
- **AND** 原始文件内容保持不变

### Requirement: 可注入的正文实体标注
章节正文渲染 MUST 支持通过稳定引用的 remark 插件注入实体标注；标注 MUST 不改变 Markdown 语义，且 MUST 跳过 code 与链接节点；inlineCode 只在整段恰为一个实体名时才标注，其余行内代码保持原样。

#### Scenario: 代码块内不标注
- **WHEN** 总结文本的代码块中含有实体名
- **THEN** 代码块内容保持原样

#### Scenario: 插件引用稳定
- **WHEN** 其他章节流式更新
- **THEN** 已渲染章节的 remark 插件数组引用不变，不触发重新处理

### Requirement: 章节卡精简操作
章节卡的标题是最重要的信息：标题行 MUST 依次为「序号 + 衬线标题 + 工具区 + 折叠箭头」，标题完整显示不截断；点击标题或箭头折叠 / 展开，二者均带 `aria-expanded`，标题按钮的读屏名称为标题。工具区（复制、阅读原文、更多菜单）MUST 为带 `aria-label` 的纯图标按钮，折叠态也可见，点击工具区 MUST NOT 触发折叠；「查看内容」「清除缓存」等次要操作 MUST 收进更多菜单。卡片 MUST 无阴影，折叠态悬停才有底色。单张卡（全书关联、全书总结）MUST 不显示序号。

#### Scenario: 折叠态
- **WHEN** 章节卡折叠
- **THEN** 标题带序号完整显示，标题行右侧有复制、阅读原文、更多操作三枚图标按钮

#### Scenario: 更多菜单
- **WHEN** 用户打开章节卡的更多菜单
- **THEN** 菜单里有「原文内容」（打开完整原文弹窗）与「清除缓存」
