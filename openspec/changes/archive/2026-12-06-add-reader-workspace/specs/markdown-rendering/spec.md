# markdown-rendering Delta

## ADDED Requirements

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
