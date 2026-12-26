# Change: 选区提问——选中一段文字后直接问 AI 或要求解释

## Why

读到一段看不懂的总结或原文时，现在只能手动复制这段文字，切到问书页签，再自己说明它在哪一章。选区工具条已经存在，但只有「划线」和「批注」两个动作。

## What Changes

- 选区工具条增加「问 AI」「解释」两个动作。
  - 两者都只把选区连同所在章带进问书面板、预填输入框，**不自动发送**——提问照旧由用户按发送触发，发送前能看到用量预估。
  - 「解释」额外预填一句固定问题。
- 问书的这一轮在提问气泡里显示被引用的选区，材料里强制包含选区所在章：
  - 选自总结：该章总结；
  - 选自原文：选区所在块 ± 1 块，以及映射到的总结章。
- 选区截断：超过 1000 字时按句末截断，并注明原长度。
- 原文页签：
  - EPUB 原文在 Shadow DOM 内，同样出工具条，但只有「问 AI / 解释」——原文划线归 `add-source-highlights`。
  - PDF 原文目前是 canvas、无法选字，退化为不出工具条，待 `add-pdf-text-layer` 落地后自动可用。

## 前提假设与核实证据

| 事实 | 证据 |
|---|---|
| 工具条只认总结卡片里的选区（`chapter-summary-` 前缀） | `src/components/notes/SelectionToolbar.tsx:9`、`:28-41` |
| 工具条只监听正文滚动容器上的鼠标、键盘、触摸事件 | `src/components/notes/SelectionToolbar.tsx:50-58` |
| 工具条现有两个按钮：划线、批注；宽度按 168px 布局 | `src/components/notes/SelectionToolbar.tsx:10`、`:101-108` |
| 问书入口只接收「书 + 问题文本」，没有附带上下文的参数 | `src/study/studyStore.ts:112`、`:452-460` |
| EPUB 原文挂在 `mode: 'open'` 的 Shadow DOM 里，入 DOM 前已净化 | `src/components/EpubReader.tsx:139`、`:328` |
| PDF 原文以 canvas 呈现，没有文本层 | `src/components/PdfReader.tsx:163-168` |
| 问书的上下文、预算与「仅依据总结」由 `update-ask-book-grounding` 定义 | `openspec/changes/update-ask-book-grounding/specs/study-tools/spec.md` |

推断 / 未验证：

- **跨 Shadow DOM 读选区，各浏览器行为不一致，未实测：**
  - Chromium 的 `document.getSelection()` 对影子树内的选区会把节点重定向到宿主，需要用非标准的 `shadowRoot.getSelection()`；
  - Firefox 直接返回影子树内的节点；
  - 较新的浏览器支持 `Selection.getComposedRanges()`。
- 鼠标事件是 composed 的，会冒泡到宿主，所以在宿主上监听 `mouseup` 可行。这一点同样未实测。

任务 1.1 在 Chrome、Firefox、Safari 上各验证一次，确定取选区的写法。

## Impact

- Affected specs：`study-tools`（ADDED「选区提问」）
- Affected code：`src/components/notes/SelectionToolbar.tsx`、`src/components/EpubReader.tsx`（原文页签的选区监听）、`src/study/studyStore.ts`（`ask` 增加可选的选区上下文）、`src/components/study/AskPanel.tsx`
- 优先级：P1
- 依赖：
  - `update-ask-book-grounding`：问书材料与预算；
  - `add-source-locator`：章节映射、原文三态；
  - `add-pdf-text-layer`：PDF 选字，非阻塞。
- 非目标：
  - 词典、翻译服务接入；
  - 选中即自动发送；
  - 原文划线（见 `add-source-highlights`）；
  - 把选区提问的对话落盘；
  - 离线学习包里的选区提问

Chrome 与 Edge 159 实测根选区和 getComposedRanges 均可读，document.getSelection 可能误报折叠。总结和原文共用 readReaderSelection，Firefox 与 Safari 待实测。
