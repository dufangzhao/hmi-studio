# 点表现状及复用依据

核对基线 main / 10acb35。按 2026-12-13 的优先顺序，先做可独立验收的工程点表，再进行通信开发。

## 可复用能力

- `projects/dec-12mw-demo/project.json` 使用 simulator。点表共 210 项，187 个布尔值、23 个浮点数。23 个点启用历史记录、20 个点启用报警，全部绑定 sim-1。3 个设备配置包括模拟器、S7 和 Modbus TCP。197 项同时预留 S7 与 Modbus 地址。改一种地址必须保留另一种。
- `schemas/tags.schema.json:87` 规定 id、name、dataType、access、deviceId 必填。前端 `frontend/src/contracts/tags.ts` 已定义设备、地址、报警、历史及初始值。可选字段缺失、空字符串、零、false 与 null 的含义不同。
- `backend/Hmi.Server/Program.cs:111` 返回设备、信号、实时值和版本。`frontend/src/services/apiClient.ts:119` 已支持带版本的点表读取和引用反查。保存必须用完整清单，不能用筛选结果或将实时值混入。
- `backend/Hmi.Server/ProjectSession.cs:203` 已核对磁盘版本、校验候选点表和删除引用、备份、写审计并通知重载。`backend/Hmi.Core/Diagnostics.cs` 的 ValidateTags 和 ValidateScreen 可复用。检查更换类型或访问模式后原画面能否继续绑定。
- `frontend/src/app/App.tsx` 已有 AI 提案保存和未保存画面保护。普通用户手动保存使用 tags.save。开发态的工程师、管理员才能写。运行态设备写入由独立接口处理，点表编辑不走此接口。

## 表格读取

旧 MyFile 目录中有 4 份 .xls，文件头符合旧式复合文档。只据此确定兼容需求，不能断言它们就是现场点表。以合成测试文件验证导入，不在原目录操作。

实际实现使用 [ExcelDataReader 3.9.0](https://www.nuget.org/packages/ExcelDataReader/3.9.0) 读取 XLS 和 XLSX。服务分别调用 `CreateBinaryReader` 和 `CreateOpenXmlReader`，通过 `Read` 逐行读取，通过 `NextResult` 切换工作表。发布目录带 MIT 许可证。CSV 使用项目自己的逐字段解析器，按逗号和引号规则保留原始文字及空列，在 UTF-8 与 GB18030 之间显式选择或自动识别。若工作簿已经把编号转成数字，预览会提示核对前导零。服务不会猜测丢失的数字。详见[点表管理与导入约定](../../../../../spec/shared/tag-catalog.md)。

## 通信边界

`backend/Hmi.Server/ProjectSession.cs:37` 实例化模拟器，`backend/Hmi.Runtime/CommandGateway.cs:89` 对非模拟数据源返回 DRIVER_UNAVAILABLE。地址可配置不代表能通信。验收不访问任何实际 PLC。
