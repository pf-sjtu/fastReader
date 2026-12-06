// 离线包各内容区块的样式，颜色使用文档根节点定义的纸墨变量。
export const PACK_SECTION_STYLE = `.toc { margin: 0 0 32px; }
.toc > h2 { margin: 0 0 10px; font-size: 19px; }
.toc-list { margin: 0; padding-left: 22px; }
.toc a { color: inherit; text-decoration-color: var(--pack-border); }
.chapter { margin: 0 0 22px; }
.note-group { margin: 0 0 20px; }
.note {
  background: var(--pack-card);
  border: 1px solid var(--pack-border);
  border-left-width: 4px;
  border-radius: 8px;
  padding: 10px 14px;
  margin: 0 0 8px;
}
.note blockquote { margin: 0; color: var(--pack-fg); }
.quote-line { display: block; }
.quote-line + .quote-line { margin-top: 2px; }
.note .comment { margin: 6px 0 0; color: var(--pack-muted-fg); }
.note .note-source { margin: 0 0 4px; font-size: 0.8em; color: var(--pack-muted-fg); }
.quiz-item {
  background: var(--pack-card);
  border: 1px solid var(--pack-border);
  border-radius: 8px;
  padding: 12px 14px;
  margin: 0 0 12px;
}
.quiz-item h4 { margin: 0 0 8px; display: flex; gap: 8px; align-items: baseline; }
.q-no { flex: none; color: var(--pack-muted-fg); font-size: 13px; font-weight: 400; }
.opts { list-style: none; margin: 0; padding: 0; }
.opt { display: flex; gap: 8px; align-items: baseline; padding: 4px 8px; border-radius: 6px; border: 1px solid transparent; }
.opt-key { flex: none; color: var(--pack-muted-fg); font-variant-numeric: tabular-nums; }
.opt-text { flex: 1 1 auto; }
.opt.is-answer { border-color: var(--pack-border); background: var(--pack-muted); }
.opt.is-chosen { outline: 1px dashed var(--pack-muted-fg); }
.mark { flex: none; font-size: 12px; color: var(--pack-muted-fg); }
.mark-answer { font-weight: 600; }
.explain { margin: 8px 0 0; color: var(--pack-muted-fg); font-size: 14px; }
.explain-label { margin-right: 6px; font-weight: 600; }
.people { list-style: none; margin: 0; padding: 0; }
.person { display: flex; gap: 10px; align-items: flex-start; padding: 6px 0; }
.dot { flex: none; width: 10px; height: 10px; margin-top: 8px; border-radius: 999px; }
.person-body { display: flex; flex-direction: column; }
.person-name { font-weight: 600; }
.person-desc { color: var(--pack-muted-fg); font-size: 14px; }
.figure { margin: 0 0 16px; }
.figure img { display: block; max-width: 100%; height: auto; border: 1px solid var(--pack-border); border-radius: 8px; }
.figure figcaption { margin-top: 4px; color: var(--pack-muted-fg); font-size: 13px; }`
