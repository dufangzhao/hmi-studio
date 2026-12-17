# Phase 8 技术设计：Beckhoff ADS 只读采集、在线变量树与多协议混跑架构

> 需求基线：[`prd.md`](prd.md)
> 调研基线：[`../12-15-twincat-ads-roadmap/research/ads-sdk-and-suobitai.md`](../../../12-15-twincat-ads-roadmap/research/ads-sdk-and-suobitai.md)
> 总架构参考：[`../12-15-twincat-ads-roadmap/design.md`](../../../12-15-twincat-ads-roadmap/design.md)

---

## 1. 点表 Schema 与跨端模型扩展

### 1.1 `schemas/tags.schema.json` 变更设计
- **设备协议枚举**：在第 20 行 `"protocol"` 中增加 `"beckhoff-ads"`（即 `["simulator", "s7", "modbus-tcp", "modbus-rtu", "beckhoff-ads"]`）。
- **设备 ADS 配置块**：在 `device` 对象属性下新增可选 `"ads"` 对象，并在 `allOf` 增加协议条件约束（当 `protocol == "beckhoff-ads"` 时要求 `ads` 存在）：
  - `amsNetId` (`string`, 必填；支持 `"local"` / `"127.0.0.1.1.1"` 或合法 6 段 AmsNetId `^\d+(\.\d+){5}$`)
  - `adsPort` (`integer`, 必填；`1..65535`，常用 TwinCAT 3 PLC Runtime 为 `851`)
  - `targetHost` (`string`, 可选；便于运维展示对应工控机 IP/主机名及路由对照)
  - `timeoutMs` (`integer`, 可选；默认 `2000`，范围 `200..30000`)
  - `readBatchSize` (`integer`, 可选；`SumHandleRead` 单批句柄上限，默认 `250`，范围 `1..1000`)
  - `excludeSystemVars` (`boolean`, 可选；扫描默认是否过滤系统变量，默认 `true`)
- **测点地址 `address.ads`**：与 `s7`、`modbus` 并列新增可选 `"ads"` 对象：
  - `symbolPath` (`string`, 必填；非空，如 `GVL.Temp`、`MAIN.fbAxis.fPos`、`MAIN.arr[1,2]`)
  - `rawType` (`string`, 必填；非空，如 `LREAL`、`REAL`、`BOOL`、`WORD`、`STRING(64)`)
  - `stringLength` (`integer`, 可选；`rawType` 为 `STRING(N)` 时记录最大字节数)
  - `sourceIndexGroup` / `sourceIndexOffset` (`integer`, 可选仅诊断备注，运行时以符号句柄解析为准，避免在线重编译偏移漂移)
- **交叉校验规则（`TagCandidateValidation.cs`）**：
  - `device.protocol == "beckhoff-ads"` 的测点必须提供 `address.ads` 且禁止混挂 `address.modbus` 混淆主通道；
  - 同设备下不允许重复绑定完全相同的 `symbolPath`（大小写按 TwinCAT 规则归一化查重提示）；
  - `dataType` 与 `address.ads.rawType` 须通过无损兼容矩阵校验，禁止 `LINT`/`ULINT`/`LWORD` 或未展开复合体直绑为可采集叶子。

### 1.2 C# 与 TypeScript 模型对称定义
- [`backend/Hmi.Core/Models.cs`](../../../../../backend/Hmi.Core/Models.cs)（第 95–111 行附近）：
  - 新增 `public sealed record AdsDevice(string AmsNetId, int AdsPort = 851, string? TargetHost = null, int? TimeoutMs = null, int? ReadBatchSize = null, bool? ExcludeSystemVars = null);`
  - 扩展 `DeviceDefinition(..., AdsDevice? Ads = null)`
  - 新增 `public sealed record AdsAddress(string SymbolPath, string RawType, int? StringLength = null);`
  - 扩展 `TagAddress(S7Address? S7 = null, ModbusAddress? Modbus = null, AdsAddress? Ads = null)`
- [`frontend/src/contracts/tags.ts`](../../../../../frontend/src/contracts/tags.ts)：同步镜像定义 `AdsDevice`、`AdsAddress` 与 `"beckhoff-ads"` 协议字面量，与 `tags.schema.json` 严格一一对应。

---

## 2. 安全白名单 `HMI_ADS_TARGETS` 与只读防护

### 2.1 目标白名单 (`AdsTargets.cs`)
- 对齐 `ModbusTcpTargets.cs` 的 `HMI_MODBUS_TCP_TARGETS` 模式，实现 `AdsTargets` 解析与校验器：
  - 环境变量：`HMI_ADS_TARGETS`（逗号分隔规则，例如 `local:851,127.0.0.1.1.1:851,192.168.10.20.1.1:851`；其中 `local:<port>` 匹配本机路由 `AmsNetId.Local` 与 `127.0.0.1.1.1`）。
  - 未配置 `HMI_ADS_TARGETS` 时，**默认拒绝连接任何 ADS 目标**，并在设备状态页明确提示“尚未授权任何 ADS 目标（请配置 `HMI_ADS_TARGETS`）”，杜绝工程打开即自动扫描网络。
  - 若请求目标是连接本机，支持同时核查端口与路由合法性，防止工程文件篡改 `amsNetId` 绕过本地隔离策略。

### 2.2 接口权限与零写入红线
- 新增 API 接口 `/api/ads/test` 与 `/api/ads/symbols`：
  - 要求工程服务处于可组态状态（或具备 Engineer/Admin 身份），运行态匿名/操作员不可随意全量扫描符号表；
  - 强制先经 `AdsTargets.IsAllowed(amsNetId, adsPort)` 检查，越界则返回 `403` / 明确结构化诊断码（如 `ADS_TARGET_NOT_ALLOWED`）。
- **物理写入彻底隔离**：
  - `Hmi.Runtime/Ads/` 内所有与 `Beckhoff.TwinCAT.Ads` 交互的类封装在 `IAdsReadOnlyClient` 抽象后面，接口签名只包含 `ConnectAsync`、`ReadStateAsync`、`LoadSymbolsAsync`、`CreateHandlesAsync`、`ReleaseHandlesAsync`、`SumReadAsync`，**物理代码上不存在 Write 方法**。
  - `CommandGateway.cs` 与前端写盘交互保持 `live` 模式锁定；针对 `G-P7-2` 指出的空白，在测试套件中补充直接命中 `READ_ONLY` 与 `DRIVER_UNAVAILABLE` 分支的集成用例。

---

## 3. 后端 ADS 运行时与高并发采集引擎（`backend/Hmi.Runtime/Ads/`）

### 3.1 核心组件划分
1. `AdsTargets.cs`：`HMI_ADS_TARGETS` 解析、标准化与白名单裁决。
2. `AdsTypeMapper.cs`：TwinCAT 原始类型（含 `STRING(n)` 正则与位串/数组元素剥离）→ HMI 规范类型无损映射、不支持类型（`LINT`/`ULINT`/`LWORD`/未展开结构体）明确诊断理由。
3. `AdsSymbolTreeBuilder.cs`：
   - 基于 `SymbolLoaderFactory`（`SymbolsLoadMode.VirtualTree`）遍历任务符号、GVL、嵌套 Struct/FB 与多维/1-based 数组；
   - **数组处理**：读取每个数组维度的 `LowerBound` 与 `ElementCount`，生成精确下标路径（如 `MAIN.Axis[1].Pos`、`MAIN.Matrix[1,2]`），同时支持大数组（如元素数 > `100`）节点懒加载或折叠保护，防止扫描响应膨胀；
   - **系统变量过滤**：规则匹配 `TwinCAT_SystemInfoVarList`、`__System`、`Global_Version`、`_TaskInfo`、`__VTABLE` 等系统前缀/命名空间，输出 `isSystem` 标记与统计计数，供前端开关切换。
4. `AdsPollingPlan.cs`：将工程 `Devices`（`protocol == "beckhoff-ads"`）与 `Tags` 编译为按设备分组的轮询计划（含 `ReadBatchSize`、`TimeoutMs`、`SymbolPath`、`RawType`、`DataType`、`Scale`/`Offset`）。
5. `AdsPoller.cs` & `AdsDeviceSession.cs`（核心状态机）：
   - **状态检测前置**：每个采集周期（或带心跳门控）校验 `ReadStateAsync()` 与 `SymbolVersion`：
     - **关键修复（呼应 `G-P7-2` 停机检测要求）**：仅当 `AdsState == AdsState.Run` 时才发布 `good` 实时值！一旦 PLC 进入 `Stop`、`Config`、`Error`、`Stopping` 或 ADS 断连，**即使本地句柄未立即抛错，也立刻把该设备下全部测点通过 `InMemoryTagStore` 设为 `(null, "bad")` 并推进 `ContinuityId`**，同时设备状态置为 `plc_stopped` / `offline` 提示用户，并保留现有活跃报警；
     - 当 `SymbolVersion` 发生变化（PLC 在线下载热改代码）或读操作出现 `DeviceSymbolNotFound` / `DeviceInvalidSize` 时，安全释放全部旧句柄，重新创建有效变量句柄；对已消失/改型的点位单独标 `bad` 并输出结构化诊断（不拖垮其余有效点位）。
   - **批量句柄读取与自动降级**：
     - 正常态使用 `CreateVariableHandles` + 按 `ReadBatchSize`（默认 `250`）切分执行 `SumHandleRead`（底层即 `ADSIGRP_SUMUP_READEX2`），将 5,000 个测点压缩为约 20 个 ADS 往返调用；
     - 数值解码复用与扩展解码器（字节大小按 `RawType` 严格定长：`BOOL`/`BIT` 1B、`SINT`/`USINT`/`BYTE` 1B、`INT`/`UINT`/`WORD` 2B、`DINT`/`UDINT`/`DWORD`/`REAL` 4B、`LREAL` 8B、`STRING(N)` 按 `Encoding.ASCII`/`UTF8` 截断首 `\0`）。
6. `AdsHostedService.cs`：与 `ModbusHostedService.cs` 对称，管理各 `beckhoff-ads` 设备轮询 Task、优雅停机释放 ADS 句柄/会话、状态快照聚合。

### 3.2 多协议混跑改造（`ProjectSession.cs` & `InMemoryTagStore.cs` & `SimulatorDriver.cs`）
- **当前问题**：`ProjectSession.cs:61` 与 `190–208` 按工程级二选一驱动全量测点；`ModbusPollingPlan.cs:50` 对非 Modbus 设备报不支持。
- **改造方案**：
  1. `InMemoryTagStore` 增加**按来源通道分区发布或精确 `tagIds` 作用域更新**（`ApplyForOwner(ownerKey, updates, removedTagIds)`），确保 ADS 刷新/断线不会覆盖 Modbus 或 Simulator 的点位缓存。
  2. `ProjectSession.ReconfigureSourcesAsync` 改造：
     - 若 `dataSourceMode == "simulator"`：维持全工程走 `SimulatorDriver`，零改动兼容老工程；
     - 若 `dataSourceMode == "live"`：
       - 将 `enabled && protocol == "beckhoff-ads"` 设备及名下测点下发给 `AdsHostedService`；
       - 将 `enabled && protocol == "modbus-tcp"` 设备及名下测点下发给 `ModbusHostedService`；
       - 将 `enabled && protocol == "simulator"` 设备名下测点下发给 `SimulatorDriver`（若无启用的 simulator 设备则传入空集）；
       - 已停用（`enabled == false`）的设备从各自通道移除，并将关联点位清除或标记停止；
       - 保留 `CommandGateway` 对 `live` 模式的全局只读拦截。
  3. `/api/devices/status` 与 `ModbusPollingPlan`：设备状态视图按 `device.protocol` 聚合 `AdsHostedService` + `ModbusHostedService` + `SimulatorDriver` 状态；`ModbusPollingPlan` 仅处理 `modbus-tcp` 设备，不再将 `beckhoff-ads` 误报为 `"unsupported"`。

---

## 4. 新增后端接口契约（`backend/Hmi.Server/AdsEndpoints.cs`）

| 方法与路径 | 用途 | 核心输入/输出与安全门禁 |
|---|---|---|
| `POST /api/ads/test` | 测试 ADS 设备连通性与运行时状态 | 入参：`{ amsNetId, adsPort, timeoutMs? }`；校验白名单 `HMI_ADS_TARGETS` 与写权限模式，返回 `{ reachable, adsState, deviceState, symbolVersion, symbolCountEstimate, latencyMs, diagnostic }` |
| `POST /api/ads/symbols` | 获取或增量展开在线变量树 | 入参：`{ amsNetId, adsPort, parentPath?, search?, excludeSystemVars?, maxNodes?, expandArrays? }`；支持顶层加载 + 节点懒加载展开，返回树节点 `{ symbolPath, name, rawType, hmiType, canBind, rejectReason?, hasChildren, arrayBounds?, isSystem, comment? }` 及统计数 |
| `POST /api/tags/import/ads-preview` | 选定 ADS 变量与已有工程点表对比预览 | 复用 `TagCandidateValidation` 与保留字段策略，标出 `新增`、`保留属性待核对`、`类型冲突/不支持` 并统计冲突 |
| `GET /api/devices/status`（扩展） | 统一返回多种协议设备状态 | 合并返回 `modbus-tcp`、`beckhoff-ads`（含 `adsState`、`symbolVersion`、`activeHandleCount`、`batchCount`、`lastCycleMs`）与 `simulator` 状态 |

---

## 5. 前端 UI 与大数据量性能优化（`frontend/src/tags/`）

### 5.1 设备管理增强 (`TagDeviceView.tsx`, `useDeviceStatus.ts`, `tagForm.ts`)
- 设备类型选择器增加 **`beckhoff-ads`（倍福 ADS）**；表单包含 `AMS NetID`（支持一键填本机 `local` / `127.0.0.1.1.1`）、`ADS Port`（默认 `851`）、`主机备注 IP`、`采集周期 (ms)`、`单批句柄数`、`超时 (ms)`。
- 状态徽章明确区分 `在线运行 (Run)`、`PLC 已停止 (Stop/Config)`、`通信断开`、`未在白名单` 等真实状态，并在设备卡片上提供「测试连接」与「浏览 PLC 变量树」入口。

### 5.2 在线 ADS 变量树浏览与点表生成器（`frontend/src/tags/import/` 新增组件）
- **交互布局（双栏）**：
  - 左侧：在线变量树（支持“隐藏系统变量”勾选开关、模糊路径过滤、`POU`/`GVL`/`结构体`/`1-based 数组` 分级展开）；针对 3,000+ 节点采用**虚拟列表/分页懒加载**（按需调用 `parentPath` 展开子节点），避免 DOM 爆炸。
  - 右侧：待导入清单与双层类型预览（显示 `SymbolPath`、`PLC RawType -> HMI DataType` 映射徽章、不可直绑定原因高亮、与现有点表的冲突状态提示“将保留已有中文名称/单位/报警”）。
- **表与详情双显（`TagSignalTable.tsx`、`TagSignalDetail.tsx`）**：
  - 对 ADS 测点展示 `deviceId`、完整 `symbolPath`（可复制）及双类型（如 `float64 · LREAL`、`uint16 · WORD`）。

---

## 6. 性能与真机/复杂工程压测方案

1. **真机六变量 + 增量类型联调**：使用本机 TwinCAT `TrialPLC`（在已有环境观测完毕后或使用独立 ADS 路由验证，不污染默认工程），扩展验证 `BOOL`/`INT`/`UINT`/`DINT`/`UDINT`/`REAL`/`LREAL`/`STRING(N)`，以及切换至 `PLC Stop`/`Config` 时画布质量码、报警、趋势断点的实时响应。
2. **复杂工程验证（`Untitled3_TC3` 隔离副本）**：将 `Untitled3_TC3` 复制到隔离临时目录（原件只读校验和对比），验证 `Application.tmc` / 在线树中 `2,938` 叶子、深度 `6`、`[1..3]`/`[1..6]` 二维数组与 `{attribute 'qualified_only'}` GVL 的完整扫描与部分/批量导入、无崩溃且名称不丢失。
3. **100 / 500 / 1,000 / 5,000 点位基准测试**：在 `Hmi.Runtime` 基准测试与本地运行实测中，记录每档测点规模的：
   - 符号扫描与句柄创建时间；
   - `SumHandleRead` 单轮采集耗时（目标：1,000 点 <= `50 ms` 级、5,000 点在可接受单周期内不堆积 backlog）；
   - `InMemoryTagStore` + SignalR/SSE 推送 + 前端虚拟树与画布占用；
   - 将实测数据写入 Phase 8 基准报告文档，不得虚构。
