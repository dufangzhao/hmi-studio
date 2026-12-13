# 点表管理与导入约定

## 1. 适用范围

开发模式下，工程师或管理员可以解析表格、校验候选点表、保存配置。解析和校验均只读。应用导入只改变浏览器里的点表草稿。点表管理不调用设备控制接口。现场通信需要另行验证。

运行画面和编辑画面共用顶栏入口。嵌入和只读模式不显示该入口。打开[管理窗口](../../../frontend/src/app/TagManagementDialog.tsx)后，弹窗拦住画布快捷键。会话改变、权限失效或关闭窗口时中止在途请求。当前画面未保存时，校验要读取最新画布和画面属性。应用点表变更不能清空画面草稿、撤销记录或待发送提问。

## 2. 服务入口

| 请求 | 输入与返回 |
|---|---|
| `GET /api/tags` | 返回 `schemaVersion`、`devices`、`tags`、`values` 和响应头 `ETag`。编辑时读取完整点表，不能用分组查询结果保存。 |
| `GET /api/tags/{id}/refs` 或 `GET /api/tags/refs?tagId=…` | 按原始编号查询磁盘画面引用。浏览器对 `.` 和 `..` 使用查询参数。服务端只解码一次。前端合并当前画面草稿中的引用，按画面、控件和绑定字段去重。 |
| `POST /api/tags/import/parse` | `multipart/form-data`，必填一个 `file`。可传从 0 开始的 `sheetIndex` 和 `encoding`。返回 `{sheets, sheetIndex, rows, warnings}`。 |
| `POST /api/tags/validate` | JSON 为 `{catalog, draftScreen?}`。服务端检查候选点表、磁盘画面和传入的画面草稿。HTTP 200 后仍须检查 `valid` 及 `diagnostics`。 |
| `PUT /api/tags` | 请求体为完整的 `{schemaVersion: "1.0", devices, tags}`。使用读取时的 `If-Match`。成功返回写入的 JSON 和新 `ETag`。 |

## 3. 原文、类型与版本

- [工作簿读取器](../../../backend/Hmi.Server/TagSheetParser.cs)使用 ExcelDataReader 读取 XLS 和 XLSX。仅取单元格值，不执行工作簿代码或重算公式。[CSV 读取器](../../../backend/Hmi.Server/TagSheetCsv.cs)按逗号和双引号解析。编码可选 `auto`、`utf-8`、`gb18030`。自动模式优先使用 UTF-8。Excel 使用 `auto`。
- 行格式示例为 `{"rowNumber":2,"cells":["001",null,false,0]}`。工作表行号从 1 开始，CSV 按记录计数。保留空列。编号按原文区分大小写、空格、全角字符和单引号。普通文件的 `001` 和 `'001` 可以同时存在。
- [CSV 导出](../../../frontend/src/tags/import/csv.ts)使用 UTF-8 BOM 和 CRLF。只有 CSV 中原始列和唯一的 `HMI CSV v1 文本保护 · <列名>` 列同时存在，同行内容完全一致且以 `HMI文本:` 开始时，才去掉一次前缀。更改过的原列按实际内容读取。
- [导入合并](../../../frontend/src/tags/import/merge.ts)以当前完整草稿为基础。空白和未映射的字段保留原值。零和 `false` 明确生效。只修改某项地址、报警或历史字段时保留其余子字段。导入不删除未列出的信号，不新建设备。
- 用户可见的 `float`、`double` 对应工程中的 `float32`、`float64`。TwinCAT 的 `INT` 对应 `int16`。核对[类型与地址示例](../../../docs/tag-table-guide.md)。Modbus 地址按设备、区域、偏移区分。只有从 0 开始的偏移接受 `0x8000`、`16#8000`。两者均保存为 `32768`。
- [正式保存](../../../backend/Hmi.Server/ProjectSession.cs)在持有点表文件句柄期间核对磁盘版本，重读已保存的画面，检查新增的绑定错误。写入前生成临时备份。手工保存记录 `tags.save`，仅 AI 提案使用 `X-Hmi-Action: ai.apply`。成功后发布 `project_reloaded`，其中 `scope` 为 `tags`。临时备份在成功或恢复成功后清理。
- [画面会话](../../../frontend/src/app/useProjectSession.ts)使用 PUT 响应中的点表和版本作为下一次保存的依据。后台刷新和实时读数单独处理。较早的读取结果不得改写更新的版本。外部更新不得直接替换正在编辑的点表草稿。

## 4. 校验与失败处理

| 情形 | 处理 |
|---|---|
| 未登录、权限不足或生产模式下修改配置 | 分别返回 401 或 403。切换账号时丢弃旧会话的工作内容。 |
| 引用查询缺少 `tagId`、传入空白或传入多个同名参数 | 查询参数接口返回 HTTP 400 和 `INVALID_TAG_REFS_QUERY`。两个引用接口遵守相同的项目读取权限。 |
| 工作表有错误单元格 | HTTP 400，`INVALID_TAG_CELL` 携带 `message`、`sheets`、`sheetIndex`，不返回可用数据行。由 `HmiApiError.detail` 保留整份错误，允许切换到其他工作表。 |
| 文件或工作表超限 | HTTP 413，`TAG_IMPORT_LIMIT`。文件上限 10 MiB，XLSX 展开上限 64 MiB。工作簿最多 256 张表。单页含表头最多 10,000 行、128 列、500,000 个非空单元格。单格最多 8,192 个字符。拒绝整个超限输入。 |
| 不支持的文件类型或上传格式 | HTTP 415。表单参数、编码、工作表编号或内容错误通常返回 400。 |
| 删除在用信号、破坏控件类型或读写权限 | [候选校验](../../../backend/Hmi.Core/TagCandidateValidation.cs)分别报告 `HMI006`、`HMI007`、`HMI008`。正式保存若不通过，返回 HTTP 400 和 `INVALID_TAGS`。 |
| 磁盘版本不匹配或文件被锁定 | HTTP 409，`REVISION_CONFLICT`。保留本地草稿。重新加载前要求用户明确确认放弃修改。 |
| 写入或审计失败 | 尝试从临时备份恢复原字节。恢复失败时保留备份。不得把失败报告为保存成功。 |

## 5. 典型结果

- 原表 210 项。导入两条新信号和 `T02.Temp1` 的新名称，保存后 212 项。只允许该旧信号的名称改变。再次导入应显示三项无变化。
- 倍福模拟表从同一初始副本新增四个只读信号。离散输入和输入寄存器可以使用同一偏移。保存后 214 项。
- 重复信号编号阻止整批应用。新建设备时若编号与已有设备相同，应提示更换编号并保留原设备。

## 6. 回归检查

运行 [TagSheetParserTests](../../../backend/tests/Hmi.Core.Tests/TagSheetParserTests.cs)、[TagImportApiTests](../../../backend/tests/Hmi.Core.Tests/TagImportApiTests.cs) 和 [TagRefsApiTests](../../../backend/tests/Hmi.Core.Tests/TagRefsApiTests.cs)。验证原始行列、读取限制、错误页切换、权限、草稿绑定、保存重验、编号原文和版本冲突。解析及候选校验不得改变项目文件、实时值或审计记录。

运行 `pnpm --dir frontend exec vitest run src/tags`。浏览器用隔离的模拟工程验证导出回读、导入取消、保存期间再导入、快速切换信号、界面撤权及保存后重新打开。使用临时数据库和独立配置，不修改工程原件。

## 7. 容易误改数据的做法

| 容易出错的做法 | 正确做法 |
|---|---|
| 统一去掉编号前的单引号 | 仅按第 3 节的版本化保护列解码，其余保留原文。 |
| 直接把点号当作网址中的一段，或用去掉首尾空格后的编号查找 | 点号和双点号走查询参数。已有和导入的编号保留原文。手动新建时明确提示用户处理首尾空格。 |
| 只保存筛选出的行，或把实时读数一起写回 | 保存完整的设备和信号配置。实时值只用于显示。 |
| 读取旧信号时切走，切回后仍依赖旧的“读取中”标记 | 只复用已取得的引用，丢弃失效请求的结果。 |
| 把已保存画面和草稿的引用条数直接相加 | 详情和删除提示共用 `mergeTagReferences`。同一位置在两份画面中只算一次。仅在其中一份画面中使用的信号仍受删除保护。 |
| 保存成功的迟到响应替换当前所有修改 | 保存前冻结确认的内容。校验和保存期间禁止导入。成功后只替换本次确认的草稿。 |
