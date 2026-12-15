# Phase 8 · ADS 只读通信、设备管理与变量树导入

> 所属总任务：[`12-15-twincat-ads-roadmap`](../12-15-twincat-ads-roadmap/prd.md)  
> 启动前置门禁：须在 [`12-14-phase7-twincat-tf6250`](../12-14-phase7-twincat-tf6250/prd.md) 完成观察后收口（含 [`G-P7-2`](../12-14-phase7-twincat-tf6250/implement.md) 暴露的问题整改并通过 `APPROVE`）且用户确认后，方可执行 `task.py start`。

## Goal

为平台引入原生的 **Beckhoff TwinCAT ADS 只读通信栈**（基于 `Beckhoff.TwinCAT.Ads`），使用户无需在 PLC 中手写 `MEMCPY` 寄存器映射即可：
1. 在点表管理与设备界面中新增与管理 `beckhoff-ads` 设备，检查连通性与运行时状态；
2. 通过在线变量树（支持深层嵌套 FB/结构体、`1-based`/多维数组与系统隐藏变量过滤）按需勾选并一键生成/增补标准点表；
3. 在同一工程、同一画面中稳定实现 **ADS + Modbus TCP + 启用中的 Simulator** 多协议混合实时采集；
4. 支撑 **100 / 500 / 1,000 / 5,000 测点** 规模（实测对照本机 `TrialPLC` 6 变量与 `缩比台 Untitled3_TC3` `2,938` 叶子、深度 `6` 隔离副本）的高吞吐低延迟采集，并在整个 Phase 8 严格保持**零物理写入**红线。

## Requirements

### R1 · 设备协议与安全接入边界（`beckhoff-ads`）
- 设备模型支持新增协议 `beckhoff-ads`，配置项包含 `amsNetId`（如 `127.0.0.1.1.1` 或静态路由 NetID）、`adsPort`（默认 `851`）、可选 `targetHost`（辅助显示/路由校验提示）、`pollIntervalMs`、`timeoutMs` 与 `readBatchSize`。
- 新增后端白名单环境变量 **`HMI_ADS_TARGETS`**（与现有 `HMI_MODBUS_TCP_TARGETS` 对称），约束所有后台轮询与在线连接测试/变量扫描接口只能访问授权的目标 NetID 与 Port，禁止通过工程文件或接口发起未授权扫描或外连。
- 「测试连接」与「扫描变量树」接口仅在具备工程师/管理员权限且工程模式允许扫描时放行，生产只读运行时不可越权探测。

### R2 · 两层类型映射（保留 HMI 标准类型，双显 PLC `rawType`）
- 保持现有 8 种 HMI 规范类型（`bool`, `int16`, `uint16`, `int32`, `uint32`, `float32`, `float64`, `string`）为统一画布与数据库契约；同时在 `address.ads.rawType` 原生保存 PLC 原始类型。
- 优先支持 100% 覆盖缩比台与常见 TwinCAT 工程的无损基础类型映射：
  - `BOOL` / `BIT` -> `bool`
  - `SINT` / `INT` -> `int16`
  - `USINT` / `UINT` / `BYTE` / `WORD` -> `uint16`（对 `BYTE`/`WORD` 明确标注位串语义，后续 Phase 10 开放按位拆分）
  - `DINT` -> `int32`
  - `UDINT` / `DWORD` -> `uint32`
  - `REAL` -> `float32`
  - `LREAL` -> `float64`
  - `STRING(N)` -> `string`
- 对 `LINT`、`ULINT`、`LWORD`（超出 JS `number` 53 位安全整数精度）及未展开的复合节点（`STRUCT`/`FB`/`ARRAY`/`TIME` 等），导入器与校验器必须明确标识“不支持或需展开子成员”，**严禁静默截断或错误强转**。

### R3 · 在线变量树浏览（适配深层嵌套与多维/1-based 数组）
- 通过 `AdsClient` + `SymbolLoader`（虚拟树/按需子展开）读取在线 PLC 符号表，支持：
  - 任务区与全局变量区（`GVL`、带 `{attribute 'qualified_only'}` 命名空间、`POU` / `FB` 实例）；
  - 深层嵌套结构体/功能块（验证深度 >= `6` 级，如 `PoseObserver_1` 类大结构体）；
  - 一维与二维数组，正确保留 **1-based 下界**（如 `[1..3]`、`[1..6]`）与 `0-based` 索引命名；
  - **系统变量默认隐藏开关**：默认过滤 `TwinCAT_SystemInfoVarList`、`__System`、`Global_Version`、ADS 底层内部表等系统变量，支持用户一键切换显示。
- 支持关键词搜索（按完整符号路径或原始类型）、目录/数组批量全选与按“仅展开叶子标量”估算待导入点数。

### R4 · 一键生成与非破坏性增补点表
- 选中变量后可一键生成符合 `schemas/tags.schema.json` 的规范测点（绑定目标 `deviceId`、`address.ads.symbolPath`、`address.ads.rawType`、`dataType`）。
- 若 `symbolPath` 在当前设备下已存在，默认**保护现有人工维护字段**（中文名称 `name`、工程单位 `unit`、缩放 `scale`/`offset`、报警上下限、历史开关与画面组件绑定），仅提示差异或按需更新类型/注释。

### R5 · 单工程多协议同屏混跑与旧工程兼容
- 同一工程处于 `dataSourceMode == "live"` 时，允许同时启用 `beckhoff-ads` 设备、`modbus-tcp` 设备与显式启用的 `simulator` 设备，并支持在同一画面卡片/主接线图内混绑不同设备测点。
- `dataSourceMode == "simulator"` 老工程、老点表格式及 `dec-12mw-demo` 主接线图保持 100% 行为一致。
- 一台 ADS 设备断线、PLC 进入 `Stop`/`Config` 或触发符号变更时，不得清零或卡顿同工程下 Modbus TCP 或其余正常 ADS 设备的刷新。

### R6 · 高可靠实时采集、状态识别与高并发基准
- 使用句柄注册 + `SumHandleRead`（分批合并读取，`ADSIGRP_SUMUP_READEX2`）周期采集，并监测 **PLC `AdsState`**（`Run` / `Stop` / `Config` / 断连）与 **`SymbolVersion` 变化**。（注：Phase 7 `WP-7B3-Close` 已实测证实，仅停 PLC `851` 时 TF6250 Modbus 仍持续返回最后冻结旧值，因此 Phase 8 原生 `AdsState == Run` 强制门控是解决停机假数据的根本手段。）
- 当发生断线、**PLC 停止运行（`Stop`/`Config`）**、句柄失效或部分变量读取返回 ADS 错误时：
  - 将受影响测点立即置为 `(null, "bad")`，推进 `InMemoryTagStore` 的 `ContinuityId` 保留历史曲线断点（严禁把停机/断线前的最后缓存值当成正常实时值继续上报）；
  - 保留已有活跃/未解除的高低温等报警，不误清除；
  - 在线下载导致 `SymbolVersion` 变更时自动释放旧句柄并重新解析有效符号，未找到的失效符号显式报错并将对应点标为 `bad`。
- 在 **100 / 500 / 1,000 / 5,000 点** 四档规模下（含 `缩比台 Untitled3_TC3` 隔离副本或等比例全量树基准）记录并验证采集周期耗时、CPU 占用、内存增长与端到端界面帧率。

### R7 · 严格只读安全边界（沿用并补齐 `G-P7-2` 全分支要求）
- 整个 Phase 8 在任何运行时场景下**禁止物理写入设备**；`AdsClient` 读取路径不暴露任何 Write API 调用。
- `dataSourceMode == "live"` 时，前端保持只读操控锁，后端 `CommandGateway` 对所有写指令拦截并记录审计（验收测试必须实际覆盖并验证 `READ_ONLY` / `DRIVER_UNAVAILABLE` 与权限拦截全部分支，不再仅停在格式校验分支）。
- 若启用测试用 TwinCAT 运行时，禁止擅自长期修改用户默认自动启动配置；隔离验证完毕即还原并核实监听边界与启动目录。

## Acceptance Criteria

- [ ] **A1 · Schema 与契约对齐**：`schemas/tags.schema.json`、`backend/Hmi.Core/Models.cs` 与 `frontend/src/contracts/tags.ts` 支持 `beckhoff-ads` 与 `address.ads`，存量工程与 `dec-12mw-demo` 校验零回归。
- [ ] **A2 · 安全白名单与权限门禁**：`HMI_ADS_TARGETS` 生效，未授权目标无法通过 `/api/ads/test`、`/api/ads/symbols` 或后台轮询建连；无配置或未授权写指令被 `CommandGateway` 拒绝并命中完整拒绝分支（隔离单测 + API 测试实测）。
- [ ] **A3 · 在线变量树浏览与导表**：针对运行中的 `TrialPLC` 与隔离副本部署的复杂工程（验证深度 >= `6`、`1-based` 二维数组、`{attribute 'qualified_only'}`、`>2,900` 叶子），前端变量树可过滤系统变量、按需展开、搜索并一键生成点表，二次导入不覆盖已有中文名称、单位与报警配置。
- [ ] **A4 · 本机 `TrialPLC` 真机 ADS 只读实测**：6 类标量（`BOOL`, `INT`, `UINT`, `DINT`, `UDINT`, `REAL`）及 `LREAL`/`STRING(N)` 读取精度与 `Compare` / 正式画面一致，实际 PLC 切换至 `Stop` / `Config` Mode 与断线恢复后，测点质量码立即转 `bad`（非伪造 `good`），恢复 `Run` 后自动重连且报警与历史曲线断点正确。
- [ ] **A5 · 同屏多协议混跑实测**：同一工程与同一画面同时挂载 ADS 设备、Modbus TCP 设备与模拟设备点位；断开单一 ADS 或单一 Modbus 设备时，对应点位变 `bad`，其余协议点位与画面曲线保持正常刷新。
- [ ] **A6 · 100 / 500 / 1,000 / 5,000 测点性能基准报告**：完成本地可控压测/缩比台副本实测，形成可复现基准报告（含采集周期达标率、P95 延迟、句柄重建耗时、内存波动及前端渲染表现）。
- [ ] **A7 · 只读样本保护与默认环境净空**：外部 `缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\`、本地 `东方电气上位机_200423/` 与 `界面截图/` 校验和全程一致；若临时启动过 TwinCAT 试验实例，结束前还原默认启动配置。
- [ ] **A8 · 全套门禁与独立 Codex Gate**：后端测试、前端门禁与全量端到端检查全部实测通过，并获得独立只读 Codex Gate 的首行 `APPROVE`。
