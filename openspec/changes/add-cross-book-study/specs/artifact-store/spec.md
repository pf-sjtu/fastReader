## ADDED Requirements

### Requirement: 产物种类 compare

系统 SHALL 把 `compare` 登记为产物信封支持的种类之一。它不属于某一本书，路径为 `{syncPath}/.juhua/cross/compare-<id>.json.gz`，上游指纹由各参与书的内容哈希组成。除存放位置与指纹构成外，它 MUST 遵守「产物信封」的全部既有规则，包括绝不覆盖云端的各种情形。

#### Scenario: 存放在跨书目录

- **WHEN** 一次多书对比生成完成并同步
- **THEN** 结果写在 `.juhua/cross/` 下，不写进任何一本书的产物目录

#### Scenario: 云端版本更高

- **WHEN** 读到的 `compare` 信封 `schema` 高于本版本认识的值
- **THEN** 本机不写该文件，界面说明云端那份来自更新的版本

#### Scenario: 单书清理不触及

- **WHEN** 用户对某本书运行过时产物清理
- **THEN** `.juhua/cross/` 下的文件不被列为该书的待删除项
