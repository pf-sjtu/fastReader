## MODIFIED Requirements

### Requirement: 产物信封
花钱生成的产物（速读、自测）与用户亲手写的数据（笔记、答题）MUST 以统一信封持久化到 `{syncPath}/.juhua/books/<bookFolder>/<kind>.json.gz`（`kind` 至少包括 `study` | `quiz` | `notes`；新种类由各自的需求登记，读取方 MUST 跳过不认识的种类而不是报错或删除），gzip 压缩的 JSON，字段为 `schema`、`kind`、`bookKey`、`title`、`author`、`inputsFp`、`chapterCount`、`model`、`promptVersion`、`createdAt`、`updatedAt`、`data`。`inputsFp` 的含义按种类定义：`study` 与 `quiz` 是上游总结指纹，其它种类在登记时写明；过时判断 MUST 只对以上游总结指纹为 `inputsFp` 的种类进行。读取方 MUST 容忍更高的 `schema`：只读不写、绝不覆盖；解析失败或字段不合法的信封 MUST 当它不存在（不覆盖、不报错、不删除）。

#### Scenario: 速读、自测与笔记各自落盘
- **WHEN** 用户生成速读包、生成自测并答题、或写笔记
- **THEN** 对应信封写到同一本书目录下的 `study.json.gz` / `quiz.json.gz` / `notes.json.gz`

#### Scenario: 云端信封来自更新的版本
- **WHEN** 读到的信封 `schema` 高于本版本认识的值
- **THEN** 该信封保持只读，本机不覆盖它，界面上说明"云端那份来自更新的版本"

#### Scenario: 信封损坏
- **WHEN** 信封不是合法 JSON 或缺少必要字段
- **THEN** 视为不存在，本机数据照常使用，且不删除该文件

#### Scenario: 这一次没读成
- **WHEN** 读取云端信封失败（网络错误、服务端 5xx 等无法判定文件是否存在）
- **THEN** 当作"云端暂不可用"：本机照常用，但不得把本机内容写上去覆盖云端，界面说明"这次只保存在本机"

#### Scenario: 不认识的种类
- **WHEN** 旧版本客户端在产物目录里遇到它不认识的种类文件
- **THEN** 忽略该文件，不读取、不写入、不删除

## ADDED Requirements

### Requirement: 产物种类 revisions

系统 SHALL 把 `revisions` 登记为产物信封支持的种类之一，路径为 `{syncPath}/.juhua/books/<bookFolder>/revisions.json.gz`，内容是各章「上一版」的正文、旁路与来源。除种类名与内容外，它 MUST 遵守「产物信封」的全部既有规则，包括绝不覆盖云端的各种情形。过时产物清理 MUST NOT 把它当作不认识的文件删除。

#### Scenario: 与其它产物同目录

- **WHEN** 某本书的一章被重新生成并完成同步
- **THEN** 该书的产物目录下出现 `revisions.json.gz`，与 `study.json.gz`、`notes.json.gz` 并列

#### Scenario: 云端版本更高

- **WHEN** 读到的 `revisions` 信封 `schema` 高于本版本认识的值
- **THEN** 本机不写该文件，界面说明云端那份来自更新的版本

#### Scenario: 清理时保留

- **WHEN** 用户运行过时产物清理，而该书仍在书库里
- **THEN** `revisions.json.gz` 不被列为待删除项
