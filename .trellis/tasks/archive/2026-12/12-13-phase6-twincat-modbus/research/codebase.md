# 第五阶段代码依据和第六阶段风险

基线 `928a896`。本文的行号按该版本记录。计划中的接口详见 design.md。

## 文件交换

- `backend/Hmi.Server/TagEndpoints.cs:52` 和 `frontend/src/tags/import/TagImportWizard.tsx:58` 目前只接受 xls、xlsx、csv。后端已有表单限制和取消机制。Excel 读取器使用流式接口，新增 XML 文件不应走 Excel 或 CSV 解析器。
- `frontend/src/tags/import/merge.ts:122` 的 buildTagImportPreview 按完整编号从当前草稿合并。`frontend/src/tags/import/csv.ts:53` 的保护文本还原只针对 HMI CSV。原生变量名也不能擅自改大小写、删除前缀或按末段匹配。跨表导入时，重名变量以完整编号区分。
- `frontend/src/services/apiClient.ts:286` 处理文件上传。`frontend/src/app/TagManagementDialog.tsx` 统一管理请求取消与账号变更，`frontend/src/services/apiClient.ts:317` 仅保存完整设备和信号配置。`backend/Hmi.Server/ProjectSession.cs:203` 在正式写入前重新检查引用、磁盘版本和审计。进出文件不调用 PUT，只有点表保存确认才调用。
- 实际参考文件为 `research/native/` 的两个 TwinCAT 导出物和一个经离线导入验证的最小 XML。没有拿到现场 TF6250 配置。第五阶段已有 `docs/examples/倍福-Modbus-模拟点表.csv` 可用于第二次按完整编号匹配地址。

## 设备读取

- `schemas/project.schema.json:14` 已有 simulator 和 live 两个数据来源。`schemas/tags.schema.json:20` 有 modbus-tcp，设备记录含 host、port、unitId 和 pollIntervalMs。`backend/Hmi.Core/Models.cs:95–107` 与 `frontend/src/contracts/tags.ts` 的协议地址已有 area、offset、byteOrder、scale、bias、writeFunc。当前只有信号数据类型，没有单独标明寄存器里存的是整数还是浮点数。
- `backend/Hmi.Core/Models.cs:36` 要求整数符合范围，浮点值有限。不能将 624 乘以 0.1 后再塞进 int16，也不能根据有小数的显示值猜应读取两个寄存器。旧项目可能保留未确认的地址。添加可选原始类型，解码后换算，最后进行工程量类型校验。
- `backend/Hmi.Server/ProjectSession.cs:37–49` 与 `backend/Hmi.Runtime/SimulatorDriver.cs:34` 初始化模拟值。后者在 live 下使用 null 和 bad。现有 `backend/Hmi.Runtime/CommandGateway.cs:89` 拒绝非模拟写入。读取驱动不得引入任何现场写入路径，尤其不能复用模拟器的写反馈逻辑。
- `backend/Hmi.Server/ProjectSession.cs:245,383` 在点表保存和文件更新后重新配置实时值。新采集任务需识别版本变更，在换站、换地址、停用后丢弃旧结果。网络操作不占用保护工程的一把锁。`backend/Hmi.Server/RealtimeSocket.cs:48–72` 已有全量、变化量和拓扑推送。不要每次轮询都向浏览器重发整个项目。
- `backend/Hmi.Runtime/AlarmEngine.cs:43` 已在坏质量时停止报警判定。`backend/Hmi.Runtime/HistorianCollector.cs` 按周期或变化记录。`backend/Hmi.Storage/Sqlite/SqliteHistorianStore.cs:86` 以首尾和分段极值压缩历史点，可能跳过区间内唯一的空值。`frontend/src/panels/TrendDialog.tsx:250,298` 虽然禁止跨空值连线，仍要确保断线标记在入库、查询和绘制全过程可用。验收应包含一次短于正常采样周期的断开和一次压缩后的查询。

## 范围控制

现有 5187 开发预览由单独的模拟工程运行。只读验证另起回环测试端和独立 HMI 服务。主接线图当前有用户未提交修改。保持原文件、旧工程、截图、输出样本、共享配置和已在运行的服务不变。真实 TwinCAT 工程软件仅打开新建的离线测试项目。
