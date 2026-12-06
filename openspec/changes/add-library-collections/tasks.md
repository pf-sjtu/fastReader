## 1. 分区与数据模型

- [x] 1.1 服务端 `functions/_lib/kv.js` 与客户端 `sharedState.ts` 白名单加入 `collections` 分区（非追加型，沿用乐观锁 + 三方合并）
- [x] 1.2 测试：旧版本客户端收到不认识的分区时不报错、不写它；回填 proposal 的未验证项
- [x] 1.3 `src/services/library/collections.ts` 纯函数：读入清洗（限长、限量、未知版本只读）、标签名归一、分数位置插入与重排、删除标签连带清引用、渲染时忽略悬挂 `tagId`
- [x] 1.4 合并夹具 `tests/fixtures/collections/merge-cases.json`：两端各加一本、两端给不同书打同一标签、同一书两端挪动、删标签与加标签并发、删标签与改名并发；用 `mergeThreeWay` 跑通

## 2. Store 与接线

- [x] 2.1 `src/stores/collections/`：`registerSection('collections', …)` + `markDirty`，不使用 zustand `persist`
- [x] 2.2 书的 id 取法与 `contributeOpened` 一致（`catalogId ?? bookIdOf(path)`），抽成共用函数

## 3. 书架

- [x] 3.1 `libraryOrganize.ts` 增加 `tag` 分组（多组出现、「未打标签」组）；`listEntries` 增加标签筛选
- [x] 3.2 工具栏标签 chip（与分类并列）、书卡详情里的标签编辑（标签条在分类条之下；另有标签管理弹窗）
- [x] 3.3 书单视图：新建 / 重命名 / 删除、加入 / 移除、拖动排序（键盘可操作）（键盘走上移 / 下移 / 置顶按钮，鼠标拖放未在真实浏览器实测）
- [x] 3.4 失效引用：仅在云端书目已加载且非空时判定；逐项移除与「清理失效引用」

## 4. 收尾

- [x] 4.1 测试断言：打标签、建书单期间没有对 `library.json` 与 `/api/covers` 的写请求
- [ ] 4.2 `pnpm test`、`pnpm check:functions` 与 `pnpm build` 通过（check:functions 与相关定向测试已通过；全量 test / build 由主代理跑，`pnpm typecheck` 当前被他人的 importDocument / FileUploadCard / batchProcessingEngine 报错挡住）
- [ ] 4.3 书单视图、标签编辑弹窗在 390px 下检查：无横向溢出，弹窗与 `CardHeader` 保留 `grid-cols-1`，样式只用语义 token（需浏览器实测；弹窗已保留 grid-cols-1）
- [x] 4.4 更新项目 `AGENTS.md`（「共享状态」分区列表加 `collections`；「Library Covers」段说明标签与书单的存放位置与 id 规则）、`docs/covers-kv.md` 的「消费」一行（需主代理合并 AGENTS 条目：见 `.tmp/wave4-agents-add-library-collections.md`）
