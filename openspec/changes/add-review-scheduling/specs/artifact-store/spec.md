## ADDED Requirements

### Requirement: 产物种类 review

系统 SHALL 把 `review` 登记为产物信封支持的种类之一，路径为 `{syncPath}/.juhua/books/<bookFolder>/review.json.gz`，内容是复习卡片与各卡的复习进度，按卡片条目合并。除种类名、内容与合并单位外，它 MUST 遵守「产物信封」的全部既有规则，包括绝不覆盖云端的各种情形。过时产物清理 MUST NOT 因为它没有上游指纹而把它判为过时。

#### Scenario: 与其它产物同目录

- **WHEN** 用户完成一次复习并同步
- **THEN** 该书的产物目录下出现 `review.json.gz`

#### Scenario: 云端读取失败

- **WHEN** 本轮读取云端 `review.json.gz` 失败
- **THEN** 本机不写该文件，复习记录留在本机待下次补推

#### Scenario: 不被判为过时

- **WHEN** 用户运行过时产物清理，而该书的总结已被重新生成
- **THEN** `review.json.gz` 不被列为「已过时」
