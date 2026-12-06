## ADDED Requirements

### Requirement: 产物种类 ocr

系统 SHALL 把 `ocr` 登记为产物信封支持的种类之一，路径为 `{syncPath}/.juhua/books/<bookFolder>/ocr.json.gz`，内容是扫描版 PDF 逐页的识别文本，上游指纹是不含修改时间的文件内容指纹。除种类名、内容与指纹构成外，它 MUST 遵守「产物信封」的全部既有规则，包括绝不覆盖云端的各种情形。过时产物清理 MUST NOT 因为总结被重新生成而把它判为过时。

#### Scenario: 换设备不重新识别

- **GIVEN** 设备甲已识别某本扫描版 PDF 并完成同步
- **WHEN** 在设备乙打开同一本书
- **THEN** 直接使用云端的识别结果，不发出识别请求

#### Scenario: 云端版本更高

- **WHEN** 读到的 `ocr` 信封 `schema` 高于本版本认识的值
- **THEN** 本机不写该文件，界面说明云端那份来自更新的版本

#### Scenario: 总结重新生成后保留

- **WHEN** 该书的总结被重新生成后用户运行过时产物清理
- **THEN** `ocr.json.gz` 不被列为「已过时」
