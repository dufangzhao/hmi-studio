# 跨阶段整体架构设计：TwinCAT ADS + 多协议混合上位机平台

> 调研依据：[`research/ads-sdk-and-suobitai.md`](research/ads-sdk-and-suobitai.md)

## 1. 总体分层架构

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Frontend (React + Vite + X6)                                               │
│  TagManager / 设备管理 / ADS 在线变量树导入器 / 离线 .tmc 同步视图(P9)        │
│  Modbus 位解析与倍福代码生成器(P10) / 运行态监控画布 + 趋势 + 报警 + 受控面板(P11)│
└───────────────────────────────▲─────────────────────────┬──────────────────┘
                                │ Snapshot / SignalR/SSE  │ REST API (RBAC)
┌───────────────────────────────┴─────────────────────────▼──────────────────┐
│ Hmi.Server (.NET 10)                                                       │
│  ProjectSession（按 tag.deviceId 路由多驱动 + 写锁/模式管控）                 │
│  TagEndpoints / AdsEndpoints / SyncEndpoints(P9) / CodegenEndpoints(P10)   │
├────────────────────────────────────────────────────────────────────────────┤
│ Hmi.Runtime                                                                │
│  InMemoryTagStore（按 tagId 所有权隔离实时值、质量码、ContinuityId 断点）      │
│  ┌──────────────────┬──────────────────┬──────────────────┐                │
│  │ AdsHostedService │ModbusHostedService│ SimulatorDriver  │                │
│  │ (Beckhoff.TwinCAT│ (ModbusTcp)      │ (仅驱动启用中的   │                │
│  │  .Ads SumHandle) │                  │  simulator 设备) │                │
│  └────────┬─────────┴────────┬─────────┴──────────────────┘                │
│           │ HMI_ADS_TARGETS  │ HMI_MODBUS_TCP_TARGETS                      │
│           │ 白名单校验        │ 白名单校验                                   │
│  HistorianCollector（统一采样） / AlarmEngine（断线保留原有活跃报警）          │
│  CommandGateway（P8-P10 live 模式保持 503 只读保护；P11 受控写入网关）         │
├────────────────────────────────────────────────────────────────────────────┤
│ Hmi.Core & schemas/                                                        │
│  Models.cs / TagCandidateValidation / ModbusMapping / TwinCatSync / Codegen│
│  schemas/tags.schema.json (Draft 2020-12 单一契约基线)                      │
└────────────────────────────────────────────────────────────────────────────┘
```

## 2. 核心设计决策一：PLC 类型与 HMI 类型两层分离

针对“点表应沿用现有 HMI 类型还是直接改用 `BOOL` / `WORD` / `LREAL` 等 PLC 类型”问题，架构结论如下：

1. **保持 `tag.dataType`（HMI 规范类型）稳定不变**：
   - `schemas/tags.schema.json` 第 94 行的 `dataType` 枚举（`bool`, `int16`, `uint16`, `int32`, `uint32`, `float32`, `float64`, `string`）继续作为全平台控件、报警上下限、历史曲线、公式换算与 AI 自动出图的统一契约。
   - 理由：一套 HMI 画面会同时挂载来自 TwinCAT ADS、Modbus TCP 与本地仿真器的点位，控件与数据库不应绑定到某一家 PLC 厂商的类型命名。
2. **在协议地址对象中原生保存 `rawType`（PLC 原始类型）并在界面双显**：
   - 新增 `address.ads.rawType`（如 `BOOL`、`BIT`、`BYTE`、`WORD`、`DWORD`、`SINT`、`USINT`、`INT`、`UINT`、`DINT`、`UDINT`、`REAL`、`LREAL`、`STRING(64)`），与现有的 `address.modbus.rawType` 并列。
   - 点表管理、导入预览和在线变量树默认**双栏或合栏展示**（例如 `float64 · LREAL`、`uint16 · WORD`、`bool · BOOL`），既不丢失倍福现场工程师熟悉的原名，又保持 HMI 下游全链路兼容。
3. **无损映射表与显式拒绝策略**：
   - **支持映射**：`BOOL`/`BIT` → `bool`；`SINT`/`INT` → `int16`；`USINT`/`UINT`/`BYTE`/`WORD` → `uint16`（对 `BYTE`/`WORD` 附加位串/无符号标识，后续在 Phase 10 支持拆位）；`DINT` → `int32`；`UDINT`/`DWORD` → `uint32`；`REAL` → `float32`；`LREAL` → `float64`；`STRING(N)` → `string`。
   - **显式拒绝静默截断**：`LINT`、`ULINT`、`LWORD`（JavaScript 双精度浮点仅 53 位精确整数，直接转数值存在静默丢精度风险）、未展开的 `STRUCT`/`ARRAY`/`FB` 父节点、`TIME`/`TOD`/`DATE`（除非在后续扩展中明确约定毫秒整型/ISO 格式化），导入与校验阶段明示不可直映射原因，不静默截断。

## 3. 核心设计决策二：单工程多协议混跑与旧工程兼容

- **旧工程（`dataSourceMode == "simulator"`）**：行为 100% 不变，由 `SimulatorDriver` 全量驱动，保证历史项目及 `dec-12mw-demo` 零变化。
- **现场/混合工程（`dataSourceMode == "live"`）**：
  - 废除“一旦 `live` 就彻底屏蔽非 Modbus 设备”的全局逻辑（现 `ProjectSession.cs:61,190-208` 与 `ModbusPollingPlan.cs:50`）；
  - 改为**按设备协议分流**：同一工程可同时配置 `ads-plc1`（`beckhoff-ads`）、`mb-meter`（`modbus-tcp`）与 `sim-aux`（`simulator`，可按需启用模拟辅助量）；
  - **独立写入与状态隔离**：`InMemoryTagStore` 允许各驱动按自己负责的 `tagIds` 增量写入实时快照，互不清零；某一台设备断线或进入 PLC Stop，仅影响该设备所属测点（值置 `null`、质量 `bad`、`ContinuityId` 递增形成曲线断点，且不清空未确认报警），同画面上的其他正常设备与模拟器测点照常刷新；
  - **写安全不放松**：`dataSourceMode == "live"` 在 Phase 8–10 期间依然强制锁定物理控制写入口（前后端双重保护）。

## 4. Schema 跨阶段演进总表（全部保持可选新增，零破坏）

| 阶段 | Schema 扩展位置 | 新增字段 / 枚举 | 兼容策略 |
|---|---|---|---|
| **Phase 8** | `schemas/tags.schema.json` | `device.protocol` 增加 `"beckhoff-ads"`；新增 `device.ads`（`amsNetId`, `adsPort`, `targetHost?`, `timeoutMs?`, `readBatchSize?`）；新增 `tag.address.ads`（`symbolPath`, `rawType`, `arrayLowerBound?`, `stringLength?`） | 仅在 `protocol == "beckhoff-ads"` 或存在 `address.ads` 时校验；老点表无需任何迁移 |
| **Phase 9** | `schemas/tags.schema.json` | 可选 `tag.sourceMeta`（`origin`: `ads-online` / `tmc` / `tpy` / `tcgvl` / `xml` / `manual`, `plcProject?`, `pouPath?`, `rawComment?`, `symbolVersion?`, `syncedAt?`） | 全可选字段，供增量 Sync 对账而不破坏手改标签/报警/绑定 |
| **Phase 10** | `schemas/tags.schema.json` | `tag.address.modbus` 增加可选 `bitOffset`（`0..15`）与 `bitMask?`，仅在配合整型寄存器使用时生效 | `bitOffset` 缺省视为按整字解析，现有 Modbus 工程行为不变 |
| **Phase 11** | `schemas/tags.schema.json` & `project.schema.json` | 扩展写功能码 / ADS 写授权字段（`writeSpec`、`interlockRef`、`confirmPolicy`） | 默认缺省禁止写，需显式声明且仅在受控开关启用后生效 |

## 5. ADS SDK 与性能工程边界

- **依赖库**：`Beckhoff.TwinCAT.Ads` 7.0.x（目标选用 NuGet 稳定版如 `7.0.453`，MIT 协议，支持 `net10.0`）。
- **连接与安全校验**：后端建立 `AdsTcpTargets` / `AdsTargets` 白名单模块（环境变量 **`HMI_ADS_TARGETS`**，对称 `HMI_MODBUS_TCP_TARGETS`），禁止从工程配置向白名单外任意 IP/AmsNetId/Port 建连或扫描符号表。
- **高密度工程应对（依据 `Untitled3_TC3` 实测 `2,938` 叶子、深度 `6`）**：
  - 浏览阶段：支持 `VirtualTree` 分层/懒加载及系统变量过滤（默认隐藏 `TwinCAT_SystemInfoVarList`、`__System` 等，提供开关可切换），防止一次性展开 5,000+ DOM 节点卡顿；
  - 采集阶段：采用句柄缓存 + `SumHandleRead` 分批读取（单批默认可配如 250–500 个变量，异常自动退避与部分句柄降级诊断）+ `ReadState`/`SymbolVersion` 变更感知自动重建句柄；
  - 验收阶段必须给出 **100 / 500 / 1,000 / 5,000 点位** 吞吐、CPU、内存与断线响应实测基准。
