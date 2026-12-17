# 倍福 TwinCAT ADS 只读采集、在线变量树与多协议共存实测（Phase 8）

> 第一次配置 TwinCAT 数据源，或需要区分“本机练习环境”和“已有现场 PLC”时，先看 [`TwinCAT 连接快速上手`](twincat-quickstart-guide.md)；本文保留 Phase 8 的实测证据、协议契约与安全边界。

截至 2026-12-16，平台 Phase 8 基于 `Beckhoff.TwinCAT.Ads`（`7.0.453`）完成原生 **Beckhoff TwinCAT ADS 只读通信栈**：通过 `SymbolLoader` 在线变量树按需选择深层嵌套结构体、`1-based` 数组与 `{attribute 'qualified_only'}` GVL，经 `CreateVariableHandles` + `SumHandleRead` 批量读取，并在 `dataSourceMode == "live"` 下与 `modbus-tcp`、启用中的 `simulator` 同屏分区混跑。全阶段**严格只读、物理零写入**；本机 TwinCAT 3.1 Build 4026.27 `UmRT_Default`（`local:851`）9 变量联调、真实浏览器 `1440×900` 走查与离线高保真 100–5,000 点基准已分层落盘。试验未接入现场实体硬件，受控物理写控制尚未开展。

> 离线高保真基准与 `Untitled3_TC3` 复杂树实测见 [`bench-metrics.json`](../tools/twincat-ads-bench/results/bench-metrics.json) 与 [`tools/twincat-ads-bench/README.md`](../tools/twincat-ads-bench/README.md)；本机真实 TwinCAT 联调与浏览器走查见 [`live-verification.json`](../tools/twincat-ads-bench/live/live-verification.json) 与 [`live/README.md`](../tools/twincat-ads-bench/live/README.md)；可复用 PLC 源件为 [`HmiTrialAds9.TcGVL`](../tools/twincat-ads-bench/live/plc/HmiTrialAds9.TcGVL) 与 [`MAIN_Ads9.TcPOU`](../tools/twincat-ads-bench/live/plc/MAIN_Ads9.TcPOU)。

## 一、证据边界

| 层级 | 已证实 | 不能证明 / 尚未开展 |
|---|---|---|
| 源码与契约测试（Phase 8 Wave 0–2，各门禁记录见 [`implement.md`](../.trellis/tasks/archive/2026-12/12-15-phase8-ads-readonly/implement.md)） | `schemas/tags.schema.json`、C# 模型与 `frontend/src/contracts/tags.ts` 对称支持 `beckhoff-ads`、`device.ads` 与 `address.ads`；类型映射、符号树、状态机、白名单、接口权限、严格 JSON 投影、非破坏性导表预览、多协议分区与只读隔离均有单元/集成测试覆盖 | 仅证明源码契约与受控测试替身行为，不能证明真实 TwinCAT 运行时、真实控制器或现场网络表现 |
| 离线高保真压测与 `Untitled3_TC3` 复杂树基准（`WP-8-07A`） | 外部只读 `Untitled3_TC3` 的隔离 `%TEMP%` `.tmc` 副本经真实 `AdsSymbolTreeBuilder` / `AdsPollingPlan` / `AdsPoller` / `AdsValueDecoder` / `InMemoryTagStore` 验证：`2,938` 用户叶子、深度 `6`、`1-based` 二维数组、`global_variable`、非破坏性重导 `480/480` 保留；100 / 500 / 1,000 / 5,000 点四档离线引擎基准与前端 5,000 / 10,000 节点虚拟树微基准完成 | **未接触任何 TwinCAT 服务、ADS 路由器、TcXaeShell 进程或物理 PLC**（`liveTwinCatValidation.status = "not-run"`，`deferredTo = "WP-8-07B"`，`noTwinCatNetworkUsed = true`）；0.5 ms/批 RTT 为可控模拟值；不含历史库、报警与 SignalR 推送开销 |
| 本机真实 TwinCAT 4026.27 `UmRT_Default` ADS 9 变量联调与浏览器 UI 走查（`WP-8-07B`） | 本机真实 TwinCAT 3.1 Build 4026.27 用户态运行环境（`local:851`）上 `TrialPLC` 9 变量四阶段读取与直连 ADS、`/api/tags`、真实无头 Chromium `1440×900` 画面一致；仅停 PLC 851（`AdsState = 6`）在 `983 ms` 内判 `plc_stopped` / `(null, "bad")`，`12.182 s` 停机期零陈旧 `good` 采样、高温报警保留、CSV 保留 57 行数据缺口，`827 ms` 恢复；`Config (15)` 与本地 Modbus TCP 桩断线互不干扰；四角色拒写 `6/6` 落盘审计且反射核验物理零写；30 轮真机 `SumHandleRead` 均值 `3.354 ms` / P95 `7.9029 ms` | 仅覆盖本机隔离 `TrialPLC` 9 变量、受控本地回环 Modbus TCP 测试桩与辅助 `simulator`；不能外推到现场控制器、现场点表、跨机生产网络或其他 TwinCAT 版本。本机 `UmRT` 非硬实时，读数与时间线不能作为现场控制时序保证 |
| 现场实体硬件 | — | **尚未开展**（`fieldPhysicalHardware = false`） |
| 受控写控制（受控写、联锁、反馈） | 仅在隔离副本与测试桩核验四角色拒写分支与 SQLite 只增审计 `6/6`，并反射确认 `IAdsReadOnlyClient` 无写/控制方法 | **尚未开展**（`plcWriteControl = false`）；Phase 8 全时段只读，物理写入次数为 0 |

`WP-8-07A` 与 `WP-8-07B` 证据严格分层：前者是**离线可控高保真引擎/复杂树基准**，后者是**本机真实 TwinCAT 4026.27 ADS 9 变量与真实浏览器联调**，两者不得互相替代或混报。

## 二、协议契约、两层类型映射与安全边界

### 2.1 设备配置与测点地址

[`schemas/tags.schema.json`](../schemas/tags.schema.json)、[`backend/Hmi.Core/Models.cs`](../backend/Hmi.Core/Models.cs) 与 [`frontend/src/contracts/tags.ts`](../frontend/src/contracts/tags.ts) 对称扩展：`device.protocol` 枚举增加 `beckhoff-ads`；当且仅当协议为 `beckhoff-ads` 时要求配置 `device.ads`（其他协议禁止携带）；测点地址新增可选 `address.ads`。

| `device.ads` 字段 | 契约 | 说明 |
|---|---|---|
| `amsNetId` | 必填字符串，`local` 或规范 6 段 AmsNetId | 例如 `local`、`127.0.0.1.1.1`；拒绝 `0.0.0.0.0.0`、`255.255.255.255.255.255` |
| `adsPort` | 必填整数 `1..65535` | TwinCAT 3 PLC Runtime 常用 `851`（界面默认 `851`） |
| `targetHost` | 可选非空白字符串 | 仅辅助显示/路由备注，不参与白名单扩容或路由授权 |
| `timeoutMs` | 可选整数 `200..30000` | 单次 ADS 请求超时，缺省 `2000` |
| `readBatchSize` | 可选整数 `1..1000` | `SumHandleRead` 单批最大句柄数，缺省 `250` |
| `excludeSystemVars` | 可选布尔 | 变量树默认过滤系统变量，缺省 `true` |

| `address.ads` 字段 | 契约 | 说明 |
|---|---|---|
| `symbolPath` | 必填非空字符串 | 完整在线符号路径，如 `GVL.Temp`、`MAIN.fbAxis.fPos`、`MAIN.arr[1,2]` |
| `rawType` | 必填非空字符串 | TwinCAT 原始类型，如 `LREAL`、`REAL`、`BOOL`、`WORD`、`STRING(64)` |
| `stringLength` | 可选整数 `1..65535` | 仅 `STRING`/`STRING(N)` 使用；与显式 `STRING(N)` 长度不一致时校验报错 |
| `sourceIndexGroup` / `sourceIndexOffset` | 可选整数 `0..4294967295` | 仅诊断备注；运行时以符号句柄解析为准，避免在线重编译偏移漂移 |

校验器（[`Diagnostics.cs`](../backend/Hmi.Core/Diagnostics.cs) 与 [`TagCandidateValidation.cs`](../backend/Hmi.Core/TagCandidateValidation.cs)）强制：`beckhoff-ads` 测点必须配置 `address.ads`（否则 `HMI011`），禁止混配 `address.modbus`（`HMI011`）；`rawType` 不受支持或与 `dataType` 映射不一致时 `HMI011`；同设备下大小写归一化后的重复 `symbolPath` 以 `HMI013` 提示。

### 2.2 两层类型映射与双显

HMI 统一契约保留 8 种规范类型（`bool`、`int16`、`uint16`、`int32`、`uint32`、`float32`、`float64`、`string`），同时在 `address.ads.rawType` 原生保存 PLC 类型。前端 [`tagType.ts`](../frontend/src/tags/tagType.ts) 与后端 [`AdsTypeMapper.cs`](../backend/Hmi.Core/AdsTypeMapper.cs) 对称实现无损映射：

| TwinCAT 原始类型 | HMI 规范 `dataType` | 读取字节数 | 说明 |
|---|---|---:|---|
| `BOOL`、`BIT` | `bool` | 1 | 开关量 |
| `SINT` | `int16` | 1 | 窄有符号整数无损提升 |
| `INT` | `int16` | 2 | 16 位有符号整数 |
| `USINT` | `uint16` | 1 | 窄无符号整数无损提升 |
| `UINT` | `uint16` | 2 | 16 位无符号整数 |
| `BYTE` | `uint16` | 1 | 标注位串语义，按位拆分留待后续阶段 |
| `WORD` | `uint16` | 2 | 标注位串语义，按位拆分留待后续阶段 |
| `DINT` | `int32` | 4 | 32 位有符号整数 |
| `UDINT` | `uint32` | 4 | 32 位无符号整数 |
| `DWORD` | `uint32` | 4 | 标注位串语义，按位拆分留待后续阶段 |
| `REAL` | `float32` | 4 | 32 位浮点 |
| `LREAL` | `float64` | 8 | 64 位浮点 |
| `STRING(N)` / `STRING` | `string` | `N + 1`（缺省 `STRING` 按 `80`） | 长度 `1..65535`，缺省 `STRING` 长度 `80` |

**明确拒绝、禁止静默截断或错误强转**：`LINT`、`ULINT`、`LWORD`（超出 JS `number` 53 位安全整数精度）；`WSTRING` / `WSTRING(N)`；时间/日期类型（`TIME`、`LTIME`、`DATE`、`DT`、`DATE_AND_TIME`、`TOD`、`TIME_OF_DAY`、`LDATE`、`LDT`、`LTOD`）；以及未展开的 `ARRAY`/`STRUCT`/`FB`/未知复合类型。变量树对不可绑定节点返回 `canBind = false` 与 `rejectReason`，导表预览将其标为 `unsupported`；对未展开复合节点须继续展开至标量叶子成员后再绑定。

画面与详情（`TagSignalTable`、`TagSignalDetail`）对 ADS 测点双显 `HMI · RawType`（如 `bool · BOOL`、`uint16 · WORD`、`float64 · LREAL`、`string · STRING(64)`），并展示 `deviceId` 与完整 `symbolPath`。

### 2.3 `HMI_ADS_TARGETS` 白名单与接口权限门控

- **白名单（[`AdsTargets.cs`](../backend/Hmi.Runtime/Ads/AdsTargets.cs)）**：启动时从命令行或环境变量 `HMI_ADS_TARGETS` 读取，逗号分隔条目仅为 `local:<port>` 或 `<amsNetId>:<port>`；端口 `1..65535` 且不允许前导零；AmsNetId 必须为规范 6 段（每段 `0..255`、无前导零、总长 `11..23`），**拒绝 `0.0.0.0.0.0` 与 `255.255.255.255.255.255`**。`local:<port>` 仅匹配 `local`、`127.0.0.1.1.1` 与本机解析出的规范 AmsNetId 的同端口目标。**未配置或为空时 fail-closed**：拒绝任何 ADS 连接、测试、扫描与后台轮询，设备状态置 `blocked`（`HMI_ADS_TARGET_BLOCKED`），接口返回 HTTP `403 ADS_TARGET_NOT_ALLOWED`。工程文件与 `targetHost` 均不能授予白名单权限。
- **接口权限**：以下三个接口统一 `.RequireRole(HmiRoles.Engineer, devOnly: true)`，要求**工程师或管理员角色且处于开发模式（devOnly）**；未登录返回 `401 AUTH_REQUIRED`，角色不足、生产模式越权或白名单未放行返回 `403`，其中白名单拒绝固定为 `403 ADS_TARGET_NOT_ALLOWED`。

| 方法与路径 | 请求字段（严格投影） | 返回与门控 |
|---|---|---|
| `POST /api/ads/test` | `{amsNetId, adsPort, timeoutMs?}`（3 字段） | 校验目标与白名单后只读连接并读取 `AdsState` / `SymbolVersion` / 符号数估算；越权 `403 ADS_TARGET_NOT_ALLOWED`，无效目标 `400 INVALID_ADS_TARGET`；可达性失败以 HTTP 200 + `reachable=false` + `diagnostic` 返回 |
| `POST /api/ads/symbols` | `{amsNetId, adsPort, timeoutMs?, parentPath?, search?, excludeSystemVars?, maxNodes?, expandArrays?, maxArrayExpand?}`（9 字段） | 按 `parentPath` 懒加载展开，返回 `nodes`（`symbolPath`、`name`、`rawType`、`hmiType`、`canBind`、`rejectReason`、`hasChildren`、`arrayBounds`、`isSystem` 等）及 `totalCount` / `visibleCount` / `systemHiddenCount` / `bindableCount` / `truncated` 统计；越权 `403 ADS_TARGET_NOT_ALLOWED`，传输失败 `502` |
| `POST /api/tags/import/ads-preview` | `{deviceId, selectedSymbols:[{symbolPath, name?, rawType?, comment?, stringLength?, sourceIndexGroup?, sourceIndexOffset?}], defaultGroup?, catalog?}` | 复用候选校验与非破坏性保留策略，返回 `summary`（新增/保留/类型冲突/不支持）与 `candidateTags`，**不保存配置**；已有同 `symbolPath` 测点非破坏性保留 `id/name/group/access/unit/format/initialValue/initialQuality/alarm/history`，仅规范化 ADS 地址；类型冲突显式标 `type_conflict` 并保留原测点，不支持类型标 `unsupported`，均不静默强转 |

- **严格字段投影与内联错误**：后端 `HmiJson.Options` 启用 `UnmappedMemberHandling.Disallow`，未知字段直接 `400`；前端 [`apiClient.ts`](../frontend/src/services/apiClient.ts) 在发送前逐字段投影（`/api/ads/test` 3 字段、`/api/ads/symbols` 9 字段、`ads-preview` 符号仅允许 7 属性），绝不透传变量树展示字段。`403 ADS_TARGET_NOT_ALLOWED` 仅在 ADS 表单/面板内联展示并提示检查 `HMI_ADS_TARGETS`，**不触发权限踢出、不关闭点表管理窗口**（[`TagManagementDialog.tsx`](../frontend/src/app/TagManagementDialog.tsx)）。请求体超过 10 MiB 返回 `413 TAG_IMPORT_LIMIT`；格式/参数错误使用 `400 INVALID_ADS_REQUEST`、`INVALID_ADS_TARGET`、`INVALID_ADS_QUERY`、`INVALID_ADS_PREVIEW` 或 `INVALID_TAG_VALIDATION`。
- **设备状态**：`GET /api/devices/status` 聚合 `modbus-tcp`、`beckhoff-ads`（附 `adsState`、`symbolVersion`、`activeHandleCount`、`batchCount`、`lastCycleMs`）与 `simulator`，同一接口返回三协议设备状态。

### 2.4 物理零写入隔离

[`IAdsReadOnlyClient.cs`](../backend/Hmi.Runtime/Ads/IAdsReadOnlyClient.cs) 只暴露六个方法：`ConnectAsync`、`ReadStateAsync`、`LoadSymbolsAsync`、`CreateVariableHandlesAsync`、`ReleaseVariableHandlesAsync`、`SumHandleReadAsync`；实现 `TwinCatAdsReadOnlyClient` 的公开方法仅包含上述六个方法加 `DisposeAsync`，**契约层不存在任何写入、控制状态下发或符号修改 API**。`WP-8-07B` 场景 D 经反射核验 `writeOrControlMethodsFound = []`、`strictlyReadOnly = true`；`CommandGateway` 在 `live` 模式保持只读操控锁与写指令拒审，四角色实测落盘 SQLite `audit_logs` `6/6` 匹配（见 4.4）。

## 三、多协议共存与停机状态门控机制

### 3.1 `live` 模式多协议分区同屏

- `dataSourceMode == "simulator"`：保持全工程由 `SimulatorDriver` 驱动的既有路径，老工程、旧点表与 `dec-12mw-demo` 行为不变。
- `dataSourceMode == "live"`：[`ProjectSession.cs`](../backend/Hmi.Server/ProjectSession.cs) 按设备/测点所属通道分区下发：`beckhoff-ads` 进入 `AdsHostedService` + `AdsPollingPlan`；`modbus-tcp` 进入 `ModbusHostedService` + `ModbusPollingPlan`；显式启用的 `simulator` 设备测点进入 `SimulatorDriver.ConfigureLiveNonDriverTags`。轮询变更时先取消旧任务并释放旧句柄，再启动新计划；`ApplyAdsAsync` / `ApplyModbusAsync` 仅按各自 plan 的设备与 `tagIds` 作用域写入 `InMemoryTagStore`，任一设备停用、停机、断线或重配只影响自身 owner，不清零也不阻塞其余协议。同一工程与同一画面可同时混绑三类设备测点。

### 3.2 原生 ADS 先行状态门控与符号版本重建

`AdsPoller` 在每个采集周期**先调用 `ReadStateAsync`，再决定是否读取句柄**：

1. **仅 `AdsState == Run`（raw `5`）允许发布 `good`**。PLC 端口读取到 `Stop`（raw `6`）、`Config`（raw `15`）、`Error` 等非运行态时，立即尽力释放句柄，将本设备全部测点发布为 `(null, "bad")`、清空数值测点 `ContinuityId` 使实时小趋势断开、通过 `InMemoryTagStore` 写入历史断点，并保留已有活跃报警（不误清除）；设备状态置 `plc_stopped`。若 PLC 端口不可达或通信失败（例如系统切 `Config (15)` 时端口 `851` 报 `TargetPortNotFound (0x6)`），按传输异常置 `disconnected` 并失效本设备全部测点。停机周期不执行 `SumHandleRead`（离线复杂树验证 `sumReadCallsDuringStopCycle = 0`）。
2. **`SymbolVersion` 变化自动重建句柄**：在线下载/热改代码导致 `SymbolVersion` 改变，或读取返回句柄失效类错误（`DeviceSymbolNotFound`、`DeviceInvalidSize`、`DeviceSymbolVersionInvalid`、`DeviceSymbolNotActive`、`DeviceInvalidGroup`、`DeviceInvalidOffset`）时，安全释放旧句柄并重新解析/注册有效句柄；已消失或改型的符号单独标 `bad` 并输出结构化问题，不拖垮其余有效点位。
3. **传输异常与重连**：连接失败或通信超时按指数退避重试，设备置 `disconnected` / `retrying` 并失效本设备全部测点；恢复后重新连接、重建句柄并按新值判断报警。
4. **批量读取**：正常态按 `readBatchSize`（缺省 `250`，可在 `1..1000` 配置）切分，经 `CreateVariableHandles` + `SumHandleRead`（底层 `ADSIGRP_SUMUP_READEX2`）批量读取，按原始类型定长解码。

### 3.3 与 Phase 7 Modbus TF6250 停机局限的对比

Phase 7 实测已证实：**仅停 PLC 851（`AdsState = 6`）而系统与 TF6250 保持运行时，TF6250 仍持续返回冻结的旧寄存器值**，通信应答与业务变量无法识别 PLC 已停机；只能依赖 `device.modbus.heartbeat` 心跳看门狗（本轮实测约 `+3359 ms` 判 `stale`，且需 PLC 主动递增心跳寄存器、配置心跳点位），未配置心跳时存在把冻结旧值当 `good` 落库的风险（见 [`twincat-readonly.md`](twincat-readonly.md)）。

原生 ADS 直接读取运行时 `AdsState` 并前置门控，**无需 PLC 侧心跳寄存器或 `MEMCPY` 寄存器映射**：本机实测仅停 PLC 851 在 **`983 ms`** 内检出 `plc_stopped` 与全部 `(null, "bad")`，持续停机 `12.182 s` 内 0 条陈旧 `good` 采样；系统切 `Config (15)` 时 PLC 端口 `851` 返回 `TargetPortNotFound (0x6)`，`1782 ms` 内检出 `disconnected` / `bad`。该机制从协议层根治了 Phase 7 的停机假数据局限。

## 四、本机真实 TwinCAT 4026.27 `UmRT_Default` 9 变量实测（`WP-8-07B`）

实测环境：TwinCAT 3.1 Build `4026.27`，用户态运行时 `UmRT_Default`，TwinCAT OS (x64)，`Release` 配置；ADS 目标 `local:851`；.NET 10.0；HMI 服务与本地 Modbus TCP 只读测试桩绑定临时本地端口；无头 Chromium `1440×900`；TF6250 全程保持暂停（`tf6250-modbus-tcp.xml.HMI-P7B3-paused` 未改动，TCP `502` 全程关闭）。`TrialPLC` 在 `UmRT_Default` 部署 9 变量 `HmiTrial`（`{attribute 'qualified_only'}`），任务周期 `10 ms`、`80 s` 循环四阶段（每段 `20 s`），**零 `MEMCPY` 寄存器映射**；编译状态 `vsBuildStateDone`、`lastBuildInfo = 0`。源码与编译产物 SHA-256 记录于 `plcTrialArtifact`，四阶段对照见 `browserUiWalkthrough.multiProtocolScreenAndStages`。

### 4.1 四阶段 9 变量实测对照

| 符号路径 | PLC `rawType` | HMI `dataType` | 阶段 1（`0–20 s`） | 阶段 2（`20–40 s`） | 阶段 3（`40–60 s`） | 阶段 4（`60–80 s`） |
|---|---|---|---|---|---|---|
| `HmiTrial.Run` | `BOOL` | `bool` | `false` | `true` | `true` | `true` |
| `HmiTrial.SignedValue` | `INT` | `int16` | `-1234` | `2345` | `2345` | `2345` |
| `HmiTrial.Speed` | `UINT` | `uint16` | `1500` | `40001` | `40001` | `40001` |
| `HmiTrial.NetCount` | `DINT` | `int32` | `-1234567` | `7654321` | `7654321` | `7654321` |
| `HmiTrial.Count` | `UDINT` | `uint32` | `305419896` | `2309737967` | `2309737967` | `2309737967` |
| `HmiTrial.Temp` | `REAL` | `float32` | `25.0` | `37.5` | `90.0` | `78.0` |
| `HmiTrial.Heartbeat` | `UINT` | `uint16` | 每 `10 ms` +1 | 每 `10 ms` +1 | 每 `10 ms` +1 | 每 `10 ms` +1 |
| `HmiTrial.PreciseEnergy` | `LREAL` | `float64` | `123456.789012` | `234567.890123` | `345678.901234` | `456789.012345` |
| `HmiTrial.StatusText` | `STRING(64)` | `string` | `STAGE_1_IDLE` | `STAGE_2_WARMUP` | `STAGE_3_ALARM` | `STAGE_4_COOL` |

四个阶段中 9 个测点在直连 ADS `851`、上位机 `/api/tags` 与正式画布之间逐项一致（`allNineMatchDirectAds = true` 4/4 阶段），`LREAL` 保留 6 位小数精度、`STRING(64)` 原样显示；同屏 `mb-stub`（本地 Modbus TCP 只读测试桩：`MbStub.Online` / `Voltage` / `Tick`）与 `sim-aux`（`simulator`：`SimAux.Ready` / `Power`）四阶段均 `good` 且持续刷新。完整三协议工程经 `Hmi.Cli check` 校验 `0 error(s), 0 warning(s)`。

### 4.2 真实浏览器 `1440×900` 走查

- `engineer` 角色登录，顶栏显示 `现场只读` 徽章；`live` 模式下仿真面板不可用，画面写入控件数为 `0`，全流程 `pageErrors = []`。
- 新建 ADS 设备 `tc-ads`，填入未授权示例目标 `192.0.2.99.1.1:851`（RFC 5737 文档示例地址）点击「测试连接」：命中 HTTP `403 ADS_TARGET_NOT_ALLOWED`，仅在表单内联报错并提示检查 `HMI_ADS_TARGETS`，**点表管理弹窗保持打开、未踢出**。改填授权目标 `local:851` 再测：HTTP `200`，`reachable = true`、`adsState = Run`（raw `5`）、`symbolVersion = 1`、`symbolCountEstimate = 6`、`latencyMs = 3`，界面显示运行态。
- 点击「浏览 PLC 变量树」：默认勾选隐藏系统变量（顶部统计 `总计 6 可见 4 可绑定 0 已隐藏系统变量 2`，对应 6 个顶层根中隐藏 2 个系统根；展开 `HmiTrial` 后 9 子项）；勾选全部 9 变量，双显类型正确（`bool · BOOL`、`int16 · INT`、`uint16 · UINT`、`int32 · DINT`、`uint32 · UDINT`、`float32 · REAL`、`uint16 · UINT`、`float64 · LREAL`、`string · STRING(64)`）；首次导表预览 `新增 9 / 保留 0 / 冲突 0 / 不支持 0`，保存成功。
- 手工为 `HmiTrial.Temp` 补全中文名 `试验温度（ADS实测）`、单位 `℃`、高限报警（高限 `80`、死区 `1`、延时 `3 s`、`priority = high`）与 `5 s` 定时历史后，**经变量树重导同一批 9 变量**：9/9 标注「已绑」，预览返回 `新增 0 / 保留 9 / 冲突 0 / 不支持 0`，中文名、单位、报警与历史配置全部保留（`manualFieldsPreservedIntact = true`）。
- 运行态 `/api/devices/status` 同屏返回三协议设备：`mb-stub = connected`、`sim-aux = simulated`、`tc-ads = connected`（`adsState = Run`、`symbolVersion = 1`、`activeHandleCount = 9`、`batchCount = 1`、`lastCycleMs = 5`）。

### 4.3 停机、配置模式与单协议断线隔离

| 场景 | 触发与实测 | ADS 与其它协议表现 |
|---|---|---|
| A · 仅停 PLC `851`（`AdsState = 6`，系统保持 `Run = 5`） | 系统 `Temp = 90.0 ℃` 触发高温报警并落盘历史后停机；停机检测 `983 ms`；停止持续 `12.182 s`；恢复 `827 ms` | `tc-ads` 转 `plc_stopped`（`adsState = Stop`），9 点全转 `(null, "bad")`；停机期陈旧 `good` 历史 `0` 条，写入 `1` 条 `bad` 缺口行，恢复后再写入 `1` 条 `good`；报警保持 `active_unack`（`alarmId = 4`）；同屏 `mb-stub` 保持 `good` 且心跳 `Tick` 由 `198` 增至 `217`，`sim-aux` 保持 `good`；恢复后 9 句柄重建并 `connected`；历史弹窗推导 CSV 共 `58` 行（`57` 行数据），保留 `good → bad → good` 缺口（如 `12:03:10.892` 的 `90 good`、`12:03:13.450` 的空值 `bad`、`12:03:25.648` 的 `90 good`） |
| B · TwinCAT 切 `Config (15)` | 系统端口 `10000` 为 `Config`（raw `15`），PLC 端口 `851` 不可达并报 `TargetPortNotFound (0x6)`；`1782 ms` 内检出全部 `bad`；恢复 `Run` 后 `2790 ms` 自动复原 | `tc-ads` 转 `disconnected`，消息为 `读取 PLC ADS 状态失败：TargetPortNotFound (0x6)。`，9 点全转 `(null, "bad")`；同屏 `mb-stub` 保持 `good` 且 `Tick` 由 `233` 增至 `242`，`sim-aux` 保持 `good`；恢复后 `connected` 且 `activeHandleCount = 9` |
| C · 仅停本地 Modbus TCP 测试桩 | 桩下线后 `1280 ms` 内 `mb-stub` 判 `disconnected` / 全部 `(null, "bad")`；重启桩后 `1747 ms` 恢复 `connected` | 真实 ADS `tc-ads` 9 点保持 `good` 且 `Heartbeat` 由 `130` 增至 `463`，`sim-aux` 保持 `good`；桩侧只读核查写请求总数 `0`，重启窗口 `2` 条请求全为读（`FC02` 1 条、`FC04` 1 条），异常 `0` |

### 4.4 四角色拒写与物理零写入核验

隔离副本中对 `live` 模式四角色逐项下发写指令，6 个请求全部拒绝且写入 SQLite `audit_logs`：`sqliteAuditRowCount = 6`、`sqliteAuditMatchedAllRequests = true`、`apiAuditRowCount = 6`。

| 角色 | 目标点 | HTTP | 结果码 | `result` |
|---|---|---:|---|---|
| `anonymous` | `HmiTrial.Run` | `401` | `AUTH_REQUIRED` | `rejected_auth` |
| `viewer` | `HmiTrial.Run` | `403` | `FORBIDDEN` | `rejected_auth` |
| `operator` | `HmiTrial.Run` | `400` | `READ_ONLY` | `rejected_validation` |
| `operator` | `TestCmd.Start` | `400` | `CONFIRMATION_REQUIRED` | `rejected_validation` |
| `engineer` | `TestCmd.Start` | `503` | `DRIVER_UNAVAILABLE` | `driver_error` |
| `admin` | `TestCmd.Start` | `503` | `DRIVER_UNAVAILABLE` | `driver_error` |

反射核验：接口 `Hmi.Runtime.Ads.IAdsReadOnlyClient` 方法为 `ConnectAsync`、`CreateVariableHandlesAsync`、`LoadSymbolsAsync`、`ReadStateAsync`、`ReleaseVariableHandlesAsync`、`SumHandleReadAsync`；实现 `Hmi.Runtime.Ads.TwinCatAdsReadOnlyClient` 公开方法为上述六个加 `DisposeAsync`；`writeOrControlMethodsFound = []`、`strictlyReadOnly = true`。

### 4.5 真机 9 点 `SumHandleRead` 延迟（3 轮预热 + 30 轮实测）

本机真实 `local:851`、`AdsState = Run`、`SymbolVersion = 1`、9 个句柄 1 批读取：

| 指标 | 实测值 |
|---|---|
| 连接 `ConnectAsync` | `72.1164 ms` |
| 读取状态 `ReadStateAsync` | `35.0761 ms` |
| 符号扫描与建树 | `192.8742 ms`（顶层可见 `4`、隐藏系统 `2`、`HmiTrial` 子项 `9`） |
| 9 句柄创建 / 释放 | `21.052 ms` / `8.4428 ms` |
| `SumHandleRead`（30 轮，含解码） | 均值 `3.354 ms`；Min `0.6484 ms`；P50 `1.0529 ms`；P95 `7.9029 ms`；Max `31.6857 ms` |

30 轮原始样本逐条记录于 `live-verification.json` 的 `realHardwareAdsLatency.sumHandleReadMs.samples`。

## 五、复杂工程与 100 / 500 / 1,000 / 5,000 点性能基准（`WP-8-07A`）

全部指标来自离线可复现基准 [`bench-metrics.json`](../tools/twincat-ads-bench/results/bench-metrics.json)，运行环境 `net10.0` / `.NET 10.0.14` / Windows x64 / 12 逻辑处理器，全程**未接触任何 TwinCAT 服务、ADS 端口、TcXaeShell 进程或物理 PLC**（`liveTwinCatValidation.status = "not-run"`）。后端采集基准使用真实 `AdsSymbolTreeBuilder`、`AdsPollingPlan`、`AdsPoller`、`AdsValueDecoder` 与 `InMemoryTagStore`，传输层为可控高保真内存 `IAdsReadOnlyClient`；不含历史库、报警与 SignalR 推送。只读样本完整性 `readOnlyIntegrity.identical = true`：外部 `Untitled3_TC3`（`140` 文件 / `3,170,175` 字节）、历史 `东方电气上位机_200423`（`299` 文件 / `48,324,454` 字节）与 `界面截图`（`8` 文件 / `6,809,149` 字节）前后树 SHA-256 一致；临时 `.tmc` 副本目录已删除（`tempCopyDeleted = true`、`tempDirectoryRemoved = true`）。

### 5.1 `Untitled3_TC3` 隔离 `.tmc` 副本符号树

| 指标 | 实测结果 |
|---|---|
| `.tmc` 结构 | `DataTypes = 46`、DataArea 符号 `117`、顶层根 `6`、原始叶子 `3,019`（系统 `81` + 用户 `2,938`） |
| 顶层懒加载 | 系统过滤开启：总计 `6` / 可见 `4` / 隐藏 `2`，`4.8947 ms`；关闭过滤：总计 `6` / 可见 `6`，`0.0762 ms` |
| 全展开 | 系统过滤开启：可绑定叶子 **`2,938`**、最大嵌套深度 **`6`**，`51.923 ms`；关闭过滤：可绑定 `3,012`（系统隐藏可绑定 `74`），`4.8416 ms` |
| 全展开叶子类型（过滤开启） | `LREAL 2218`、`BOOL 288`、`UINT 149`、`REAL 138`、`INT 126`、`WORD 12`、`UDINT 4`、`BIT 2`、`STRING(64) 1` |
| 不可绑定原始类型样本 | `rawLeafTypeDistribution` 记录 `DT 1`、`ITComObjectServer 1`、`LINT 1`、`OTCID 4` 等不可直绑类型 |
| `qualified_only` GVL | 根 `global_variable`：`179` 叶子（如 `global_variable.A_fix[1]`..`[3]`） |
| `1-based` 数组 | `global_variable.A_fix` `[1..3]`（3 元素）；`PLC_PRG.AL` `[1..6]`（6 元素）；`PLC_PRG.ob1.relative` `[1..3,1..6]`（`18` 元素，含 `[1,1]`、`[1,6]`、`[3,6]`） |
| 搜索 `PoseObserver` | 命中 `3`（`PLC_PRG.ob1/ob2/ob3`），5 次中位耗时 `3.5593 ms`（最小 `3.3788 ms`） |

将全部 `2,938` 个可绑定叶子编译为真实 ADS 轮询计划（`readBatchSize = 250`、`12` 批）运行：`3` 个正常周期全部 `good`；切 `Stop`（`AdsState = 6`）后 `planDeviceState = plc_stopped`、`2,938` 点全转 `(null, "bad")`、`2,647` 个数值点连续性清空、停机周期 `SumHandleRead` 调用 `0` 次；恢复 `Run`（raw `5`）后 `2,938` 点全恢复 `good`，`2,647/2,647` 数值点连续性 ID 递增；`planActiveHandleCount = 2,938`，清理时句柄全部释放（`handlesReleasedOnCleanup = true`、`clientDisposeCount = 1`、`noTwinCatNetworkUsed = true`）。

### 5.2 非破坏性重复导入（`Untitled3_TC3` 全量叶子）

保留字段契约为 `name`、`unit`、`alarm`、`history`（预览层扩展保留 `id/name/group/access/unit/format/initialValue/initialQuality/alarm/history`）：

| 场景 | 选中符号 | 已有保留 | 新增 | 类型冲突 | 不支持 | 手工点/字段核对 | 冲突未改动 | 校验错误 | 耗时 |
|---|---:|---:|---:|---:|---:|---|---:|---:|---:|
| 干净重导 | `2,938` | `2,938` | `0` | `0` | `0` | `120` 点 / `480` 项全部保留 | `0` | `0` | `9.5928 ms` |
| 混合重导 | `2,938` | `2,886` | `40` | `12` | `0` | `120` 点 / `480` 项全部保留 | `12` | `12` | `4.544 ms` |

类型冲突显式暴露并原样保留既有测点，绝不静默强转。

### 5.3 100 / 500 / 1,000 / 5,000 点引擎基准

方法：按缩比台同构比例混合类型（`LREAL 65%`、`BOOL 12%`、`UINT 8%`、`INT 6%`、`REAL 5%`、`WORD 2%`、`UDINT 1%`、`STRING(64) 1%`），`readBatchSize = 250`，每档 5 轮预热 + 100 轮实测；`zeroLatencyEngine`（零传输时延，纯后端引擎）与 `simulatedLanRtt`（每 `SumHandleRead` 批次注入 `0.5 ms` 模拟 RTT，独立一轮）分列，不混报；全部验证 `goodCount = 点数`、`badCount = 0`、`activeHandleCount = 点数`、清理释放句柄。

| 点数 | 批次数 | 零时延 均值 / P95 / P99（`ms`） | 模拟 `0.5 ms/批` RTT 均值 / P95（`ms`） | ≤50 ms 达标（100 轮） |
|---:|---:|---|---|---|
| 100 | 1 | `0.3975 / 0.5148 / 1.1769` | `0.6791 / 0.7995` | `100/100` |
| 500 | 2 | `0.388 / 0.5742 / 0.9793` | `1.4192 / 1.6129` | `100/100` |
| 1,000 | 4 | `0.708 / 1.1742 / 1.7769` | `2.7961 / 3.5554` | `100/100` |
| 5,000 | 20 | `3.6468 / 5.3966 / 5.8786` | `13.9706 / 16.4077` | `100/100` |

| 点数 | 建树 / 建树+句柄注册 / plan 构建（`ms`） | 首轮句柄创建 / 首轮周期（`ms`） | `SymbolVersion` 变更重建（`attempt→reload` / `recovery`，`ms`） | 全部句柄失效重建（`attempt→reload` / `recovery`，`ms`） |
|---:|---|---|---|---|
| 100 | `0.2132 / 0.2308 / 0.1731` | `0.0176 / 0.5428` | `0.2306 / 0.3274` | `0.4994 / 0.5819` |
| 500 | `0.7472 / 0.8174 / 0.5237` | `0.0702 / 0.5384` | `0.3108 / 0.5996` | `0.397 / 0.6605` |
| 1,000 | `2.202 / 2.3512 / 0.719` | `0.1492 / 1.1142` | `0.5613 / 1.1767` | `0.4473 / 0.9767` |
| 5,000 | `1.7267 / 2.2127 / 38.2336` | `0.486 / 17.4602` | `1.1712 / 5.6215` | `1.4067 / 3.913` |

句柄重建为每场景 5 轮探针中位耗时，逐轮原始样本与 `clientHandleLifecycleMs` 见 JSON `handleRebuild`。

| 点数 | GC 堆前 → 后 / 增量（`MB`） | Working Set 前 → 后 / 增量（`MB`） | Gen0 / Gen2 回收 |
|---:|---|---|---|
| 100 | `2.3852 → 2.3853 / +0.0001` | `68.1328 → 68.7266 / +0.5938` | `2 / 2` |
| 500 | `3.1543 → 3.1547 / +0.0004` | `68.5469 → 70.0859 / +1.5391` | `5 / 2` |
| 1,000 | `4.1397 → 4.141 / +0.0014` | `69.5234 → 67.4688 / -2.0547` | `9 / 2` |
| 5,000 | `10.5454 → 10.5606 / +0.0152` | `79.832 → 78.9844 / -0.8477` | `41 / 3` |

### 5.4 离线多协议隔离（1,000 ADS + 300 非 ADS）

`multiProtocolIsolation`：真实 `InMemoryTagStore` 中同时存在 `1,000` 个 ADS 点（其中 `870` 个数值点、`4` 批）、`150` 个 `SimulatorDriver` 点与 `150` 个模拟 Modbus owner 点。ADS 切 `Stop`（raw `6`）后：`1,000` 个 ADS 点全转 `(null, "bad")`，`870` 个数值点连续性清空；其余 `300` 点保持 `300/300 good`、被改动数 `0`。恢复 `Run`（raw `5`）后：ADS `1,000` 点恢复 `good`，`870/870` 数值点连续性 ID 严格递增，其余 `300` 点仍保持 `good`、被改动数 `0`。清理时释放句柄、`clientDisposeCount = 1`。

### 5.5 前端虚拟树 5,000 / 10,000 节点微基准

Node 转译真实 [`adsTree.ts`](../frontend/src/tags/import/adsTree.ts)（未修改源码），使用生产常量 `rowHeight = 32`、`viewportHeight = 360`、`overscan = 8`，500 次按行对齐随机滚动采样：

| 节点数 | 根 / 展开路径 | 展平中位耗时（均值 / P95，`ms`） | 滚动窗口均值 / P95（`ms`） | 最大挂载行数 |
|---:|---|---|---|---:|
| 5,000 | `50 / 200` | `1.8268`（`2.1292 / 3.0825`） | `0.00098 / 0.0013` | `28` |
| 10,000 | `100 / 400` | `3.2615`（`3.5048 / 5.4942`） | `0.000798 / 0.0008` | `28` |

`flattenRowCountsMatch = true`、`maxMountedRowsSameAcrossSizes = true`、`constantWindowBounded = true`、`rowsScaleWithNodes = false`：最大挂载行数在两档节点规模下恒定 `28`，不随节点数线性增长（顶部/中部/底部样本为 `20 / 28 / 20`，5,000 节点均值 `27.95`、10,000 节点均值 `28`）。

## 六、使用限制、默认环境还原与脱敏边界

- **白名单必须显式配置**：默认 `HMI_ADS_TARGETS` 为空时 fail-closed，任何在线 ADS 测试（`POST /api/ads/test`）、在线变量树扫描（`POST /api/ads/symbols`）与后台轮询均被拒绝（`403 ADS_TARGET_NOT_ALLOWED` / `blocked`）；离线导表预览（`POST /api/tags/import/ads-preview`）仅读取请求体与工程点表、不触发 ADS 网络连接，仍须满足开发模式与工程师/管理员权限校验。生产环境中上述接口均仅限开发模式的工程师/管理员，运行态不提供越权探测入口；`targetHost` 仅作备注，不能替代白名单。变量树默认隐藏系统变量，可手动切换；不可绑定类型与未展开复合体必须按显式诊断处理，不得静默截断或强转。
- **本机 `UmRT` 非硬实时**：本轮真机结果来自本机 TwinCAT 4026.27 用户态运行时 `UmRT_Default`，不保证硬实时或确定性执行；`30` 轮 `SumHandleRead` 延迟与 `983 ms` 停机检出时间仅代表本机隔离环境，不能作为现场控制时序或安全联锁保证。现场实体硬件、现场点表/网络、跨机生产部署与受控物理写控制**均尚未开展**；Phase 8 全程严格只读，零物理写入。
- **默认环境 100% 还原**：`WP-8-07B` 验收结束后 `UmRT_Default` 还原至 `Config (15)` 空工程：系统端口 `10000` 为 `Config`（raw `15`）、PLC 端口 `851` 不可达（`TargetPortNotFound`）、TCP `502` 不监听、临时测试端口关闭；`CurrentConfig.xml`、`TcRegistry.xml` 与 `tf6250-modbus-tcp.xml.HMI-P7B3-paused` 三份 XML 基线 SHA-256 前后一致，配置目录 `13` 个文件；临时启动目录与额外元数据已清理（`bootPlcDirectoryRemoved = true`、`bootCurrentConfigDirectoryRemoved = true`、`bootExtraMetadataRemoved = true`），`restoredIdentically = true`；自动化仅终止自己临时启动的隔离 `TcXaeShell`（`lingeringSpawnedTcXaeShellCount = 0`），未触碰用户 IDE 进程；临时工作目录已清理（`temporaryWorkspaceCleaned = true`）。
- **只读样本完整性**：`WP-8-07A` 三处只读样本前后树哈希 100% 一致（`readOnlyIntegrity.identical = true`）；`WP-8-07B` 部署前与还原后再次核验外部 `Untitled3_TC3`、`东方电气上位机_200423/`、`界面截图/`、`projects/dec-12mw-demo/screens/main-power.json` 与 `tools/twincat-ads-bench/results/bench-metrics.json` 的 SHA-256 逐字节一致（`allSamplesIdenticalBeforeAndAfter = true`）。全部哈希与前后快照见 `live-verification.json` 的 `environmentRestorationAndIntegrity`。
- **脱敏边界**：本文与 `bench-metrics.json`、`live-verification.json` 均不含本机用户名、个人绝对路径、主机名或真实局域网 IPv4；示例仅使用 `local:851`、`127.0.0.1.1.1` 等合法 AmsNetId、无效占位 `0.0.0.0.0.0` / `255.255.255.255.255.255` 及 RFC 5737 文档示例 `192.0.2.99.1.1:851`；外部只读样本仅记录文件计数与哈希摘要，隔离 `.tmc` 临时副本已删除。

以上结论仅限本机隔离试验端、离线高保真基准与 9 变量只读验证；现场实体硬件、真实生产网络与受控写入均尚未开展。
