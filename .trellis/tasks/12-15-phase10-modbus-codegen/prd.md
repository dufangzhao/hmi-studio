# Phase 10 · Modbus 按位解析、自动地址规划与倍福代码生成

> 所属总任务：[`12-15-twincat-ads-roadmap`](../12-15-twincat-ads-roadmap/prd.md)  
> 前置依赖：可与 [`12-15-phase9-twincat-offline-sync`](../12-15-phase9-twincat-offline-sync/prd.md) 并行，建议在 Phase 8 多协议基座确立后推进。

## Goal

补齐老旧设备或必须走 **Modbus TCP** 场景下的工程效率闭环：支持从 16 位 `WORD`/`UINT`/`INT` 状态字按位（`bit 0..15`）无损拆出布尔报警/开关量，提供无冲突自动地址规划与「倍福 TwinCAT 推荐参数模板」，并由**同一份上位机点表**一键生成可直接复制/导入 TwinCAT 3 的全局变量声明（`GVL`）与 PLC Structured Text（`MEMCPY` / Coil 赋值）映射程序，彻底告别人工算偏移与手写映射代码。

## Requirements

- **R1 · Modbus 寄存器按位解析 (`bitOffset: 0..15`)**
  - 当 Modbus 点位 `dataType == "bool"` 且读取区域为寄存器（`holding` / `input`、`uint16` / `int16` 字）时，支持配置 `bitOffset`（`0` 到 `15`，LSB=`0`），运行时从单个寄存器字节解码后按位抽取布尔值。
  - 地址冲突检测器支持识别“多布尔点共用同一寄存器字的不同 `bitOffset` 为**合法共享**”，仅当相同 `(unitId, area, address, bitOffset)` 或整字点位与其它整字点位空间交叉时才报重叠冲突。
  - 同一寄存器的多个位点位在 `ModbusReadPlan` 中合并为一次整字/连片读取请求，避免重复发包。
- **R2 · 倍福 TwinCAT Modbus 推荐参数模板**
  - 设备与点表配置新增一键套用「倍福 TF6250 默认映射模板」：自动设置默认起始基址 `0x8000`（`32768`）、16 位默认 `ABCD`（大端）、32 位默认 `CDAB`（字交换）及对应 `fc02` / `fc04` 只读建议，同时保持字段完全可修改。
- **R3 · 自动无冲突地址规划器**
  - 在点表编辑器/导入向导内，对尚未填写或请求重排的 Modbus 测点按设备与功能区分组自动分配紧凑无重叠地址：
    - 正确计算 `bool` 位（Coil / Bit offset）、16 位单寄存器（1 word）、32 位双寄存器（2 words）、64 位四寄存器（4 words）占宽；
    - 支持「紧凑连续打包模式」（最小化 Modbus 轮询块数量）与「分组留白模式」（组间预留间隔便于后续扩容）。
- **R4 · 单源双端 · 倍福 TwinCAT GVL 与 ST 映射代码一键生成**
  - 根据选定设备名下的 Modbus 点表，生成可预览与下载的 TwinCAT 文件/代码片段：
    1. `.TcGVL` 声明块（按当前测点最大偏移自动计算 `mb_Input_Coils : ARRAY [0..N] OF BOOL` 与 `mb_Input_Registers : ARRAY [0..M] OF WORD` 边界）；
    2. 结构化文本 `MEMCPY` 与位映射代码块（含清晰中文变量注释、寄存器起始/结束索引、`Bit` 赋位语法如 `GVL.mb_Input_Registers[k].3 := ...` 或位操作，以及对应可读偏移校验表）；
    3. 支持针对已有 `TrialPLC` 风格的反向闭环核对工具/单测验证生成代码与点表偏移 100% 吻合。
- **R5 · Modbus PLC 假死与停机防误信心跳看门狗（源自 Phase 7 实测教训）**
  - 鉴于 Phase 7 实测已证明 **TwinCAT 4026.27 + TF6250 2.0.28 在仅停止 PLC（`AdsState=6`）时仍持续返回最后冻结缓存值**，导致纯 Modbus 轮询误标 `good`：
    1. 在设备可选配置中支持声明「Modbus 周期心跳测点 + 超时阈值（`heartbeatTagId` / `staleTimeoutMs`）」（如要求 PLC 侧每周期递增一个 `WORD`/`UDINT` 计数器或翻转脉冲位）；
    2. ST 代码生成器支持一并生成标准的 PLC 看门狗递增代码片段；
    3. 运行时若连续超过 `staleTimeoutMs` 心跳值未变化且服务仍应答 `0x00`，上位机将该设备降级告警为 `plc_stale` 并将名下测点置为 `(null, "bad")`，防止将停机旧值写入历史库或误导值班员。

## Acceptance Criteria

- [x] **A1 · 按位解析准确性与合法共享**：16 位输入/保持寄存器中 `bit 0` 与 `bit 15` 独立解析、相邻位不互相串扰，冲突校验允许同字不同 `bitOffset`、拦截重复 `bitOffset` 或字级覆盖冲突。
- [x] **A2 · 倍福模板与自动规划**：导入无地址变量后一键应用倍福模板并自动分配 `32768+` 地址，导出重导及批量合并读写计划零冲突。
- [x] **A3 · ST/GVL 代码与真实 TF6250 闭环**：使用本功能自动生成 15 个变量（含 6 位按位布尔状态、INT/UINT/DINT/UDINT/REAL CDAB、LREAL 缩放与心跳）的 `.TcGVL` 与 `.TcPOU` 映射代码，在本机真实 TwinCAT 3.1.4026.27 (`UmRT_Default`) + TF6250 2.0.28 隔离工程上 0 错误 0 警告编译激活，并通过上位机实测 9/9 项全对齐。
- [x] **A4 · 向后兼容与 Gate**：现有未设 `bitOffset` 的 Modbus 工程 100% 兼容，全套前后端测试与独立只读 Gate (`Gate-P10-R2`) 首行 `APPROVE`。
