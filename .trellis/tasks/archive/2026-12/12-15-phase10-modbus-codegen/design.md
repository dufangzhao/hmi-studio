# Phase 10 技术设计：按位抽取、自动地址规划与倍福 ST/GVL 生成

> 关联需求：[`prd.md`](prd.md) · 总路线图：[`../12-15-twincat-ads-roadmap/prd.md`](../12-15-twincat-ads-roadmap/prd.md)

## 1. Schema 与按位解析契约（R1）

### 1.1 JSON Schema 与模型
- **`schemas/tags.schema.json`**：
  - `$defs.address.properties.modbus.properties` 新增可选字段：
    `"bitOffset": { "type": "integer", "minimum": 0, "maximum": 15, "description": "可选的寄存器位偏移（0..15，LSB=0），仅用于保持/输入寄存器按位解析 bool 信号。" }`
  - 当 `area` 为 `coil` / `discreteInput` 时，`"then": { "properties": { "rawType": false, "bitOffset": false } }`。
- **`backend/Hmi.Core/Models.cs`**：`ModbusAddress` 新增 `[JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public int? BitOffset { get; init; }`（record 值相等自动纳入 `BitOffset`，`ModbusPollingPlan.SameSource` 自动感知位偏移变化）。
- **`backend/Hmi.Core/ProjectLoader.cs`**：
  - `PrepareModbusNumbers` 校验 `bitOffset` 为整数（0..15）。
  - `Create` 将 `/address/modbus/bitOffset` 映射为 `HMI011`。
- **`frontend/src/contracts/tags.ts`**：`TagAddress['modbus']` 新增 `bitOffset?: number`。

### 1.2 校验、安全边界与占用模型（前后端单一口径）
在 `backend/Hmi.Core/ModbusMapping.cs` 与 `frontend/src/tags/modbusMapping.ts` 保持完全一致的判定：
- **定义 `IsRegisterBit`**：`FunctionCode is 3 or 4 && Address.BitOffset is >= 0 and <= 15`。
- **强约束（`HMI011`）**：
  1. `bitOffset` 只能出现在 `holdingRegister` / `inputRegister`，范围 `0..15`；
  2. `bitOffset` 对应 `Tag.DataType` 必须为 `"bool"`；
  3. `Address.RawType` 若显式指定，只能是 `"uint16"` 或 `"int16"`（禁止 32 位类型）；有效占用宽度固定 `Width = 1`（且非 `IsReservation`）；
  4. `Scale` 必须为 `1`，`Bias` 必须为 `0`；
  5. **防共享寄存器读-改-写竞争（与 Phase 11 强对齐）**：
     - 含 `bitOffset` 的信号禁止设置 `WriteFunc`（`HMI011`）；
     - 含 `bitOffset` 的信号禁止 `Access == "wo"`（`HMI011`）；
     - `ProjectValidator.HasLiveWritePolicy`、前端 `hasLiveWritePolicy` 与 `ModbusWriteEncoder.Encode` 均显式拒绝含 `bitOffset` 的信号（不允许 `allowWrite: true` 或物理下发）。
- **`ReadAdvice`**：
  - `FunctionCode is 3 or 4` 且 `Tag.DataType == "bool"` 时，若已合法配置 `bitOffset`（`IsRegisterBit`）则返回 `null`（不再发出“寄存器不能用于 bool”警告）；未配置 `bitOffset` 保持原警告并提示可设置位偏移或改用位区。
- **区间重叠算法（`FindOverlaps` / `findModbusOverlaps`，O(N log N) 扫描线）**：
  - 在同一 `(deviceId, area)` 分组内，按 `(Offset, IsRegisterBit ? 1 : 0, BitOffset ?? -1, TagId)` 排序，使同偏移的字独占项排在寄存器位项之前：
    - 维护字独占项最远终点 `furthestWord`：字与字重叠报冲突；任意寄存器位项落在 `furthestWord.OccupiedEnd >= bit.Offset` 时均报告字-位冲突（确保冲突集合覆盖该字上全部位点）；
    - 维护已占用位集合 `seenBits[(Offset, BitOffset)]`：同寄存器不同 `bitOffset` 为**合法共享**，相同 `(Offset, BitOffset)` 报冲突。

### 1.3 运行时合并读取与解码
- **`backend/Hmi.Runtime/Modbus/ModbusReadPlan.cs`**：
  - 按 `(Address.Offset, Address.BitOffset ?? -1)` 排序；
  - 同一寄存器上的多个 `bitOffset` 信号满足 `mapping.Address.Offset <= nextOffset` 且 `Math.Max(nextOffset, end) - pending[0].Address.Offset <= limit`，合并进入**同一个** `ModbusReadBlock`（1 次 FC03/FC04 请求解出多达 16 个开关量）；
  - `ModbusReadBlock.Quantity = (ushort)(mappings.Max(m => m.Address.Offset + m.Width) - Start)`。
- **`backend/Hmi.Runtime/Modbus/ModbusValueDecoder.cs`**：
  - `IsRegisterBit` 分支取 2 字节 `data.Slice(offset * 2, 2)`，按 `address.ByteOrder` 调用 `Reorder` 后 `BinaryPrimitives.ReadUInt16BigEndian`，返回 `((wordVal >> bitOffset) & 1) != 0`（`bit 0` = LSB，`bit 15` = MSB，与 TwinCAT `WORD.0..WORD.15` 完全一致）。

---

## 2. 自动地址规划与倍福 GVL/ST 代码生成引擎（R2 / R3 / R4 / R5）

引擎位于 `backend/Hmi.Core/ModbusCodegen/`（无磁盘写入、无总线发包），通过 `backend/Hmi.Server/ModbusCodegenEndpoints.cs` 暴露为 `Engineer` devOnly 接口：

### 2.1 `POST /api/modbus/plan`（自动无冲突地址规划 & 倍福模板）
- **请求体**：
  ```json
  {
    "catalog": { "schemaVersion": "1.0", "devices": [], "tags": [] },
    "deviceId": "mb-1",
    "preset": "beckhoff-tf6250",
    "baseOffset": 32768,
    "mode": "compact",
    "boolMode": "packBits",
    "scope": "unmappedOnly",
    "groupGap": 10,
    "wordByteOrder16": "ABCD",
    "wordByteOrder32": "CDAB"
  }
  ```
- **核心规则**：
  - **预设模板**：
    - `beckhoff-tf6250`：`baseOffset = 32768`（`0x8000`），16 位 `ABCD`，32 位 `CDAB`，只读优先 `inputRegister` / `discreteInput`，可写分配 `holdingRegister` / `coil`。
    - `generic-zero`：`baseOffset = 0`，16 位 `ABCD`，32 位 `ABCD`。
  - **类型与方向映射**：
    - 可写 `bool`（`rw`/`wo` 或 `allowWrite == true`）固定分配至 `coil`（1 bit，`writeFunc = "fc05"`，不修改 `allowWrite` 开关），绝不打包进共享寄存器；
    - 只读 `bool`（`ro`）：`boolMode == "packBits"` 时按 16 位紧凑打包至 `inputRegister`（`rawType = "uint16"`, `bitOffset = 0..15`, `byteOrder = wordByteOrder16`, `scale = 1`, `bias = 0`）；`boolMode == "bitArea"` 时分配至 `discreteInput`；
    - `int16`/`uint16`：1 寄存器，`wordByteOrder16`，可写 `holdingRegister` 设 `writeFunc = "fc06"`；
    - `int32`/`uint32`/`float32`：2 寄存器，`wordByteOrder32`，可写 `holdingRegister` 设 `writeFunc = "fc16"`；
    - `string` 及未显式指定 16/32 位 `rawType` 的 `float64`：不静默截断，列入 `skipped` 并说明原因。
  - **无冲突保障**：`unmappedOnly` 模式完整保留已有合法点位地址，新点位严格避开既有字区、位区与共享位槽位；`grouped` 模式在不同 `tag.Group` 切换时按 `groupGap` 留白并开启新状态字；超出 `65535` 明确返回 `errors` 而不产生越界偏移。
- **响应体**：返回 `{ deviceId, preset, baseOffset, mode, boolMode, scope, assignedCount, preservedCount, skippedCount, blockCountEstimate, items, warnings, errors, tags }`，前端经工程师确认后才应用至本地草稿。

### 2.2 `POST /api/modbus/codegen`（单源双端 TwinCAT GVL & ST 生成）
- **请求体**：
  ```json
  {
    "catalog": { "schemaVersion": "1.0", "devices": [], "tags": [] },
    "deviceId": "mb-1",
    "baseOffset": 32768,
    "gvlName": "GVL",
    "pouName": "PRG_ModbusMap",
    "sourcePrefix": "GVL_Process",
    "includeHeartbeat": true
  }
  ```
- **生成规则（对齐 `tools/twincat-readonly/verified/plc/` 实测 TF6250 2.0.28 格式）**：
  - `gvlName` 默认 `"GVL"`（TF6250 官方默认绑定表名），`gvlName` / `pouName` 均按 TwinCAT 标识符与保留字规则校验；
  - 仅声明实际用到的映射数组，并按最大偏移索引精确计算 `[0..maxIdx]`：`mb_Input_Coils`（FC02）、`mb_Output_Coils`（FC01/FC05）、`mb_Input_Registers`（FC04）、`mb_Output_Registers`（FC03/FC06/FC16）；
  - 输出标准 TwinCAT 3 `<TcPlcObject Version="1.1.0.1">` `.TcGVL` XML、`.TcPOU` XML、纯 ST 声明与程序文本、结构化偏移核对表 `entries`；
  - **心跳看门狗复用（R5）**：沿用既有 `device.Modbus.Heartbeat`（`tagId` + `timeoutMs`），不重复建点；`includeHeartbeat == true` 时在 ST 顶部生成心跳自增/翻转语句（如 `HmiTrial.Heartbeat := HmiTrial.Heartbeat + 1;`）并标注配置的 `timeoutMs`；
  - **按位打包与字节序严格对齐**：
    - 同寄存器的多个 `bitOffset` 信号先 `wTmpBitWord := 0;`，再逐位 `wTmpBitWord.<bit> := <plcSym>;`（若 16 位为 `BADC`/`DCBA` 再 `ROR(wTmpBitWord, 8)`），最后写入数组；
    - 32 位 `CDAB` 直接 `MEMCPY(ADR(GVL.mb_Input_Registers[idx]), ADR(<sym>), SIZEOF(<sym>));`；`ABCD`/`BADC`/`DCBA` 经局部 `aSwapWords : ARRAY [0..1] OF WORD` 与 `ROR(..., 8)` 精确换序；
    - 非恒等 `scale`/`bias` 在注释写清公式并生成反向换算临时变量；
    - 保持寄存器/线圈区的 `rw`/`wo` 点位生成 `HMI -> PLC` 方向拷贝并清晰标注。
- **响应体**：返回 `{ deviceId, baseOffset, gvlName, pouName, gvlFileName, pouFileName, gvlXml, gvlDeclaration, pouXml, stProgram, heartbeat, arrayBounds, entries, skipped, warnings }`。

---

## 3. 前端集成设计

- **数据层与 CSV/Excel 往返**：`contracts/tags.ts`、`tagDraft.ts`、`modbusMapping.ts`、`tagForm.ts`、`tagAddress.ts`、`import/{types,columns,csv,merge,xlsx}.ts` 全面支持 `bitOffset`（表头 `位偏移`）。
- **单点编辑与列表**：
  - `TagSignalDetail.tsx`：当设备为 Modbus 且区域为 `holdingRegister`/`inputRegister` 且类型为 `bool`（或已有 `bitOffset`）时显示 `位偏移 (0–15)` 输入，实时预览 `32768.3` 占用与重叠提示，并明确提示位解析点位保持只读不可写。
  - `TagSignalTable.tsx`：地址列展示 `偏移 32768.3` 与 `寄存器按位 · bit 3`。
- **Modbus 工程工具面板（`ModbusToolkitPanel.tsx`）**：
  - 在 `TagManager` 中为 Modbus 设备提供统一入口（设备详情页快捷按钮 + 顶部/工具栏入口），包含「自动地址规划」与「倍福 GVL / ST 映射代码」双标签页，支持一键套用 TF6250 模板、预览变更差异后应用至草稿、核对映射表及一键复制/下载 `.TcGVL` / `.TcPOU` / ST 文本。
