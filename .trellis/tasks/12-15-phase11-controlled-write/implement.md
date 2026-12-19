# Phase 11 实施与本机实机联调验收记录

> 所属任务：[`12-15-phase11-controlled-write`](prd.md)
> 关联前序交付：核心后端写驱动（`CommandGateway`、`AdsWriteDriver`、`TwinCatAdsWriteClient`、`ModbusWriteDriver`、`ModbusWriteEncoder`）、前端控制策略/Faceplate/快捷控制栏、独立审查 `Gate-2-R4 APPROVE` 及隔离 Modbus TCP 环回 + SQLite 审计（13/13）已于 [`12-18-canvas-ux-and-live-write`](../archive/2026-12/12-18-canvas-ux-and-live-write/implement.md) 交付。

## 2026-12-19 实机联调前发现与补齐

- **审计日志面板 Phase 11 全中文化**：在 [`frontend/src/panels/format.ts`](../../../frontend/src/panels/format.ts) 与 [`panels.test.tsx`](../../../frontend/src/panels/panels.test.tsx) 补齐后端 Phase 11 新增审计动作（`command.dispatch` →「指令下发意图」）、结果（`dispatching` / `blocked_unknown` / `rejected_duplicate` / `state_unknown`）与全部 9 项错误码（`CLIENT_COMMAND_ID_REQUIRED`、`DUPLICATE_COMMAND_ID`、`WRITE_POLICY_REQUIRED`、`PHYSICAL_ADDRESS_CONFLICT`、`WRITE_LIMIT_EXCEEDED`、`PREVIOUS_WRITE_UNKNOWN`、`WRITE_STATE_UNKNOWN`、`READBACK_MISMATCH`、`STALE_READBACK`）及筛选项，消除审计抽屉出现「未知动作/未知结果/未知错误码」。

## 2026-12-19 本机真实 TwinCAT 3.1.4026.27 + TF6250 2.0.28 + 真浏览器实机验收（25/25 全部通过）

在隔离临时目录构建测试 PLC（`Phase11Plc`，包含上位机 `/api/modbus/plan` + `/api/modbus/codegen` 无改直出的 `GVL.TcGVL` 与 `PRG_ModbusMap.TcPOU`、`GVL_Ctrl`、`GVL_Mb`），经真实 TwinCAT XAE（`Release | TwinCAT OS (x64)`）**0 错误、0 警告**编译激活至本机 `UmRT_Default`（ADS `851`）+ 真实 `TcModbusSrv.exe`（TCP `502`），独立启动隔离 `Hmi.Server.exe` 与无头 Chromium（`1440×900`）执行全套实机核验：

| 类别 | 实测项目与关键结果 |
| --- | --- |
| **工程与编译基线** | `Stage 1A/1B/1C`：自动规划 5 点 + 保留缩放保持寄存器，`codegen` 生成 `.TcGVL`/`.TcPOU` 与心跳，隔离工程通过 `hmi.dll check`（`0 error, 0 warning`）；`Stage 2A/2B/2C`：真实 TwinCAT XAE **0 错 0 警**编译激活至 `UmRT_Default (5:Run)`，TF6250 监听 `502`，15 个双协议可读点全部 `good`。 |
| **默认闭锁（A1）** | `Check 1`：`HMI_ALLOW_LIVE_CONTROL=false` 下 ADS 与 TF6250 写指令均返回 `503 DRIVER_UNAVAILABLE`，独立 ADS 回读确认 PLC 内存零改写（`GVL_Ctrl.SetpointInt=100`, `GVL_Mb.RegInt=0`）。 |
| **权限/策略/元数据/限幅（A2）** | `Check 2–5`：`viewer` 拒写（`403 FORBIDDEN`）；未开 `allowWrite` 拒写（`400 WRITE_POLICY_REQUIRED`）；`ro` 拒写（`400 READ_ONLY`）；HMI 声明 `DINT` 对真实 PLC `INT` 符号经 `TwinCatAdsWriteClient.CheckSymbolAsync` 写前拦截（`503 DRIVER_ERROR`，`GVL_Ctrl.ConstVal=42` 未被改写）；超限与非步长值均返回 `400 WRITE_LIMIT_EXCEEDED`。 |
| **真实 ADS 851 多类型实写** | `Check 6`：实写 `BOOL`、`INT (-125)`、`REAL (68.5)`、`LREAL (314.159)`、`STRING(64) ("AUTO_P11_OK")` 全部 `200 ok` 回读一致，独立 ADS 客户端确认 PLC 内存与辅助反馈 `SwitchStatus=true` 精确生效。 |
| **真实 TF6250 502 实写与缩放** | `Check 7`：实写 `FC05` 线圈（`true`）、`FC06 ABCD` 整数（`-120`）、`FC06` 反向缩放浮点（`scale=0.1, bias=-40`，写 `65.5`）、`FC16 CDAB` 32 位浮点（`123.75`）全部 `200 ok`，经无改直出 `PRG_ModbusMap` 写入真实 PLC 并由独立 ADS 客户端核验一致；寄存器按位点写入被严格拦截（`400`）。 |
| **真实 PLC 联锁与跨协议联锁** | `Check 8A–8D`：实写置位 `GVL_Ctrl.Interlock=true` 后，ADS 与跨协议 TF6250 写指令均返回 `409 BLOCKED_INTERLOCK`（`interlockTag="Ads.Interlock"`）；复位 `false` 后两者立即恢复 `200 ok`。 |
| **幂等、版本防过期与停机拦写** | `Check 9–10`：重复 `clientCommandId` 返回 `409 DUPLICATE_COMMAND_ID`，过期 `ETag`/画面修订号返回 `409 STALE_NODE_BINDING`；真实 PLC Stop（`AdsState=6`）同时阻断 ADS（`503`）与心跳超时后的 TF6250（`503`）写入，恢复 `5:Run` 后自动恢复可写。 |
| **真实浏览器操作与只增审计** | `Check 11A–11C & 12`：操作员经 Chromium 双击 ADS 数值控件在 Faceplate 写入 `225`（PLC 实测 `225`），右键 TF6250 开关经快捷栏 + 统一二次确认弹窗（`确认执行`）切换线圈（PLC 实测 `true`）；审计抽屉全中文展示 `指令下发意图`/`控制写点`/`成功`/`下发中`/`联锁拦截`（零未知枚举、0 页错）；SQLite `audit_logs` 直查 261 条完整成对记录。 |
| **环境无损还原** | 联调结束后关闭 `TcModbusSrv`（`502` 已关闭），将 `UmRT_Default` 完整恢复至 `TrialPLC`（`sys=5:Run`, `plc=5:Run`, `HmiTrial.Temp=25`），用户常驻 `TcXaeShell (PID 10904)` 与 `5197` 预览（默认只读闭锁、11/11 `good`）均未受影响，隔离临时目录已清理。 |

## 2026-12-19 交互体验优化与真实 TwinCAT 3 双侧联动验收

根据用户实机体验反馈完成 4 项前后端优化，并通过独立只读门禁复核（`G-P11-Opt-R2 APPROVE`，0 P0 / 0 P1 / 0 P2）：

1. **单点位分合闸控制（`cmdClose === cmdOpen`）**：`switch-control`、`command-panel`、`RunQuickActionBar` 在合闸与分闸绑定同一变量时改为合闸写 `true`、分闸写 `false` 并在二次确认弹窗显式展示写入值；双点位或单向绑定继续写 `true`。
2. **统一以读写权限门控受控写入**：移除界面冗余的「允许真机控制写入（`allowWrite`）」复选框，前后端（`Diagnostics`、`CommandGateway`、`ProjectSession`、`ModbusAddressPlanner`、`TwinCatModbusCodegen`、点表编辑与导入校验）统一按 `access: rw | wo` 配合全局 `HMI_ALLOW_LIVE_CONTROL`、目标白名单、数值限幅、Modbus 写功能码（32 位禁 `FC06`）、寄存器按位禁写、写地址别名检测、联锁、RBAC、二次确认、回读校验与只增审计执行失败关闭保护（旧工程只读点位残留 `allowWrite: true` 亦不再被误判可写）。
3. **联锁点位交互改造与规则说明**：移除联锁原始 `<textarea>` 与右侧窄下拉框，改为点表左侧列表复选框模式选点（过滤非自身可读布尔点位，退出自动恢复原筛选与页码，`Esc` 优先关闭顶层确认弹窗），右侧保留草稿并在联锁区清晰展示规则小字（任一联锁点位为 `true` 或通信异常时禁止写入；全部为 `false` 且正常时允许写入）。
4. **布尔初始值与报警动作值文案精简**：去除默认「合 / 分」前缀，统一为 `未设置` / `true` / `false` 与 `true 时报警` / `false 时报警`。
5. **真实 TwinCAT 3 双侧同步验收与全量门禁**：
   - 在本机 `UmRT_Default (local:851)` 运行 `HmiLiveSyncSln`（`HmiTrial.*` 与 `GVL_Ctrl.*`），用户同时在 HMI 网页端与 TwinCAT XAE 在线监控两侧完成单变量分合闸、数值设定、联锁置位拦截/释放与 PLC 侧写值实时回显双向同步核验。
   - 最终自动化门禁：后端隔离 Release 构建 `0 警告 / 0 错误`，`Hmi.Core.Tests` **1,030 / 1,030 通过**，`hmi.dll check projects/dec-12mw-demo` `0 error / 0 warning`；前端 `npx tsc --noEmit` `0 错误`，`npx vitest run` **99 文件 / 1,729 用例全通过**，控件清单（32 控件）与 `vite build` 全部通过。

> **工程边界提示**：本机实测发现 TwinCAT 3 的 `VAR_GLOBAL CONSTANT` 在运行时 ADS 符号标志仍允许外部写访问，进一步验证了上位机默认 `ro`、读写权限门控与 `CheckSymbolAsync` 类型/字节宽写前校验的必要性；物理生产现场 PLC 写入仍须在现场授权窗口按同套检查清单放行。
