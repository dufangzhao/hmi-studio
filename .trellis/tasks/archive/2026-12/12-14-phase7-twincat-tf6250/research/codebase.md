# Phase 7 · TF6250 对接代码核查

**建议先验证真实服务器只读通信。** 已知每个信号的区域、偏移和排列时，现有程序可直接试读。自动导入服务器配置和现场写入应分别评估。第六阶段只验证了离线变量交换和本机模拟通信。见 `.trellis/tasks/archive/2026-12/12-13-phase6-twincat-modbus/implement.md:60-64`。本次仅离线阅读代码（`f472af7`），未连接设备或运行测试。

## 1. 读取条件与失败表现

- **端口和站号**。新增设备预填 502、站号 1，初始停用。TCP 端口可为 1–65535，站号可为 0–255。1 和 255 都能配置。请求照填站号，响应必须原样返回，程序不会自动试另一个站号。现场取值待核实。见 `frontend/src/tags/TagDeviceView.tsx:431`、`schemas/tags.schema.json:34-46,57-64`、`backend/Hmi.Runtime/Modbus/ModbusTcpConnection.cs:29-47`。
- **启动许可**。`HMI_MODBUS_TCP_TARGETS` 优先取命令行，其次取环境变量。逗号分隔的标准 IPv4 和端口必须精确匹配。无效项跳过，空列表不连接。许可不区分站号和点位。仅 `live` 下启用的 `modbus-tcp` 设备有有效读取块时才会连接。状态接口限开发版工程师及以上。见 `backend/Hmi.Server/Program.cs:37-41,111-115`、`backend/Hmi.Runtime/Modbus/ModbusTcpTargets.cs:9-34`、`backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs:26-56`。
- **分批**。同设备、同功能码的连续地址合并，每批至多 2000 位或 125 个寄存器。遇空洞分批，双字不拆分。先检查占用，再只读 `ro/rw`。同区重叠双方均跳过，`wo` 也参与冲突检查。若服务器限制更小或连续地址跨越两个独立映射段，整批可能被拒，程序不会自动拆小重试。见 `backend/Hmi.Runtime/Modbus/ModbusReadPlan.cs:68-128`。
- **错误与重试**。设备间并行，单台逐批读取。连接与单次请求各限 2 秒。异常码 01–06、08、0A、0B 使该批数据变为 `null/bad`，继续读下一批。未知异常码或站号不符视为响应错误，和超时、断线一样会关闭连接并使整台设备读数失效。整轮无有效值时等待 1、2、4、8、16、30 秒，之后保持 30 秒。有部分成功且未断线时仍按正常间隔读，状态可为 `partial`。实际周期还要加上各批耗时。见 `backend/Hmi.Runtime/Modbus/ModbusTcpConnection.cs:45-73`、`backend/Hmi.Runtime/Modbus/ModbusPoller.cs:17-66,80-98`、`backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs:119-141`。
- **切换配置**。服务等待旧任务退出，工程会话拒收旧计划结果。意外抛出常规通信错误以外的异常时，该设备任务会停止，需关注 `HMI_MODBUS_POLL_FAILED`。见 `backend/Hmi.Server/ModbusHostedService.cs:9-46`、`backend/Hmi.Server/ProjectSession.cs:83-95,190-206`。

## 2. 变量、地址和字节排列

**不能直接导入 TcModbusSrv.xml。** 服务接受 XML 扩展名，但只解析 PLCopen tc6_0200 全局变量或 TcGVL 简单声明。输出仅含“表名.变量名”、说明、分组、类型和初始值。解析器不展开 WORD 数组，也不从 AT 声明生成地址。见 `backend/Hmi.Server/TagEndpoints.cs:53-55,74-75`、`backend/Hmi.Server/TagSheetParser.cs:43-48`、`backend/Hmi.Server/TwinCatTagSheet.cs:12-24,42-66,140-144`、`backend/Hmi.Server/TwinCatDeclaration.cs:42-66`、`backend/Hmi.Server/TwinCatFormat.cs:12-16,35-36`。

新变量默认只读，需选已有设备。缺地址时界面提示补录。无数据类型列的 CSV 按完整编号匹配，未匹配即报错。默认映射或自定义映射均可逐点补录。区域和零基偏移分开填写，`0x8000` 与 `16#8000` 都是 32768。示例在数字输入和输入寄存器两区共用该偏移，不能据此推定现场起点或字节序。更换地址时空白字段会沿用旧配置，需复核原始类型和字节序。见 `frontend/src/tags/import/merge.ts:366-381,478-500,547-548,702-723,762-788`、`frontend/src/tags/import/values.ts:176-188,339-364`、`docs/examples/倍福-Modbus-补充地址.csv:1-5`。

| PLC 类型 | 上位机实际解读 |
|---|---|
| BOOL | 线圈 01、离散输入 02。响应每字节从最低位开始，按相对本批起点的位偏移取值。不支持直接选择 WORD 内某一位。 |
| INT、UINT | 保持寄存器 03 或输入寄存器 04。各占一个 16 位字，分别按有符号、无符号解读。BADC、DCBA 交换字内字节。 |
| REAL、UDINT、DINT | 各占两个字，分别按 float32、uint32、int32 解读。必须在原始点表明确填写字节序，缺省 ABCD 不足以进入读取计划。 |

寄存器优先用 `rawType`，再按比例和偏置换算。见 `backend/Hmi.Core/ModbusMapping.cs:14-29,58-62,107-117,148-152`、`backend/Hmi.Runtime/Modbus/ModbusValueDecoder.cs:29-66`。

**不能凭 x64 小端推定网络排列。** 以 UDINT `0x12345678` 为例，收到 `12 34 56 78` 选 ABCD，`34 12 78 56` 选 BADC，`56 78 12 34` 选 CDAB，`78 56 34 12` 选 DCBA。只有低字在前且每字高字节先发时才对应 CDAB。应比对已知变量值、两个 WORD 和实际响应。见 `backend/tests/Hmi.Core.Tests/ModbusReadTests.cs:153-165`。

## 3. 写入边界

- 点表可保存 `ro/rw/wo` 和可选 `writeFunc`。前后端只允许线圈用 fc05、保持寄存器用 fc06 或 fc16。该校验未限定 fc06 的寄存器数量。TCP 客户端仅允许 01–04。见 `schemas/tags.schema.json:95,138-155`、`frontend/src/tags/modbusMapping.ts:201-209`、`backend/Hmi.Core/ModbusMapping.cs:86-89`、`backend/Hmi.Runtime/Modbus/ModbusTcpConnection.cs:29-39`。
- `live` 下所有控制弹窗均收到只读标志。开关和通用指令面板均拦截提交。见 `frontend/src/app/App.tsx:1498-1504`、`frontend/src/app/FaceplateHost.tsx:97-110`、`frontend/src/faceplates/switch-control/index.tsx:86,134-137,223-226`、`frontend/src/faceplates/command-panel/index.tsx:319-320,467-470,639-643`。
- `POST /api/commands/write` 先检查角色、所提供的画面绑定、点位、权限、确认、值及联锁。只读点返回 400 `READ_ONLY`。其他检查通过后，现场模式返回 503 `DRIVER_UNAVAILABLE`，记录 `driver_error`。只有模拟器执行写入。审计失败返回 500，现有撤销机制仅能恢复模拟值。见 `backend/Hmi.Server/ProjectSession.cs:104-110`、`backend/Hmi.Runtime/CommandGateway.cs:24-54,63-101`、`backend/Hmi.Server/Program.cs:194-214,244-249`、`backend/tests/Hmi.Core.Tests/ModbusAcquisitionApiTests.cs:164-172`。

## 4. 建议分期

1. **先做只读验证，改动小。** 使用独立测试工程和核准的逐点地址表。先核对上述六种类型，再验证分批、异常、断线恢复及写请求为零。现有格式可表达时无需改驱动或点表结构。
2. **按样本决定是否自动导入，改动中等。** 取得真实服务器配置及变量对应表后，再评估解析、预览、冲突提示和测试。无法确定数组元素含义时保留人工确认。
3. **受控写另行立项，改动大。** 需单独授权测试点，明确功能码与宽度、逆换算、联锁和回读判定。需调整后台写驱动、会话并发、操作记录和前端按钮权限。写超时或审计失败时设备可能已执行，必须保留结果未知状态，避免自动重发。独立审查通过后再安排隔离验证。
