# Change: 原文划线——笔记可以画在原文上，并与总结笔记同存同步

## Why

查阅原文时最自然的动作是把关键原句划下来，但划线只能画在章节总结上：工具条只认总结卡片，锚点也只按总结文本解析。读者在原文里看到的出处、数据、原话无法留痕，只能复制到别处，笔记页签、导出与学习包里也就缺了最该保留的那部分。

## What Changes

- **MODIFIED「划线与批注」**：每条笔记记录所在的面（总结 / 原文），缺省为总结，旧笔记全部按总结处理；原文笔记用 `add-source-locator` 的块级定位符定位，总结笔记的锚点规则不变。
- 原文上的划线入口：EPUB 原文在 Shadow DOM 内选中文字后出现同一个「划线 / 批注」工具条；PDF 原文依赖 `add-pdf-text-layer`，没有文本层的页不提供。
- 原文里把已有的原文笔记画出来，原文内容重建（换章、换主题）后重新画。
- 笔记页签区分来源面，原文笔记跳回原文位置、总结笔记跳回总结。
- 原文未加载 / 不可用时原文笔记照常列出，标明「原文未加载，暂无法定位」，绝不丢失、也不误标「已失去定位」。
- 存档兼容：信封 `schema` 不变；只有含原文笔记的笔记载荷才把 `NotesFile.version` 升到 3，让旧客户端对这本书只读而不是悄悄抹掉新字段。合并规则（`id + updatedAt`、墓碑 30 天）不变。
- 人可读副本、Markdown 导出与离线学习包里标出「原文」划线。

不涉及模型调用，不改章节缓存键，**不触发任何重新付费**。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 工具条只认总结卡片（`id` 以 `chapter-summary-` 开头的元素），用 `window.getSelection()` 读选区 | `src/components/notes/SelectionToolbar.tsx:9`、`:28-41` |
| 新笔记的前后文取自该章总结文本 | `src/components/notes/SelectionToolbar.tsx:72-80` |
| 笔记字段只有章节 id / 序号 / 标题、引文、前后文、批注、颜色、时间与墓碑，没有「所在面」 | `src/notes/notes.ts:19-34` |
| 笔记载荷版本为 2，只接受 1 与 2 | `src/notes/notes.ts:10`、`:95` |
| 清洗时按已知字段**重建**每条笔记，未知字段被丢弃；旧客户端读写一轮就会抹掉新增字段 | `src/notes/notes.ts:105-119`、`:134-141` |
| 载荷版本高于本机认识的值时，按「更新版本」只读不写 | `src/notes/notesStore.ts:61-64`、`:110-116`、`:140` |
| 写回时载荷版本固定写 `NOTES_VERSION`，人可读副本同样 | `src/notes/notesStore.ts:143`、`:152` |
| 信封 `schema` 为 2，速读 / 自测 / 笔记共用；更高即只读 | `src/services/artifacts/envelope.ts:18`、`:129-131` |
| 笔记页签判「已失去定位」只拿总结文本解析 | `src/components/notes/NotesPanel.tsx:43-46` |
| 章节归位按 id → 标题 → 序号回退 | `src/notes/notes.ts:179-188` |
| Markdown 导出与学习包条目都不区分来源 | `src/notes/notes.ts:215-226`、`src/study/exportPack.ts:104-117`、`src/study/pack/buildPack.ts:29-34` |
| EPUB 原文在 open 模式 Shadow DOM 里，内容随换章与主题切换整块重建 | `src/components/EpubReader.tsx:139`、`:320`、`:346` |
| CSS 自定义属性可穿透 Shadow DOM（字号已这样传入）；`.note-mark` 颜色来自语义 token 变量 | `src/components/EpubReader.tsx:160`、`:348-351`、`src/index.css:601-610` |

推断 / 未验证：

- Shadow DOM 内的选区：推断 `window.getSelection()` 会把节点重定向到宿主元素而拿不到真实区间，需要 `Selection.getComposedRanges()` 或 Chromium 的 `shadowRoot.getSelection()`；各浏览器的支持版本未核实，任务 2.1 实测。
- 旧客户端遇到 v3 载荷「只读、不覆盖」是读代码得出的结论，未用旧构建实测；任务 5.3 用当前 `sanitizeNotes` / `readableNotes` 的副本做回归。

## Impact

- Affected specs：`notes`（MODIFIED「划线与批注」，其余 ADDED）
- Affected code：`src/notes/notes.ts`、`src/notes/notesStore.ts`、`src/components/notes/SelectionToolbar.tsx`、`src/components/notes/NotesPanel.tsx`、`src/components/EpubReader.tsx`（只接入，新逻辑放新模块）、`src/study/exportPack.ts`、`src/study/pack/`
- 优先级：P2
- 依赖：`add-source-locator`（定位符、章节映射、原文三态、跳到原文位置）、`add-pdf-text-layer`（PDF 原文划线）、`update-epub-source-navigation`（原文 Shadow DOM 的重建与事件委托）
- 非目标：书签（明确不做，笔记可代替）、跨章划线、原文笔记的「总结 ↔ 原文」自动互链、在没有文本层的 PDF 页上划线、离线学习包里附带原文
