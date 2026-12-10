# Shared Project Specifications

> 跨层共享规范索引。所有参与本 HMI 仓库开发、设计、审查与收口的 Agent 动手前必读。

## 必读入口

| 文档 | 定位 | 何时必读 |
|---|---|---|
| [多智能体协同开发规范](./multi-agent-workflow.md) | **唯一权威协同规范**（角色、模型与强度映射、Wave/WP/Gate 闭环、6 要素派单模板、安全红线与门禁总表） | 每次接手项目、规划任务、派单或执行子任务前 |
| [工程共同约定与思考清单](../guides/index.md) | 需求导向、适度工程、精炼表达 + 跨层/复用/AI 交叉审查防误报核实规则 | 每次规划、编码与核实 Gate 缺陷前 |
| [Trellis 工作流说明](../../workflow.md) | 任务生命周期、阶段切换与脚本命令 | 创建、启动、归档任务或记录会话前 |

## 分层 Spec 导航

- 前端画布、编辑器与控件库见[前端规范](../frontend/index.md)。
- 后台服务、数据库与协议采集见[后端规范](../backend/index.md)。

## JSON Schema 契约

工程、点表、控件清单与画面使用 Draft 2020-12，文件中的 `schemaVersion` 为 `"1.0"`。

| 契约入口 | 校验对象 |
|---|---|
| [工程 Schema](../../../schemas/project.schema.json) | `projects/<name>/project.json`，默认画面、主题、采集模式与画面索引 |
| [点表 Schema](../../../schemas/tags.schema.json) | `projects/<name>/tags.json`，设备、点位、质量、地址、报警与历史 |
| [画面 Schema](../../../schemas/screen.schema.json) | `projects/<name>/screens/*.json`，画布、节点、连线与修订号 |
| [控件清单 Schema](../../../schemas/widget-manifest.schema.json) | `frontend/src/widgets/<id>/manifest.json`，属性、槽位、端口与拓扑规则 |

各控件的 `manifest.json` 是元数据源，生成脚本汇总为 `schemas/widget-manifests.bundle.json`。跨文件引用、同名 ID、报警阈值顺序和资源路径由 `hmi check` 校验。

- 条件导通用 `topology.conduction` 的 `whenSlot`、`equals` 与 `pairs`。电源条件 `topology.sourceWhen` 用同一组 `whenSlot`、`equals`。已配置条件但绑定不可用时，按未知态处理。
- `tagSlots` 以槽位名为键。可选的 `dynamicSlots` 以正则表达式为键，复用槽位描述，且 `required` 为 `false`。消费端编译并匹配正则，优先使用静态槽位。
- `themeOverride` 与 `faceplateOverride` 可省略或为 `null`，分别继承工程主题和控件清单的 Faceplate。Schema 中的 `default` 是注解，读取端负责应用默认值。
