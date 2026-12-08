# Shared Project Specifications

> 跨层共享规范索引。所有参与本 HMI 仓库开发、设计、审查与收口的 Agent 动手前必读。

## 必读入口

| 文档 | 定位 | 何时必读 |
|---|---|---|
| [多智能体协同开发规范](./multi-agent-workflow.md) | **唯一权威协同规范**（角色、模型与强度映射、Wave/WP/Gate 闭环、6 要素派单模板、安全红线与门禁总表） | 每次接手项目、规划任务、派单或执行子任务前 |
| [工程共同约定与思考清单](../guides/index.md) | 需求导向、适度工程、精炼表达 + 跨层/复用/AI 交叉审查防误报核实规则 | 每次规划、编码与核实 Gate 缺陷前 |
| [Trellis 工作流说明](../../workflow.md) | 任务生命周期、阶段切换与脚本命令 | 创建、启动、归档任务或记录会话前 |

## 分层 Spec 导航

- 前端画布、编辑器与控件库：[`.trellis/spec/frontend/index.md`](../frontend/index.md)（待技术栈定稿后按实补全）
- 后台服务、数据库与协议采集：[`.trellis/spec/backend/index.md`](../backend/index.md)（待技术栈定稿后按实补全）
- 控件契约（Widget Contract）与画面 JSON Schema：待架构定稿后新增专题规范并登记于此。
