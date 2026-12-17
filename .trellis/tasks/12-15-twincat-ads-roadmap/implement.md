# 跨阶段实施总控计划

> 严格遵守 [`.trellis/spec/shared/multi-agent-workflow.md`](../../spec/shared/multi-agent-workflow.md) 角色边界与门禁规范：总指挥不直接编写大段业务代码，编码与验收实行 Wave/WP/Gate 闭环。

## 1. 已完成的工作

第七阶段的本机 TF6250 试验与停机处理已通过验收。见[第七阶段记录](../archive/2026-12/12-14-phase7-twincat-tf6250/implement.md)及[只读试验说明](../../../docs/twincat-readonly.md)。

第八阶段的 ADS 只读、变量选择和混合采集已通过验收。后续[界面改进](../archive/2026-12/12-16-hmi-connection-ux-notes/implement.md)保留了同一套点表和权限规则。下一项建议是第九阶段，先用独立副本做离线变量导入，后续验收时再比对在线变量。

## 2. 子阶段演进矩阵与资源调度原则

| 序号 | 子任务 | 主力编码与 Gate 分配 | 关键里程碑 |
|---|---|---|---|
| 1 | [第八阶段验收](../archive/2026-12/12-15-phase8-ads-readonly/implement.md) | 已完成 | ADS 只读采集、变量树导入、混合数据源、离线性能测试及本机虚拟 PLC 验证 |
| 2 | [`12-15-phase9-twincat-offline-sync`](../12-15-phase9-twincat-offline-sync/prd.md) | 离线 `.tmc`/`.tpy`/XML 解析引擎与无损 Diff 引擎由 `codex` 主导，Sync 向导 UI 由 `dsh` 实施 + `codex` Gate | 无需在线连 PLC 即可导入 `Untitled3_TC3` 2,938 点位；PLC 改名/改型后保留界面中文名称与报警/曲线绑定 |
| 3 | [`12-15-phase10-modbus-codegen`](../12-15-phase10-modbus-codegen/prd.md) | 位解析(`bitOffset`)与自动规划/ST 代码生成核心算法由 `codex` 实施，导出界面与预览由 `dsh` 实施 + `codex` Gate | 单份点表生成倍福 `GVL` + `MEMCPY`/Coil 映射 ST 代码并与真实 TF6250 闭环校验 |
| 4 | [`12-15-phase11-controlled-write`](../12-15-phase11-controlled-write/prd.md) | 全栈高风险控制链路（写网关、RBAC、联锁、回读确认、审计）全部按 **L4** 由 `codex` 实施并通过强安全 Gate | 仅当现场权限、前置条件、超时未知态与不可篡改审计全链路验证通过后方可解锁 |

## 3. 共用硬约束

- **保护现有预览**。后续验证使用独立工程副本、测试端口和数据库。保留用户正在使用的演示，排除本地运行文件与缓存。
- **零原样改动**：`缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\Untitled3_TC3.sln` 等样本只读不改；若需构建或跑 TwinCAT 运行态，必须复制到受控隔离工作目录执行。
- **保持兼容**。更改点表格式时，同时核对已有工程、服务接口、变量绑定及前端类型。沿用第八阶段的目标许可和只读保护。
