# 跨阶段实施总控计划

> 严格遵守 [`.trellis/spec/shared/multi-agent-workflow.md`](../../spec/shared/multi-agent-workflow.md) 角色边界与门禁规范：总指挥不直接编写大段业务代码，编码与验收实行 Wave/WP/Gate 闭环。

## 1. 启动前提（Gate 0）

在正式把 `12-15-phase8-ads-readonly` 置为活跃任务（`task.py start`）之前，必须先完成当前活跃任务 [`12-14-phase7-twincat-tf6250`](../12-14-phase7-twincat-tf6250/prd.md) 的收口闭环：

1. **先保护观察环境再完成 Phase 7 整改闭环**（针对独立 Gate [`G-P7-2`](../12-14-phase7-twincat-tf6250/implement.md) `REQUEST_CHANGES` 指出的四项实测问题）：
   - 在用户确认结束观察前保持当前 `5195` 与 `UmRT_Default` 现场不变；
   - 观察结束后，解决 `TcModbusSrv` 实际监听 `0.0.0.0:502` 问题（收敛回批准本机地址/专用端口并核实隔离边界）；
   - 恢复默认 `UmRT_Default` 启动目录与关闭 `Port_851.autostart` 临时测试配置；
   - 补齐 PLC 真正 `Stop` / `Config Mode`（服务端仍可能在线时）质量码与正式画面/历史弹窗/导出/连续地址分块/完整 `CommandGateway` 拒绝分支及全时段零写入证据；
   - 同步 [`docs/twincat-readonly.md`](../../../../docs/twincat-readonly.md) 并复测取得独立 **Codex Gate `G-P7-2` 首行 `APPROVE`** 后执行 Phase 7 提交与归档。

## 2. 子阶段演进矩阵与资源调度原则

| 序号 | 子任务 | 主力编码与 Gate 分配 | 关键里程碑 |
|---|---|---|---|
| 1 | [`12-15-phase8-ads-readonly`](../12-15-phase8-ads-readonly/implement.md) | Schema/后端 ADS 驱动/多协议 `ProjectSession` 与基准压测由 `codex / gpt-6.3-astra` 负责；前端设备页增强与在线变量树浏览器由 `dsh` 在明确接口契约下实施；每波次由独立只读 `codex` Gate 验收 | 1. Schema 与多协议契约冻结<br>2. `AdsPoller` + 句柄分批 + `TrialPLC` 真实 ADS 只读联调<br>3. `Untitled3_TC3` 隔离副本 / 5,000 点规模压测<br>4. 全量门禁 + 浏览器实测归档 |
| 2 | [`12-15-phase9-twincat-offline-sync`](../12-15-phase9-twincat-offline-sync/prd.md) | 离线 `.tmc`/`.tpy`/XML 解析引擎与无损 Diff 引擎由 `codex` 主导，Sync 向导 UI 由 `dsh` 实施 + `codex` Gate | 无需在线连 PLC 即可导入 `Untitled3_TC3` 2,938 点位；PLC 改名/改型后保留界面中文名称与报警/曲线绑定 |
| 3 | [`12-15-phase10-modbus-codegen`](../12-15-phase10-modbus-codegen/prd.md) | 位解析(`bitOffset`)与自动规划/ST 代码生成核心算法由 `codex` 实施，导出界面与预览由 `dsh` 实施 + `codex` Gate | 单份点表生成倍福 `GVL` + `MEMCPY`/Coil 映射 ST 代码并与真实 TF6250 闭环校验 |
| 4 | [`12-15-phase11-controlled-write`](../12-15-phase11-controlled-write/prd.md) | 全栈高风险控制链路（写网关、RBAC、联锁、回读确认、审计）全部按 **L4** 由 `codex` 实施并通过强安全 Gate | 仅当现场权限、前置条件、超时未知态与不可篡改审计全链路验证通过后方可解锁 |

## 3. 共用硬约束

- **工作区清理**：Phase 7 收口与 Phase 8 启动前，确认预览实例（`5187`/`5188`/`5189`/`5195`）处置策略，避免临时验证产物污染正式提交。
- **零原样改动**：`缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\Untitled3_TC3.sln` 等样本只读不改；若需构建或跑 TwinCAT 运行态，必须复制到受控隔离工作目录执行。
- **契约先行**：Phase 8 的 `schemas/tags.schema.json`、REST DTO（`/api/ads/test`、`/api/ads/symbols`、`/api/devices/status`）与前端 TypeScript 契约必须在 Wave 0 冻结并过 Gate 后，前后端 Wave 才并行展开。
