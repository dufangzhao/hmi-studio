# 跨阶段实施总控计划

> 遵循[项目协作规范](../../spec/shared/multi-agent-workflow.md)。主会话安排任务并核对结果。复杂功能由其他人独立复核。

## 1. 已完成的工作

第七阶段的本机 TF6250 试验与停机处理已通过验收。见[第七阶段记录](../archive/2026-12/12-14-phase7-twincat-tf6250/implement.md)及[只读试验说明](../../../docs/twincat-readonly.md)。

第八阶段的 ADS 只读、变量选择和混合采集已通过验收。后续[界面改进](../archive/2026-12/12-16-hmi-connection-ux-notes/implement.md)保留了同一套点表和权限规则。

[第九阶段](../archive/2026-12/12-15-phase9-twincat-offline-sync/implement.md)、[画布基础编辑](../archive/2026-12/12-17-canvas-basic-editing/implement.md)、[画布体验升级及受控写入](../archive/2026-12/12-18-canvas-ux-and-live-write/implement.md)与[第十阶段](../archive/2026-12/12-15-phase10-modbus-codegen/implement.md)均已完成本机/隔离全栈验收并提交归档。当前推进第十一阶段真实 TwinCAT 851 / TF6250 受控写入实机联调与收尾。

## 2. 分阶段开发安排

按[项目协作规范](../../spec/shared/multi-agent-workflow.md)选择模型。2026-12-17 更新后的分工适用于后续新工作。保留过往批次的真实执行记录。

| 任务 | GPT 负责复杂编码与关键复核 | Gemini 负责界面、说明与资料 | DeepSeek 按明确清单执行 |
| --- | --- | --- | --- |
| [第八阶段](../archive/2026-12/12-15-phase8-ads-readonly/implement.md) | 已验收并归档 | 详见归档记录 | 详见归档记录 |
| [第九阶段](../archive/2026-12/12-15-phase9-twincat-offline-sync/implement.md) | 已验收并归档 | 详见归档记录 | 详见归档记录 |
| [画布基础编辑](../archive/2026-12/12-17-canvas-basic-editing/implement.md) | 已验收并归档 | 详见归档记录 | 详见归档记录 |
| [第十阶段](../archive/2026-12/12-15-phase10-modbus-codegen/implement.md) | 已验收并归档 | 详见归档记录 | 详见归档记录 |
| [第十一阶段](../12-15-phase11-controlled-write/prd.md) | 核心代码与环回门禁已随 [`12-18-canvas-ux-and-live-write`](../archive/2026-12/12-18-canvas-ux-and-live-write/implement.md) 交付；当前推进本机真实 TwinCAT 851 / TF6250 受控写入实机验收 | 已交付统一确认弹窗与精简写策略 UI | 已交付离线/环回回归用例 |

按[协作规范](../../spec/shared/multi-agent-workflow.md)显式设置派单档位。Neon 默认 Extra High（xhigh），DeepSeek 默认 max，Astra 按风险使用 xhigh 或 max。界面中的复杂判断由 GPT 定义并实现，再由 Gemini 调用。实现者与独立复核者分开。通过减少无关派单和重复工作节省 GPT 额度。

## 3. 共用硬约束

- **保护现有预览**。后续验证使用独立工程副本、测试端口和数据库。保留用户正在使用的演示，排除本地运行文件与缓存。
- **零原样改动**：`缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\Untitled3_TC3.sln` 等样本只读不改；若需构建或跑 TwinCAT 运行态，必须复制到受控隔离工作目录执行。
- **保持兼容**。更改点表格式时，同时核对已有工程、服务接口、变量绑定及前端类型。沿用第八阶段的目标许可和只读保护。
- **沿用已有心跳监视**。第十阶段的地址规划和代码生成沿用 [`modbus.heartbeat.tagId` 与 `timeoutMs`](../../../schemas/tags.schema.json) 以及[现有采集检查](../../../backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs)。生成的 PLC 计数器须与原有变量对应。已有配置不重复生成。
