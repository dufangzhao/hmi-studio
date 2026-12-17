# TwinCAT 4026.27 UmRT 原生 ADS 只读真机联调（WP-8-07B）

本目录记录 **Phase 8 Wave 3 (`WP-8-07B`)** 在本机真实 **TwinCAT 3.1 Build 4026.27 用户态运行环境（`UmRT_Default`，`local:851`）** 上完成的 **9 变量原生 ADS 只读联调、浏览器端到端走查、多协议同屏断线隔离、四角色拒写全分支与真机 ADS 延迟采样** 脱敏实测证据，以及可复用的 9 变量 PLC 源件。

> **分层声明（不与 `WP-8-07A` 混报）**：
> - **本目录（`WP-8-07B`）**：**本机真实 TwinCAT 4026.27 UmRT ADS 9 点实测**（真实 ADS 路由与 `Port 851`、真实 `Hmi.Server`、真实 SQLite WAL、真实无头 Chromium 正式 UI，搭配 `127.0.0.1` 受控只读 Modbus TCP 测试桩与 `Simulator` 辅助通道同屏混跑）。
> - **离线大规模压测（`WP-8-07A`）**：100 / 500 / 1,000 / 5,000 测点采集引擎基准与复杂工程 `2,938` 叶子变量树解析见 [`../results/bench-metrics.json`](../results/bench-metrics.json)。
> - **未开展范围**：现场实体硬件接入、跨机生产网络部署与受控物理写控制均**尚未开展**（Phase 8 全程严格只读零写入）。

---

## 一、目录文件清单

| 文件 | 说明 |
|---|---|
| [`live-verification.json`](live-verification.json) | 全面脱敏后的真机联调结构化实测证据（含四阶段 9 变量对照、停机/配置模式/Modbus 断线隔离、浏览器 UI 走查、四角色拒写 SQLite 审计、30 轮真机 `SumHandleRead` 延迟与默认环境还原哈希） |
| [`plc/HmiTrialAds9.TcGVL`](plc/HmiTrialAds9.TcGVL) | 实际编译部署的 9 变量全局变量表（`{attribute 'qualified_only'}`，无任何 `MEMCPY`/Modbus 映射依赖） |
| [`plc/MAIN_Ads9.TcPOU`](plc/MAIN_Ads9.TcPOU) | 10 ms 扫描周期、80 s 四阶段循环（每段 20 s）主程序 |

---

## 二、9 变量扩展 `TrialPLC` 四阶段实测对照

`TrialPLC` 以 `Release | TwinCAT OS (x64)` 编译（`BuildState = vsBuildStateDone`，`LastBuildInfo = 0`，0 错误），部署至本机 `UmRT_Default`（`local:851`）期间 `TF6250` 保持暂停、`502` 端口保持关闭。

| 符号路径 | PLC `rawType` | HMI `dataType` | 阶段 1 (`0–20 s`) | 阶段 2 (`20–40 s`) | 阶段 3 (`40–60 s`) | 阶段 4 (`60–80 s`) |
|---|---|---|---|---|---|---|
| `HmiTrial.Run` | `BOOL` | `bool` | `false` | `true` | `true` | `true` |
| `HmiTrial.SignedValue` | `INT` | `int16` | `-1234` | `2345` | `2345` | `2345` |
| `HmiTrial.Speed` | `UINT` | `uint16` | `1500` | `40001` | `40001` | `40001` |
| `HmiTrial.NetCount` | `DINT` | `int32` | `-1234567` | `7654321` | `7654321` | `7654321` |
| `HmiTrial.Count` | `UDINT` | `uint32` | `305419896` | `2309737967` | `2309737967` | `2309737967` |
| `HmiTrial.Temp` | `REAL` | `float32` | `25.0` | `37.5` | `90.0` | `78.0` |
| `HmiTrial.Heartbeat` | `UINT` | `uint16` | 每 10 ms +1 | 每 10 ms +1 | 每 10 ms +1 | 每 10 ms +1 |
| `HmiTrial.PreciseEnergy` | `LREAL` | `float64` | `123456.789012` | `234567.890123` | `345678.901234` | `456789.012345` |
| `HmiTrial.StatusText` | `STRING(64)` | `string` | `STAGE_1_IDLE` | `STAGE_2_WARMUP` | `STAGE_3_ALARM` | `STAGE_4_COOL` |

四阶段全部 9 个测点在直连 ADS `851`、上位机 `/api/tags` 与无头 Chromium 正式画布之间逐项一致（含 `LREAL` 6 位小数精度与 `STRING(64)` 字符串），同时同屏 `mb-stub`（`modbus-tcp` 本地回环只读桩）与 `sim-aux`（`simulator`）保持 `good` 实时刷新；完整三协议工程经 `Hmi.Cli check` 校验 `0 error(s), 0 warning(s)`。

---

## 三、核心实测结论摘要

1. **真实无头浏览器正式 UI 走查（Chromium `1440×900`，0 `pageErrors`）**：
   - `engineer` 登录后打开点表管理新建 `tc-ads`：填入未授权目标 `192.0.2.99.1.1:851` 点击「测试连接」，命中 HTTP `403 ADS_TARGET_NOT_ALLOWED`，**仅内联报错且不踢出点表管理窗口**；改填 `local:851` 点击「测试连接」，展示 `已连通`、`AdsState = Run`、`SymbolVersion = 1`、延迟 `3 ms`。
   - 点击「浏览 PLC 变量树」：默认勾选「隐藏系统变量」（隐藏 `2` 项系统根），展开 `HmiTrial` 勾选全部 9 变量，双显类型与无损映射准确（`float64 · LREAL`、`string · STRING(64)` 等），首次导入预览 `新增 9 / 保留 0 / 冲突 0 / 不支持 0` 并校验保存。
   - 手工为 `HmiTrial.Temp` 补全中文名、单位 `℃`、高限报警（`80 / 死区 1 / 延时 3 s / high`）与 `5 s` 定时历史后，**再次通过变量树重导同批 9 变量**：9 项全部标注「已绑」、预览返回 **`新增 0 / 保留属性更新 9 / 冲突 0 / 不支持 0`**，手工属性 **0 覆盖**。
   - 运行态顶栏显示 `现场只读`、`仿真面板` 不可用、画面无写入控件。
2. **停机判定、断线隔离与历史缺口**：
   - **场景 A（仅停 PLC 851，`AdsState = 6`，系统保持 `Run = 5`）**：`Temp = 90.0 ℃` 触发高温报警（`active_unack`）并落盘 `good` 历史后停机；上位机在 **`983 ms`** 内将 `tc-ads` 切为 `plc_stopped`、9 个 ADS 点全转 `(null, "bad")`；持续停机 `12.182 s` 内 **0 条**陈旧 `good` 误采样落库、高温报警严格保持 `active_unack`，同屏 `mb-stub`（心跳计数 `198 -> 217`）与 `sim-aux` 保持 `good`；恢复 `Run (5)` 后 **`827 ms`** 自动复原，历史趋势弹窗正式导出 CSV（57 行数据）完整保留 `good -> bad -> good` 缺口。
   - **场景 B（TwinCAT 切 `Config (15)`）**：`tc-ads` 在 `1782 ms` 内全转 `(null, "bad")`（`TargetPortNotFound (0x6)`），同屏 `mb-stub`（`233 -> 242`）与 `sim-aux` 保持 `good`；切回 `Run (5)` 后 `2790 ms` 自动重连复原。
   - **场景 C（仅停本地 Modbus TCP 桩）**：仅 `mb-stub` 在 `1280 ms` 内转 `disconnected` / `(null, "bad")`，真实 ADS `tc-ads`（9 点 `good` 且 `Heartbeat: 130 -> 463`）与 `sim-aux` 不受任何影响；重启桩后 `1747 ms` 自动复原，桩侧写功能码计数为 `0`。
   - **场景 D（四角色拒写全分支 + 物理零写入）**：隔离副本实测 `anonymous` (`401 AUTH_REQUIRED`)、`viewer` (`403 FORBIDDEN`)、`operator` 只读点 (`400 READ_ONLY`)、`operator` 未确认 (`400 CONFIRMATION_REQUIRED`)、`engineer` 与 `admin` 在 `live` 模式下对受控命令点 (`503 DRIVER_UNAVAILABLE`) 全数拒绝，SQLite `audit_logs` 与 `/api/audit` 逐条落盘 `6/6` 匹配；反射核验 `IAdsReadOnlyClient` 与 `TwinCatAdsReadOnlyClient` 物理零写/控制方法。
3. **本机真实 TwinCAT 4026.27 UmRT ADS 9 点延迟实测（`local:851`，3 轮预热 + 30 轮连续采集）**：
   - `ConnectAsync`：`72.12 ms`；`ReadStateAsync`：`35.08 ms`；符号扫描与建树：`192.87 ms`；9 句柄批量注册：`21.05 ms`；9 句柄释放：`8.44 ms`。
   - 连续 30 轮 `SumHandleRead`（含解码）：**均值 `3.354 ms` / Min `0.648 ms` / P50 `1.053 ms` / P95 `7.903 ms` / Max `31.686 ms`**。
4. **默认环境 100% 还原与只读样本零改动**：
   - 验收结束后已停止全部隔离进程，将 `UmRT_Default` 完整还原至 `Config (15)` 空工程（`Port 851` 未运行、`CurrentConfig.xml` 与 `TcRegistry.xml` 回到试验前 SHA-256、`tf6250-modbus-tcp.xml.HMI-P7B3-paused` 未改动、`502` 及全部临时端口关闭、`%TEMP%` 临时目录彻底清理）。
   - 只读样本（外部 `Untitled3_TC3` 工程、`东方电气上位机_200423/`、`界面截图/`、`projects/dec-12mw-demo/screens/main-power.json`、`tools/twincat-ads-bench/results/bench-metrics.json`）试验前后 SHA-256 100% 一致。
