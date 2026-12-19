# Phase 10 协同拆分与实施计划

> 依据 [`design.md`](design.md) 与 [多智能体协同开发规范](../../spec/shared/multi-agent-workflow.md) 拆分执行。所有并行工作包文件边界严格互斥；注：当前 `codex` 额度不可用，经沿用本会话既定授权，实现由 DeepSeek V4.1 Flash (`max`) 与 Gemini 4 Neon (`xhigh`) 分工执行，独立只读审查由未参与编码的独立 `antigravity_4` (`gemini-4-neon / xhigh`) 执行。

## 波次 1 · 核心契约、后端引擎与前端数据层（2 包并行，文件严格互斥）

- **WP-P10-A（`dsh / ["magpie","group/deepseek-v4.1-flash"]`，`reasoning_effort: max`）**
  - **独占范围**：
    - `schemas/tags.schema.json`
    - `backend/Hmi.Core/Models.cs`、`ProjectLoader.cs`、`ModbusMapping.cs`、`Diagnostics.cs`
    - `backend/Hmi.Core/ModbusCodegen/*`（`ModbusCodegenModels.cs`、`ModbusAddressPlanner.cs`、`TwinCatModbusCodegen.cs`）
    - `backend/Hmi.Runtime/Modbus/ModbusReadPlan.cs`、`ModbusValueDecoder.cs`、`ModbusWriteEncoder.cs`
    - `backend/Hmi.Server/ModbusCodegenEndpoints.cs`、`Program.cs`
    - `backend/tests/Hmi.Core.Tests/ModbusBitAndCodegenTests.cs`（及必要的既有测试兼容补齐）
  - **交付与自检**：实现 `bitOffset` 校验/扫描线重叠/合并读块/按位解码/写禁令、自动地址规划器、TwinCAT `.TcGVL`/`.TcPOU`/ST 代码生成引擎（含 R5 心跳复用）、HTTP 端点，以及含 TwinCAT x86 LE 内存仿真 -> `ModbusValueDecoder.Decode` 闭环对照测试；完成隔离 Release 构建、全量 `Hmi.Core.Tests` 与 `hmi.dll check projects/dec-12mw-demo`。

- **WP-P10-B（`dsh / ["magpie","group/deepseek-v4.1-flash"]`，`reasoning_effort: max`）**
  - **独占范围**：
    - `frontend/src/contracts/tags.ts`
    - `frontend/src/services/apiClient.ts`
    - `frontend/src/tags/tagDraft.ts`、`tagAddress.ts`、`modbusMapping.ts`、`tagForm.ts`、`tagValidation.ts`
    - `frontend/src/tags/import/{types.ts,columns.ts,csv.ts,merge.ts,xlsx.ts}`
    - 对应前端数据层单测（`tagDraft.test.ts`、`tagForm.test.ts`、`tagValidation.test.ts`、`import/csv.test.ts`、`import/merge.test.ts` 及新增 `modbusMapping.test.ts`）
  - **交付与自检**：同步 `bitOffset` 契约、占用与扫描线重叠镜像、写策略禁令、表单解析、CSV/Excel 往返与 `/api/modbus/plan`、`/api/modbus/codegen` 客户端方法；通过 `tsc --noEmit` 与对应 Vitest 测试。

## 波次 2 · 前端工程界面与用户指南（波次 1 完成后启动）

- **WP-P10-C（`antigravity_3 / gemini-4-neon`，`thought_level: xhigh`）**
  - **独占范围**：
    - `frontend/src/tags/ModbusToolkitPanel.tsx`、`modbusToolkit.css`、`ModbusToolkitPanel.test.tsx`
    - `frontend/src/tags/TagSignalDetail.tsx`、`TagSignalDetail.test.tsx`
    - `frontend/src/tags/TagSignalTable.tsx`
    - `frontend/src/tags/TagDeviceView.tsx`
    - `frontend/src/tags/TagManager.tsx`、`TagManager.test.tsx`
    - `frontend/src/app/TagManagementDialog.tsx`、`TagManagementDialog.test.tsx`
    - `docs/modbus-codegen-guide.md`
  - **交付与自检**：交付 `bitOffset` 单点编辑与表格展示、设备页 TF6250 快捷入口与 `ModbusToolkitPanel`（自动地址规划预览+应用草稿、倍福 `.TcGVL`/`.TcPOU`/ST 映射表与一键复制/下载），适配明/暗双主题并通过 `tsc --noEmit` 与全量 Vitest。

## 独立只读审查与主会话全栈验收

- **Gate-P10（`antigravity_4 / gemini-4-neon`，`thought_level: xhigh`，只读）**：对照 `prd.md`、`design.md` 与 Phase 11 写安全边界，审查按位解码、重叠矩阵、读块合并、写禁令、自动规划、ST/GVL 生成正确性、前后端契约一致性和全量前后端测试。
- **主会话隔离全栈 E2E 验证**：真实 `Hmi.Server.exe` + Modbus TCP 环回（按位打包状态字 + 32 位 CDAB + 心跳 + `bitOffset` 写禁令校验）+ 真实 Chromium 明/暗双主题操作 `ModbusToolkitPanel` 验证规划、应用草稿、生成 GVL/ST 与实时按位显示；完成后按需刷新 `5197` 预览服务（保持默认 `HMI_ALLOW_LIVE_CONTROL=false`）。

## 最终执行与验收记录（2026-12-18）

- **波次 1 / 波次 2 实现**：`WP-P10-A`（后端 `bitOffset`、扫描线重叠、读块合并、按位解码、写禁令、`ModbusAddressPlanner`、`TwinCatModbusCodegen`、HTTP 端点与 27→33 项测试）、`WP-P10-B`（前端 TS 契约、API 客户端、`bitOffset` 镜像校验、表单与 CSV/Excel 往返）、`WP-P10-C`（单点按位编辑、表格展示、设备页 TF6250 模板、`ModbusToolkitPanel` 双标签工程面板与 `docs/modbus-codegen-guide.md`）。
- **独立只读审查闭环**：首轮 `Gate-P10`（`antigravity_4 / gemini-4-neon / xhigh`）指出 7 项 P1 与 3 项 P2；经 `WP-P10-Fix-Backend` 与 `WP-P10-Fix-Frontend` 全部修复并补齐回归测试后，终审 `Gate-P10-R2` 返回 **`APPROVE`**（0 P0 / 0 P1），主会话另行顺手收口 3 项非阻断轻微观察并复跑验证。
- **全量自动化门禁**：
  - 后端：隔离 Release 构建 0 warning / 0 error；全量 `Hmi.Core.Tests` **1,013/1,013 通过**（含 `ModbusBitAndCodegenTests` 33/33 及 TwinCAT x86 LE 内存仿真 -> `ModbusValueDecoder.Decode` 闭环对照）；`hmi.dll check projects/dec-12mw-demo` 0 error / 0 warning。
  - 前端：`tsc --noEmit` 0 error；全量 Vitest **98 文件 / 1,718 用例通过**；隔离 Vite 生产构建 1,812 模块 0 error；`gen-widget-ref --check` 32 控件一致。
- **隔离全栈真浏览器 + 协议环回 E2E（17/17 通过）**：
  - 真实 `Hmi.Server.exe` + TF6250 风格 Modbus TCP 环回：验证 4 个共享寄存器 `bitOffset (0/1/3/15)` 点 + `CDAB` `float32` + 心跳合并为单次 `FC04 (32768, q=4)` 读取、动态位翻转零串扰、Phase 11 实写拦截 `bitOffset` 点位（`400 WRITE_POLICY_REQUIRED`，写帧为 0）、`/api/modbus/plan` RBAC 与 TF6250 自动规划、`/api/modbus/codegen` 输出合法 `.TcGVL`/`.TcPOU` + 心跳递增 + 位打包 + `MEMCPY`；
  - 真实 Chromium 明/暗双主题：验证表格按位展示、单点左对齐位偏移编辑、`ModbusToolkitPanel` 规划预览与局部应用草稿（零自动保存、非目标设备与保留点零改写）、代码生成心跳复用与 ST 预览、暗色模式真实配色（`rgb(18, 26, 43)` / `rgb(226, 232, 240)`）及 **0 浏览器未捕获异常**。

## 实机 TwinCAT 3 + TF6250 验证与用户反馈体验收口（2026-12-19）

- **本机真实 TwinCAT 3.1.4026.27 + TF6250 2.0.28 闭环实测（9/9 通过）**：
  - 在隔离 PLC 工程中无任何手工修改直接导入上位机生成的 `GVL.TcGVL` 与 `PRG_ModbusMap.TcPOU`，经 TwinCAT XAE Automation Interface（`Release | TwinCAT OS (x64)`）编译 **0 错误、0 警告**；
  - 激活至本机 `UmRT_Default` + 真实 `TcModbusSrv.exe`（TCP `502`），隔离启动 `Hmi.Server.exe` 连接实机验证：15/15 规划测点全部 `good`，6 路共享寄存器按位打包（`32768.bit0..5`）与 `bit 1` 动态在线翻转零串扰，`INT`/`UINT`/`DINT`/`UDINT`/`REAL (CDAB)` 与 `LREAL` 缩放（`scale=0.1, bias=-40 -> 65.5`）精确对齐，自动生成心跳持续递增，真实 PLC Stop（`AdsState=6`）在 `3,237 ms` 内触发 `stale` 降级、恢复 Run 后 `275 ms` 自动恢复，按位点位写请求被严格拦截；验收完成后已恢复 `UmRT_Default` 至 `TrialPLC` 并关闭 `502`。
- **用户预览交互体验与全站二次确认优化**：
  - 点表地址冲突改为通信地址区块内高可见度告警卡片 + 列表「地址冲突」徽章；顶部标签栏移除独立「Modbus 规划与代码」入口，倍福 TF6250 配置折叠收纳于 Modbus TCP 数据源详情内并支持编辑默认偏移基址/16位/32位字节序与单按钮进入工具页；删除界面多处冗余说明文案并去重代码生成跳过点告警。
  - 新增统一设计风格二次确认弹窗 [ConfirmModal.tsx](../../../frontend/src/components/ConfirmModal.tsx) / [confirmModal.css](../../../frontend/src/components/confirmModal.css)，替换点表删除/关闭/重载/保存、快捷控制、冲突栏、确认弹窗及用户管理重置密码（替换原生 `window.prompt`）等全部内联/原生二次确认。
  - 变量属性表单优化：移除 `初始质量` 界面项；按权限/区域/按位条件隐藏 `写入功能码` 并仅保留匹配功能码（遗留值提供一键清除）；前后端一致强制 Modbus 数据源下 `rw`/`wo` 禁止使用 `discreteInput`/`inputRegister` 只读区（保留 `ro` 允许全部 4 区与非 Modbus 历史预留兼容）；干净只读点隐藏「受控写入策略」区块，可写点收拢长说明至标题 `?` 气泡；16 位寄存器字节序空选项明确标注 `默认（ABCD）`。
- **终验全量门禁**：后端 `Release` 0 警告 0 错误、CLI 校验 `projects/dec-12mw-demo` 0 error / 0 warning、xUnit 全量业务测试通过；前端 `tsc --noEmit` 0 错误、Vitest **99 文件 / 1,724 用例全通过**、Vite 生产包构建通过。
