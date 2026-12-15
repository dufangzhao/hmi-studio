# Phase 10 技术设计：按位抽取、地址规划引擎与倍福 ST/GVL 生成

## 1. Schema 与解码扩展

- **`schemas/tags.schema.json`**：在 `address.modbus` 下新增可选 `"bitOffset": { "type": "integer", "minimum": 0, "maximum": 15 }`。
- **地址占用模型升级 (`backend/Hmi.Core/ModbusMapping.cs` & `frontend/src/tags/modbusMapping.ts`)**：
  - 将区间占用分为两类键：
    - 字独占区（无 `bitOffset`）：占用 `(deviceId, unitId, area, address .. address + width - 1)`；
    - 位共享区（含 `bitOffset` 的寄存器位点）：字级与字独占区互斥，但彼此仅检查 `(deviceId, unitId, area, address, bitOffset)` 唯一性。
- **`ModbusValueDecoder.cs`**：对具备 `bitOffset` 的 `bool` 测点，先按设备配置（如 16-bit `ABCD`）解码 16 位无符号整数 `wordVal`，再返回 `((wordVal >> bitOffset) & 1) == 1`。

## 2. 自动规划与 ST/GVL 代码生成引擎 (`backend/Hmi.Core/ModbusCodegen/`)

- **输入**：`DeviceDefinition`（`protocol == "modbus-tcp"`）、关联 `TagDefinition[]`、偏移基址（默认 TF6250 `0x8000` = `32768`）、对齐/打包模式（紧凑 vs 分组留白）。
- **生成规则**：
  - 所有开关量可选按 `mb_Input_Coils[idx]`（`fc02`）或按位打包进 `mb_Input_Registers[wordIdx].bit`（`fc04`）；
  - 模拟量/整型基于偏移 `idx = modbusAddress - baseAddress`（必须 >= 0 且 < 映射上限）自动生成严格对齐的 `MEMCPY(ADR(GVL.mb_Input_Registers[idx]), ADR(<plcSymbol>), SIZEOF(<plcSymbol>));`，并在注释中标明寄存器跨度与字节序要求（如 `// WORD[idx..idx+1], CDAB`）；
  - 输出包含标准 `.TcGVL` XML 封装与纯 ST 代码片段，供用户一键复制或下载导入 TwinCAT 3 工程。

## 3. Modbus 心跳防假死看门狗设计（R5）

- 在 `ModbusDevice` 增加可选 `HeartbeatTagId`（指向某单调递增整型或周期翻转布尔）与 `StaleTimeoutMs`；
- `ModbusPoller` 追踪最近一次心跳变化时间戳，若连续超时不变则将设备标为 `stale_plc` 并发布 `(null, "bad")` 保护，直到心跳恢复变化或转入原生 ADS `AdsState` 监控（Phase 8）。
- 具体 Wave/WP/Gate 拆分将在前置阶段验收通过后细化为 `implement.md`。
