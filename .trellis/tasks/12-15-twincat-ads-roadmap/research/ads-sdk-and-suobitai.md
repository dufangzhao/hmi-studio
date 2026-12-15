# TwinCAT ADS SDK 与复杂工程混合通信调研报告

> 所属总任务：[`12-15-twincat-ads-roadmap`](../prd.md)  
> 调研性质：只读离线核查与本地环境实探（未修改业务代码，未向任何设备写入，未修改只读示例工程）。

---

## 1. Beckhoff TwinCAT ADS SDK 选型结论

### 1.1 .NET 10 依赖包选型

- **首选官方包**：`Beckhoff.TwinCAT.Ads`（NuGet flatcontainer 查询可用版本包括 `7.0.339`、`7.0.348`、`7.0.371`、`7.0.389`、`7.0.453`，MIT 许可证）。
- **框架兼容性**：原生支持 `net10.0`、`net8.0` 与 `netstandard2.0`，与本仓库后端 `.NET 10`（`backend/Hmi.Core`、`backend/Hmi.Runtime`、`backend/Hmi.Server`）无框架兼容隔阂。
- **补充包说明**：Beckhoff 官方另发布 `Beckhoff.TwinCAT.Ads.TcpRouter`，用于在无本地 TwinCAT Router 的 Linux / 无 TwinCAT 主机上内置轻量路由。Windows 现场/开发机已默认运行 TwinCAT AMS Router，Phase 8 优先直连本地或已配置静态路由的 AMS Router，避免早期引入不必要的路由状态机复杂度；`TcpRouter` 作为后续跨平台扩展预留选型。
- **本机已安装 TwinCAT 组件核验**：
  - 本机已发现 `TwinCAT.Ads.dll`（`7.0.172.0` 与 `4.3.54.0`）及 `TcAdsDll.dll`（`3.1.4026.22`）。
  - 当前本机存在运行中的 `UmRT_Default`（`TcSystemServiceUm`，ADS 端口 `851` 加载 `TrialPLC`）以及 `TcModbusSrv.exe`（监听 `0.0.0.0:502`）、`TcXaeShell` 进程。

### 1.2 核心 ADS 能力映射（依据 Beckhoff Infosys 官方文档）

| 能力域 | 官方接口 / 机制 | 在本 HMI 架构中的作用 |
|---|---|---|
| 会话连接与路由 | `AdsClient`、`AmsNetId.Local`、静态路由 `StaticRoutes.xml`（标准 ADS TCP `48898` / Secure ADS TCP `8016` / 路由广播发现 UDP `48899`） | 支持本机 TwinCAT 运行时（如 `127.0.0.1.1.1:851`）与工控机/独立 PLC 通信，Phase 8 结合 `HMI_ADS_TARGETS` 白名单严格控制目标连通边界 |
| 在线符号与类型树 | `SymbolLoaderFactory`（`SymbolsLoadMode.Flat` / `SymbolsLoadMode.VirtualTree`、`ValueAccessMode.IndexGroupOffsetPreferred`） | 在线解析 PLC 的 GVL、POU、嵌套 FB/Struct 与数组定义，生成可供前端浏览的变量树 |
| 高吞吐批量采集 | `SumHandleRead` / `SumSymbolRead`（基于 `ADSIGRP_SUMUP_READEX2`） | 将数百至数千个变量句柄分批合并为少量 ADS 往返报文（如每批 200–500 个变量），大幅降低高频采集延迟 |
| 事件订阅与状态感知 | `AddDeviceNotification`、`ReadState`、`AdsStateChanged`、`AdsSymbolVersionChanged` | 实时检测 PLC 处于 `Run` / `Stop` / `Config` 状态以及在线下载导致的符号表版本变化，及时释放重建句柄并把失效点位标为 `bad` |

---

## 2. 复杂真实工程样本实测分析（缩比台 `Untitled3_TC3`）

### 2.1 样本路径与保护策略

- 只读源路径：`C:\Users\ASUS\Documents\DeepSeek-WorkSpace\Projects\缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\Untitled3_TC3.sln`
- **红线约束**：上述目录仅允许只读分析；后续任何编译、加载或运行测试必须先复制到隔离临时目录或专属测试夹具副本执行，严禁修改原工程任何文件。

### 2.2 工程构成与 `Application.tmc` 解析统计

| 维度 | 实测数值 / 特征 | 架构含义 |
|---|---:|---|
| 源码组成 | 60 `.TcPOU`、47 `.TcDUT`、2 `.TcGVL`、1 `.tmc`（`158,012` bytes）、1 `.plcproj`、1 `.tsproj` | 真实工程以“少量 GVL + 大量 POU/DUT 嵌套实例”为主，不能只按平面 GVL 导入 |
| 顶层符号数 | 117 个（`MainTask Inputs` 13、`MainTask Outputs` 13、`MainTask Internal` 91） | 真实变量大量挂在任务/POU/FB 实例之下 |
| 数据类型数 | 46 个 `DataTypes`（一维数组 9 个、二维数组 3 个，多级嵌套结构体/FB 如 `PoseObserver_1` 含 114 个子项） | 单一顶层节点下可能挂数百子变量，前端树必须支持按需展开与批量勾选 |
| 展开叶子变量总数 | **2,938 个**，最大嵌套深度 **6 级** | 明确说明 Phase 8 必须支持 1,000–5,000 测点级别的高并发树形浏览与分批采集 |
| 叶子类型分布 | `LREAL(2218)`、`BOOL(288)`、`UINT(149)`、`REAL(138)`、`INT(126)`、`WORD(12)`、`UDINT(4)`、`BIT(2)`、`STRING(64)(1)` | 覆盖浮点、整数、布尔、位字段、定长字符串；Phase 8 优先全覆盖这些基础类型 |
| 特殊语法特征 | 含 `1-based` 数组（如 `[1..3]`、`[1..6]`）、二维数组及 `{attribute 'qualified_only'}` GVL | 路径展开与索引命名必须尊重真实下界（`LowerBound`）与限定前缀，不可假设数组一律从 `0` 开始 |

---

## 3. 现有 HMI 代码库架构融合点调研

### 3.1 点表 Schema 与后端模型

- [`schemas/tags.schema.json`](../../../../schemas/tags.schema.json) 第 20 行当前 `protocol` 枚举为 `["simulator", "s7", "modbus-tcp", "modbus-rtu"]`；第 94 行标准 `dataType` 为 `["bool", "int16", "uint16", "int32", "uint32", "float32", "float64", "string"]`；第 124–158 行的 `address` 对象支持 `s7` 与 `modbus`。
- [`backend/Hmi.Core/Models.cs`](../../../../backend/Hmi.Core/Models.cs) 第 95–111 行的 `DeviceDefinition` 与 `TagAddress` 采用显式可空协议子对象设计，便于平滑增加 `"beckhoff-ads"`、`AdsDevice` 与 `AdsAddress` 而不破坏现有老工程文件反序列化。

### 3.2 多协议共存关键断点

- [`backend/Hmi.Server/ProjectSession.cs`](../../../../backend/Hmi.Server/ProjectSession.cs) 第 61 行通过 `UsesSimulator => _project.Project.Data.DataSourceMode == "simulator"` 控制整工程数据源模式，第 190–208 行的 `ReconfigureSourcesAsync` 将 `_simulator.Configure` 与 `ModbusPollingPlan` 耦合在同一分支里。
- [`backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs`](../../../../backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs) 第 50 行对非 `"modbus-tcp"` 设备直接标记 `"unsupported"`（`"现场读取暂只支持 Modbus TCP。"`）。
- **改造结论**：当 `dataSourceMode == "live"` 时，须维持只读写入锁（`CommandGateway.cs` 与 `frontend/src/app/App.tsx` 第 1502 行）不变，同时把数据采集由“全局二选一”升级为**按测点所属 `device.protocol` 独立路由**：
  1. `beckhoff-ads` -> `AdsHostedService` / `AdsPoller`；
  2. `modbus-tcp` -> `ModbusHostedService` / `ModbusPoller`；
  3. `simulator`（在允许共存的启用设备上）-> `SimulatorDriver` 仅驱动所属模拟器设备的测点；
  4. 多驱动通过 `InMemoryTagStore` 各自更新自己拥有的 `tagId`，互不覆盖，并通过统一设备状态聚合接口向前端反馈每个设备独立状态；
  5. `dataSourceMode == "simulator"` 的存量工程保持原行为不变，确保零破坏性升级。

### 3.3 安全隔离边界（对齐 `HMI_MODBUS_TCP_TARGETS`）

- 现有 Modbus TCP 通过 `backend/Hmi.Runtime/Modbus/ModbusTcpTargets.cs`（`HMI_MODBUS_TCP_TARGETS`）限制可连接的真实网络端点，防止恶意工程触发服务端盲外连（SSRF）。
- ADS 必须遵循同一最小权限原则，新增 **`HMI_ADS_TARGETS`** 环境变量白名单（如 `local:851` 或 `<amsNetId>:<port>`）：
  - 后台常驻采集只连接白名单允许的 ADS 目标；
  - 前端的「测试连接 / 在线扫描变量树」接口（仅在开发/工程配置态、且具备工程师/管理员权限时开放）同样受 `HMI_ADS_TARGETS` 校验约束，对越界目标返回明确的本地诊断信息，避免无提示静默连接或被绕过。
